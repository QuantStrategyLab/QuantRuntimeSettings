#!/usr/bin/env python3
"""QuantSentinel daily digest message contract (zh/en).

Pure formatter: no Telegram I/O, no secret reads. Aggregators collect
which platforms/strategies actually ran (plus optional observation
fields when producers supply them), then call ``render_daily_digest``
and send via the unified bot secret ``quant-sentinel-telegram-bot-token``.

Observation fields (equity, holdings, signal, rebalance) are rendered
only when present on the evidence row — never invented.

Count semantics:
  - int 0 with known status / legacy producer row → verified zero（无成交）
  - None / field_status counts_unknown → unknown（未知）, never rendered as 0
"""

from __future__ import annotations

from display_names import display_name

import math
import re

from dataclasses import InitVar, dataclass, field
from typing import Any, Literal, Mapping, Sequence

# Pure models/constants/formatting live in daily_digest_models; re-export
# every moved symbol here so existing imports of this module keep working.
from daily_digest_models import (
    DIGEST_LAYOUTS,
    DIGEST_SECTIONS,
    MISSING_EVIDENCE_REASONS,
    CountFieldStatus,
    DailyDigestInput,
    DigestHolding,
    DigestLocale,
    DigestLayout,
    DigestRunEntry,
    EvidenceCoverage,
    EvidenceStatus,
    RebalanceKind,
    UNKNOWN_ACCOUNT_UID,
    UNKNOWN_TARGET_ID,
    _CONCLUSION_TOKEN_DISPLAY,
    _SIGNAL_TOKEN_DISPLAY,
    _TEXTS,
    _field_status_map,
    _finite_number,
    _format_equity,
    _format_money,
    _format_qty,
    _localize_producer_token,
    _optional_float,
    _optional_nonneg_int,
    _t,
    count_is_unknown,
    normalize_layout,
    normalize_locale,
    resolve_count_field,
)


def total_fills(runs: Sequence[DigestRunEntry]) -> int | None:
    """Sum known fills. Returns None when any run has unknown fill_count."""

    total = 0
    saw_known = False
    for entry in runs:
        if entry.fill_count is None or entry.fill_count_status == "unknown":
            return None
        saw_known = True
        total += entry.fill_count
    return total if saw_known or not runs else 0


def fills_are_verified_zero(runs: Sequence[DigestRunEntry]) -> bool:
    if not runs:
        return False
    for entry in runs:
        if entry.fill_count is None or entry.fill_count_status == "unknown":
            return False
        if entry.fill_count != 0:
            return False
    return True


def has_known_positive_fills(runs: Sequence[DigestRunEntry]) -> bool:
    """True when any run reports a known fill_count > 0.

    Used for digest title selection so a successful-trade block is not
    hidden behind the heartbeat title when another run's fills are unknown.
    """

    for entry in runs:
        if (
            entry.fill_count is not None
            and entry.fill_count_status != "unknown"
            and entry.fill_count > 0
        ):
            return True
    return False


def has_observation(entry: DigestRunEntry) -> bool:
    """True when producer evidence includes displayable observation fields."""

    return bool(
        entry.equity is not None
        or entry.holdings
        or entry.signal_summary.strip()
        or entry.rebalance_conclusion.strip()
        or entry.rebalance_kind
        or entry.block_reason
        or entry.routine_decision
        or entry.routine_decisions
        or entry.tips
    )


def observation_score(row: Mapping[str, Any]) -> int:
    """Rank evidence richness for merge (known counts + optional observation)."""

    score = 0
    for field_name in ("fill_count", "order_count", "cycle_count"):
        value, status = resolve_count_field(row, field_name, legacy_default_zero=False)
        if status == "known" and value is not None:
            score += value
    if row.get("equity") is not None and row.get("equity") != "":
        score += 10
    holdings = row.get("holdings") or row.get("positions") or ()
    if isinstance(holdings, (list, tuple)):
        score += min(len(holdings), 8)
    if str(row.get("signal_summary") or "").strip():
        score += 5
    if str(row.get("rebalance_conclusion") or "").strip() or str(
        row.get("rebalance_kind") or ""
    ).strip():
        score += 5
    if str(row.get("strategy_label") or "").strip():
        score += 1
    # Prefer producer rows over github existence stubs.
    provenance = str(row.get("evidence_provenance") or "").strip().lower()
    if provenance in {"candidates", "producer"}:
        score += 20
    if provenance in {"github_workflow_stub", "github_stub"}:
        score -= 5
    return score


def identity_key(row: Mapping[str, Any]) -> tuple[str, str, str, str]:
    """Aggregation identity: platform + strategy + account/target.

    Missing account/target use explicit sentinels. Callers must not freely
    cross-fill observation fields across unknown-identity rows.
    """

    platform_id = str(row.get("platform_id") or "").strip()
    strategy = str(row.get("strategy_profile") or "").strip()
    account_uid = str(row.get("opaque_account_uid") or "").strip()
    target = str(row.get("target_id") or "").strip()
    return (
        platform_id,
        strategy,
        account_uid or UNKNOWN_ACCOUNT_UID,
        target or UNKNOWN_TARGET_ID,
    )


def identity_is_unknown(row: Mapping[str, Any]) -> bool:
    account_uid = str(row.get("opaque_account_uid") or "").strip()
    target = str(row.get("target_id") or "").strip()
    return not account_uid and not target


def _format_count_part(
    locale: DigestLocale,
    *,
    label_key: str,
    value: int | None,
    status: CountFieldStatus,
) -> str | None:
    if status == "unknown" or value is None:
        if label_key == "fills_label":
            return f"{_t(locale, 'fills_label')} {_t(locale, 'counts_unknown')}"
        return f"{_t(locale, label_key)} {_t(locale, 'counts_unknown')}"
    if label_key == "fills_label" and value == 0:
        return _t(locale, "no_fill")
    if value == 0 and label_key != "fills_label":
        return None
    return f"{_t(locale, label_key)} {value}"


def _detail_for(entry: DigestRunEntry, locale: DigestLocale) -> str:
    parts: list[str] = []
    cycle_part = _format_count_part(
        locale,
        label_key="cycles_label",
        value=entry.cycle_count,
        status=entry.cycle_count_status,
    )
    if cycle_part and not (
        entry.cycle_count_status == "known"
        and entry.cycle_count == 0
    ):
        if entry.cycle_count_status == "unknown" or (
            entry.cycle_count is not None and entry.cycle_count > 0
        ):
            parts.append(cycle_part)

    parts.append(_trade_counts(entry, locale))

    parts.append(_t(locale, "status_ok" if entry.status == "ok" else "status_alert"))
    if entry.note.strip():
        parts.append(entry.note.strip())
    return " · ".join(parts)


def _trade_counts(entry: DigestRunEntry, locale: DigestLocale) -> str:
    if (entry.fill_count_status == "unknown" or entry.fill_count is None
            or entry.order_count_status == "unknown" or entry.order_count is None):
        # Keep a partially known count visible without claiming the other is zero.
        known = []
        for label, value, status in (
            ("fills_label", entry.fill_count, entry.fill_count_status),
            ("orders_label", entry.order_count, entry.order_count_status),
        ):
            if status != "unknown" and value is not None and value > 0:
                known.append(_t(locale, "trade_count").format(label=_t(locale, label), count=value))
        if counts_not_connected(entry):
            labels = [_t(locale, label) for label, value, status in (
                ("orders_label", entry.order_count, entry.order_count_status),
                ("fills_label", entry.fill_count, entry.fill_count_status),
            ) if status == "unknown" or value is None]
            separator = "、" if locale == "zh" else "/"
            unknown = f"{separator.join(labels)}：{_t(locale, 'counts_not_connected')}" if locale == "zh" else (
                f"{separator.join(labels)}: {_t(locale, 'counts_not_connected')}"
            )
        else:
            unknown = missing_evidence_text(locale, entry.missing_evidence_reason or entry.reason_code)
        return " / ".join(known + [unknown])
    if entry.fill_count == 0 and entry.order_count == 0:
        return _t(locale, "no_trades")
    parts = []
    for label, value, status in (
        ("fills_label", entry.fill_count, entry.fill_count_status),
        ("orders_label", entry.order_count, entry.order_count_status),
    ):
        if label == "orders_label" and value == 0:
            parts.append(_t(locale, "no_orders"))
        else:
            parts.append(_t(locale, "trade_count").format(label=_t(locale, label), count=value))
    return " / ".join(parts)


def counts_not_connected(entry: DigestRunEntry) -> bool:
    """A known unconnected counter is distinct from unreadable/absent evidence."""
    return (
        entry.platform_id == "schwab"
        and "schwab_fills_not_connected" in entry.reason_code.split("+")
        and entry.missing_evidence_reason in {"", "EVIDENCE_NOT_FOUND"}
        and (entry.fill_count is None or entry.fill_count_status == "unknown"
             or entry.order_count is None or entry.order_count_status == "unknown")
    )


def is_blocked(entry: DigestRunEntry) -> bool:
    return bool(entry.block_reason) or entry.rebalance_conclusion in {"blocked", "risk_blocked"} or entry.signal_summary in {"blocked", "risk_blocked"}


def _parse_routine_decision(raw: object) -> dict[str, object] | None:
    """Keep a minimum-notional observation separate from risk/receipt facts."""
    if not isinstance(raw, Mapping) or raw.get("reason_code") != "min_notional":
        return None
    observed, limit = raw.get("observed_value"), raw.get("limit")
    for value in (observed, limit):
        try:
            if value is not None and (type(value) not in (int, float) or not math.isfinite(value) or value < 0):
                return None
        except OverflowError:
            return None
    if limit is not None and limit <= 0:
        return None
    if observed is not None and limit is not None and observed >= limit:
        return None
    currency, symbol = raw.get("currency", ""), raw.get("symbol", "")
    if not isinstance(currency, str) or currency and not re.fullmatch(r"[A-Z]{3}", currency):
        return None
    if not isinstance(symbol, str) or symbol and not re.fullmatch(r"[A-Z0-9][A-Z0-9.-]{0,15}", symbol):
        return None
    return dict(reason_code="min_notional", observed_value=observed, limit=limit,
                currency=currency, symbol=symbol)


def _routine_decision_text(reason: Mapping[str, object], locale: DigestLocale) -> str:
    unknown = "未知" if locale == "zh" else "unknown"
    # Never infer currency from account currency or manufacture a missing value.
    unit = reason["currency"] or ("币种未知" if locale == "zh" else "currency unknown")
    observed = str(reason["observed_value"]) if reason["observed_value"] is not None else unknown
    limit = str(reason["limit"]) if reason["limit"] is not None else unknown
    symbol = f" {reason['symbol']}" if reason["symbol"] else ""
    if locale == "zh":
        return f"最小订单金额{symbol}：计划金额 {observed} {unit}；门槛 {limit} {unit}；决定：跳过该计划"
    return f"Minimum order notional{symbol}: planned amount {observed} {unit}; minimum {limit} {unit}; decision: skip this plan"


def _parse_routine_decisions(raw: object) -> tuple[Mapping[str, object], ...]:
    if not isinstance(raw, (list, tuple)) or len(raw) > 100:
        return ()
    result = []
    for item in raw:
        clean = _parse_routine_decision(item)
        if clean is None:
            return ()
        if clean not in result:
            result.append(clean)
    return tuple(result)


def routine_decision_text(entry: DigestRunEntry, locale: DigestLocale) -> str:
    reasons = list(_parse_routine_decisions(entry.routine_decisions))
    single = _parse_routine_decision(entry.routine_decision)
    if single and single not in reasons:
        reasons.append(single)
    return "\n".join(_routine_decision_text(reason, locale) for reason in reasons)


_ROUTINE_OBSERVATION_LABELS = {
    "watch": ("策略观察", "Strategy watch"),
    "opportunity_watch": ("机会观察", "Opportunity watch"),
    "panic_reversal": ("反转观察", "Reversal watch"),
    "taco_rebound": ("反弹观察", "Rebound watch"),
}


def parse_routine_observation_counts(raw: object) -> dict[str, int | None] | None:
    """Only bounded category/count facts may cross the digest boundary.

    None means unavailable evidence or a conflicting count for one source run.
    Private plugin prose, source URIs and arbitrary category keys are rejected.
    """
    if raw is None:
        return None
    if (not isinstance(raw, Mapping)
            or any(name not in _ROUTINE_OBSERVATION_LABELS for name in raw)
            or any(value is not None and (type(value) is not int or value < 0)
                   for value in raw.values())):
        raise ValueError("routine_observation_counts_invalid")
    return dict(raw)


def routine_observation_text(entry: DigestRunEntry, locale: DigestLocale) -> str:
    counts = parse_routine_observation_counts(entry.routine_observation_counts)
    if not counts:
        return ""
    zh = normalize_locale(locale) == "zh"
    parts = []
    for name, labels in _ROUTINE_OBSERVATION_LABELS.items():
        if name not in counts:
            continue
        value = counts[name]
        if value == 0:
            continue
        count = str(value) if value is not None else ("统计待核对" if zh else "count needs review")
        parts.append(f"{labels[0 if zh else 1]} {count}")
    return ("；" if zh else "; ").join(parts)


def _parse_block_reason(raw: object) -> dict[str, object] | None:
    """Ignore malformed/unknown producer facts without changing legacy copy."""
    if not isinstance(raw, Mapping):
        return None
    code = raw.get("reason_code")
    if not isinstance(code, str) or code not in {"consecutive_loss_limit_exceeded", "strategy_risk_rejected"}:
        return None
    observed, limit = raw.get("observed_value"), raw.get("limit")
    if code == "consecutive_loss_limit_exceeded":
        if (type(observed) is not int or type(limit) is not int
                or not 0 <= limit < observed <= 999_999_999):
            return None
    elif observed is not None or limit is not None:
        return None
    submitted = raw.get("order_submitted_this_run")
    if submitted is not None and type(submitted) is not bool:
        return None
    return {"reason_code": code, "observed_value": observed, "limit": limit,
            "order_submitted_this_run": submitted}


def block_reason_text(entry: DigestRunEntry, locale: DigestLocale | None = None) -> str:
    """Explicit locale selects one language; default preserves legacy bytes."""
    reason = _parse_block_reason(entry.block_reason) if entry.platform_id in {"schwab", "ibkr"} else None
    if not reason:
        return ""
    if locale is not None:
        parts = []
        if reason["reason_code"] == "consecutive_loss_limit_exceeded":
            observed, limit = reason["observed_value"], reason["limit"]
            parts.append(f"连续亏损 {observed} 次，超过上限 {limit} 次" if locale == "zh" else
                         f"Consecutive losses {observed} exceed limit {limit}")
        else:
            parts.append("策略风控拦截" if locale == "zh" else "Strategy risk rejected")
        if reason["order_submitted_this_run"] is False:
            parts.append("本轮 0 单" if locale == "zh" else "0 orders this run")
        elif reason["order_submitted_this_run"] is True:
            parts.append("本轮已提交订单" if locale == "zh" else "Orders submitted this run")
        return " · ".join(parts)
    parts = []
    if reason["reason_code"] == "consecutive_loss_limit_exceeded":
        observed, limit = reason["observed_value"], reason["limit"]
        parts.append(f"连续亏损 {observed} 次 > 上限 {limit} 次 / Consecutive losses {observed} > limit {limit}")
    elif entry.platform_id == "ibkr":
        parts.append("策略风控拦截 / Strategy risk rejected")
    if reason["order_submitted_this_run"] is False:
        parts.append("本轮未下单 / No orders submitted this run")
    elif reason["order_submitted_this_run"] is True:
        parts.append("本轮已提交订单 / Orders submitted this run")
    return " · ".join(parts)


def _counts_notice(payload: DailyDigestInput, locale: DigestLocale) -> str:
    unknown = [entry for entry in payload.runs if entry.fill_count is None or entry.fill_count_status == "unknown"
               or entry.order_count is None or entry.order_count_status == "unknown"]
    coverage = payload.evidence_coverage
    if unknown and all(counts_not_connected(entry) for entry in unknown) and not (
        coverage and (coverage.has_source_failures or coverage.stale_candidates or coverage.missing_targets)
    ):
        # Each account already names its unconnected counters.
        return ""
    if global_total_fills(payload) is None:
        return _t(locale, "heartbeat_fills_unknown")
    return _t(locale, "heartbeat_orders_unknown") if unknown else ""


def missing_evidence_text(locale: DigestLocale, reason: str = "") -> str:
    code = reason if reason in MISSING_EVIDENCE_REASONS else "EVIDENCE_NOT_FOUND"
    return _t(locale, "missing_evidence").format(code=code, explanation=_t(locale, code))


def _source_missing_reason(coverage: EvidenceCoverage | None) -> str:
    if coverage is not None and coverage.has_source_failures:
        return "EVIDENCE_UNREADABLE"
    return "EVIDENCE_NOT_FOUND" if coverage is not None and coverage.candidates_configured else "SOURCE_NOT_CONFIGURED"


def label_delivery_text(text: str, locale: str, *, test: bool = False, previous_failures: int = 0) -> str:
    loc = normalize_locale(locale)
    prefix = [_t(loc, "test_label")] if test else []
    if previous_failures:
        prefix.append(_t(loc, "guard_recovery").format(count=previous_failures))
    return "\n".join(prefix + [text])


def _presentation_needs_attention(entry: DigestRunEntry) -> bool:
    return (getattr(entry, "_presentation_attention", False)
            or entry.evidence_persistence_status not in {"", "persisted"}
            or entry.evidence_delivery_status not in {"", "delivered_to_central", "delivered_idle"})


def _healthy_zero_activity(entry: DigestRunEntry) -> bool:
    """Only known, healthy execution facts qualify as zero activity."""
    tokens = {"", "no_action", "no_signal", "no_rebalance", "no_order", "hold"}
    # Producer count provenance and missing optional account equity are not
    # execution failures. Every component must be recognized; urgent/unknown
    # reasons cannot be hidden behind a known provenance prefix.
    diagnostic_tokens = {"ibkr_execution_counts_projected", "schwab_no_submission_verified",
                         "account_facts_absent", "account_facts_equity_absent"}
    reasons = set(entry.reason_code.split("+"))
    return (entry.status == "ok" and not is_blocked(entry) and not _presentation_needs_attention(entry)
            and all(type(value) is int and value == 0 and status == "known" for value, status in
                    ((entry.order_count, entry.order_count_status), (entry.fill_count, entry.fill_count_status)))
            and type(entry.cycle_count) is int and entry.cycle_count_status == "known"
            and not entry.missing_evidence_reason and reasons <= tokens | diagnostic_tokens
            and entry.execution_status in {"", "no_action", "no_op", "completed", "executed", "ok_no_order"})


def _verified_noop(entry: DigestRunEntry) -> bool:
    tokens = {"", "no_action", "no_signal", "no_rebalance", "no_order", "hold"}
    return (_healthy_zero_activity(entry) and entry.signal_summary in tokens
            and entry.rebalance_conclusion in tokens)


def _block_title(entry: DigestRunEntry, locale: DigestLocale) -> str:
    if is_blocked(entry):
        return _t(locale, "block_blocked")
    kind = entry.rebalance_kind or ""
    if (entry.status != "ok" or _presentation_needs_attention(entry)
            or (kind != "pending" and entry.missing_evidence_reason)):
        return _t(locale, "block_attention")
    if kind == "rebalance":
        return _t(locale, "block_rebalance")
    if kind == "no_order":
        return _t(locale, "block_noop" if _verified_noop(entry) else "block_no_order")
    if kind == "pending":
        return _t(locale, "block_pending")
    if kind == "no_rebalance":
        return _t(locale, "block_heartbeat" if _healthy_zero_activity(entry) else "block_attention")
    fill = entry.fill_count if entry.fill_count_status != "unknown" else None
    order = entry.order_count if entry.order_count_status != "unknown" else None
    if (fill is not None and fill > 0) or (order is not None and order > 0):
        return _t(locale, "block_rebalance")
    return _t(locale, "block_heartbeat")


_SCOPE_TAG_ALLOWED = frozenset({"live", "paper", "shadow", "research"})
_HEX_HINT_RE = re.compile(r"^[0-9a-fA-F]{12,}$")
# Broker account ids like IBKR ``U00000008`` / ``u00000008``.
_BROKER_ACCOUNT_ID_RE = re.compile(r"^[Uu]\d{5,}$")
# Scope forms that embed the broker id: ``live-u00000008``, ``paper_U00000009``.
_SCOPE_EMBEDDED_ACCOUNT_RE = re.compile(
    r"^(?:live|paper|shadow|research)[_-]([Uu]\d{5,})$",
    re.IGNORECASE,
)


def _normalize_scope_tag(raw: str) -> str:
    """Return lowercase live/paper/shadow/research when value looks like a mode."""

    value = str(raw or "").strip().lower()
    if not value:
        return ""
    # Accept plain mode or prefixed forms like live_us / paper-us.
    if value in _SCOPE_TAG_ALLOWED:
        return value
    for mode in _SCOPE_TAG_ALLOWED:
        if value == mode or value.startswith(f"{mode}_") or value.startswith(f"{mode}-"):
            return mode
    return ""


def _normalize_broker_account_id(raw: str) -> str:
    """Return ``U######`` when ``raw`` is a broker account id (IBKR-style).

    Existing ops config uses uppercase ``U``; lowercase input is normalized.
    """

    value = str(raw or "").strip()
    if not value:
        return ""
    if _BROKER_ACCOUNT_ID_RE.fullmatch(value):
        return "U" + value[1:]
    match = _SCOPE_EMBEDDED_ACCOUNT_RE.fullmatch(value)
    if match:
        acc = match.group(1)
        return "U" + acc[1:]
    return ""


def _human_account_hint(raw: str) -> str:
    """Return account_hint when it is already a good human label.

    Reject empty values and opaque hex hashes (those are not display tags).
    IBKR-style ids such as ``U00000009`` are kept (normalized to ``U######``).
    """

    hint = str(raw or "").strip()
    if not hint:
        return ""
    if _HEX_HINT_RE.fullmatch(hint):
        return ""
    broker = _normalize_broker_account_id(hint)
    if broker:
        return broker
    return hint


def _account_label(entry: DigestRunEntry) -> str:
    """Resolve the account half of ``[{platform_id} {account_label}]``.

    Preference (universal):
      1. human ``account_hint`` / broker id (e.g. IBKR ``U00000008``)
      2. broker id embedded in ``account_scope`` (``live-u00000008``)
      3. broker id on ``opaque_account_uid`` when it is already ``U######``
      4. normalized scope ``live|paper|shadow|research``
      5. short ``opaque_account_uid`` / ``target_id`` last resorts
    """

    hint = _human_account_hint(entry.account_hint)
    if hint:
        return hint
    for raw in (entry.account_scope, entry.execution_mode, entry.opaque_account_uid):
        broker = _normalize_broker_account_id(raw)
        if broker:
            return broker
    for raw in (entry.account_scope, entry.execution_mode):
        scope = _normalize_scope_tag(raw)
        if scope:
            return scope
    uid = str(entry.opaque_account_uid or "").strip()
    if uid and uid.lower() != UNKNOWN_ACCOUNT_UID:
        if len(uid) > 12:
            return uid[:8]
        return uid
    target = str(entry.target_id or "").strip()
    if target and target.lower() != UNKNOWN_TARGET_ID:
        return target
    return ""


def account_block_tag(entry: DigestRunEntry) -> str:
    """Account tag body for ``[tag]`` block titles.

    Universal form: ``{platform_id} {account_label}`` — e.g. ``ibkr U00000008``,
    ``schwab live``, ``firstrade paper``. Never hard-code a single venue.
    Returns empty string when nothing usable is present.
    """

    platform = str(entry.platform_id or "").strip()
    label = display_name("accounts", _account_label(entry), platform=entry.platform_id)
    if not label:
        return ""
    if not platform:
        return label
    # Avoid ``ibkr ibkr U…`` if label already carries the platform prefix.
    prefix = platform.lower() + " "
    if label.lower().startswith(prefix):
        return label
    return f"{platform} {label}"


def _display_strategy(entry: DigestRunEntry, locale="zh") -> str:
    return display_name("strategies", entry.strategy_profile, locale, fallback=entry.strategy_label.strip() or entry.strategy_profile)


_HOLDINGS_SCOPES = frozenset({"strategy_symbols_only", "stocks_only"})


def _parse_holdings_scope(raw: Any) -> str:
    """Accept only known coverage tokens; anything else renders without a label."""

    text = str(raw or "").strip()
    return text if text in _HOLDINGS_SCOPES else ""


def _holdings_header(scope: str, locale: DigestLocale) -> str:
    label = _t(locale, "holdings_label")
    if scope in _HOLDINGS_SCOPES:
        scope_text = _t(locale, f"holdings_scope_{scope}")
        if locale == "en":
            return f"{label} ({scope_text})"
        return f"{label}（{scope_text}）"
    return label


def _holding_line(holding: DigestHolding, locale: DigestLocale) -> str:
    symbol = holding.symbol.strip()
    pieces: list[str] = []
    if holding.market_value is not None:
        pieces.append(
            _format_money(holding.market_value, currency=holding.currency, locale=locale)
        )
    qty = _format_qty(holding.quantity, locale=locale)
    if qty is not None:
        pieces.append(f"{qty}{_t(locale, 'shares_unit')}")
    if pieces:
        return f"- {symbol}: {' / '.join(pieces)}"
    return f"- {symbol}"


def _default_conclusion(entry: DigestRunEntry, locale: DigestLocale) -> str:
    raw = entry.rebalance_conclusion.strip()
    if raw:
        localized = _localize_producer_token(locale, raw, _CONCLUSION_TOKEN_DISPLAY)
        if localized is not None:
            # Bare machine token: use mapped label (may be "" to omit).
            if localized:
                return localized
            # Empty mapping → fall through to kind-based defaults.
        else:
            # Free-form producer prose (often already zh) — keep as-is.
            return raw
    kind = entry.rebalance_kind or ""
    if kind == "no_rebalance":
        return _t(locale, "conclusion_no_rebalance")
    # Trade-success fallback when producer left conclusion empty but counts known.
    fill = entry.fill_count if entry.fill_count_status != "unknown" else None
    if fill is not None and fill > 0:
        return _t(locale, "conclusion_fills").format(count=fill)
    return ""


def _render_observation_block(entry: DigestRunEntry, locale: DigestLocale, *, context: str = "") -> list[str]:
    lines: list[str] = []
    title = _block_title(entry, locale)
    if not context:
        from unified_daily_digest import _run_display_labels
        context = _run_display_labels([entry], locale)[0]
    lines.append(f"[{context}] {title}")
    if entry.equity is not None:
        lines.append(
            f"{_t(locale, 'equity_label')}: "
            f"{_format_equity(entry.equity, currency=entry.equity_currency, locale=locale)}"
        )
    if entry.holdings:
        lines.append(_holdings_header(entry.holdings_scope, locale))
        for holding in entry.holdings:
            lines.append(_holding_line(holding, locale))
    redundant_signal = (entry.rebalance_kind in {"no_order", "no_rebalance"} and _verified_noop(entry)
                        and entry.signal_summary in {"no_action", "no_signal", "no_rebalance"})
    # An alert may still carry a normal no-rebalance signal. Keep the final
    # decision once, even though the alert must remain visible.
    redundant_signal = redundant_signal or (entry.signal_summary == "no_rebalance"
                                            and entry.rebalance_conclusion == "no_rebalance")
    redundant_signal = redundant_signal or (entry.signal_summary == entry.rebalance_conclusion
                                            and entry.signal_summary in {"reconciliation_required", "unknown"})
    if entry.signal_summary.strip() and not redundant_signal and not (is_blocked(entry) and entry.signal_summary in {"blocked", "risk_blocked"}):
        signal_raw = entry.signal_summary.strip()
        signal_display = _localize_producer_token(
            locale, signal_raw, _SIGNAL_TOKEN_DISPLAY
        )
        if signal_display is None:
            signal_display = signal_raw
        if signal_display:
            lines.append(
                f"- {_t(locale, 'signal_prefix')}: {signal_display}"
            )
    for tip in entry.tips:
        tip_text = str(tip).strip()
        if tip_text:
            lines.append(f"- {_t(locale, 'tip_prefix')}: {tip_text}")
    lines.append(_trade_counts(entry, locale))
    from notification_mode import consolidation_enabled
    from notification_approved_gates import render_reasons
    reason = render_reasons(entry.approved_gate_reasons, locale)
    if not reason:
        reason = block_reason_text(entry, locale if consolidation_enabled() else None)
        parsed = _parse_block_reason(entry.block_reason)
        if is_blocked(entry) and (not parsed or parsed["reason_code"] == "strategy_risk_rejected"):
            reason = " · ".join(filter(None, (reason, _t(locale, "block_reason_unknown"))))
    if reason:
        lines.append(reason)
    elif (title == _t(locale, "block_attention") and entry.status == "alert"
          and entry.order_count_status == entry.fill_count_status == "known"
          and entry.order_count is not None and entry.fill_count is not None):
        missing_code = entry.missing_evidence_reason or entry.reason_code
        lines.append(missing_evidence_text(locale, missing_code) if missing_code in MISSING_EVIDENCE_REASONS else
                     ("具体原因未随候选提供" if locale == "zh" else "Candidate did not provide a displayable reason"))
    if entry.cycle_count_status == "unknown" or entry.cycle_count is None:
        lines.append(_format_count_part(locale, label_key="cycles_label", value=entry.cycle_count,
                                       status=entry.cycle_count_status))
    conclusion = _default_conclusion(entry, locale)
    redundant_conclusion = (entry.rebalance_kind == "no_order" and _verified_noop(entry)
                            and entry.rebalance_conclusion in {"", "no_order", "no_action", "no_signal", "no_rebalance"})
    if conclusion and entry.rebalance_conclusion != "blocked" and not redundant_conclusion:
        lines.append(conclusion)
    return lines


def _render_run_line(entry: DigestRunEntry, locale: DigestLocale, *, context: str = "") -> list[str]:
    if has_observation(entry):
        return _render_observation_block(entry, locale, context=context)
    return [
        _t(locale, "platform_line").format(
            platform=entry.platform_id,
            strategy=_display_strategy(entry, locale),
            detail=_detail_for(entry, locale),
        )
    ]


def resolve_evidence_status(
    payload: DailyDigestInput,
) -> EvidenceStatus:
    if payload.evidence_status in {
        "verified_idle",
        "evidence_unknown",
        "has_runs",
    }:
        return payload.evidence_status  # type: ignore[return-value]
    runs = tuple(payload.runs)
    if runs:
        return "has_runs"
    coverage = payload.evidence_coverage
    if coverage is not None and coverage.is_complete_for_verified_idle:
        return "verified_idle"
    # Safer default: empty without proven coverage ≠ verified idle.
    return "evidence_unknown"


def global_total_fills(payload: DailyDigestInput) -> int | None:
    """An all-source total requires complete, current evidence; keep run facts."""
    coverage = payload.evidence_coverage
    if coverage is not None and (
        coverage.has_source_failures or coverage.stale_candidates or coverage.missing_targets or coverage.legacy_candidates_only
    ):
        return None
    if not payload.runs and resolve_evidence_status(payload) != "verified_idle":
        return None
    return total_fills(payload.runs)


def _render_stale_candidates(
    coverage: EvidenceCoverage | None, locale: DigestLocale
) -> list[str]:
    """Localized note listing candidate rows dropped as stale (NOTIFY-04)."""

    items = tuple(coverage.missing_targets or coverage.stale_candidates) if coverage is not None else ()
    if not items:
        return []
    lines = [_t(locale, "stale_candidates_header")]
    seen: set[tuple[str, str, str]] = set()
    for item in items:
        platform = str(item.get("platform_id") or "").strip() or "unknown"
        strategy = (
            str(item.get("strategy_label") or "").strip()
            or str(item.get("strategy_profile") or "").strip()
            or "unknown"
        )
        strategy = display_name("strategies", item.get("strategy_profile"), locale, fallback=strategy)
        day = str(item.get("candidate_business_day") or "").strip()
        detail = (
            _t(locale, "stale_detail_day").format(day=day)
            if day
            else _t(locale, "stale_detail_undated")
        )
        reason = str(item.get("reason_code") or "")
        code = reason if reason in MISSING_EVIDENCE_REASONS else "EVIDENCE_STALE_BUSINESS_DAY"
        detail = missing_evidence_text(locale, code) + (f"; {detail}" if "candidate_business_day" in item else "")
        hint = str(item.get("account_hint") or "").strip()
        if hint:
            strategy = f"{strategy} [{hint}]"
        key = (platform, strategy, detail)
        if key in seen:
            continue
        seen.add(key)
        lines.append(
            _t(locale, "stale_candidate_line").format(
                platform=platform, strategy=strategy, detail=detail
            )
        )
    return lines


def _append_routine_observations(text: str, runs: Sequence[DigestRunEntry], locale: DigestLocale,
                                 *, max_units: int) -> str:
    """Add ordinary plans only after all existing status/coverage information."""
    from unified_daily_digest import _run_display_labels, _units
    plans = [f"• {label}：{line}" if locale == "zh" else f"• {label}: {line}"
             for entry, label in zip(runs, _run_display_labels(runs, locale))
             for line in routine_decision_text(entry, locale).splitlines()]
    if not plans:
        return text
    result = [text]
    for index, line in enumerate(plans):
        omitted = len(plans) - index
        suffix = f"其余 {omitted} 项计划观察已省略" if locale == "zh" else f"{omitted} more plan observations omitted"
        if _units("\n".join(result + [line, suffix])) > max_units:
            if _units("\n".join(result + [suffix])) <= max_units:
                result.append(suffix)
            break
        result.append(line)
    return "\n".join(result)


def render_daily_digest(payload: DailyDigestInput, *, max_units: int = 3900) -> str:
    import sys
    from digest_legacy_renderer import render_daily_digest as _impl
    return _impl(payload, max_units=max_units, digest_mod=sys.modules.get(__name__))


def render_daily_digest_sections(payload: DailyDigestInput, *, max_units: int = 3900) -> str:
    import sys
    from digest_legacy_renderer import render_daily_digest_sections as _impl
    return _impl(payload, max_units=max_units, digest_mod=sys.modules.get(__name__))


def _parse_holdings(raw: Any) -> tuple[DigestHolding, ...]:
    if raw is None or raw == "":
        return ()
    if not isinstance(raw, (list, tuple)):
        raise ValueError("holdings must be a list")
    out: list[DigestHolding] = []
    for item in raw:
        if not isinstance(item, Mapping):
            raise ValueError("each holding must be an object")
        symbol = str(item.get("symbol") or "").strip()
        if not symbol:
            continue
        currency = str(item.get("currency") or item.get("ccy") or "USD").strip() or "USD"
        qty_raw = item.get("quantity", item.get("qty", item.get("shares")))
        value_raw = item.get(
            "market_value", item.get("value", item.get("market_value_usd"))
        )
        out.append(
            DigestHolding(
                symbol=symbol,
                market_value=_optional_float(value_raw),
                quantity=_optional_float(qty_raw),
                currency=currency,
            )
        )
    return tuple(out)


def _parse_tips(raw: Any) -> tuple[str, ...]:
    if raw is None or raw == "":
        return ()
    if isinstance(raw, str):
        text = raw.strip()
        return (text,) if text else ()
    if isinstance(raw, (list, tuple)):
        tips = [str(item).strip() for item in raw if str(item).strip()]
        return tuple(tips)
    raise ValueError("tips must be a string or list")


def _parse_rebalance_kind(raw: Any) -> RebalanceKind:
    value = str(raw or "").strip().lower()
    if not value:
        return ""
    aliases = {
        "no_rebalance": "no_rebalance",
        "none": "no_rebalance",
        "heartbeat": "no_rebalance",
        "rebalance": "rebalance",
        "order": "rebalance",
        "no_order": "no_order",
        "skipped": "no_order",
        "pending": "pending",
        "pending_submit": "pending",
    }
    kind = aliases.get(value, value)
    allowed: set[str] = {"", "no_rebalance", "rebalance", "no_order", "pending"}
    if kind not in allowed:
        raise ValueError(f"unsupported rebalance_kind: {raw!r}")
    return kind  # type: ignore[return-value]


def _parse_actually_ran(raw: Mapping[str, Any]) -> bool | None:
    """Return True/False when key present; None when absent (do not default True)."""

    if "actually_ran" not in raw:
        return None
    value = raw.get("actually_ran")
    if isinstance(value, bool):
        return value
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    text = str(value).strip().lower()
    if text in {"1", "true", "yes", "y"}:
        return True
    if text in {"0", "false", "no", "n"}:
        return False
    raise ValueError(f"unsupported actually_ran value: {value!r}")


def _parse_section(raw: Any) -> str:
    value = str(raw or "").strip().lower()
    return value if value in DIGEST_SECTIONS else ""


def _legacy_gate_reasons(raw: Mapping[str, object]) -> tuple[Mapping[str, object], ...]:
    """Display existing bound archive evidence without changing alert routing."""
    if not raw.get("approved_gate_reasons"):
        return ()
    from notification_candidate_adapter import event_facts_for, partition
    from notification_approved_gates import validated_reasons
    try:
        # Reuse the existing projection, identity and business-window contract.
        current, _ = partition([raw], str(raw.get("business_day") or ""))
        return tuple(validated_reasons(current[0], event_facts_for(current[0]))) if current else ()
    except (KeyError, TypeError, ValueError):
        return ()


def _legacy_presentation_attention(raw: Mapping[str, object]) -> bool:
    """Keep urgent/invalid nested evidence visible without reclassifying facts."""
    from notification_candidate_adapter import _bind_identity, events_for
    from notification_snapshot.unified_contract import ORDER_EVENT_KINDS, ROUTINE_EVENT_KINDS, sgt_business_window
    try:
        row = dict(raw)
        events = events_for(row)
        _bind_identity(row, events)
        for event in events:
            if event.coverage_status != "known":
                return True
            if sgt_business_window(event.occurred_at).business_day.isoformat() != row.get("business_day"):
                return True
            if event.event_kind not in ROUTINE_EVENT_KINDS | ORDER_EVENT_KINDS:
                return True
            if event.event_kind in ORDER_EVENT_KINDS and all(
                resolve_count_field(row, name) == (0, "known") for name in ("order_count", "fill_count")
            ):
                return True
        return False
    except (KeyError, TypeError, ValueError):
        return True


def filter_runs_for_digest(
    candidates: Sequence[Mapping[str, object]],
) -> list[DigestRunEntry]:
    """Keep only rows with explicit ``actually_ran=True``.

    Absent ``actually_ran`` is treated as incomplete evidence and excluded
    (no longer defaults to True). Optional observation keys are copied when
    present and never fabricated here.

    Count compat: an explicit int 0 without field_status remains verified zero.
    New stubs must omit counts or set field_status/reason_code for unknown.
    """

    from notification_mode import consolidation_enabled
    out: list[DigestRunEntry] = []
    for raw in candidates:
        ran = _parse_actually_ran(raw)
        if ran is not True:
            continue
        holdings_raw = raw.get("holdings", raw.get("positions"))
        # Old explicit integer counts remain compatible. Missing fields and
        # signal labels carry no count evidence, including producer rows.
        fill_count, fill_status = resolve_count_field(raw, "fill_count")
        order_count, order_status = resolve_count_field(raw, "order_count")
        cycle_count, cycle_status = resolve_count_field(raw, "cycle_count")

        out.append(
            DigestRunEntry(
                platform_id=str(raw["platform_id"]),
                strategy_profile=str(raw["strategy_profile"]),
                fill_count=fill_count,
                order_count=order_count,
                cycle_count=cycle_count,
                status="alert" if str(raw.get("status", "ok")) == "alert" else "ok",
                note=str(raw.get("note", "") or ""),
                strategy_label=str(raw.get("strategy_label") or "").strip(),
                equity=_optional_float(raw.get("equity", raw.get("equity_usd"))),
                equity_currency=str(
                    raw.get("equity_currency") or raw.get("currency") or "USD"
                ).strip()
                or "USD",
                holdings=_parse_holdings(holdings_raw),
                holdings_scope=_parse_holdings_scope(raw.get("holdings_scope")),
                signal_summary=str(raw.get("signal_summary") or "").strip(),
                rebalance_kind=_parse_rebalance_kind(raw.get("rebalance_kind")),
                rebalance_conclusion=str(raw.get("rebalance_conclusion") or "").strip(),
                block_reason=_parse_block_reason(raw.get("block_reason")) if raw.get("platform_id") in {"schwab", "ibkr"} else None,
                routine_decision=_parse_routine_decision(raw.get("routine_decision")),
                routine_decisions=_parse_routine_decisions(raw.get("routine_decisions")),
                routine_observation_counts=parse_routine_observation_counts(raw.get("routine_observation_counts")),
                source_run_id=str(raw.get("source_run_id") or "") if consolidation_enabled() else "",
                approved_gate_reasons=tuple(raw.get("_validated_approved_gate_reasons", ())) if consolidation_enabled() else _legacy_gate_reasons(raw),
                presentation_attention=False if consolidation_enabled() else _legacy_presentation_attention(raw),
                tips=_parse_tips(raw.get("tips") or raw.get("tip")),
                account_hint=str(raw.get("account_hint") or "").strip(),
                account_alias=str(raw.get("account_alias") or "").strip(),
                account_label=raw.get("account_label") if isinstance(raw.get("account_label"), str) else "",
                opaque_account_uid=str(raw.get("opaque_account_uid") or "").strip(),
                target_id=str(raw.get("target_id") or "").strip(),
                account_scope=str(
                    raw.get("account_scope") or raw.get("accountScope") or ""
                ).strip(),
                execution_mode=str(
                    raw.get("execution_mode") or raw.get("executionMode") or ""
                ).strip(),
                fill_count_status=fill_status,
                order_count_status=order_status,
                cycle_count_status=cycle_status,
                reason_code=str(raw.get("reason_code") or "").strip(),
                missing_evidence_reason=str(raw.get("missing_evidence_reason") or "").strip(),
                section=_parse_section(raw.get("section")),
                evidence_provenance=str(raw.get("evidence_provenance") or "").strip(),
                execution_status=str(raw.get("execution_status") or "").strip(),
                evidence_persistence_status=str(
                    raw.get("evidence_persistence_status") or ""
                ).strip(),
                evidence_delivery_status=str(
                    raw.get("evidence_delivery_status") or ""
                ).strip(),
            )
        )
    return out


__all__ = [
    "DIGEST_LAYOUTS",
    "DIGEST_SECTIONS",
    "DailyDigestInput",
    "DigestHolding",
    "DigestRunEntry",
    "EvidenceCoverage",
    "UNKNOWN_ACCOUNT_UID",
    "UNKNOWN_TARGET_ID",
    "account_block_tag",
    "filter_runs_for_digest",
    "normalize_layout",
    "render_daily_digest_sections",
    "fills_are_verified_zero",
    "has_known_positive_fills",
    "has_observation",
    "identity_is_unknown",
    "identity_key",
    "normalize_locale",
    "observation_score",
    "render_daily_digest",
    "resolve_count_field",
    "resolve_evidence_status",
    "total_fills",
    "global_total_fills",
]

#!/usr/bin/env python3
"""Rendering and account-block presentation for the daily digest.

Pure presentation helpers moved verbatim from ``daily_digest_notify``. That
orchestration module re-exports every symbol here, so callers keep their
existing imports. No I/O and no secret reads happen in this module.
"""

from __future__ import annotations

from display_names import display_name

import math
import re
from typing import Any, Mapping, Sequence

from daily_digest_models import (
    MISSING_EVIDENCE_REASONS,
    CountFieldStatus,
    DailyDigestInput,
    DigestHolding,
    DigestLocale,
    DigestRunEntry,
    EvidenceCoverage,
    EvidenceStatus,
    UNKNOWN_ACCOUNT_UID,
    UNKNOWN_TARGET_ID,
    _CONCLUSION_TOKEN_DISPLAY,
    _SIGNAL_TOKEN_DISPLAY,
    _format_equity,
    _format_money,
    _format_qty,
    _localize_producer_token,
    _t,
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


def missing_evidence_text(locale: DigestLocale, reason: str = "") -> str:
    code = reason if reason in MISSING_EVIDENCE_REASONS else "EVIDENCE_NOT_FOUND"
    return _t(locale, "missing_evidence").format(code=code, explanation=_t(locale, code))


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


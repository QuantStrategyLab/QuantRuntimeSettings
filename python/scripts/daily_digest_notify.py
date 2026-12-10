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

# Rendering and account-block presentation live in daily_digest_render;
# re-export every moved symbol so existing imports of this module keep working.
from daily_digest_render import (
    _BROKER_ACCOUNT_ID_RE,
    _HEX_HINT_RE,
    _HOLDINGS_SCOPES,
    _SCOPE_EMBEDDED_ACCOUNT_RE,
    _SCOPE_TAG_ALLOWED,
    _account_label,
    _append_routine_observations,
    _block_title,
    _default_conclusion,
    _detail_for,
    _display_strategy,
    _format_count_part,
    _healthy_zero_activity,
    _holding_line,
    _holdings_header,
    _human_account_hint,
    _normalize_broker_account_id,
    _normalize_scope_tag,
    _parse_block_reason,
    _parse_holdings_scope,
    _parse_routine_decision,
    _parse_routine_decisions,
    _presentation_needs_attention,
    _render_observation_block,
    _render_run_line,
    _render_stale_candidates,
    _routine_decision_text,
    _trade_counts,
    _verified_noop,
    account_block_tag,
    block_reason_text,
    counts_not_connected,
    global_total_fills,
    has_observation,
    is_blocked,
    missing_evidence_text,
    resolve_evidence_status,
    routine_decision_text,
    total_fills,
)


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

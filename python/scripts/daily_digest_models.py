"""Pure models, constants, localization tables and formatting helpers.

Extracted from ``daily_digest_notify`` so that module can focus on rendering.
``daily_digest_notify`` re-exports every symbol below, keeping existing imports
working unchanged.
"""

from __future__ import annotations

from display_names import display_name

import math

from dataclasses import InitVar, dataclass, field
from typing import Any, Literal, Mapping, Sequence

DigestLocale = Literal["zh", "en"]
DigestLayout = Literal["v1", "sections_v2"]
DIGEST_LAYOUTS: tuple[str, ...] = ("v1", "sections_v2")
DIGEST_SECTIONS: tuple[str, ...] = ("us_daily", "dca", "crypto_intraday")
RebalanceKind = Literal[
    "",
    "no_rebalance",
    "rebalance",
    "no_order",
    "pending",
]
EvidenceStatus = Literal[
    "verified_idle",
    "evidence_unknown",
    "has_runs",
]
CountFieldStatus = Literal["known", "unknown", ""]
MISSING_EVIDENCE_REASONS = frozenset({
    "EVIDENCE_NOT_FOUND", "EVIDENCE_UNREADABLE", "EVIDENCE_STALE_BUSINESS_DAY", "SOURCE_NOT_CONFIGURED",
})

_TEXTS: dict[str, dict[str, str]] = {
    "zh": {
        "daily_digest_title": "📡 {sender} · 收盘日报",
        "daily_digest_heartbeat_title": "📡 {sender} · 心跳",
        "date_label": "业务日",
        "window_label": "窗口",
        "ran_section": "【当日已运行】",
        "fills_label": "成交",
        "orders_label": "订单",
        "cycles_label": "周期",
        "no_fill": "无成交",
        "trade_count": "{label} {count} 笔",
        "no_orders": "无订单",
        "counts_unknown": "未知",
        "counts_not_connected": "未接入统计",
        "status_ok": "正常",
        "status_alert": "异常",
        "heartbeat_no_run_verified": "今日已验证无平台/策略实际运行。",
        "heartbeat_evidence_unknown": (
            "今日运行证据未知或读取失败，不能判定为链路正常。"
        ),
        "heartbeat_no_fill_verified": "今日有运行且已验证零成交。",
        "heartbeat_fills_unknown": "今日有运行，成交数未知（证据未覆盖）。",
        "heartbeat_orders_unknown": "今日有运行，订单证据缺失（证据未覆盖）。",
        # Legacy keys kept for callers/tests that still reference them.
        "heartbeat_no_run": "今日已验证无平台/策略实际运行。",
        "heartbeat_no_fill": "今日有运行且已验证零成交。",
        "footer": "通道：{sender}（统一 bot）· 仅含当日实际运行项",
        "platform_line": "· {platform} / {strategy} · {detail}",
        "block_heartbeat": "💓 【心跳检测】",
        "block_rebalance": "🔔 【调仓指令】",
        "block_no_order": "⚠️ 【未下单】",
        "block_noop": "✅ 【无需操作】",
        "block_attention": "⚠️ 【需核对】",
        "block_reason_unknown": "已拦截，具体原因未知",
        "block_pending": "⏳ 【待确认】",
        "block_blocked": "⚠️ 【已拦截】",
        "strategy_label": "🧭 策略",
        "equity_label": "💰 账户总权益",
        "holdings_label": "💼 持仓",
        "holdings_scope_strategy_symbols_only": "仅策略标的",
        "holdings_scope_stocks_only": "仅股票",
        "signal_prefix": "🎯 信号",
        "shares_unit": "股",
        "tip_prefix": "小账户提示",
        "conclusion_no_rebalance": "✅ 无需调仓",
        "conclusion_fills": "✅ 成交 {count}",
        "conclusion_no_order_prefix": "未下单",
        "platform_tag": "平台",
        "identity_tag": "身份",
        "stale_candidates_header": "⚠️ 以下账户今天的数据缺失或过期：",
        "no_trades": "无交易",
        "missing_evidence": "数据缺失：{code}（{explanation}）",
        "EVIDENCE_NOT_FOUND": "未找到当天的成交或订单证据",
        "EVIDENCE_UNREADABLE": "证据读取失败或格式无效",
        "EVIDENCE_STALE_BUSINESS_DAY": "证据业务日与日报不一致",
        "SOURCE_NOT_CONFIGURED": "未配置成交或订单证据来源",
        "test_label": "【测试】",
        "guard_recovery": "⚠️ 此前 {count} 次日报因无法确认发送记录而停止发送，请查看工作流回执。",
        "stale_candidate_line": "· {platform} / {strategy}（{detail}）",
        "stale_detail_day": "数据业务日 {day}",
        "stale_detail_undated": "未注明业务日",
        "heartbeat_all_candidates_stale": "今日候选数据均未更新，不能判定为链路正常。",
        "v2_title": "📡 {sender} · 日报 {date}",
        "v2_window": "窗口 {start} → {end}（上海时间）",
        "v2_section_attention": "⚠️ 待处理",
        "v2_stale_header": "以下账户今天的数据缺失或过期：",
        "v2_section_us_daily": "📈 美股日策略（纽约交易日 {day}）",
        "v2_section_dca": "💰 定投",
        "v2_section_crypto": "🪙 加密小时策略",
        "v2_section_coverage": "🧾 覆盖",
        "v2_us_market_closed": "休市",
        "v2_no_evidence": "本窗口无运行证据",
        "v2_attention_alert": "· {tag} {strategy}：状态异常{reason}",
        "v2_attention_status": "· {tag} {strategy}：{detail}",
        "v2_coverage_line": "已收录 {runs} 条运行；候选 {fresh} 条可用、{stale} 条过期已略去",
        "v2_coverage_github_failures": "GitHub 证据读取失败 {count} 处",
        "candidate_source_failures": "⚠️ 候选读取失败 {count} 处；本窗口覆盖不完整。",
        "v2_evidence_unknown": "运行证据未知或读取失败，不能判定为链路正常。",
        "v2_verified_idle": "已验证本窗口无平台/策略实际运行。",
    },
    "en": {
        "daily_digest_title": "📡 {sender} · Daily digest",
        "daily_digest_heartbeat_title": "📡 {sender} · Heartbeat",
        "date_label": "Business day",
        "window_label": "Window",
        "ran_section": "[Ran today]",
        "fills_label": "fills",
        "orders_label": "orders",
        "cycles_label": "cycles",
        "no_fill": "no fills",
        "counts_unknown": "unknown",
        "counts_not_connected": "not connected",
        "trade_count": "{label} {count}",
        "no_orders": "no orders",
        "status_ok": "ok",
        "status_alert": "alert",
        "heartbeat_no_run_verified": (
            "Verified: no platform/strategy actually ran today."
        ),
        "heartbeat_evidence_unknown": (
            "Run evidence is unknown or a source read failed; "
            "monitoring link health is not confirmed."
        ),
        "heartbeat_no_fill_verified": (
            "Runs completed with verified zero fills today."
        ),
        "heartbeat_fills_unknown": (
            "Runs completed but fill counts are unknown (evidence uncovered)."
        ),
        "heartbeat_orders_unknown": "Runs completed but order evidence is missing (evidence uncovered).",
        "heartbeat_no_run": (
            "Verified: no platform/strategy actually ran today."
        ),
        "heartbeat_no_fill": "Runs completed with verified zero fills today.",
        "footer": "Channel: {sender} (unified bot) · only entries that actually ran",
        "platform_line": "· {platform} / {strategy} · {detail}",
        "block_heartbeat": "💓 [Heartbeat]",
        "block_rebalance": "🔔 [Rebalance]",
        "block_no_order": "⚠️ [No order]",
        "block_noop": "✅ [No action needed]",
        "block_attention": "⚠️ [Needs review]",
        "block_reason_unknown": "Blocked; specific reason unknown",
        "block_pending": "⏳ [Pending]",
        "block_blocked": "⚠️ [Blocked]",
        "strategy_label": "🧭 Strategy",
        "equity_label": "💰 Account equity",
        "holdings_label": "💼 Holdings",
        "holdings_scope_strategy_symbols_only": "strategy symbols only",
        "holdings_scope_stocks_only": "stocks only",
        "signal_prefix": "🎯 Signal",
        "shares_unit": "sh",
        "tip_prefix": "Small-account note",
        "conclusion_no_rebalance": "✅ No rebalance needed",
        "conclusion_fills": "✅ fills {count}",
        "conclusion_no_order_prefix": "No order",
        "platform_tag": "Platform",
        "identity_tag": "Identity",
        "stale_candidates_header": "⚠️ These accounts have missing or stale data today:",
        "no_trades": "No trades",
        "missing_evidence": "Data missing: {code} ({explanation})",
        "EVIDENCE_NOT_FOUND": "No fill or order evidence for this business day",
        "EVIDENCE_UNREADABLE": "Evidence could not be read or has an invalid format",
        "EVIDENCE_STALE_BUSINESS_DAY": "Evidence belongs to a different business day",
        "SOURCE_NOT_CONFIGURED": "No fill or order evidence source is configured",
        "test_label": "[TEST]",
        "guard_recovery": "⚠️ {count} earlier digest attempts were blocked because send history could not be verified; check the workflow receipts.",
        "stale_candidate_line": "· {platform} / {strategy} ({detail})",
        "stale_detail_day": "data business day {day}",
        "stale_detail_undated": "no business day",
        "heartbeat_all_candidates_stale": (
            "All candidate data is stale today; monitoring link health is not confirmed."
        ),
        "v2_title": "📡 {sender} · Daily report {date}",
        "v2_window": "Window {start} → {end} (Asia/Shanghai)",
        "v2_section_attention": "⚠️ Needs attention",
        "v2_stale_header": "These accounts have missing or stale data today:",
        "v2_section_us_daily": "📈 US daily strategies (NY session {day})",
        "v2_section_dca": "💰 DCA",
        "v2_section_crypto": "🪙 Crypto intraday",
        "v2_section_coverage": "🧾 Coverage",
        "v2_us_market_closed": "Market closed",
        "v2_no_evidence": "No run evidence in this window",
        "v2_attention_alert": "· {tag} {strategy}: alert{reason}",
        "v2_attention_status": "· {tag} {strategy}: {detail}",
        "v2_coverage_line": "{runs} runs included; candidates {fresh} usable, {stale} stale omitted",
        "v2_coverage_github_failures": "GitHub evidence read failures: {count}",
        "candidate_source_failures": "⚠️ Candidate source read failures: {count}; window coverage is incomplete.",
        "v2_evidence_unknown": "Run evidence is unknown or a source read failed; link health is not confirmed.",
        "v2_verified_idle": "Verified: no platform/strategy actually ran in this window.",
    },
}

UNKNOWN_ACCOUNT_UID = "unknown"
UNKNOWN_TARGET_ID = "unknown"

# Producer machine tokens (snake_case) → locale UI labels.
# Free-form Chinese/English prose is never rewritten — only exact whole-string tokens.
_SIGNAL_TOKEN_DISPLAY: dict[str, dict[str, str]] = {
    "zh": {
        "no_action": "无需操作",
        "no_signal": "无信号",
        "no_rebalance": "无需调仓",
        "no_submission": "未提交",
        "not_due": "未到执行时点",
        "hold": "持有",
        "order_submitted": "订单已提交",
        "order_acknowledged": "券商已确认",
        "partially_filled": "部分成交",
        "filled": "已成交",
        "previewed": "仅预览",
        "blocked": "已拦截",
        "failed": "失败",
        "unknown": "未知",
        "reconciliation_required": "需对账",
        "risk_blocked": "风控拦截",
    },
    "en": {
        "no_action": "No action",
        "no_signal": "No signal",
        "no_rebalance": "No rebalance",
        "no_submission": "No submission",
        "not_due": "Not due",
        "hold": "Hold",
        "order_submitted": "Order submitted",
        "order_acknowledged": "Broker acknowledged",
        "partially_filled": "Partially filled",
        "filled": "Filled",
        "previewed": "Preview only",
        "blocked": "Blocked",
        "failed": "Failed",
        "unknown": "Unknown",
        "reconciliation_required": "Reconciliation required",
        "risk_blocked": "Risk blocked",
    },
}

# Bare conclusion tokens. Empty string → omit line (block title already covers it).
_CONCLUSION_TOKEN_DISPLAY: dict[str, dict[str, str]] = {
    "zh": {
        "no_order": "",
        "no_rebalance": "✅ 无需调仓",
        "pending": "⏳ 待确认",
        "rebalance": "🔔 调仓",
        "filled": "✅ 已成交",
        "partially_filled": "✅ 部分成交",
        "submitted": "已提交",
        "broker_acknowledged": "券商已确认",
        "previewed": "仅预览",
        "blocked": "已拦截",
        "risk_blocked": "风控拦截",
        "failed": "失败",
        "unknown": "未知",
        "reconciliation_required": "需对账",
        "not_due": "未到执行时点",
        "no_action": "无需操作",
        "no_signal": "无信号",
        "no_submission": "未提交",
    },
    "en": {
        "no_order": "",
        "no_rebalance": "✅ No rebalance needed",
        "pending": "⏳ Pending",
        "rebalance": "🔔 Rebalance",
        "filled": "✅ Filled",
        "partially_filled": "✅ Partially filled",
        "submitted": "Submitted",
        "broker_acknowledged": "Broker acknowledged",
        "previewed": "Preview only",
        "blocked": "Blocked",
        "risk_blocked": "Risk blocked",
        "failed": "Failed",
        "unknown": "Unknown",
        "reconciliation_required": "Reconciliation required",
        "not_due": "Not due",
        "no_action": "No action",
        "no_signal": "No signal",
        "no_submission": "No submission",
    },
}


def _localize_producer_token(
    locale: DigestLocale, raw: str, table: Mapping[str, Mapping[str, str]]
) -> str | None:
    """If ``raw`` is exactly a known machine token, return its locale label.

    Returns ``None`` when ``raw`` is free-form prose (caller keeps original).
    A mapped empty string means \"omit this line\".
    """

    text = str(raw or "").strip()
    if not text:
        return ""
    key = text.lower()
    locale_map = table.get(locale) or table.get("zh") or {}
    if key in locale_map:
        return locale_map[key]
    # Also accept when en table defines the token but zh missed it (defensive).
    if key in (table.get("en") or {}) or key in (table.get("zh") or {}):
        return (table.get(locale) or {}).get(key, text)
    return None


def normalize_locale(raw: str | None) -> DigestLocale:
    value = (raw or "en").strip().lower()
    return "zh" if value.startswith("zh") else "en"


def _t(locale: DigestLocale, key: str) -> str:
    return _TEXTS[locale][key].replace("{sender}", display_name("senders", "quant_sentinel", locale))


def _optional_float(raw: Any) -> float | None:
    if type(raw) is bool:
        return raw  # Preserve invalid source type for the display validator.
    if raw is None or raw == "":
        return None
    try:
        return float(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"expected numeric value, got {raw!r}") from exc


def _optional_nonneg_int(raw: Any) -> int | None:
    """Parse an optional non-negative int; None stays unknown."""

    if raw is None or raw == "" or type(raw) is bool:
        return None
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"expected integer count, got {raw!r}") from exc
    if value < 0:
        raise ValueError("counts must be non-negative")
    return value


def _finite_number(value: object) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def _format_qty(qty: float | None, *, locale: DigestLocale = "zh") -> str | None:
    if qty is None:
        return None
    if not _finite_number(qty):
        return _t(locale, "counts_unknown")
    if float(qty).is_integer():
        return str(int(qty))
    text = f"{qty:.6f}".rstrip("0").rstrip(".")
    return text or "0"


def _format_money(value: float, *, currency: str = "USD", locale: DigestLocale = "zh") -> str:
    code = (currency or "USD").strip().upper() or "USD"
    if not _finite_number(value):
        return f"{code} {_t(locale, 'counts_unknown')}"
    amount = f"{value:,.2f}"
    if code == "USD":
        return f"${amount}"
    return f"{code} {amount}"


def _format_equity(value: float, *, currency: str = "USD", locale: DigestLocale = "zh") -> str:
    code = (currency or "USD").strip().upper() or "USD"
    if not _finite_number(value):
        return f"{code} {_t(locale, 'counts_unknown')}"
    amount = f"{value:,.2f}"
    return f"{code} {amount}"


def _field_status_map(raw: Mapping[str, Any] | None) -> dict[str, str]:
    if not isinstance(raw, Mapping):
        return {}
    out: dict[str, str] = {}
    for key, value in raw.items():
        status = str(value or "").strip().lower()
        if status:
            out[str(key)] = status
    return out


def count_is_unknown(
    raw: Mapping[str, Any],
    field_name: str,
    *,
    parsed: int | None,
) -> bool:
    """True when producer/stub marks the count unknown (not verified zero)."""

    status_map = _field_status_map(
        raw.get("field_status") if isinstance(raw.get("field_status"), Mapping) else None
    )
    status = status_map.get(field_name, "")
    if status in {"unknown", "counts_unknown", "unverified"}:
        return True
    reason = str(raw.get("reason_code") or "").strip().lower()
    if reason in {"counts_unknown", "github_workflow_existence_only"} and field_name in {
        "fill_count",
        "order_count",
    }:
        # Existence-only stubs never assert verified zero fills/orders.
        if field_name not in raw or raw.get(field_name) is None:
            return True
        if status in {"unknown", "counts_unknown", "unverified"}:
            return True
    if field_name not in raw and parsed is None:
        # Absent key with no legacy int → unknown (new producers).
        # Legacy rows that omit the key but lack reason_code are treated as
        # explicit 0 only when filter supplies default via present int.
        return True
    return parsed is None


def resolve_count_field(
    raw: Mapping[str, Any],
    field_name: str,
    *,
    legacy_default_zero: bool = False,
) -> tuple[int | None, CountFieldStatus]:
    """Return (value, status). Legacy int 0 without field_status → known zero."""

    status_map = _field_status_map(
        raw.get("field_status") if isinstance(raw.get("field_status"), Mapping) else None
    )
    status_hint = status_map.get(field_name, "")
    if status_hint in {"unknown", "counts_unknown", "unverified"}:
        return None, "unknown"

    if field_name not in raw:
        reason = str(raw.get("reason_code") or "").strip().lower()
        if reason in {"counts_unknown", "github_workflow_existence_only"}:
            return None, "unknown"
        if legacy_default_zero:
            # Backward compat: old candidates omitting the key meant 0.
            return 0, "known"
        return None, "unknown"

    value = _optional_nonneg_int(raw.get(field_name))
    if value is None:
        return None, "unknown"
    return value, "known"


@dataclass(frozen=True)
class DigestHolding:
    """One holding line when a producer supplies position evidence."""

    symbol: str
    market_value: float | None = None
    quantity: float | None = None
    currency: str = "USD"

    def __post_init__(self) -> None:
        if not str(self.symbol).strip():
            raise ValueError("holding.symbol required")
        if self.market_value is not None and self.market_value < 0:
            raise ValueError("holding.market_value must be non-negative")
        if self.quantity is not None and self.quantity < 0:
            raise ValueError("holding.quantity must be non-negative")


@dataclass(frozen=True)
class DigestRunEntry:
    """One platform/strategy that actually ran in the digest window.

    Optional observation fields are schema-ready for producer evidence.
    Render omits any field that is empty/None — never invents numbers.

    Counts may be None (= unknown). Verified zero is int 0 with known status.
    """

    platform_id: str
    strategy_profile: str
    fill_count: int | None = 0
    order_count: int | None = 0
    cycle_count: int | None = 0
    status: Literal["ok", "alert"] = "ok"
    note: str = ""
    strategy_label: str = ""
    equity: float | None = None
    equity_currency: str = "USD"
    holdings: tuple[DigestHolding, ...] = ()
    # Optional coverage label for holdings (strategy_symbols_only | stocks_only).
    holdings_scope: str = ""
    signal_summary: str = ""
    rebalance_kind: RebalanceKind = ""
    rebalance_conclusion: str = ""
    tips: tuple[str, ...] = ()
    account_hint: str = ""
    opaque_account_uid: str = ""
    target_id: str = ""
    account_scope: str = ""
    execution_mode: str = ""
    fill_count_status: CountFieldStatus = "known"
    order_count_status: CountFieldStatus = "known"
    cycle_count_status: CountFieldStatus = "known"
    reason_code: str = ""
    missing_evidence_reason: str = ""
    evidence_provenance: str = ""
    # B11 optional producer axes (pass-through; central projects when empty).
    execution_status: str = ""
    evidence_persistence_status: str = ""
    evidence_delivery_status: str = ""
    # NOTIFY-04 B1: digest section (us_daily | dca | crypto_intraday); "" = infer.
    section: str = ""
    # One atomic notification observation; never used as count evidence.
    block_reason: Mapping[str, object] | None = None
    source_run_id: str = ""
    approved_gate_reasons: tuple[Mapping[str, object], ...] = ()
    account_alias: str = ""
    account_label: str = ""
    # Display-only plan observation; never approves a risk gate or supplies counts.
    routine_decision: Mapping[str, object] | None = None
    routine_decisions: tuple[Mapping[str, object], ...] = ()
    # Per-run routine signal observations; never order, fill or run counters.
    routine_observation_counts: Mapping[str, int | None] | None = None
    presentation_attention: InitVar[bool] = False

    def __post_init__(self, presentation_attention: bool = False) -> None:
        # Rendering-only state must not enter asdict/receipt or routing facts.
        object.__setattr__(self, "_presentation_attention", presentation_attention)
        if not str(self.platform_id).strip():
            raise ValueError("platform_id required")
        if not str(self.strategy_profile).strip():
            raise ValueError("strategy_profile required")
        for name, value in (
            ("fill_count", self.fill_count),
            ("order_count", self.order_count),
            ("cycle_count", self.cycle_count),
        ):
            if value is not None and value < 0:
                raise ValueError(f"{name} must be non-negative")
        if self.equity is not None and self.equity < 0:
            raise ValueError("equity must be non-negative")
        kind = str(self.rebalance_kind or "")
        allowed = {"", "no_rebalance", "rebalance", "no_order", "pending"}
        if kind not in allowed:
            raise ValueError(f"rebalance_kind must be one of {sorted(allowed)}")


@dataclass(frozen=True)
class EvidenceCoverage:
    """Source coverage for distinguishing verified idle vs read failure."""

    candidates_configured: bool = False
    candidates_loaded: bool = False
    candidates_count: int = 0
    github_enabled: bool = False
    github_sources_queried: int = 0
    github_sources_matched: int = 0
    github_failures: tuple[dict[str, Any], ...] = ()
    candidate_failures: tuple[dict[str, Any], ...] = ()
    # NOTIFY-04: candidate rows dropped because their business day did not match
    # the digest business day (or was missing). Each item is a redacted mapping
    # with platform/strategy/day/reason and optional account display hint.
    # Full details remain private; the public projection exports counts only.
    stale_candidates: tuple[dict[str, Any], ...] = ()
    missing_targets: tuple[dict[str, Any], ...] = ()
    suppressed_candidates_count: int = 0
    legacy_candidates_only: bool = False

    @property
    def stale_candidates_count(self) -> int:
        return len(self.stale_candidates)

    @property
    def has_source_failures(self) -> bool:
        return bool(self.github_failures or self.candidate_failures)

    @property
    def is_complete_for_verified_idle(self) -> bool:
        """True only when configured sources were consulted without failure."""

        if self.has_source_failures:
            return False
        # Stale producer data means the producer did not refresh: we cannot
        # claim a verified idle day.
        if self.stale_candidates or self.missing_targets or self.legacy_candidates_only:
            return False
        if self.github_enabled and self.github_sources_queried <= 0:
            return False
        if self.candidates_loaded or (
            self.github_enabled and self.github_sources_queried > 0
        ):
            return True
        return False

    def to_dict(self) -> dict[str, Any]:
        return {
            "candidates_configured": self.candidates_configured,
            "candidates_loaded": self.candidates_loaded,
            "candidates_count": self.candidates_count,
            "github_enabled": self.github_enabled,
            "github_sources_queried": self.github_sources_queried,
            "github_sources_matched": self.github_sources_matched,
            "github_failures": list(self.github_failures),
            "candidate_failures": list(self.candidate_failures),
            "has_source_failures": self.has_source_failures,
            "is_complete_for_verified_idle": self.is_complete_for_verified_idle,
            "stale_candidates_count": self.stale_candidates_count,
            "stale_candidates": [dict(item) for item in self.stale_candidates],
            "missing_targets_count": len(self.missing_targets),
            "suppressed_candidates_count": self.suppressed_candidates_count,
        }


@dataclass(frozen=True)
class DailyDigestInput:
    business_day: str
    window_label: str = ""
    locale: DigestLocale | str = "zh"
    runs: Sequence[DigestRunEntry] = field(default_factory=tuple)
    evidence_coverage: EvidenceCoverage | None = None
    evidence_status: EvidenceStatus | str = ""
    # NOTIFY-04 B1: opt-in layout + Shanghai cut-off window (start/end local
    # "YYYY-MM-DD HH:MM" strings, see daily_digest_aggregator.digest_window_for).
    layout: DigestLayout | str = "v1"
    window: Mapping[str, Any] | None = None
    notification_summary: Mapping[str, Any] | None = None


def normalize_layout(raw: str | None) -> DigestLayout:
    value = str(raw or "").strip().lower()
    return "sections_v2" if value in {"sections_v2", "v2", "sections"} else "v1"

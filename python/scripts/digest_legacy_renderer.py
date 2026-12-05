"""Legacy v1 / sections_v2 renderers, imported lazily by ``daily_digest_notify``."""

from __future__ import annotations

from typing import Any, Sequence


def _digest_module(digest_mod: Any):
    if digest_mod is not None:
        return digest_mod
    import daily_digest_notify
    return daily_digest_notify


def render_daily_digest(payload: Any, *, max_units: int = 3900, digest_mod: Any = None) -> str:
    """Render one Telegram message body (never includes tokens or chat ids).

    Omits schedule window and channel footer lines (product preference).
    Multiple observation blocks are separated by a blank line.
    """

    digest = _digest_module(digest_mod)
    if digest.normalize_layout(str(payload.layout)) == "sections_v2":
        return digest.render_daily_digest_sections(payload, max_units=max_units)
    locale = digest.normalize_locale(str(payload.locale))
    runs = tuple(payload.runs)
    lines: list[str] = []
    rich = any(digest.has_observation(entry) for entry in runs)
    evidence_status = digest.resolve_evidence_status(payload)
    known_fills = digest.global_total_fills(payload)
    coverage = payload.evidence_coverage
    candidate_failure_line = (
        digest._t(locale, "candidate_source_failures").format(count=len(coverage.candidate_failures))
        if coverage is not None and coverage.candidate_failures else ""
    )

    if not runs:
        lines.append(digest._t(locale, "daily_digest_heartbeat_title"))
        lines.append(f"{digest._t(locale, 'date_label')}: {payload.business_day}")
        stale_lines = digest._render_stale_candidates(payload.evidence_coverage, locale)
        if evidence_status == "verified_idle":
            lines.append(digest._t(locale, "heartbeat_no_run_verified"))
        elif stale_lines:
            lines.append(digest._t(locale, "heartbeat_all_candidates_stale"))
        else:
            lines.append(digest._t(locale, "heartbeat_evidence_unknown"))
        if evidence_status != "verified_idle" and not stale_lines:
            lines.append(digest.missing_evidence_text(locale, digest._source_missing_reason(coverage)))
        if stale_lines:
            lines.append("")
            lines.extend(stale_lines)
        if candidate_failure_line:
            lines.append(candidate_failure_line)
        return "\n".join(lines)

    # Prefer 收盘日报 when any run has known fills > 0, even if other runs'
    # fill counts are unknown (mixed multi-platform digest).
    if digest.has_known_positive_fills(runs) or (known_fills is not None and known_fills > 0):
        lines.append(digest._t(locale, "daily_digest_title"))
    else:
        lines.append(digest._t(locale, "daily_digest_heartbeat_title"))
    lines.append(f"{digest._t(locale, 'date_label')}: {payload.business_day}")
    counts_missing = any(entry.order_count_status == "unknown" or entry.order_count is None for entry in runs)
    notice = digest._counts_notice(payload, locale)
    if notice:
        lines.append(notice)
    if not rich:
        if known_fills is None or counts_missing:
            lines.append(digest._t(locale, "ran_section"))
        elif known_fills == 0:
            lines.append(digest._t(locale, "heartbeat_no_fill_verified"))
            lines.append(digest._t(locale, "ran_section"))
        else:
            lines.append(digest._t(locale, "ran_section"))

    from unified_daily_digest import _run_display_labels
    for index, (entry, context) in enumerate(zip(runs, _run_display_labels(runs, locale))):
        block = digest._render_run_line(entry, locale, context=context)
        # Separate multi-platform / multi-run blocks for readability.
        # Observation blocks always get a blank line; thin list rows stay compact.
        if index > 0 and (
            digest.has_observation(entry)
            or digest.has_observation(runs[index - 1])
            or rich
        ):
            lines.append("")
        lines.extend(block)
    stale_lines = digest._render_stale_candidates(payload.evidence_coverage, locale)
    if stale_lines:
        lines.append("")
        lines.extend(stale_lines)
    if candidate_failure_line:
        lines.append("")
        lines.append(candidate_failure_line)
    return digest._append_routine_observations("\n".join(lines), runs, locale, max_units=max_units)


def _entry_section(entry: Any, digest: Any) -> str:
    return entry.section if entry.section in digest.DIGEST_SECTIONS else "us_daily"


def _render_section_runs(entries: Sequence[Any], locale: Any, digest: Any) -> list[str]:
    from unified_daily_digest import _run_display_labels
    lines: list[str] = []
    for index, (entry, context) in enumerate(zip(entries, _run_display_labels(entries, locale))):
        if index > 0:
            lines.append("")
        lines.extend(digest._render_run_line(entry, locale, context=context))
    return lines


def _is_weekend(day: str) -> bool:
    from datetime import date as _date

    try:
        return _date.fromisoformat(day).weekday() >= 5
    except ValueError:
        return False


def render_daily_digest_sections(payload: Any, *, max_units: int = 3900, digest_mod: Any = None) -> str:
    """NOTIFY-04 B1 layout: one report, four sections, Shanghai cut-off window.

    Sections: ⚠️ attention → 📈 US daily → 💰 DCA → 🪙 crypto intraday → 🧾
    coverage. Empty DCA / crypto sections are omitted (they only appear on days
    they ran); the US section says market-closed on NY weekends and "no run
    evidence" otherwise. Numbers only come from evidence (same rules as v1).
    """

    digest = _digest_module(digest_mod)
    locale = digest.normalize_locale(str(payload.locale))
    runs = tuple(payload.runs)
    window = dict(payload.window or {})
    coverage = payload.evidence_coverage
    evidence_status = digest.resolve_evidence_status(payload)
    report_date = str(window.get("report_date") or payload.business_day)
    lines = [digest._t(locale, "v2_title").format(date=report_date)]
    if window.get("start_local") and window.get("end_local"):
        lines.append(
            digest._t(locale, "v2_window").format(
                start=window["start_local"], end=window["end_local"]
            )
        )

    if runs:
        notice = digest._counts_notice(payload, locale)
        if notice:
            lines.append(notice)

    attention: list[str] = []
    if coverage is not None and coverage.candidate_failures:
        attention.append(digest._t(locale, "candidate_source_failures").format(count=len(coverage.candidate_failures)))
    for entry in runs:
        if entry.status == "alert":
            if digest.is_blocked(entry) or digest.counts_not_connected(entry):
                detail = digest._default_conclusion(entry, locale) if digest.is_blocked(entry) else ""
                from notification_mode import consolidation_enabled
                reason = digest.block_reason_text(entry, locale if consolidation_enabled() else None)
                if reason:
                    detail = f"{detail} · {reason}" if detail else reason
                if digest.counts_not_connected(entry):
                    detail = " · ".join(filter(None, (detail, digest._trade_counts(entry, locale))))
                attention.append(digest._t(locale, "v2_attention_status").format(
                    tag=digest.account_block_tag(entry), strategy=digest._display_strategy(entry, locale),
                    detail=detail,
                ))
                continue
            reason = f"（{entry.reason_code}）" if locale == "zh" and entry.reason_code else (
                f" ({entry.reason_code})" if entry.reason_code else ""
            )
            attention.append(
                digest._t(locale, "v2_attention_alert").format(
                    tag=digest.account_block_tag(entry),
                    strategy=digest._display_strategy(entry, locale),
                    reason=reason,
                )
            )
    stale_lines = digest._render_stale_candidates(coverage, locale)
    if not runs and evidence_status != "verified_idle":
        attention.append(
            digest._t(locale, "heartbeat_all_candidates_stale")
            if stale_lines
            else digest._t(locale, "v2_evidence_unknown")
        )
        if not stale_lines:
            attention.append(digest.missing_evidence_text(locale, digest._source_missing_reason(coverage)))
    if stale_lines:
        attention.append(digest._t(locale, "v2_stale_header"))
        attention.extend(stale_lines[1:])
    if attention:
        lines.append("")
        lines.append(digest._t(locale, "v2_section_attention"))
        lines.extend(attention)

    grouped: dict[str, list[Any]] = {key: [] for key in digest.DIGEST_SECTIONS}
    for entry in runs:
        grouped[_entry_section(entry, digest)].append(entry)

    lines.append("")
    lines.append(digest._t(locale, "v2_section_us_daily").format(day=payload.business_day))
    if grouped["us_daily"]:
        lines.extend(_render_section_runs(grouped["us_daily"], locale, digest))
    elif _is_weekend(payload.business_day):
        lines.append(digest._t(locale, "v2_us_market_closed"))
    elif evidence_status == "verified_idle":
        lines.append(digest._t(locale, "v2_verified_idle"))
    else:
        lines.append(digest._t(locale, "v2_no_evidence"))

    for key, title_key in (("dca", "v2_section_dca"), ("crypto_intraday", "v2_section_crypto")):
        if grouped[key]:
            lines.append("")
            lines.append(digest._t(locale, title_key))
            lines.extend(_render_section_runs(grouped[key], locale, digest))

    lines.append("")
    lines.append(digest._t(locale, "v2_section_coverage"))
    lines.append(
        digest._t(locale, "v2_coverage_line").format(
            runs=len(runs),
            fresh=coverage.candidates_count if coverage is not None else 0,
            stale=coverage.stale_candidates_count if coverage is not None else 0,
        )
    )
    if coverage is not None and coverage.github_failures:
        lines.append(
            digest._t(locale, "v2_coverage_github_failures").format(
                count=len(coverage.github_failures)
            )
        )
    if coverage is not None and coverage.candidate_failures:
        lines.append(digest._t(locale, "candidate_source_failures").format(count=len(coverage.candidate_failures)))
    return digest._append_routine_observations("\n".join(lines), runs, locale, max_units=max_units)



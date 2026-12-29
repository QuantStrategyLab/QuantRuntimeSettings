"""Daily report scope shared by the account and portfolio templates."""
from __future__ import annotations

import json
import os
import tempfile
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path

import daily_digest_aggregator as aggregator
import notification_candidate_adapter as adapter
from account_daily_digest import (
    _portfolio_attention_items, _portfolio_risk_line, render_account_daily, render_portfolio_daily,
)
from account_daily_facts import collect_account_facts
from dormant import dormant_lines, is_dormant, is_paper_binding, target_groups
from portfolio_digest_text import NOTHING_TO_DO, account_layout, account_lines, fit_report, portfolio_headlines
from unified_daily_digest import _units


@dataclass(frozen=True)
class _SettledCashObservation:
    account_uid: str
    amount: str
    statement_date: str


_SNAPSHOT_FAIL_EXECUTION_STATUSES = frozenset({
    'alert', 'error', 'failed', 'failure', 'execution_unknown', 'blocked',
})
_SNAPSHOT_FAIL_REASON_CODES = frozenset({
    'snapshot_read_failed',
    'candidate_read_failed',
    'snapshot_invalid',
    'snapshot_unavailable',
    'execution_evidence_missing_or_attention',
    'inner_execution_conflict',
    'notification_incident_observed',
})


def _candidate_row_snapshot_ok(item):
    if not isinstance(item, dict):
        return False
    status = item.get('status')
    if status is not None and str(status).strip().lower() != 'ok':
        return False
    exec_status = str(item.get('execution_status') or '').strip().lower()
    if exec_status in _SNAPSHOT_FAIL_EXECUTION_STATUSES:
        return False
    reason = str(item.get('reason_code') or '').strip().lower()
    if reason in _SNAPSHOT_FAIL_REASON_CODES:
        return False
    return True


def _snapshot_evidence_present(binding, fresh, day):
    """True only when a successful candidate row carries verifiable snapshot facts."""
    eligible = [item for item in fresh if _candidate_row_snapshot_ok(item)]
    if not eligible:
        return False
    facts = collect_account_facts(eligible, [binding], day)
    account = facts.get((binding['platform_id'], binding['opaque_account_uid']))
    return bool(account and account.get('snapshots'))


def _digest_eligible_platforms(config, expected):
    """Filter control-plane platforms eligible for digest display from config metadata."""
    configured = config.get('platforms', {}) if isinstance(config, dict) else {}
    bound = {row.get('platform_id') for row in expected}
    eligible = {}
    for pid in dict.fromkeys((*adapter.PLATFORMS, *configured)):
        if pid == 'qrs':
            continue
        meta = configured.get(pid) if isinstance(configured, dict) else None
        deployment = meta.get('deployment', {}) if isinstance(meta, dict) else {}
        if pid not in bound and isinstance(deployment, dict):
            if deployment.get('runtime_model') == 'not_configured' or deployment.get('live_configured') is False:
                continue
        eligible[pid] = meta if isinstance(meta, dict) else {}
    return eligible


def _identity(row):
    return tuple(row.get(key) for key in adapter.IDENTITY[:4])


def _payload(config, expected, rows, outcomes, day, locale):
    aggregator_config = config['notifications']['quant_sentinel']['daily_digest'].setdefault('aggregator', {})
    aggregator_config['expected_targets'] = expected
    failure_reasons = {'read_failed': 'candidate_store_read_failed',
                       'invalid': 'candidate_input_unavailable_or_invalid'}
    failures = [{'source_kind': 'candidate_store', 'reason_code': failure_reasons[outcome]}
                for outcome in outcomes if outcome in failure_reasons]
    with tempfile.TemporaryDirectory(prefix='qsl-digest-') as directory:
        path = Path(directory) / 'candidates.json'
        path.write_text(json.dumps({'runs': rows}), encoding='utf-8')
        payload, _, _ = aggregator.build_digest_payload(
            business_day=day, locale=locale, candidates_path=path,
            include_github=False, config=config, candidate_failures=failures, render_text=False,
        )
    return payload


def _coverage(expected, outcomes, rows, payload, filtered):
    covered = sum(value in {'present', 'not_run', 'scheduled_idle', 'market_closed', 'snapshot_only', 'paused'}
                  for value in outcomes)
    if covered != len(expected):
        return 'partial' if covered else 'unavailable'
    summary = payload.notification_summary
    # The legacy aggregator may read the full private roster from the environment.
    # Check count completeness against the displayed cohort without mutating process state.
    if filtered and summary and os.environ.get('DIGEST_EXPECTED_TARGETS_JSON'):
        _, summary = adapter.aggregate(rows, expected)
    if (summary or {}).get('counts_unknown') or any(row.get('receipt_candidate') for row in expected):
        return 'partial'
    return 'complete'


def _facts(expected, rows, stale, day):
    snapshot_only = {(row['platform_id'], row['opaque_account_uid']) for row in expected if row.get('snapshot_only')}
    candidates = [row for row in (*rows, *stale) if isinstance(row, dict)
                  and ((row.get('platform_id'), row.get('opaque_account_uid')) not in snapshot_only
                       or _candidate_row_snapshot_ok(row))]
    facts = collect_account_facts(candidates, expected, day)
    for observation in stale:
        if isinstance(observation, _SettledCashObservation) and ('ibkr', observation.account_uid) in facts:
            facts['ibkr', observation.account_uid]['settled_cash'] = {
                'amount': observation.amount, 'statement_date': observation.statement_date,
            }
    return facts


def _render(configuration, payload, expected, outcomes, facts, context, platforms, lines, show_ids):
    portfolio = configuration.template_version == 'portfolio'
    reserved = _units('\n'.join(['', *lines]))
    if portfolio:
        text = render_portfolio_daily(payload, expected, outcomes, facts=facts, portfolio_context=context,
                                      max_units=4096 - reserved)
    else:
        text = render_account_daily(payload, expected, outcomes, facts=facts, known_platforms=platforms,
                                    max_units=3850 - reserved,
                                    telegram_ibkr_accounts=configuration.telegram_ibkr_accounts if show_ids else None)
    if not lines:
        idle = portfolio and account_lines(context, payload.business_day) and '⚠️ Attention' not in text
        return f'{text}\n\n{NOTHING_TO_DO}' if idle and _units(text) < 4000 - reserved else text
    body, separator, attention = text.partition('\n\n⚠️ Attention')
    return '\n'.join([body, *lines]) + separator + attention


def _scoped_context(context, dormant):
    # An older worker can include dormant balances and stale counts in its aggregate.
    # Use bound candidates when the worker cannot attest the new scope.
    if not dormant or not context or isinstance(context.get('dormant'), list):
        return context
    if 'total_accounts' not in context:
        return context
    return {key: context[key] for key in ('fx_to_base', 'base_currency', 'risk_tier', 'risk_state', 'attention_items', 'accounts')
            if key in context}


def _idle_report(context, day, notices):
    """Every old strategy is parked: the balances, the LIVE book if there is one, and warnings."""
    trading = 'See the LIVE lines above' if portfolio_headlines(context, day) else 'No strategy trades real money yet'
    lines = account_layout(context, day, _portfolio_risk_line(context), trading)
    attention = [*(line.removeprefix('⚠️ ') for line in notices), *_portfolio_attention_items(0, 0, 0, context, day)]
    return fit_report(lines if attention else [*lines, '', NOTHING_TO_DO], attention, 4000)


def _report(configuration, rows, outcomes, day, platform_config, *, stale_observations=(),
            include_telegram_account_ids=False, portfolio_context=None):
    if portfolio_context is None and not configuration.portfolio_context_endpoint:
        portfolio_context = configuration.portfolio_context
    config = deepcopy(platform_config or aggregator.load_platform_config())
    groups = target_groups(config, portfolio_context)
    active, statuses, dormant = [], [], []
    for binding, outcome in zip(configuration.expected, outcomes, strict=True):
        if is_dormant(binding, groups):
            dormant.append(binding)
        else:
            active.append(binding)
            statuses.append(outcome)
    dormant_ids = {_identity(item) for item in dormant}
    active_rows = [row for row in rows if _identity(row) not in dormant_ids]
    portfolio_context = _scoped_context(portfolio_context, dormant)
    live_dormant = [item for item in dormant if not is_paper_binding(item)]
    accounts = account_lines(portfolio_context, day) if configuration.template_version == 'portfolio' else []
    lines = dormant_lines(groups, portfolio_context, _facts(live_dormant, rows, stale_observations, day), listed=bool(accounts))
    if not active and accounts:
        return _idle_report(portfolio_context, day, lines), 'unavailable'
    if not active:
        title = 'Daily Report' if configuration.template_version == 'portfolio' else 'Daily account report'
        return '\n'.join([f'📊 {title} · {day} (UTC+8)', 'All expected targets are dormant', *lines]), 'unavailable'
    payload = _payload(config, active, active_rows, statuses, day, configuration.locale)
    coverage = _coverage(active, statuses, active_rows, payload, bool(dormant))
    facts = _facts(active, active_rows, stale_observations, day)
    platforms = {pid: meta for pid, meta in _digest_eligible_platforms(config, active).items()
                 if not is_dormant({'platform_id': pid}, groups)}
    text = _render(configuration, payload, active, statuses, facts, portfolio_context, platforms, lines,
                   include_telegram_account_ids)
    return text, coverage

"""Render a single, account-oriented daily digest from supplied observations."""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from types import SimpleNamespace
from typing import NamedTuple

from account_daily_facts import SIMULATION_MODES
from account_digest_assets import _account_assets, _format_money_amount, _money, _number, _quantity, _symbol, _value
from daily_digest_notify import block_reason_text
from display_names import broker_account_identity, display_name, safe_display_text
from notification_approved_gates import render_reasons
from portfolio_digest_text import (
    account_layout,
    fit_report,
    coverage_suffix as _coverage_suffix,
    delayed_data_text as _delayed_data_text,
    fx_missing_count as _fx_missing_count,
    fx_missing_text as _fx_missing_text,
    portfolio_balance_lines as _portfolio_balance_lines,
    portfolio_headlines,
    portfolio_return_line as _portfolio_return_line,
)
from notification_snapshot.unified_contract import SGT, sgt_business_window
from unified_daily_digest import (
    _account_identity_label,
    _evidence_attention_text,
    _execution_blocked,
    _execution_unconfirmed,
    _has_activity,
    _known_count,
    _run_display_contexts,
    _units,
    _verified_no_trade,
    _window_text,
)


# Display order is independent of the storage roster and its read outcomes.
_PLATFORM_DISPLAY_ORDER = ('ibkr', 'firstrade', 'schwab', 'binance', 'longbridge')

_CAPABILITY_PLATFORMS = {
    'hide_broker_account_identity': ('binance', 'longbridge'),
    'replace_platform_named_label': ('binance',),
    'supports_wallet_valuation': ('binance',),
    'supports_settled_cash': ('ibkr',),
    'supports_no_stocks_flag': ('ibkr',),
    'supports_telegram_account_id': ('ibkr',),
    'normalize_stock_option_symbol': ('longbridge',),
    'snapshot_standby_when_not_run': ('longbridge',),
}


def _platform_meta(platform, known_platforms):
    meta = known_platforms.get(platform) if isinstance(known_platforms, Mapping) else None
    return meta if isinstance(meta, Mapping) else {}


def _platform_capabilities(platform, known_platforms=None):
    caps = {key: platform in platforms for key, platforms in _CAPABILITY_PLATFORMS.items()}
    meta = _platform_meta(platform, known_platforms)
    overrides = meta.get('digest_capabilities') or meta.get('capabilities')
    if isinstance(overrides, Mapping):
        for key in caps:
            if isinstance(overrides.get(key), bool):
                caps[key] = overrides[key]
    return caps


def _platform_hidden_unbound(meta):
    deployment = meta.get('deployment') if isinstance(meta, Mapping) else None
    return isinstance(deployment, Mapping) and (
        deployment.get('runtime_model') == 'not_configured' or deployment.get('live_configured') is False
    )


def _platform_display_rank(platform, known_platforms=None):
    rank = _platform_meta(platform, known_platforms).get('display_rank')
    if type(rank) is int:
        return rank
    if platform in _PLATFORM_DISPLAY_ORDER:
        return _PLATFORM_DISPLAY_ORDER.index(platform)
    return len(_PLATFORM_DISPLAY_ORDER)


def _account_label(row, bindings, locale, caps=None):
    caps = caps or _platform_capabilities(row.platform_id)
    private_keys = {row.opaque_account_uid, *(binding.get('target_id') for binding, _ in bindings),
                    *(binding.get('account_hint') for binding, _ in bindings)}
    for binding, _ in bindings:
        label = binding.get('account_label')
        if (isinstance(label, str) and len(label) <= 70 and label.isprintable()
                and safe_display_text(label) and label.strip() not in private_keys):
            return label
    account = _account_identity_label(row, locale)
    if account in private_keys:
        return ''
    if broker_account_identity(row.platform_id, account):
        return '' if caps.get('hide_broker_account_identity') else '***' + account[-2:]
    return account


def _order_status(order):
    return str(order.get('status') or '').strip().lower()


def _count_value(count, observed):
    if count is not None:
        return str(count)
    if observed:
        return f'{observed} observed, total unknown'
    return 'unknown'


_PLAN_STATUS_TEXT = {'stopped': 'stopped', 'enabled': 'enabled'}


_SUMMARY_LABELS = {
    'traded': 'traded', 'pending': 'pending', 'quiet': 'no trades',
    'standby': 'standing by', 'snapshot': 'snapshot only', 'unconfirmed': 'unconfirmed',
}
_OUTCOME_TEXT = {
    'missing': 'Report missing (cause unknown)', 'stale': 'Report stale',
    'not_run': 'Not run', 'paused': 'Paused; not running',
    'scheduled_idle': 'Not scheduled today; standing by', 'market_closed': 'Market closed; standing by',
    'read_failed': 'Report read failed', 'invalid': 'Report invalid',
}
_CLOSED_ORDERS = {'cancelled', 'canceled', 'rejected', 'expired'}
_STANDBY = {'scheduled_idle', 'market_closed', 'not_run', 'snapshot_only', 'paused'}


def _matches_binding(row, binding):
    return row.target_id == binding.get('target_id') and row.strategy_profile == binding.get('strategy_profile')


def _account_groups(payload, expected, outcomes, known_platforms):
    groups = {}
    indexed = sorted(enumerate(expected), key=lambda item: _platform_display_rank(item[1].get('platform_id'), known_platforms))
    for i, binding in indexed:
        key = (binding.get('platform_id', ''), binding.get('opaque_account_uid', ''))
        group = groups.setdefault(key, {'bindings': [], 'rows': []})
        group['bindings'].append((binding, outcomes[i] if i < len(outcomes) else 'missing'))
    for row in payload.runs:
        key = (row.platform_id, row.opaque_account_uid)
        if key in groups and any(_matches_binding(row, b) for b, _ in groups[key]['bindings']):
            groups[key]['rows'].append(row)
    return groups


def _account_contexts(groups, known_platforms):
    representatives, labels, capabilities = [], [], []
    for (platform, uid), group in groups.items():
        if group['rows']:
            row = group['rows'][0]
        else:
            binding = group['bindings'][0][0]
            fields = ('target_id', 'strategy_profile', 'account_label', 'account_alias',
                      'account_hint', 'account_scope', 'execution_mode')
            row = SimpleNamespace(platform_id=platform, opaque_account_uid=uid,
                                  **{key: binding.get(key, '') for key in fields})
        caps = _platform_capabilities(platform, known_platforms)
        label = _account_label(row, group['bindings'], 'en', caps)
        if caps.get('replace_platform_named_label') and label.casefold() == platform.casefold():
            label = 'Account'
        representatives.append(row)
        labels.append(label)
        capabilities.append(caps)
    contexts = _run_display_contexts(representatives, 'en', account_labels=labels)
    return zip(groups.items(), contexts, capabilities, strict=True)


def _strategy_details(bindings):
    strategies, details = [], []
    fallback = 'Unnamed strategy'
    for binding, outcome in bindings:
        profile = binding.get('strategy_profile', '')
        name = safe_display_text(display_name('strategies', profile, 'en', fallback=fallback)) or fallback
        status = _PLAN_STATUS_TEXT.get(binding.get('plan_status'))
        label = f'{name} ({status})' if status else name
        if label not in strategies:
            strategies.append(label)
        if outcome in {'present', 'snapshot_only'} or (len(bindings) == 1 and outcome in _STANDBY):
            continue
        details.append(f"{name}: {_OUTCOME_TEXT.get(outcome, 'Status unknown')}")
    return ' / '.join(strategies), details


def _verified_activity(rows, bindings, account_fact, receipt_candidates, unreliable):
    # Every binding must have a matching run, not merely an outcome marker.
    all_present = all(outcome == 'present' for _, outcome in bindings)
    bound = all(any(_matches_binding(row, b) for row in rows) for b, _ in bindings)
    verified = not receipt_candidates and all_present and bound and bool(rows)
    idle = (verified and not unreliable and not account_fact.get('additional_fills')
            and all(_verified_no_trade(row) for row in rows))
    return verified, idle


def _record_count(name, records, account_fact, row, idle, unreliable):
    if account_fact.get(name + 's_complete') is True:
        return len(records)
    if idle and not records:
        return 0
    if row is None or not _known_count(row, name):
        return None
    count = getattr(row, name + '_count')
    if count < len(records):
        return None
    if name == 'fill' and (unreliable or account_fact.get('additional_fills') is True):
        return None
    return count


def _account_counts(rows, bindings, account_fact, receipt_candidates, unreliable):
    verified, idle = _verified_activity(rows, bindings, account_fact, receipt_candidates, unreliable)
    single_run = rows[0] if verified and len(rows) == 1 else None
    counts = {}
    count_lines = []
    for name, label in (('order', 'Orders submitted'), ('fill', 'Fill reports')):
        records = account_fact.get(name + 's') or []
        count = _record_count(name, records, account_fact, single_run, idle, unreliable)
        counts[name] = count
        observed = len(records)
        if count is None and not (name == 'fill' and unreliable):
            # Counts from different runs may cover the same broker records.
            observed = max([observed, *(getattr(row, name + '_count') for row in rows if _known_count(row, name))])
        count_lines.append(f'{label}: {_count_value(count, observed)}')
    return counts, count_lines, idle


def _blocked_runs(rows, details):
    blocked = [row for row in rows if _execution_blocked(row)]
    for row in blocked:
        reason = (render_reasons(row.approved_gate_reasons, 'en') if row.approved_gate_reasons
                  else block_reason_text(row, 'en'))
        reason = reason or 'Execution blocked'
        if reason not in details:
            details.append(reason)
    return blocked


def _execution_warnings(rows, simulated):
    order_states = {'order_submitted', 'submitted', 'broker_acknowledged', 'partially_filled'}
    unconfirmed_runs = unconfirmed_orders = False
    for row in rows:
        if not _execution_unconfirmed(row):
            continue
        if row.execution_status.strip().lower() in order_states or (_known_count(row, 'order') and row.order_count > 0):
            unconfirmed_orders = True
        else:
            unconfirmed_runs = True
    warnings = {}
    if unconfirmed_runs:
        warnings['runs'] = 'Some strategy runs remain unconfirmed'
    if unconfirmed_orders:
        warnings['orders'] = 'Some final order statuses are unconfirmed'
    if simulated:
        warnings['simulation'] = 'Simulated runs excluded'
    return warnings


class _ExecutionSummary(NamedTuple):
    blocked: bool
    clean: bool
    warnings: dict[str, str]


def _execution_details(rows, simulated, details):
    blocked = _blocked_runs(rows, details)
    execution_issue = any(row.status == 'alert' and row not in blocked and not row.approved_gate_reasons
                          and not _execution_unconfirmed(row) for row in rows)
    if execution_issue:
        details.append('Execution issue')
    warnings = _execution_warnings(rows, simulated)
    details.extend(dict.fromkeys(
        _evidence_attention_text(row, 'en') for row in rows
        if row.evidence_persistence_status == 'persistence_failed' or row.evidence_delivery_status == 'delivery_failed'
    ))
    clean = not (blocked or execution_issue or warnings)
    return _ExecutionSummary(bool(blocked), clean, warnings)


def _trade_details(account_fact):
    unknown = 'unknown'
    statuses = {
        'open': 'open', 'cancelled': 'cancelled', 'canceled': 'cancelled', 'rejected': 'rejected',
        'expired': 'expired', 'filled': 'filled', 'partially_filled': 'partially filled',
        'pending': 'pending', 'submitted': 'submitted',
    }

    def trade(record):
        side = str(record.get('side') or '').lower()
        if side not in {'buy', 'sell'}:
            side = unknown
        quantity = _quantity(record.get('quantity'), record.get('asset_type'), unknown)
        return f"{side} {_symbol(record.get('symbol'), unknown)} {quantity}"

    def strategy_for(record):
        value = record.get('strategy')
        fallback = 'strategy unknown'
        return safe_display_text(display_name('strategies', value, 'en', fallback=fallback)) if value else fallback

    for order in account_fact.get('orders') or []:
        if not isinstance(order, dict):
            continue
        status = statuses.get(_order_status(order), unknown)
        line = f"Order: {trade(order)} · {status}"
        for field, label in (('filled_quantity', 'filled to date'),
                             ('remaining_quantity', 'remaining')):
            if field in order:
                line += f" · {label} {_quantity(order[field], order.get('asset_type'), unknown)}"
        if order.get('price') is not None:
            line += f" · {_money(order['price'], order.get('currency'), unknown)}"
        if order.get('average_fill_price') is not None:
            price = _money(order['average_fill_price'], order.get('currency'), unknown)
            if price == unknown:
                price = _value(order['average_fill_price'], unknown) + ' (currency unknown)'
            line += ' · average fill price ' + price
        yield line + ' · ' + strategy_for(order)
    for fill in account_fact.get('fills') or []:
        if isinstance(fill, dict):
            price = _money(fill.get('price'), fill.get('currency'), unknown)
            yield f"{trade(fill)} @ {price} · {strategy_for(fill)}"


class _TradeSummary(NamedTuple):
    orders: list
    fills: list
    counts: dict[str, int | None]
    count_lines: list[str]
    idle: bool
    full_scope: bool
    unreliable: bool


def _filled_orders(fills, fills_complete, fill_count):
    ids = {fill['order_id'] for fill in fills if fill.get('order_id')}
    count = None
    if fill_count == 0:
        count = 0
    elif fills_complete and all(fill.get('order_id') for fill in fills):
        count = len(ids)
    return count, _count_value(count, len(ids))


def _missing_trade_details(counts, orders, fills, unknown_window, mixed_window, details):
    for name, records in (('order', orders), ('fill', fills)):
        if counts[name] is not None and counts[name] > len(records):
            details.append(f'Some {name} details are unavailable')
    if unknown_window:
        details.append('Settlement confirms fills; reporting window unverified')
    if mixed_window:
        details.append('Order fills span reporting windows; only fills in this window are listed')


def _trade_summary(rows, bindings, account_fact, receipt_candidates, details):
    unknown_window = account_fact.get('fills_window_unknown') is True
    mixed_window = account_fact.get('fills_window_mixed') is True
    unreliable = unknown_window or mixed_window
    counts, lines, idle = _account_counts(rows, bindings, account_fact, receipt_candidates, unreliable)
    orders, fills = account_fact.get('orders') or [], account_fact.get('fills') or []
    counts['filled_orders'], value = _filled_orders(fills, account_fact.get('fills_complete') is True, counts['fill'])
    lines.append('Orders with fills: ' + value)
    _missing_trade_details(counts, orders, fills, unknown_window, mixed_window, details)
    idle = idle and not orders and not fills
    full_scope = all(account_fact.get(name + '_complete') is True for name in ('orders', 'fills'))
    return _TradeSummary(orders, fills, counts, lines, idle, full_scope, unreliable)


def _partially_filled(order):
    return (_order_status(order) == 'partially_filled' or
            (_number(order.get('filled_quantity')) and _number(order.get('quantity'))
             and 0 < order['filled_quantity'] < order['quantity']))


def _order_activity(rows, trades, warnings):
    filled = bool(trades.fills) or (
        not trades.unreliable and any(_known_count(row, 'fill') and row.fill_count > 0 for row in rows)
    )
    pending = bool(trades.orders) or any(_known_count(row, 'order') and row.order_count > 0 for row in rows)
    partial = any(_partially_filled(order) for order in trades.orders)
    if filled:
        if partial and not trades.unreliable:
            return 'traded', '✅ Partially filled'
        return 'traded', '✅ Trades recorded'
    if pending:
        return 'pending', _pending_order_state(trades.orders, trades.counts['order'], warnings)
    return None


def _pending_order_state(orders, order_count, warnings):
    if orders and order_count == len(orders) and all(_order_status(o) in _CLOSED_ORDERS for o in orders):
        return 'Orders closed; statuses below'
    if warnings.pop('orders', None):
        return '⏳ Submitted, final order status unconfirmed'
    return '⏳ Submitted, fills unconfirmed'


def _receipt_state(rows, bindings):
    quiet = sum(_verified_no_trade(row) for row in rows)
    expected = [b.get('expected_runs') for b, _ in bindings]
    expected_total = max([len(rows), *(n for n in expected if type(n) is int and n > 0)])
    unverified = expected_total - quiet
    return (f'{quiet} of {expected_total} runs verified without trades'
            + (f' ({unverified} not verified)' if unverified > 0 else '')
            + '. Daily activity unconfirmed.')


def _unconfirmed_state(rows, execution, outcomes, snapshot):
    warnings = execution.warnings
    if execution.blocked:
        return 'Strategy runs blocked. Daily activity unconfirmed.'
    if 'simulation' in warnings and ('runs' in warnings or not rows):
        warnings.pop('simulation')
        warnings.pop('runs', None)
        return 'Live activity unconfirmed (simulated runs excluded)'
    if warnings.pop('runs', None):
        return 'Strategy execution unconfirmed'
    if snapshot:
        return f'{snapshot} snapshot verified, trading activity unknown'
    if outcomes == {'market_closed'}:
        return '⏸️ Market closed; standing by'
    if outcomes <= {'scheduled_idle', 'market_closed'}:
        return '⏸️ Not scheduled today; standing by'
    if outcomes == {'not_run'}:
        return 'Strategy did not run; account trades unknown'
    return 'Daily activity unconfirmed'


def _snapshot_only(outcomes, caps, has_snapshot):
    return outcomes == {'snapshot_only'} or (
        outcomes == {'not_run'} and caps.get('snapshot_standby_when_not_run') and has_snapshot
    )


def _activity_without_orders(rows, bindings, receipt_candidates, execution, outcomes, snapshot):
    if outcomes == {'paused'} and execution.clean:
        return 'standby', '⏸️ Paused; not running'
    if receipt_candidates and rows:
        execution.warnings.pop('runs', None)
        state = _receipt_state(rows, bindings)
    else:
        state = _unconfirmed_state(rows, execution, outcomes, snapshot)

    if execution.clean and outcomes <= {'scheduled_idle', 'market_closed'} and not receipt_candidates:
        return 'standby', state
    if execution.clean and snapshot:
        return 'snapshot', state
    return 'unconfirmed', state


def _activity_core(state, trades, rows, clean, receipt_candidates, outcomes):
    known = any(count is not None for count in trades.counts.values())
    if not trades.full_scope and known:
        state += ' (verified strategy scope)'
    hide_unknown = clean and ((receipt_candidates and rows) or outcomes <= _STANDBY)
    if hide_unknown and not known and not trades.orders and not trades.fills:
        if not any(_has_activity(row) for row in rows):
            return [state]
    return [state, ' | '.join(trades.count_lines)]


def _account_activity(rows, bindings, account_fact, caps, window, details):
    live = [row for row in rows if row.execution_mode.strip().lower() not in SIMULATION_MODES]
    outcomes = {outcome for _, outcome in bindings}
    receipt_candidates = any(binding.get('receipt_candidate') for binding, _ in bindings)
    execution = _execution_details(live, len(live) != len(rows), details)
    details.extend(_trade_details(account_fact))
    assets, holdings, inline, snapshot, has_snapshot = _account_assets(live, account_fact, caps, window)
    trades = _trade_summary(live, bindings, account_fact, receipt_candidates, details)

    # A warning belongs in the details only when the main state has not already explained it.
    activity = _order_activity(live, trades, execution.warnings)
    if activity:
        category, state = activity
    elif trades.idle:
        category, state = 'quiet', '😴 No trades'
    else:
        if not _snapshot_only(outcomes, caps, has_snapshot):
            snapshot = None
        category, state = _activity_without_orders(
            live, bindings, receipt_candidates, execution, outcomes, snapshot
        )
    details.extend(execution.warnings.values())
    core = _activity_core(state, trades, live, execution.clean, receipt_candidates, outcomes)
    return category, trades.idle and trades.full_scope, [*core, *assets], holdings, inline


def _reserve_accounts(lines, blocks, max_units):
    # Reserve space for each fitting account header before adding details.
    reserved, omitted, omitted_holdings = [], 0, 0
    # Inline singleton holdings live in the core label, so count them separately.
    total_holding_items = sum(inline + sum(c for _, c in h_items) for _, _, _, h_items, inline in blocks)
    upper_bound = sum(1 + len(core) + len(details) + sum(c for _, c in h_items)
                      for _, core, details, h_items, _ in blocks)
    suffix = f'{upper_bound} items omitted (holdings: {upper_bound} shown, {upper_bound} omitted)'
    for header, core, details, holdings, inline in blocks:
        prior = [line for h, c, _, _ in reserved for line in ['', h, *c]]
        if _units('\n'.join(lines + prior + ['', header, *core, suffix])) <= max_units:
            reserved.append((header, core, details, holdings))
        else:
            omitted += 1 + len(core) + len(details) + len(holdings)
            omitted_holdings += inline + sum(c for _, c in holdings)
    return reserved, omitted, omitted_holdings, total_holding_items, suffix


def _fit_accounts(lines, blocks, max_units):
    reserved, omitted, omitted_holdings, total_holding_items, suffix = _reserve_accounts(lines, blocks, max_units)
    for index, (header, core, details, holdings) in enumerate(reserved):
        head_count = min(2, len(core))
        lines.extend(('', header, *core[:head_count]))
        later = [line for h, c, _, _ in reserved[index + 1:] for line in ['', h, *c]]
        for group, is_holding in ((details, False), (holdings, True)):
            if is_holding:
                lines.extend(core[head_count:])
            for detail, item_count in group:
                remaining_core = [] if is_holding else core[head_count:]
                if _units('\n'.join(lines + [detail] + remaining_core + later + [suffix])) <= max_units:
                    lines.append(detail)
                else:
                    omitted += 1
                    omitted_holdings += item_count if is_holding else 0
    if omitted:
        shown = total_holding_items - omitted_holdings
        ending = (f' (holdings: {shown} shown, {omitted_holdings} omitted)') if omitted_holdings else ''
        lines.append((f'{omitted} items omitted') + ending)
    return '\n'.join(lines)


def render_account_daily(payload, expected, outcomes, *, facts=None, known_platforms=(), max_units=3850,
                         telegram_ibkr_accounts=None):
    """Render supplied raw binding outcomes and optional per-account evidence.

    ``facts`` is keyed by (platform_id, opaque_account_uid). Order and fill IDs
    are never displayed; they are not needed to describe the supplied records.
    """
    if max_units < 256:
        raise ValueError('digest_budget_too_small')
    window = sgt_business_window(datetime.combine(date.fromisoformat(payload.business_day), time(6), SGT))
    facts = facts or {}
    telegram_ibkr_accounts = telegram_ibkr_accounts or {}
    groups = _account_groups(payload, expected, outcomes, known_platforms)
    all_idle = bool(groups)
    summary_counts = dict.fromkeys(_SUMMARY_LABELS, 0)
    blocks = []
    for (key, group), (platform_label, account, _), caps in _account_contexts(groups, known_platforms):
        if caps.get('supports_telegram_account_id'):
            account = telegram_ibkr_accounts.get(key[1], account)
        bindings = group['bindings']
        strategy, details = _strategy_details(bindings)
        if all(outcome == 'snapshot_only' for _, outcome in bindings):
            strategy = 'Account snapshot'
        header = '🏦 ' + ' · '.join((platform_label, account, strategy))
        category, idle, core, holdings, inline = _account_activity(
            group['rows'], bindings, facts.get(key) or {}, caps, window, details
        )
        all_idle = all_idle and idle
        summary_counts[category] += 1
        blocks.append((header, core, [(d, 1) for d in details], holdings, inline))

    lines = ['📊 Daily account report | ' + payload.business_day,
             '🕒 ' + _window_text(payload.business_day, 'en')]
    if all_idle:
        lines.append('😴 No trades in all verified accounts (within verified scope)')
    elif len(groups) >= 2:
        parts = [f'{len(blocks)} accounts']
        parts.extend(f'{count} {_SUMMARY_LABELS[key]}' for key, count in summary_counts.items() if count)
        lines.append('📋 Summary: ' + ' | '.join(parts))
    if not groups:
        lines.append('Bound accounts unknown')
    bound = {platform for platform, _ in groups}
    unbound = [display_name('platforms', platform, 'en') for platform in known_platforms
               if platform != 'qrs' and platform not in bound
               and not (isinstance(known_platforms, Mapping) and _platform_hidden_unbound(known_platforms[platform]))]
    if unbound:
        lines.append('Platforms without a digest source: ' + ', '.join(unbound))
    return _fit_accounts(lines, blocks, max_units)


def render_account_daily_unavailable(day, locale):
    title = '📊 Daily account report | ' + day
    detail = 'Trades, assets and holdings could not be confirmed'
    return '\n'.join((title, '🕒 ' + _window_text(day, 'en'), detail))


_PORTFOLIO_RISK_TIERS = {
    'capital_preservation': 'Conservative', 'conservative': 'Conservative',
    'balanced_compounding': 'Balanced', 'balanced': 'Balanced',
    'growth_compounding': 'Growth', 'growth': 'Growth',
}
_LOSS_LIMITS = {f'loss_limit_{percent}': f'{percent}%' for percent in (15, 20, 25, 30, 35, 40)}

_PORTFOLIO_RISK_STATES = {
    'normal': 'Normal',
    'derisking': 'De-risking',
    'halted': 'Halted',
}


def _portfolio_risk_line(portfolio_context):
    raw_tier = portfolio_context.get('risk_tier') if isinstance(portfolio_context, Mapping) else None
    tier_key = str(raw_tier).strip().lower() if isinstance(raw_tier, str) else ''
    tier_pair = _PORTFOLIO_RISK_TIERS.get(tier_key) or _LOSS_LIMITS.get(tier_key)
    label = '🛡️ Largest bearable loss: ' if tier_key in _LOSS_LIMITS else '🛡️ Configured risk tier: '
    if not tier_pair:
        return '🛡️ Risk tier: Unavailable'
    parts = []
    exposure = portfolio_context.get('exposure_pct')
    if _number(exposure) and 0 <= exposure <= 100:
        exp_val = Decimal(str(exposure)).quantize(Decimal('1'), rounding=ROUND_HALF_UP)
        parts.append(f'Exposure {exp_val}%')
    raw_state = portfolio_context.get('risk_state')
    state_key = str(raw_state).strip().lower() if isinstance(raw_state, str) else ''
    state_pair = _PORTFOLIO_RISK_STATES.get(state_key)
    if state_pair:
        parts.append(state_pair)
    return label + tier_pair + (' (' + ' · '.join(parts) + ')' if parts else '')


def _portfolio_equity_summary(groups, facts, portfolio_context):
    unknown = 'Unavailable'
    ctx = portfolio_context if isinstance(portfolio_context, Mapping) else {}
    if 'total_equity' in ctx:
        explicit_equity = ctx.get('total_equity')
        explicit_ccy = str(ctx.get('currency') or '').strip().upper()
        covered = ctx.get('covered_accounts')
        total = ctx.get('total_accounts')
        missing = max(0, total - covered) if (type(covered) is int and type(total) is int) else 0
        if (not _number(explicit_equity) or explicit_equity < 0
                or not (len(explicit_ccy) == 3 and explicit_ccy.isascii() and explicit_ccy.isalpha())):
            return unknown, missing
        formatted = _format_money_amount(explicit_equity, unknown)
        text = f'{explicit_ccy} {formatted}' if formatted != unknown else unknown
        if type(covered) is int and covered > 0:
            text += _coverage_suffix(ctx, covered, total)
        return text, missing

    total_accounts = len(groups)
    observed = []
    for (platform, uid), _ in groups:
        account_fact = facts.get((platform, uid), {})
        snapshots = account_fact.get('snapshots') or []
        amount, currency = None, None
        for snapshot in snapshots:
            raw_amt = snapshot.get('equity')
            raw_ccy = str(snapshot.get('equity_currency') or '').strip().upper()
            if (_number(raw_amt) and raw_amt >= 0
                    and len(raw_ccy) == 3 and raw_ccy.isascii() and raw_ccy.isalpha()):
                amount, currency = Decimal(str(raw_amt)), raw_ccy
                break
        if amount is None:
            wallet = account_fact.get('wallet_valuation')
            if isinstance(wallet, Mapping):
                raw_amt = wallet.get('amount')
                raw_ccy = str(wallet.get('currency') or 'USDT').strip().upper()
                try:
                    dec = Decimal(str(raw_amt))
                    if dec.is_finite() and dec >= 0 and len(raw_ccy) in (3, 4) and raw_ccy.isascii() and raw_ccy.isalpha():
                        amount, currency = dec, raw_ccy
                except (InvalidOperation, ValueError):
                    pass
        if amount is not None and currency is not None:
            observed.append((amount, currency))

    covered = len(observed)
    missing = max(0, total_accounts - covered)
    if not observed:
        return unknown, missing
    currencies = {ccy for _, ccy in observed}
    if len(currencies) == 1:
        only_ccy = next(iter(currencies))
        total_amount = sum((amt for amt, _ in observed), Decimal('0'))
        formatted = _format_money_amount(total_amount, unknown)
        text = f'{only_ccy} {formatted}' if formatted != unknown else unknown
    else:
        base_ccy = str(ctx.get('base_currency') or 'USD').strip().upper()
        if not (len(base_ccy) == 3 and base_ccy.isascii() and base_ccy.isalpha()):
            return unknown, missing
        raw_fx = ctx.get('fx_to_base')
        fx_map = raw_fx if isinstance(raw_fx, Mapping) else {}
        converted = Decimal('0')
        for amt, ccy in observed:
            if ccy == base_ccy:
                rate = Decimal('1')
            else:
                raw_rate = fx_map.get(ccy)
                if not _number(raw_rate) or raw_rate <= 0:
                    return unknown, missing
                rate = Decimal(str(raw_rate))
            converted += amt * rate
        formatted = _format_money_amount(converted, unknown)
        text = f'≈ {base_ccy} {formatted}' if formatted != unknown else unknown
    if text != unknown and covered < total_accounts:
        text += f' ({covered}/{total_accounts} covered)'
    return text, missing


_CONFIRMED_NO_ACTION_STATUSES = frozenset({'no_action', 'no_op', 'no_signal', 'no_rebalance'})


def _confirmed_zero_order_no_action(row):
    status = str(getattr(row, 'execution_status', '') or '').strip().lower()
    fill_status = str(getattr(row, 'fill_count_status', '') or '').strip().lower()
    fill_count = getattr(row, 'fill_count', None)
    return (
        getattr(row, 'status', '') == 'ok'
        and status in _CONFIRMED_NO_ACTION_STATUSES
        and _known_count(row, 'order')
        and getattr(row, 'order_count', None) == 0
        and fill_status == 'unknown'
        and (fill_count is None or (type(fill_count) is int and fill_count == 0))
        and not getattr(row, 'degraded', False)
        and not getattr(row, 'unconfirmed', False)
    )


def _portfolio_trading_summary(groups, payload, facts):
    runs_by_key = {}
    for row in payload.runs:
        if (row.execution_mode or '').lower() in SIMULATION_MODES:
            continue
        runs_by_key.setdefault((row.platform_id, row.opaque_account_uid, row.target_id, row.strategy_profile), []).append(row)
    try:
        is_weekend = date.fromisoformat(str(payload.business_day)).weekday() >= 5
    except ValueError:
        is_weekend = False
    inactive = _CLOSED_ORDERS | {'filled'}
    standby_outcomes = _STANDBY if is_weekend else _STANDBY - {'not_run'}
    total_fills = 0
    fill_count_exact = True
    any_pending = False
    blocked_count = 0
    unconfirmed_count = 0
    all_closed_standby = bool(groups) and is_weekend
    for (platform, uid), bindings in groups:
        account_fact = facts.get((platform, uid), {})
        matched = [
            (binding, outcome, runs_by_key.get((platform, uid, binding['target_id'], binding['strategy_profile']), ()))
            for binding, outcome in bindings
        ]
        rows = [row for _, _, runs in matched for row in runs]
        orders = account_fact.get('orders') or []
        fills = account_fact.get('fills') or []
        row_fills = [row.fill_count for row in rows if _known_count(row, 'fill') and row.fill_count > 0]
        if fills or row_fills:
            total_fills += len(fills) if fills else sum(row_fills)
        elif any(getattr(row, 'fill_count', None) is None and getattr(row, 'order_count', 0) for row in rows):
            fill_count_exact = False
        active_orders = [o for o in orders if _order_status(o) not in inactive]
        if active_orders or (not orders and any(_known_count(row, 'order') and row.order_count > 0 for row in rows)):
            any_pending = True
        blocked = any(_execution_blocked(row) for row in rows)
        blocked_count += int(blocked)
        for binding, outcome, runs in matched:
            if binding.get('snapshot_only') is True or outcome in standby_outcomes:
                continue
            all_closed_standby = False
            if outcome in {'missing', 'read_failed', 'invalid'} or not runs or any(
                _execution_unconfirmed(row)
                or (not _known_count(row, 'fill') and not _confirmed_zero_order_no_action(row))
                for row in runs
            ):
                if not blocked:
                    unconfirmed_count += 1
                break

    if total_fills:
        text = f'Trades recorded ({total_fills} fills)' if fill_count_exact else 'Trades recorded'
    elif any_pending:
        text = 'Orders pending confirmation'
    elif blocked_count or unconfirmed_count:
        text = 'Trading status unconfirmed'
    elif all_closed_standby:
        text = 'Market closed; no trades'
    else:
        text = 'No trades'
    return text, blocked_count, unconfirmed_count


def _portfolio_attention_items(missing_snapshots, blocked_count, unconfirmed_count, portfolio_context,
                               business_day=None):
    items = []
    if blocked_count > 0:
        items.append(f'{blocked_count} run(s) blocked by risk controls')
    if unconfirmed_count > 0:
        items.append(f'{unconfirmed_count} execution status(es) unconfirmed')
    ctx = portfolio_context if isinstance(portfolio_context, Mapping) else {}
    delayed = _delayed_data_text(ctx, business_day)
    if delayed:
        items.append(delayed)
    fx_missing = min(_fx_missing_count(ctx), missing_snapshots)
    if fx_missing > 0:
        items.append(_fx_missing_text(fx_missing))
    remaining = missing_snapshots - fx_missing
    if remaining > 0:
        items.append(f'{remaining} account snapshot(s) missing')
    raw_items = ctx.get('attention_items')
    if isinstance(raw_items, list):
        for entry in raw_items:
            if not isinstance(entry, Mapping):
                continue
            if entry.get('kind') == 'credential_expiry':
                days = entry.get('days_remaining')
                if type(days) is int and days >= 0:
                    if days == 0:
                        items.append('1 credential expired; renewal required')
                    else:
                        items.append(f'1 credential expires in {days} days')
                continue
            localized = entry.get('en')
            if isinstance(localized, str):
                cleaned = localized.strip()
                if cleaned and len(cleaned) <= 120 and cleaned.isprintable() and safe_display_text(cleaned):
                    items.append(cleaned)
    return items


def render_portfolio_daily(payload, expected, outcomes, *, facts=None, portfolio_context=None, max_units=4096):
    """Render the final-state portfolio summary (no account IDs, no holdings)."""
    facts = facts if isinstance(facts, Mapping) else {}
    by_account = {}
    for binding, outcome in zip(expected, outcomes):
        key = (binding['platform_id'], binding['opaque_account_uid'])
        by_account.setdefault(key, []).append((binding, outcome))
    groups = by_account.items()

    title = (f'📊 Daily Report · {payload.business_day} (UTC+8)')
    risk_line = _portfolio_risk_line(portfolio_context)
    equity_text, missing_snapshots = _portfolio_equity_summary(groups, facts, portfolio_context)
    return_line = _portfolio_return_line(portfolio_context, getattr(payload, 'business_day', None))
    trading_text, blocked_count, unconfirmed_count = _portfolio_trading_summary(groups, payload, facts)

    headlines = portfolio_headlines(portfolio_context, payload.business_day)
    lines = account_layout(portfolio_context, payload.business_day, risk_line, trading_text)
    if headlines and not lines:
        lines = [title, *headlines, risk_line, '🔁 Automated trading: ' + trading_text]
    elif not lines:
        lines = [title, '', risk_line, '💰 Equity: ' + equity_text, *_portfolio_balance_lines(portfolio_context),
                 return_line, '🔁 Trading: ' + trading_text]
    attention = _portfolio_attention_items(
        missing_snapshots, blocked_count, unconfirmed_count, portfolio_context,
        getattr(payload, 'business_day', None),
    )
    return fit_report(lines, attention, max_units)


def render_portfolio_daily_unavailable(day, locale):
    title = f'📊 Daily Report · {day} (UTC+8)'
    detail = 'Report unavailable; check real-time alerts or the console'
    return '\n'.join((title, detail))

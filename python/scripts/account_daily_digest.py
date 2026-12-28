"""Render a single, account-oriented daily digest from supplied observations."""
from __future__ import annotations

import math
import re
from collections.abc import Mapping
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from types import SimpleNamespace

from account_daily_facts import SIMULATION_MODES
from daily_digest_notify import block_reason_text
from display_names import broker_account_identity, display_name, safe_display_text
from notification_approved_gates import render_reasons
from portfolio_digest_text import (
    account_layout,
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
    _known_count,
    _run_display_contexts,
    _units,
    _verified_no_trade,
    _window_text,
)


# Display order is independent of the storage roster and its read outcomes.
_PLATFORM_DISPLAY_ORDER = ('ibkr', 'firstrade', 'schwab', 'binance', 'longbridge')

_DEFAULT_PLATFORM_CAPABILITIES = {
    'hide_broker_account_identity': False,
    'replace_platform_named_label': False,
    'supports_wallet_valuation': False,
    'supports_settled_cash': False,
    'supports_no_stocks_flag': False,
    'supports_telegram_account_id': False,
    'normalize_stock_option_symbol': False,
    'snapshot_standby_when_not_run': False,
}

_BUILTIN_PLATFORM_CAPABILITIES = {
    'ibkr': {
        'supports_settled_cash': True,
        'supports_no_stocks_flag': True,
        'supports_telegram_account_id': True,
    },
    'firstrade': {},
    'schwab': {},
    'binance': {
        'hide_broker_account_identity': True,
        'replace_platform_named_label': True,
        'supports_wallet_valuation': True,
    },
    'longbridge': {
        'hide_broker_account_identity': True,
        'normalize_stock_option_symbol': True,
        'snapshot_standby_when_not_run': True,
    },
}


def _platform_capabilities(platform, known_platforms=None):
    caps = dict(_DEFAULT_PLATFORM_CAPABILITIES)
    caps.update(_BUILTIN_PLATFORM_CAPABILITIES.get(platform, ()))
    if isinstance(known_platforms, Mapping):
        meta = known_platforms.get(platform)
        if isinstance(meta, Mapping):
            raw_caps = meta.get('digest_capabilities') or meta.get('capabilities')
            if isinstance(raw_caps, Mapping):
                for key in _DEFAULT_PLATFORM_CAPABILITIES:
                    if isinstance(raw_caps.get(key), bool):
                        caps[key] = raw_caps[key]
    return caps


def _platform_hidden_unbound(meta):
    if not isinstance(meta, Mapping):
        return False
    deployment = meta.get('deployment')
    if not isinstance(deployment, Mapping):
        return False
    return deployment.get('runtime_model') == 'not_configured' or deployment.get('live_configured') is False


def _platform_display_rank(platform, known_platforms=None):
    if isinstance(known_platforms, Mapping):
        meta = known_platforms.get(platform)
        if isinstance(meta, Mapping):
            rank = meta.get('display_rank')
            if type(rank) is int:
                return rank
    if platform in _PLATFORM_DISPLAY_ORDER:
        return _PLATFORM_DISPLAY_ORDER.index(platform)
    return len(_PLATFORM_DISPLAY_ORDER)


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _value(value, unknown):
    if not _number(value):
        return unknown
    text = format(Decimal(str(value)), ',f')
    return text.rstrip('0').rstrip('.') if '.' in text else text


def _quantity(value, asset, unknown):
    text = _value(value, unknown)
    unit = {'stock': ' shares', 'equity': ' shares', 'etf': ' shares',
            'option': ' contracts', 'future': ' contracts',
            'bond': ' bonds'}.get(str(asset or '').lower(), '')
    return text + (unit if text != unknown else '')


def _format_money_amount(value, unknown):
    if isinstance(value, bool):
        return unknown
    try:
        text = str(value).strip() if isinstance(value, str) else str(value)
        amount = Decimal(text)
    except (InvalidOperation, ValueError):
        return unknown
    if not amount.is_finite():
        return unknown
    rounded = amount.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    if rounded == 0:
        rounded = Decimal('0.00')
    return f'{rounded:,f}'


def _money(value, currency, unknown):
    if not _number(value) or not isinstance(currency, str) or not re.fullmatch(r'[A-Z]{3}', currency):
        return unknown
    text = _value(value, unknown)
    if '.' not in text:
        text += '.00'
    elif len(text.rsplit('.', 1)[1]) == 1:
        text += '0'
    return f'{currency} {text}'


def _balance_money(value, currency, unknown):
    if not _number(value) or not isinstance(currency, str) or not re.fullmatch(r'[A-Z]{3}', currency):
        return unknown
    formatted = _format_money_amount(value, unknown)
    return f'{currency} {formatted}' if formatted != unknown else unknown


def valid_crypto_symbol(value):
    return (isinstance(value, str) and 1 <= len(value) <= 128
            and all(char.isalnum() and not ('a' <= char <= 'z') and char not in '\u115f\u1160\u3164\uffa0'
                    for char in value))


def _symbol(value, unknown, *, asset_type=None):
    if asset_type == 'crypto' and valid_crypto_symbol(value):
        return value
    value = str(value or '').strip()
    limit = 31 if asset_type == 'option' else 19
    return value if re.fullmatch(rf'[A-Za-z0-9][A-Za-z0-9.\-^/]{{0,{limit}}}', value) else unknown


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


# Notes and states are rendered from attributes carried by the input records.
_POSITION_ORIGIN_NOTES = {'account_opening_gift': 'account-opening gift'}
_PLAN_STATUS_TEXT = {'stopped': 'stopped', 'enabled': 'enabled'}


def _snapshot_label(stamp, window):
    label = 'Snapshot ' + stamp.astimezone(SGT).strftime('%Y-%m-%d %H:%M UTC+8')
    if stamp >= window.start:
        return label
    hours = int((window.end - stamp).total_seconds() // 3600)
    return f"{label} ({hours} hour{'' if hours == 1 else 's'} before the cutoff, earlier than the reporting window)"


def render_account_daily(payload, expected, outcomes, *, facts=None, known_platforms=(), max_units=3850,
                         telegram_ibkr_accounts=None):
    """Render supplied raw binding outcomes and optional per-account evidence.

    ``facts`` is keyed by (platform_id, opaque_account_uid). Order and fill IDs
    are never displayed; they are not needed to describe the supplied records.
    """
    if max_units < 256:
        raise ValueError('digest_budget_too_small')
    locale = 'en'
    unknown = 'unknown'
    not_obtained = 'not obtained'
    window = sgt_business_window(datetime.combine(date.fromisoformat(payload.business_day), time(6), SGT))
    facts = facts or {}
    telegram_ibkr_accounts = telegram_ibkr_accounts or {}
    groups = {}
    indexed = sorted(enumerate(expected), key=lambda item: _platform_display_rank(item[1].get('platform_id'), known_platforms))
    for i, binding in indexed:
        key = (binding.get('platform_id', ''), binding.get('opaque_account_uid', ''))
        group = groups.setdefault(key, {'bindings': [], 'rows': []})
        group['bindings'].append((binding, outcomes[i] if i < len(outcomes) else 'missing'))
    for row in payload.runs:
        key = (row.platform_id, row.opaque_account_uid)
        if key in groups and any(row.target_id == b.get('target_id') and row.strategy_profile == b.get('strategy_profile')
                                 for b, _ in groups[key]['bindings']):
            groups[key]['rows'].append(row)

    representatives = []
    for (platform, uid), group in groups.items():
        if group['rows']:
            representatives.append(group['rows'][0])
        else:
            binding = group['bindings'][0][0]
            representatives.append(SimpleNamespace(platform_id=platform, opaque_account_uid=uid,
                target_id=binding.get('target_id', ''), strategy_profile=binding.get('strategy_profile', ''),
                account_label=binding.get('account_label', ''), account_alias=binding.get('account_alias', ''),
                account_hint=binding.get('account_hint', ''), account_scope=binding.get('account_scope', ''),
                execution_mode=binding.get('execution_mode', '')))
    caps_list = [_platform_capabilities(row.platform_id, known_platforms) for row in representatives]
    account_labels = [_account_label(row, group['bindings'], locale, caps)
                      for row, group, caps in zip(representatives, groups.values(), caps_list, strict=True)]
    account_labels = [
        'Account'
        if caps.get('replace_platform_named_label') and label.casefold() == row.platform_id.casefold() else label
        for row, label, caps in zip(representatives, account_labels, caps_list, strict=True)
    ]
    contexts = _run_display_contexts(representatives, locale, account_labels=account_labels)
    all_idle = bool(groups)
    summary_counts = {key: 0 for key in ('traded', 'pending', 'quiet', 'standby', 'snapshot', 'unconfirmed')}
    blocks = []
    outcome_text = {
        'missing': 'Report missing (cause unknown)',
        'stale': 'Report stale',
        'not_run': 'Not run',
        'paused': 'Paused; not running',
        'scheduled_idle': 'Not scheduled today; standing by',
        'market_closed': 'Market closed; standing by',
        'read_failed': 'Report read failed',
        'invalid': 'Report invalid',
    }
    for ((platform, uid), group), (platform_label, account, _), caps in zip(
            groups.items(), contexts, caps_list, strict=True):
        if caps.get('supports_telegram_account_id'):
            account = telegram_ibkr_accounts.get(uid, account)
        rows, bindings = group['rows'], group['bindings']
        actual_rows = [row for row in rows if row.execution_mode.strip().lower() not in SIMULATION_MODES]
        has_simulation = len(actual_rows) != len(rows)
        rows = actual_rows
        strategies = []
        for binding, _ in bindings:
            fallback = 'Unnamed strategy'
            name = safe_display_text(display_name('strategies', binding.get('strategy_profile', ''), locale, fallback=fallback)) or fallback
            status = _PLAN_STATUS_TEXT.get(binding.get('plan_status'))
            if status:
                name += f' ({status})'
            if name not in strategies:
                strategies.append(name)
        snapshot_only = all(outcome == 'snapshot_only' for _, outcome in bindings)
        all_paused = all(outcome == 'paused' for _, outcome in bindings)
        strategy_label = ' / '.join(strategies)
        if snapshot_only:
            strategy_label = 'Account snapshot'
        header = '🏦 ' + ' · '.join((platform_label, account, strategy_label))
        details = []
        for binding, outcome in bindings:
            if outcome not in {'present', 'snapshot_only'} and not (
                    outcome in {'not_run', 'scheduled_idle', 'market_closed', 'paused'} and len(bindings) == 1):
                fallback = 'Unnamed strategy'
                strategy = safe_display_text(display_name('strategies', binding.get('strategy_profile', ''), locale, fallback=fallback)) or fallback
                text = outcome_text.get(outcome, 'Status unknown')
                details.append(f'{strategy}: {text}')
        account_fact = facts.get((platform, uid)) or {}
        unknown_fill_window = account_fact.get('fills_window_unknown') is True
        mixed_fill_window = account_fact.get('fills_window_mixed') is True
        legacy_fill_window_unreliable = unknown_fill_window or mixed_fill_window
        all_present = all(outcome == 'present' for _, outcome in bindings)
        receipt_candidates = any(binding.get('receipt_candidate') for binding, _ in bindings)
        bound_rows = all(any(r.target_id == b.get('target_id') and r.strategy_profile == b.get('strategy_profile') for r in rows)
                         for b, _ in bindings)
        verified_idle_rows = (not receipt_candidates and all_present and bound_rows and bool(rows) and not legacy_fill_window_unreliable
                              and not account_fact.get('additional_fills')
                              and all(_verified_no_trade(row) for row in rows))
        counts = {}
        count_lines = []
        for name, label in (('order', 'Orders submitted'), ('fill', 'Fill reports')):
            plural = name + 's'
            records = account_fact.get(plural) or []
            if account_fact.get(plural + '_complete') is True:
                count = len(records)
            elif verified_idle_rows and not records:
                count = 0
            elif (not receipt_candidates and all_present and bound_rows and len(rows) == 1 and _known_count(rows[0], name)
                  and getattr(rows[0], name + '_count') >= len(records)
                  and not (name == 'fill' and (legacy_fill_window_unreliable or account_fact.get('additional_fills') is True))):
                count = getattr(rows[0], name + '_count')
            else:
                count = None
            counts[name] = count
            observed = len(records)
            if count is None and not (name == 'fill' and legacy_fill_window_unreliable):
                # Counts from different runs may cover the same broker records.
                observed = max([observed, *(getattr(row, name + '_count') for row in rows if _known_count(row, name))])
            value = _count_value(count, observed)
            count_lines.append(f'{label}: {value}')
        quiet = sum(_verified_no_trade(row) for row in rows) if receipt_candidates else 0
        blocked = [row for row in rows if _execution_blocked(row)]
        for row in blocked:
            reason = (render_reasons(row.approved_gate_reasons, locale) if row.approved_gate_reasons
                      else block_reason_text(row, locale))
            reason = reason or 'Execution blocked'
            if reason not in details:
                details.append(reason)
        execution_issue = any(row.status == 'alert' and row not in blocked and not row.approved_gate_reasons
                              and not _execution_unconfirmed(row) for row in rows)
        if execution_issue:
            details.append('Execution issue')
        unconfirmed = [row for row in rows if _execution_unconfirmed(row)]
        order_states = {'order_submitted', 'submitted', 'broker_acknowledged', 'partially_filled'}
        def has_order_evidence(row):
            return (row.execution_status.strip().lower() in order_states
                    or (_known_count(row, 'order') and row.order_count > 0))

        unconfirmed_runs = any(not has_order_evidence(row) for row in unconfirmed)
        unconfirmed_orders = any(has_order_evidence(row) for row in unconfirmed)
        clean_execution = not blocked and not execution_issue and not has_simulation and not unconfirmed_runs and not unconfirmed_orders
        details.extend(dict.fromkeys(
            _evidence_attention_text(row, locale) for row in rows
            if row.evidence_persistence_status == 'persistence_failed' or row.evidence_delivery_status == 'delivery_failed'
        ))

        def strategy_for(record):
            value = record.get('strategy')
            fallback = 'strategy unknown'
            return safe_display_text(display_name('strategies', value, locale, fallback=fallback)) if value else fallback

        for order in account_fact.get('orders') or []:
            if not isinstance(order, dict):
                continue
            status = _order_status(order)
            statuses = {'open': 'open', 'cancelled': 'cancelled',
                        'canceled': 'cancelled', 'rejected': 'rejected',
                        'expired': 'expired', 'filled': 'filled',
                        'partially_filled': 'partially filled', 'pending': 'pending',
                        'submitted': 'submitted'}
            status = statuses.get(status, unknown)
            side = {'buy': 'buy', 'sell': 'sell'}.get(str(order.get('side') or '').lower(), unknown)
            line = f"Order: {side} {_symbol(order.get('symbol'), unknown)} {_quantity(order.get('quantity'), order.get('asset_type'), unknown)} · {status}"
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
            details.append(line + ' · ' + strategy_for(order))
        for fill in account_fact.get('fills') or []:
            if not isinstance(fill, dict):
                continue
            side = {'buy': 'buy', 'sell': 'sell'}.get(str(fill.get('side') or '').lower(), unknown)
            details.append(f"{side} {_symbol(fill.get('symbol'), unknown)} {_quantity(fill.get('quantity'), fill.get('asset_type'), unknown)} @ {_money(fill.get('price'), fill.get('currency'), unknown)} · {strategy_for(fill)}")
        snapshots = []
        for item in account_fact.get('snapshots') or []:
            if not isinstance(item, dict):
                continue
            try:
                stamp = datetime.fromisoformat(str(item.get('as_of') or '').replace('Z', '+00:00'))
                if stamp.tzinfo is not None and stamp <= window.end:
                    snapshots.append((stamp, item))
            except ValueError:
                pass
        complete, holdings, equity = False, [], unknown
        no_stocks = False
        no_spot_earn = False
        reported_assets = ''
        stamp_label, holding_stamp_label = '', ''
        if snapshots:
            snapshots.sort(key=lambda pair: pair[0], reverse=True)
            asset_stamp = None
            for stamp, snapshot in snapshots:
                equity = _balance_money(snapshot.get('equity'), snapshot.get('equity_currency'), unknown)
                if equity != unknown:
                    asset_stamp = stamp
                    stamp_label = _snapshot_label(stamp, window)
                    break
            for stamp, snapshot in snapshots:
                holdings = snapshot.get('holdings') or []
                complete = snapshot.get('holdings_complete') is True
                no_stocks = caps.get('supports_no_stocks_flag') and snapshot.get('no_stocks') is True
                no_spot_earn = snapshot.get('no_spot_earn') is True
                if holdings or complete or no_stocks or no_spot_earn:
                    if stamp != asset_stamp:
                        holding_stamp_label = _snapshot_label(stamp, window)
                    break
        else:
            observations = {(row.equity, row.equity_currency, row.holdings, row.holdings_scope)
                            for row in rows if row.equity is not None or row.holdings}
            if len(observations) == 1:
                observed_equity, currency, observed_holdings, scope = next(iter(observations))
                observed = _balance_money(observed_equity, currency, unknown)
                if observed != unknown:
                    reported_assets = observed
                    stamp_label = 'snapshot time unknown'
                elif observed_holdings:
                    stamp_label = 'Holding snapshot time unknown'
                holdings = [{'symbol': h.symbol, 'quantity': h.quantity,
                             'asset_type': 'stock' if scope == 'stocks_only' else None} for h in observed_holdings]
        asset_line = '💰 Total assets: ' + (equity if equity != unknown else reported_assets or not_obtained)
        if stamp_label:
            asset_line += ' · ' + stamp_label
        wallet = account_fact.get('wallet_valuation') if caps.get('supports_wallet_valuation') else None
        if wallet:
            currency = str(wallet.get('currency') or 'USDT')
            formatted_wallet = _format_money_amount(wallet.get('amount'), unknown)
            amount = f'{currency} {formatted_wallet}' if formatted_wallet != unknown else unknown
            stamp = _snapshot_label(datetime.fromisoformat(wallet['as_of']), window)
            label = '💰 Wallet valuation (provider-reported scope): '
            asset_line = label + amount + ' · ' + stamp
        cash_lines = []
        if caps.get('supports_settled_cash') or account_fact.get('settled_cash'):
            cash = account_fact.get('settled_cash')
            value = not_obtained
            if cash:
                date_label = 'Flex statement'
                cash_currency = str(cash.get('currency') or 'USD')
                formatted_cash = _format_money_amount(cash.get('amount'), unknown)
                value = (
                    f"{cash_currency} {formatted_cash} · {date_label} {cash['statement_date']}"
                    if formatted_cash != unknown else not_obtained
                )
            cash_lines.append('Settled cash: ' + value)
        holding_label = '📦 Holdings: '
        if not holdings:
            if complete:
                holding_label += 'No holdings'
            elif no_stocks:
                holding_label += 'No stock positions'
            elif no_spot_earn:
                holding_label += 'No spot or flexible Earn holdings'
            else:
                holding_label += not_obtained
        raw_holding_lines = []
        is_crypto_only = bool(holdings)
        for holding in holdings:
            symbol, asset = holding.get('symbol'), holding.get('asset_type')
            # Older LongBridge snapshots tagged every position returned by the
            # stock-positions endpoint as stock, including US option contracts.
            if (caps.get('normalize_stock_option_symbol') and asset == 'stock'
                    and isinstance(symbol, str) and re.fullmatch(r'[A-Z0-9]{1,6}[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])[CP][0-9]{4,8}\.US', symbol)):
                asset = 'option'
            if str(asset or '').lower() != 'crypto':
                is_crypto_only = False
            line = (f"{_symbol(symbol, unknown, asset_type=asset)} "
                    f"{_quantity(holding.get('quantity'), asset, unknown)}")
            note = _POSITION_ORIGIN_NOTES.get(holding.get('origin'))
            if note:
                line += f' ({note})'
            raw_holding_lines.append(line)
        holding_lines = []
        if is_crypto_only and len(raw_holding_lines) > 6:
            for index in range(0, len(raw_holding_lines), 2):
                pair = raw_holding_lines[index:index + 2]
                holding_lines.append((' · '.join(pair), len(pair)))
        else:
            holding_lines = [(line, 1) for line in raw_holding_lines]
        inline_holdings = 0
        if len(holding_lines) == 1:
            single_line, inline_holdings = holding_lines.pop()
            holding_label += single_line
        elif holding_lines and holding_stamp_label:
            holding_label = '📦 Holdings'
        if holding_stamp_label:
            holding_label += ' · ' + holding_stamp_label
        holding_label = holding_label.rstrip()
        # Every binding must have a matching run, not merely an outcome marker.
        orders, fills = account_fact.get('orders') or [], account_fact.get('fills') or []
        filled_order_ids = {fill['order_id'] for fill in fills if fill.get('order_id')}
        filled_order_count = None
        if counts['fill'] == 0:
            filled_order_count = 0
        elif account_fact.get('fills_complete') is True and all(fill.get('order_id') for fill in fills):
            filled_order_count = len(filled_order_ids)
        count_lines.append('Orders with fills: ' + _count_value(
            filled_order_count, len(filled_order_ids)))
        if counts['order'] is not None and counts['order'] > len(orders):
            details.append('Some order details are unavailable')
        if counts['fill'] is not None and counts['fill'] > len(fills):
            details.append('Some fill details are unavailable')
        account_idle = verified_idle_rows and not orders and not fills
        full_scope = all(account_fact.get(name + '_complete') is True for name in ('orders', 'fills'))
        all_idle = all_idle and account_idle and full_scope
        filled = bool(fills) or (not legacy_fill_window_unreliable
                                 and any(_known_count(row, 'fill') and row.fill_count > 0 for row in rows))
        pending = bool(orders) or any(_known_count(row, 'order') and row.order_count > 0 for row in rows)
        partial = any(_order_status(o) == 'partially_filled' or
                      (_number(o.get('filled_quantity')) and _number(o.get('quantity'))
                       and 0 < o['filled_quantity'] < o['quantity']) for o in orders)
        terminal = (bool(orders) and counts['order'] == len(orders)
                    and all(_order_status(o) in {'cancelled', 'canceled', 'rejected', 'expired'} for o in orders))
        if unknown_fill_window:
            details.append('Settlement confirms fills; reporting window unverified')
        if mixed_fill_window:
            details.append('Order fills span reporting windows; only fills in this window are listed')
        simulation_in_state = False
        uncertain_run_in_state = False
        uncertain_order_in_state = False
        if partial and filled and not legacy_fill_window_unreliable:
            state = '✅ Partially filled'
        elif filled:
            state = '✅ Trades recorded'
        elif terminal:
            state = 'Orders closed; statuses below'
        elif pending:
            if unconfirmed_orders:
                uncertain_order_in_state = True
                state = '⏳ Submitted, final order status unconfirmed'
            else:
                state = '⏳ Submitted, fills unconfirmed'
        elif account_idle:
            state = '😴 No trades'
        elif all_paused and clean_execution:
            state = '⏸️ Paused; not running'
        elif receipt_candidates and rows:
            uncertain_run_in_state = True
            configured_runs = [
                binding.get('expected_runs')
                for binding, _ in bindings
                if type(binding.get('expected_runs')) is int and binding.get('expected_runs') > 0
            ]
            expected_total = max([len(rows), *configured_runs])
            unverified = expected_total - quiet
            state = (f'{quiet} of {expected_total} runs verified without trades'
                     + (f' ({unverified} not verified)' if unverified > 0 else '')
                     + '. Daily activity unconfirmed.')
        elif blocked:
            state = 'Strategy runs blocked. Daily activity unconfirmed.'
        elif has_simulation and (unconfirmed_runs or not rows):
            simulation_in_state = True
            uncertain_run_in_state = True
            state = 'Live activity unconfirmed (simulated runs excluded)'
        elif unconfirmed_runs:
            uncertain_run_in_state = True
            state = 'Strategy execution unconfirmed'
        elif snapshot_only:
            state = 'Holdings snapshot verified, trading activity unknown'
            if equity != unknown or wallet:
                state = 'Account snapshot verified, trading activity unknown'
        elif all(outcome == 'market_closed' for _, outcome in bindings):
            state = '⏸️ Market closed; standing by'
        elif all(outcome in {'scheduled_idle', 'market_closed'} for _, outcome in bindings):
            state = '⏸️ Not scheduled today; standing by'
        elif caps.get('snapshot_standby_when_not_run') and snapshots and all(outcome == 'not_run' for _, outcome in bindings):
            state = 'Holdings snapshot verified, trading activity unknown'
            if equity != unknown or wallet:
                state = 'Account snapshot verified, trading activity unknown'
        elif all(outcome == 'not_run' for _, outcome in bindings):
            state = 'Strategy did not run; account trades unknown'
        else:
            state = 'Daily activity unconfirmed'
        if unconfirmed_runs and not uncertain_run_in_state:
            details.append('Some strategy runs remain unconfirmed')
        if unconfirmed_orders and not uncertain_order_in_state:
            details.append('Some final order statuses are unconfirmed')
        if has_simulation and not simulation_in_state:
            details.append('Simulated runs excluded')
        if not full_scope and any(count is not None for count in counts.values()):
            state += ' (verified strategy scope)'
        all_counts_unknown = (
            all(c is None for c in (counts['order'], counts['fill'], filled_order_count))
            and not orders
            and not fills
            and not any((_known_count(r, 'order') and r.order_count > 0) or (_known_count(r, 'fill') and r.fill_count > 0) for r in rows)
        )
        standby_outcomes = all(outcome in {'scheduled_idle', 'market_closed', 'not_run', 'snapshot_only', 'paused'}
                               for _, outcome in bindings)
        if filled:
            summary_counts['traded'] += 1
        elif terminal or pending:
            summary_counts['pending'] += 1
        elif account_idle:
            summary_counts['quiet'] += 1
        elif clean_execution and (all_paused or (
                all(outcome in {'scheduled_idle', 'market_closed'} for _, outcome in bindings) and not receipt_candidates)):
            summary_counts['standby'] += 1
        elif (snapshot_only or (caps.get('snapshot_standby_when_not_run') and snapshots
                                and all(outcome == 'not_run' for _, outcome in bindings))) and clean_execution:
            summary_counts['snapshot'] += 1
        else:
            summary_counts['unconfirmed'] += 1
        show_counts = not (all_counts_unknown and clean_execution and ((receipt_candidates and bool(rows)) or snapshot_only or standby_outcomes))
        core_lines = [state]
        if show_counts:
            core_lines.append((' | ').join(count_lines))
        core_lines.extend((asset_line, *cash_lines, holding_label))
        blocks.append((header, core_lines, [(d, 1) for d in details], holding_lines, inline_holdings))
    lines = ['📊 Daily account report | ' + payload.business_day,
             '🕒 ' + _window_text(payload.business_day, 'en')]
    if all_idle:
        lines.append('😴 No trades in all verified accounts (within verified scope)')
    elif len(groups) >= 2:
        summary_labels = (
            ('traded', 'traded'),
            ('pending', 'pending'),
            ('quiet', 'no trades'),
            ('standby', 'standing by'),
            ('snapshot', 'snapshot only'),
            ('unconfirmed', 'unconfirmed'),
        )
        summary_parts = [f'{len(blocks)} accounts']
        for key, label in summary_labels:
            if summary_counts[key]:
                summary_parts.append(f"{summary_counts[key]} {label}")
        summary_sep = ' | '
        summary_prefix = '📋 Summary: '
        lines.append(summary_prefix + summary_sep.join(summary_parts))
    if not groups:
        lines.append('Bound accounts unknown')
    bound_platforms = {platform for platform, _ in groups}
    if isinstance(known_platforms, Mapping):
        candidate_platforms = [
            platform for platform, meta in known_platforms.items()
            if platform != 'qrs' and platform not in bound_platforms and not _platform_hidden_unbound(meta)
        ]
    else:
        candidate_platforms = [
            platform for platform in known_platforms
            if platform != 'qrs' and platform not in bound_platforms
        ]
    unbound = [display_name('platforms', platform, locale) for platform in candidate_platforms]
    if unbound:
        lines.append('Platforms without a digest source: ' + ', '.join(unbound))
    # Reserve space for each fitting account header before adding details.
    def suffix(n):
        return (f'{n} items omitted (holdings: {n} shown, {n} omitted)')
    reserved, omitted, omitted_holdings = [], 0, 0
    # Inline singleton holdings live in the core label, so count them separately.
    total_holding_items = sum(inline + sum(c for _, c in h_items) for _, _, _, h_items, inline in blocks)
    upper_bound = sum(1 + len(core) + len(details) + sum(c for _, c in h_items)
                      for _, core, details, h_items, _ in blocks)
    for header, core, details, holdings, inline in blocks:
        prior = [line for h, c, _, _ in reserved for line in ['', h, *c]]
        if _units('\n'.join(lines + prior + ['', header, *core, suffix(upper_bound)])) <= max_units:
            reserved.append((header, core, details, holdings))
        else:
            omitted += 1 + len(core) + len(details) + len(holdings)
            omitted_holdings += inline + sum(c for _, c in holdings)
    for index, (header, core, details, holdings) in enumerate(reserved):
        head_count = 2 if len(core) >= 2 else len(core)
        lines.extend(('', header, *core[:head_count]))
        later = [line for h, c, _, _ in reserved[index + 1:] for line in ['', h, *c]]
        for group, is_holding in ((details, False), (holdings, True)):
            if is_holding:
                lines.extend(core[head_count:])
            for detail, item_count in group:
                remaining_core = [] if is_holding else core[head_count:]
                if _units('\n'.join(lines + [detail] + remaining_core + later + [suffix(upper_bound)])) <= max_units:
                    lines.append(detail)
                else:
                    omitted += 1
                    omitted_holdings += item_count if is_holding else 0
    if omitted:
        shown = total_holding_items - omitted_holdings
        ending = (f' (holdings: {shown} shown, {omitted_holdings} omitted)') if omitted_holdings else ''
        lines.append((f'{omitted} items omitted') + ending)
    return '\n'.join(lines)


def render_account_daily_unavailable(day, locale):
    title = '📊 Daily account report | ' + day
    detail = 'Trades, assets and holdings could not be confirmed'
    return '\n'.join((title, '🕒 ' + _window_text(day, 'en'), detail))


_PORTFOLIO_RISK_TIERS = {
    'capital_preservation': 'Conservative',
    'conservative': 'Conservative',
    'balanced_compounding': 'Balanced',
    'balanced': 'Balanced',
    'growth_compounding': 'Growth',
    'growth': 'Growth',
}

_PORTFOLIO_RISK_STATES = {
    'normal': 'Normal',
    'derisking': 'De-risking',
    'halted': 'Halted',
}


def _portfolio_risk_line(portfolio_context):
    raw_tier = portfolio_context.get('risk_tier') if isinstance(portfolio_context, Mapping) else None
    tier_key = str(raw_tier).strip().lower() if isinstance(raw_tier, str) else ''
    tier_pair = _PORTFOLIO_RISK_TIERS.get(tier_key)
    label = '🛡️ Configured risk tier: '
    if not tier_pair:
        return '🛡️ Risk tier: Unavailable'
    parts = []
    exposure = portfolio_context.get('exposure_pct')
    if not isinstance(exposure, bool) and _number(exposure) and 0 <= exposure <= 100:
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
        if (isinstance(explicit_equity, bool) or not _number(explicit_equity) or explicit_equity < 0
                or not (len(explicit_ccy) == 3 and explicit_ccy.isascii() and explicit_ccy.isalpha())):
            return unknown, missing
        formatted = _format_money_amount(explicit_equity, unknown)
        text = f'{explicit_ccy} {formatted}' if formatted != unknown else unknown
        if 0 < (covered if type(covered) is int else 0):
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
            if (not isinstance(raw_amt, bool) and _number(raw_amt) and raw_amt >= 0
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
                if isinstance(raw_rate, bool) or not _number(raw_rate) or raw_rate <= 0:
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
    standby_outcomes = {'snapshot_only', 'scheduled_idle', 'market_closed', 'paused'}
    if is_weekend:
        standby_outcomes.add('not_run')
    any_filled = False
    total_fills = 0
    fill_count_exact = True
    any_pending = False
    blocked_count = 0
    unconfirmed_count = 0
    all_closed_standby = bool(groups) and is_weekend
    for (platform, uid), bindings in groups:
        account_fact = facts.get((platform, uid), {})
        rows = [
            row for binding, _ in bindings
            for row in runs_by_key.get((platform, uid, binding['target_id'], binding['strategy_profile']), ())
        ]
        orders = account_fact.get('orders') or []
        fills = account_fact.get('fills') or []
        row_fills = [row.fill_count for row in rows if _known_count(row, 'fill') and row.fill_count > 0]
        if fills:
            any_filled = True
            total_fills += len(fills)
        elif row_fills:
            any_filled = True
            total_fills += sum(row_fills)
        elif any(getattr(row, 'fill_count', None) is None and getattr(row, 'order_count', 0) for row in rows):
            fill_count_exact = False
        active_orders = [
            o for o in orders
            if _order_status(o) not in {'cancelled', 'canceled', 'rejected', 'expired', 'filled'}
        ]
        if active_orders or (not orders and any(_known_count(row, 'order') and row.order_count > 0 for row in rows)):
            any_pending = True
        group_blocked = any(_execution_blocked(row) for row in rows)
        if group_blocked:
            blocked_count += 1
        all_non_trading_standby = all(
            binding.get('snapshot_only') is True or outcome in standby_outcomes
            for binding, outcome in bindings
        )
        if not all_non_trading_standby:
            all_closed_standby = False
        group_unconfirmed = False
        if not all_non_trading_standby:
            for binding, outcome in bindings:
                if binding.get('snapshot_only') is True or outcome in standby_outcomes:
                    continue
                matched = runs_by_key.get((platform, uid, binding['target_id'], binding['strategy_profile']), ())
                if outcome in {'missing', 'read_failed', 'invalid'} or not matched:
                    group_unconfirmed = True
                    break
                if any(
                    _execution_unconfirmed(row)
                    or (not _known_count(row, 'fill') and not _confirmed_zero_order_no_action(row))
                    for row in matched
                ):
                    group_unconfirmed = True
                    break
        if group_unconfirmed and not group_blocked:
            unconfirmed_count += 1

    if any_filled:
        if fill_count_exact and total_fills > 0:
            text = f'Trades recorded ({total_fills} fills)'
        else:
            text = 'Trades recorded'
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
    if missing_snapshots - fx_missing > 0:
        remaining = missing_snapshots - fx_missing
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
    groups = []
    seen = {}
    for binding, outcome in zip(expected, outcomes):
        key = (binding['platform_id'], binding['opaque_account_uid'])
        if key not in seen:
            seen[key] = []
            groups.append((key, seen[key]))
        seen[key].append((binding, outcome))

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
    if attention:
        header = '⚠️ Attention'
        lines.extend(('', header))
        omitted = 0
        for index, item in enumerate(attention):
            bullet = '• ' + item
            remaining = len(attention) - index - 1
            if _units('\n'.join([*lines, bullet, f'{remaining + 1} more attention item(s) omitted'])) <= max_units:
                lines.append(bullet)
            else:
                omitted = len(attention) - index
                break
        if omitted:
            lines.append(f'{omitted} more attention item(s) omitted')
    while lines and _units('\n'.join(lines)) > max_units:
        lines.pop()
    return '\n'.join(lines)


def render_portfolio_daily_unavailable(day, locale):
    title = f'📊 Daily Report · {day} (UTC+8)'
    detail = 'Report unavailable; check real-time alerts or the console'
    return '\n'.join((title, detail))

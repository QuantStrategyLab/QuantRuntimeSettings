"""Amounts, quantities, holdings and balances as lines of the account digest."""
from __future__ import annotations

import math
import re
from datetime import datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

from notification_snapshot.unified_contract import SGT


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


# Notes and states are rendered from attributes carried by the input records.
_POSITION_ORIGIN_NOTES = {'account_opening_gift': 'account-opening gift'}


def _snapshot_label(stamp, window):
    label = 'Snapshot ' + stamp.astimezone(SGT).strftime('%Y-%m-%d %H:%M UTC+8')
    if stamp >= window.start:
        return label
    hours = int((window.end - stamp).total_seconds() // 3600)
    return f"{label} ({hours} hour{'' if hours == 1 else 's'} before the cutoff, earlier than the reporting window)"


def _holding_rows(holdings, caps):
    unknown = 'unknown'
    raw_holding_lines = []
    is_crypto_only = bool(holdings)
    for holding in holdings:
        symbol, asset = holding.get('symbol'), holding.get('asset_type')
        # Older LongBridge snapshots tagged every position returned by the
        # stock-positions endpoint as stock, including US option contracts.
        if (caps.get('normalize_stock_option_symbol') and asset == 'stock'
                and isinstance(symbol, str) and re.fullmatch(
                    r'[A-Z0-9]{1,6}[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])[CP][0-9]{4,8}\.US', symbol)):
            asset = 'option'
        if str(asset or '').lower() != 'crypto':
            is_crypto_only = False
        line = (f"{_symbol(symbol, unknown, asset_type=asset)} "
                f"{_quantity(holding.get('quantity'), asset, unknown)}")
        note = _POSITION_ORIGIN_NOTES.get(holding.get('origin'))
        if note:
            line += f' ({note})'
        raw_holding_lines.append(line)
    width = 2 if is_crypto_only and len(raw_holding_lines) > 6 else 1
    return raw_holding_lines, width


def _holding_lines(holdings, caps, empty, holding_stamp_label):
    holding_label = '📦 Holdings: ' + ('' if holdings else empty)
    raw_holding_lines, width = _holding_rows(holdings, caps)
    holding_lines = []
    for index in range(0, len(raw_holding_lines), width):
        group = raw_holding_lines[index:index + width]
        holding_lines.append((' · '.join(group), len(group)))
    inline_holdings = 0
    if len(holding_lines) == 1:
        single_line, inline_holdings = holding_lines.pop()
        holding_label += single_line
    elif holding_lines and holding_stamp_label:
        holding_label = '📦 Holdings'
    if holding_stamp_label:
        holding_label += ' · ' + holding_stamp_label
    return holding_label.rstrip(), holding_lines, inline_holdings


def _account_snapshots(account_fact, window):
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
    return sorted(snapshots, key=lambda pair: pair[0], reverse=True)


def _snapshot_holdings(snapshots, caps, asset_stamp, window):
    empty = 'not obtained'
    for stamp, snapshot in snapshots:
        holdings = snapshot.get('holdings') or []
        if snapshot.get('holdings_complete') is True:
            empty = 'No holdings'
        elif caps.get('supports_no_stocks_flag') and snapshot.get('no_stocks') is True:
            empty = 'No stock positions'
        elif snapshot.get('no_spot_earn') is True:
            empty = 'No spot or flexible Earn holdings'
        elif not holdings:
            continue
        stamp_label = _snapshot_label(stamp, window) if stamp != asset_stamp else ''
        return holdings, empty, stamp_label
    return [], empty, ''


def _run_assets(rows):
    unknown = 'unknown'
    reported_assets, stamp_label, holdings = 'not obtained', '', []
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
    return reported_assets, stamp_label, holdings


def _account_assets(rows, account_fact, caps, window):
    unknown, not_obtained = 'unknown', 'not obtained'
    snapshots = _account_snapshots(account_fact, window)
    equity, stamp_label = unknown, ''
    if snapshots:
        asset_stamp = None
        for stamp, snapshot in snapshots:
            equity = _balance_money(snapshot.get('equity'), snapshot.get('equity_currency'), unknown)
            if equity != unknown:
                asset_stamp = stamp
                stamp_label = _snapshot_label(stamp, window)
                break
        holdings, empty, holding_stamp_label = _snapshot_holdings(snapshots, caps, asset_stamp, window)
        reported_assets = equity if equity != unknown else not_obtained
    else:
        reported_assets, stamp_label, holdings = _run_assets(rows)
        empty, holding_stamp_label = not_obtained, ''
    asset_line = '💰 Total assets: ' + reported_assets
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
    lines = [asset_line]
    lines.extend(_settled_cash_lines(account_fact, caps))
    label, holdings, inline = _holding_lines(holdings, caps, empty, holding_stamp_label)
    lines.append(label)
    snapshot_label = 'Account' if equity != unknown or wallet else 'Holdings'
    return lines, holdings, inline, snapshot_label, bool(snapshots)


def _settled_cash_lines(account_fact, caps):
    unknown, not_obtained = 'unknown', 'not obtained'
    lines = []
    cash = account_fact.get('settled_cash')
    if caps.get('supports_settled_cash') or cash:
        value = not_obtained
        if cash:
            currency = str(cash.get('currency') or 'USD')
            amount = _format_money_amount(cash.get('amount'), unknown)
            if amount != unknown:
                value = f"{currency} {amount} · Flex statement {cash['statement_date']}"
        lines.append('Settled cash: ' + value)
    return lines

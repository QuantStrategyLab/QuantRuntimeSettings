"""Return, coverage and caveat wording for the portfolio daily digest (pure, no I/O). English only."""
from __future__ import annotations

import math
import re
from collections.abc import Mapping
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from display_names import display_name

_DATE = re.compile(r'\d{4}-\d{2}-\d{2}')


def _is_number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _short_date(value):
    return value[5:] if isinstance(value, str) and _DATE.fullmatch(value) else None


def portfolio_pct(value, unknown, *, signed=True):
    if not _is_number(value):
        return unknown
    quantized = Decimal(str(value)).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    if quantized == 0:
        return '0.00%'
    if signed and quantized > 0:
        return f'+{quantized:.2f}%'
    return f'{quantized:.2f}%'


def portfolio_balance_lines(portfolio_context):
    """One line of balances per platform in the accounts' own currencies, or nothing."""
    rows = portfolio_context.get('platform_balances') if isinstance(portfolio_context, Mapping) else None
    platforms = {}
    for row in rows if isinstance(rows, list) else []:
        platform, currency, amount = (row.get(k) for k in ('platform', 'currency', 'amount')) if isinstance(
            row, Mapping) else (None, None, None)
        if (isinstance(platform, str) and re.fullmatch('[a-z]{2,20}', platform)
                and isinstance(currency, str) and re.fullmatch('[A-Z]{3,4}', currency) and _is_number(amount)):
            platforms.setdefault(platform, []).append(f'{currency} {amount:,.2f}')
    parts = [display_name('platforms', platform, 'en', fallback=platform.capitalize()) + ' ' + ', '.join(amounts)
             for platform, amounts in platforms.items()]
    return ['🏦 Accounts: ' + ' · '.join(parts)] if parts else []


def return_icon(ctx):
    r1d = ctx.get('return_1d_pct')
    if _is_number(r1d) and r1d < 0:
        return '📉'
    return '📈'


def coverage_suffix(ctx, covered, total):
    """Coverage note: covered/total when accounts are missing, plus how many covered accounts are stale."""
    stale = ctx.get('stale_accounts')
    stale = stale if type(stale) is int and stale > 0 else 0
    if not (type(covered) is int and type(total) is int) or (covered >= total and not stale):
        return ''
    note = f'{covered}/{total} covered'
    return f' ({note}, {stale} of them not updated for over 36 h)' if stale else f' ({note})'


def fx_missing_count(ctx):
    count = ctx.get('fx_missing_accounts')
    return count if type(count) is int and count > 0 else 0


def fx_missing_text(count):
    return f'{count} non-USD account(s) excluded: FX rate unavailable'


def _observation_is_old(ctx, business_day):
    as_of = ctx.get('return_1d_as_of')
    return (isinstance(business_day, str) and _DATE.fullmatch(business_day) is not None
            and isinstance(as_of, str) and _DATE.fullmatch(as_of) is not None and as_of < business_day)


def delayed_data_text(ctx, business_day):
    """Attention line when a trading day's return data is older than the business day (late, not closed)."""
    if ctx.get('business_day_is_session') is not True or not _observation_is_old(ctx, business_day):
        return None
    stale = ctx.get('stale_accounts')
    if type(stale) is int and stale > 0:
        return f'Data delayed: {stale} account(s) not updated for over 36 h'
    return f'Data delayed: latest observation {_short_date(ctx.get("return_1d_as_of"))}'


def _day_return_text(ctx, unknown, business_day):
    text = portfolio_pct(ctx.get('return_1d_pct'), unknown, signed=True)
    if text == unknown:
        return text
    as_of = _short_date(ctx.get('return_1d_as_of'))
    if as_of is None:
        return text
    session = ctx.get('business_day_is_session')
    if _observation_is_old(ctx, business_day) and isinstance(session, bool):
        # The console resolves the XNYS calendar; without that answer the day return is shown plainly.
        label = 'Data delayed' if session else 'Market closed'
        return f'{label} (last session {as_of}: {text})'
    since = _short_date(ctx.get('return_1d_from'))
    if since:
        return f'{text} ({as_of}, since {since})'
    return f'{text} ({as_of})'


def _month_return_text(ctx, unknown):
    text = portfolio_pct(ctx.get('return_30d_pct'), unknown, signed=True)
    start = _short_date(ctx.get('history_start'))
    if text == unknown and start:
        return f'History under 30 days (since {start})'
    return text


def _drawdown_text(ctx, unknown):
    text = portfolio_pct(ctx.get('drawdown_pct'), unknown, signed=False)
    if text != unknown and ctx.get('drawdown_flow_incomplete') is True:
        text += ' (cash flows not fully adjusted; for reference only)'
    return text


def portfolio_return_line(portfolio_context, business_day=None):
    ctx = portfolio_context if isinstance(portfolio_context, Mapping) else {}
    unknown = 'N/A'
    parts = [f'1D {_day_return_text(ctx, unknown, business_day)}', f'30D {_month_return_text(ctx, unknown)}']
    dd = _drawdown_text(ctx, unknown)
    if dd != unknown:
        parts.append(f'Drawdown {dd}')
    return return_icon(ctx) + ' Return: ' + ' · '.join(parts)


def _bookings(report):
    items = []
    for key in ('deposit', 'withdrawal'):
        amount = report.get(key)
        if _is_number(amount) and amount > 0:
            items.append(f'{key} ${amount:,.2f}')
    count = report.get('manual_trades')
    if type(count) is int and count > 0:
        items.append(f'{count} manual trade' + ('s' if count != 1 else ''))
    return ['Booked ' + ' · '.join(items)] if items else []


def _net_line(report):
    index = report.get('index')
    mix = report.get('mix')
    start = report.get('start')
    weight = report.get('weight')
    earned = report.get('earned')
    label = f'Since {start}' if _short_date(start) else 'Since start'
    net = portfolio_pct((index - 1) * 100, 'Unavailable') if _is_number(index) else 'Unavailable'
    if _is_number(earned):
        net += f' (${earned:,.2f})'
    comparison = 'mix unavailable'
    if _is_number(weight) and 0 < weight < 1 and _is_number(mix):
        comparison = f'{weight:.0%} QQQ / {1-weight:.0%} SHY {portfolio_pct((mix - 1) * 100, "Unavailable")}'
    return f'{label} net {net} vs {comparison}'


def _weekly_mark(report):
    mark = report.get('weekly')
    if not isinstance(mark, Mapping) or mark.get('date') != report.get('session'):
        return []
    dollars, pp = mark.get('dollars'), mark.get('pp')
    if not _is_number(dollars) or not _is_number(pp):
        return []
    verdict = 'ahead' if pp >= 0 else 'behind'
    return [f'Weekly check · {verdict} vs mix since start · USD {dollars:+,.2f} · {pp:+.2f} pp']


def _never_started(report):
    """The console knows the members of the LIVE book, and there are none."""
    return type(report.get('accounts')) is int and report['accounts'] == 0 and report.get('value') is None


def portfolio_headlines(context, business_day):
    report = context.get('report') if isinstance(context, Mapping) else None
    if not isinstance(report, Mapping) or _never_started(report):
        return []
    date = report.get('as_of')
    value = report.get('value')
    total = 'LIVE total unavailable'
    if _short_date(date) and _is_number(value):
        prefix = 'LIVE' if date == report.get('session') else 'LIVE delayed'
        total = f'{prefix} ${value:,.2f} USD · {date}'
    dd = report.get('drawdown')
    distance = portfolio_pct(100 * dd, 'Unavailable', signed=False) if _is_number(dd) else 'Unavailable'
    level = report.get('level')
    if level not in ('normal', 'one third', 'two thirds', 'full', 'second stage (15% tier)', 'ended'):
        level = 'Unavailable'
    book = report.get('book')
    if book not in ('full', 'simplified'):
        book = 'Unavailable'
    lines = [total, _net_line(report), f'Below peak {distance} · Pilot {level} · Book {book}']
    if report.get('session') == business_day:
        lines.extend(_bookings(report))
        lines.extend(_weekly_mark(report))
    return lines


NOTHING_TO_DO = '✅ Nothing to do'


def _valid_accounts(context):
    rows = context.get('accounts') if isinstance(context, Mapping) else None
    return [row for row in (rows if isinstance(rows, list) else [])
            if isinstance(row, Mapping) and re.fullmatch('[a-z][a-z0-9_-]{0,39}', str(row.get('platform')))
            and row.get('kind') in ('live', 'idle', 'paper')]


def _base_currency(context):
    code = str(context.get('base_currency') or 'USD').upper()
    return code if re.fullmatch('[A-Z]{3,4}', code) else 'USD'


def _account_line(row, business_day, base):
    name = display_name('platforms', row['platform'], 'en', fallback=row['platform'].capitalize())
    if re.fullmatch('[A-Za-z0-9-]{2,32}', str(row.get('name') or '')):
        name += ' ' + row['name']
    currency, amount, converted = row.get('currency'), row.get('amount'), row.get('base_amount')
    known = _is_number(amount) and re.fullmatch('[A-Z]{3,4}', str(currency))
    text = f'{name} {currency} {amount:,.2f}' if known else f'{name}: no balance available'
    if known and currency != base:
        text += f' (≈ {base} {converted:,.2f})' if _is_number(converted) else ' (no exchange rate)'
    if row['kind'] == 'idle':
        text += ' · not traded'
    seen = row.get('date')
    if known and _short_date(seen) and seen < str(business_day):
        text += f' · as of {_short_date(seen)}'
    return text


def account_lines(context, business_day):
    """Every account on its own line; the total holds all real accounts, traded or not. PAPER stays apart."""
    rows = _valid_accounts(context)
    real = [row for row in rows if row['kind'] != 'paper']
    if not rows:
        return []
    base = _base_currency(context)
    valued = [row['base_amount'] for row in real if _is_number(row.get('base_amount'))]
    total = f'{base} {sum(valued):,.2f}' if valued else 'Unavailable'
    if valued and len(valued) < len(real):
        total += f' ({len(real) - len(valued)} of {len(real)} accounts missing)'
    lines = [f'💰 All accounts: {total}'] if real else []
    lines += ['• ' + _account_line(row, business_day, base) for row in real]
    paper = [{**row, 'kind': 'live'} for row in rows if row['kind'] == 'paper']
    if paper:
        lines += [*([''] if lines else []), '🧪 PAPER accounts (not in the total)']
        lines += ['• ' + _account_line(row, business_day, base) for row in paper]
    return lines


def _weekday(business_day):
    try:
        return date.fromisoformat(business_day).strftime('%a ')
    except (TypeError, ValueError):
        return ''


def account_layout(context, business_day, risk_line, trading_text):
    """The report body once the console supplies every account; empty with an older console."""
    accounts = account_lines(context, business_day)
    if not accounts:
        return []
    results = portfolio_headlines(context, business_day)
    if not results and any(_is_number(context.get(key)) for key in ('return_1d_pct', 'return_30d_pct')):
        results = [portfolio_return_line(context, business_day)]
        if any(row['kind'] == 'idle' for row in _valid_accounts(context)):
            results = [results[0].replace(' Return: ', ' Return (traded accounts): ', 1)]
    if context.get('risk_tier') not in (None, '', 'inactive') and 'Unavailable' not in risk_line:
        results.append(risk_line)
    return [f'📊 Daily Report · {_weekday(business_day)}{business_day} (UTC+8)', '', *accounts, '', *results,
            '🔁 Trading: ' + trading_text]


def _units(lines):
    """Telegram counts UTF-16 code units."""
    return len('\n'.join(lines).encode('utf-16-le')) // 2


def fit_report(lines, attention, max_units):
    """Join the report. A long account list gives way to the warnings, never the other way round."""
    lines = list(lines)
    more = '… more in the console'
    budget = max_units - (max_units // 4 if attention else 0)
    if _units(lines) > budget:
        while lines and _units([*lines, more]) > budget:
            lines.pop()
        lines.append(more)
    if attention:
        lines.extend(('', '⚠️ Attention'))
    for index, item in enumerate(attention):
        omitted = f'{len(attention) - index} more attention item(s) omitted'
        if _units([*lines, '• ' + item, omitted]) > max_units:
            lines.append(omitted)
            break
        lines.append('• ' + item)
    while lines and _units(lines) > max_units:
        lines.pop()
    return '\n'.join(lines)

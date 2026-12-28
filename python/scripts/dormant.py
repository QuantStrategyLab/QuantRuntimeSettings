"""Display-only dormant roster. No account or target identifiers enter the report."""
from __future__ import annotations

import re
from datetime import datetime
from decimal import InvalidOperation

from account_daily_digest import _format_money_amount
from display_names import display_name


def target_groups(config, context=None):
    groups = {}
    for name, intent in config.get('targets', {}).items():
        platform, _, key = name.partition('.')
        groups.setdefault(platform, {})[key] = intent.get('desired_state') == 'dormant'
    observations = (context or {}).get('dormant')
    if isinstance(observations, list):
        for entry in observations:
            if not isinstance(entry, dict) or entry.get('all_paused') is not True:
                continue
            platform = entry.get('platform')
            if not isinstance(platform, str) or not platform:
                continue
            existing = groups.get(platform)
            if existing:
                for key in list(existing):
                    existing[key] = True
            else:
                groups[platform] = {'*': True}
    return groups


def is_dormant(binding, groups):
    platform = binding['platform_id']
    targets = groups.get(platform, {})
    for field in ('runtime_status_target_id', 'target_id'):
        key = str(binding.get(field, '')).removeprefix(platform + '.').removeprefix(platform + '/')
        if key in targets:
            return targets[key]
    # A private alias cannot shrink coverage on a platform with mixed intent.
    return bool(targets) and all(targets.values())


def _amount(value, currency):
    if not isinstance(currency, str) or not re.fullmatch('[A-Z]{3,4}', currency):
        return None
    if not re.fullmatch(r'-?\d{1,22}(?:\.\d+)?', str(value)):
        return None
    try:
        amount = _format_money_amount(value, None)
    except InvalidOperation:
        return None
    return f'{currency} {amount}' if amount else None


def _candidate_values(platform, facts):
    values = []
    for (pid, _), account in facts.items():
        if pid != platform:
            continue
        snapshots = sorted(account['snapshots'], key=lambda item: datetime.fromisoformat(item['as_of']), reverse=True)
        for item in snapshots:
            amount = _amount(item['equity'], item['equity_currency'])
            if amount:
                values.append(amount)
                break
    return values


def _context_values(entry, count):
    navs = entry.get('last_nav')
    if not isinstance(navs, list):
        return []
    return [amount for nav in navs[:count] if isinstance(nav, dict)
            if (amount := _amount(nav.get('amount'), nav.get('currency')))]


def _is_paper_key(key):
    return str(key or '').strip().lower() == 'paper'


def is_paper_binding(binding):
    if not isinstance(binding, dict):
        return False
    for field in ('broker_environment', 'account_scope', 'account_label'):
        if str(binding.get(field) or '').strip().lower() == 'paper':
            return True
    platform = str(binding.get('platform_id') or '').strip().lower()
    for field in ('runtime_status_target_id', 'target_id'):
        raw = str(binding.get(field) or '').strip().lower()
        key = raw.removeprefix(platform + '.').removeprefix(platform + '/')
        if key == 'paper' or raw.endswith(('.paper', '/paper')):
            return True
    return False


def _dormant_count(targets):
    return sum(1 for key, active in targets.items() if active and not _is_paper_key(key))


def _dormant_platforms(groups, by_platform):
    counted = [(platform, _dormant_count(targets)) for platform, targets in groups.items()]
    platforms = [(platform, count) for platform, count in counted if count]
    seen = {platform for platform, _ in platforms}
    for platform, entry in by_platform.items():
        count = entry.get('count')
        if platform not in seen and type(count) is int and count > 0:
            platforms.append((platform, count))
    return platforms


def dormant_lines(groups, context, facts):
    observations = (context or {}).get('dormant')
    by_platform = {entry['platform']: entry for entry in observations
                   if isinstance(entry, dict) and isinstance(entry.get('platform'), str)
                   } if isinstance(observations, list) else {}
    labels, drift = [], []
    for platform, count in _dormant_platforms(groups, by_platform):
        label = display_name('platforms', platform, 'en', fallback=platform.capitalize())
        entry = by_platform.get(platform, {})
        values = _context_values(entry, count) or _candidate_values(platform, facts)
        name = label + (f' ({count})' if count > 1 else '')
        if values:
            name += ' · last NAV ' + ' / '.join(values[:count])
        labels.append(name)
        conflicts = entry.get('drift_count')
        if type(conflicts) is int and conflicts > 0:
            noun = 'target' if conflicts == 1 else 'targets'
            drift.append(f'⚠️ {label} runtime drift · Review {conflicts} dormant {noun}')
    # With one line per account the parked accounts are already in the report.
    listed = bool((context or {}).get('accounts'))
    return [*([] if listed else ['Dormant: ' + ', '.join(labels)]), *drift] if labels else []

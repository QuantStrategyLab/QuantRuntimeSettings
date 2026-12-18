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


def dormant_lines(groups, context, facts):
    observations = (context or {}).get('dormant')
    by_platform = {entry['platform']: entry for entry in observations
                   if isinstance(entry, dict) and isinstance(entry.get('platform'), str)
                   } if isinstance(observations, list) else {}
    labels, drift = [], []
    platforms = []
    seen = set()
    for platform, targets in groups.items():
        count = sum(targets.values())
        if count:
            platforms.append((platform, count))
            seen.add(platform)
    for platform, entry in by_platform.items():
        if platform in seen:
            continue
        count = entry.get('count')
        if type(count) is int and count > 0:
            platforms.append((platform, count))
    for platform, count in platforms:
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
    return ['Dormant: ' + ', '.join(labels), *drift] if labels else []

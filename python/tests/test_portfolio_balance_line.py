"""Balances per platform in the portfolio daily report (synthetic values)."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))

import account_daily_digest as digest  # noqa: E402

PAYLOAD = SimpleNamespace(business_day='2026-12-23', locale='en', runs=[])
TOTAL = {'total_equity': 500.0, 'currency': 'USD', 'covered_accounts': 3, 'total_accounts': 3}


def _render(**context):
    return digest.render_portfolio_daily(PAYLOAD, [], [], portfolio_context={**TOTAL, **context}).split('\n')


class PortfolioBalanceLineTests(unittest.TestCase):
    def test_balances_follow_the_total(self):
        lines = _render(platform_balances=[
            {'platform': 'longbridge', 'currency': 'HKD', 'amount': 3567},
            {'platform': 'longbridge', 'currency': 'SGD', 'amount': 0.82},
            {'platform': 'ibkr', 'currency': 'USD', 'amount': 42.29},
        ])
        at = lines.index('💰 Equity: USD 500.00')
        self.assertEqual(lines[at + 1], '🏦 Accounts: LongBridge HKD 3,567.00, SGD 0.82 · IBKR USD 42.29')

    def test_missing_or_malformed_balances_add_no_line(self):
        for bad in (None, 'x', [None], [{'platform': 'ibkr/u1', 'currency': 'USD', 'amount': 1}],
                    [{'platform': 'ibkr', 'currency': 'usd', 'amount': 1}],
                    [{'platform': 'ibkr', 'currency': 'USD', 'amount': float('nan')}]):
            with self.subTest(bad=bad):
                self.assertFalse([line for line in _render(platform_balances=bad) if 'Accounts:' in line])

    def test_an_earlier_complete_session_is_labelled_as_delayed(self):
        lines = _render(return_1d_pct=1.5, return_1d_as_of='2026-12-22', business_day_is_session=True)
        self.assertTrue(any('1D Data delayed (last session 12-22: +1.50%)' in line for line in lines), lines)


if __name__ == '__main__':
    unittest.main()

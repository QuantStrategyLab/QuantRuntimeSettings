"""Synthetic daily reports for mixed runtime intent and receipt coverage."""
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import cloud_run_daily_digest as app
from test_portfolio_daily_digest import DAY, _binding, _candidate, _configuration, _platform_config


class DormantDigestTests(unittest.TestCase):
    def setUp(self):
        self.live = _binding()
        self.parked = _binding('schwab', 'private-alias', 'legacy')
        self.expected = [self.live, self.parked]
        self.config = {**_platform_config(self.expected), 'targets': {
            'schwab.primary': {'desired_state': 'dormant'},
            'longbridge.hk': {'desired_state': 'dormant'},
            'longbridge.sg': {'desired_state': 'dormant'},
            'longbridge.paper': {'desired_state': 'dormant'},
        }}

    def report(self, rows, outcomes, template='portfolio', **options):
        cfg = _configuration(expected=self.expected, template_version=template, portfolio_context={}, endpoint='')
        env = {'QRS_UNIFIED_NOTIFICATION_ENABLED': 'true', 'DIGEST_EXPECTED_TARGETS_JSON': json.dumps(self.expected)}
        with patch.dict(os.environ, env, clear=True):
            return app._report(cfg, rows, outcomes, DAY, self.config, **options)

    def test_stale_missing_and_fresh_dormant_accounts_do_not_change_coverage(self):
        live = _candidate(self.live, 1234)
        parked = _candidate(self.parked, 9000)
        for template in ('account', 'portfolio'):
            for outcome in ('missing', 'stale', 'present'):
                with self.subTest(template=template, outcome=outcome):
                    rows = [live, parked] if outcome == 'present' else [live]
                    stale = [parked] if outcome == 'stale' else []
                    text, coverage = self.report(rows, ['present', outcome], template, stale_observations=stale)
                    self.assertEqual(coverage, 'complete')
                    self.assertEqual(text.count('Dormant: Schwab'), 1)
                    self.assertIn('LongBridge (2)', text)
                    self.assertNotRegex(text, r'private-alias|unconfirmed|stale|⚠️|1/2|10,234')
                    if outcome != 'missing':
                        self.assertIn('last NAV USD 9,000.00', text)
                    if template == 'portfolio':
                        self.assertIn('Equity: USD 1,234.00', text)

    def test_balances_stay_when_nothing_is_active(self):
        self.expected = [self.parked]
        context = {'dormant': [], 'accounts': [{'platform': 'schwab', 'kind': 'idle', 'currency': 'USD', 'amount': 90,
                                                'base_amount': 90, 'date': DAY}]}
        text, _ = self.report([], ['missing'], portfolio_context=context)
        self.assertEqual(text.splitlines()[2:], [
            '💰 All accounts: USD 90.00', '• Schwab USD 90.00 · not traded', '',
            '🔁 Trading: No strategy trades real money yet', '', '✅ Nothing to do'])
        never = {'accounts': 0, 'value': None, 'session': DAY}
        text, _ = self.report([], ['missing'], portfolio_context={**context, 'report': never})
        self.assertNotRegex(text, 'LIVE|Unavailable')
        # A LIVE book that cannot be read stays visible, and so do warnings.
        unread = {**context, 'report': {**never, 'accounts': None}, 'attention_items': [
            {'kind': 'credential_expiry', 'days_remaining': 5}]}
        text, _ = self.report([], ['missing'], portfolio_context=unread)
        self.assertIn('LIVE total unavailable', text)
        self.assertIn('Trading: See the LIVE lines above\n\n⚠️ Attention\n• 1 credential expires in 5 days', text)
        self.assertNotIn('Nothing to do', text)
        text, _ = self.report([], ['missing'], 'account', portfolio_context=context)
        self.assertIn('Dormant: ', text)

    def test_legacy_worker_total_cannot_reintroduce_dormant_accounts(self):
        context = {'total_accounts': 6, 'covered_accounts': 1, 'stale_accounts': 1,
                   'total_equity': 999, 'currency': 'USD'}
        text, coverage = self.report([_candidate(self.live, 100)], ['present', 'missing'], portfolio_context=context)
        self.assertEqual(coverage, 'complete')
        self.assertIn('Equity: USD 100.00', text)
        self.assertNotRegex(text, r'999|1/6|stale|missing|unconfirmed')

    def test_every_account_has_a_line_and_counts_in_the_total(self):
        def row(platform, kind, amount=None, currency='USD', usd=None, date=DAY):
            base = {'platform': platform, 'kind': kind}
            return base if amount is None else {**base, 'currency': currency, 'amount': amount, 'date': date,
                                                **({'base_amount': usd} if usd is not None else {})}
        accounts = [row('longbridge', 'live', 1000, 'HKD', 128.5), row('ibkr', 'live', 42.3, usd=42.3),
                    row('firstrade', 'idle', 84.47, usd=84.47, date='2020-01-02'),
                    row('ibkr', 'paper', 2000, usd=2000), row('longbridge', 'paper'), row('Bad/uid', 'live', 5, usd=5)]
        context = {'dormant': [], 'accounts': accounts, 'risk_tier': 'inactive', 'total_equity': 170.8,
                   'currency': 'USD', 'covered_accounts': 2, 'total_accounts': 2}
        text, _ = self.report([_candidate(self.live, 100)], ['present', 'missing'], portfolio_context=context)
        lines = text.splitlines()
        self.assertRegex(lines[0], r'^📊 Daily Report · [A-Z][a-z]{2} \d{4}-\d\d-\d\d \(UTC\+8\)$')
        self.assertEqual(lines[2:10], [
            '💰 All accounts: USD 255.27',
            '• LongBridge HKD 1,000.00 (≈ USD 128.50)',
            '• IBKR USD 42.30',
            '• Firstrade USD 84.47 · not traded · as of 01-02',
            '',
            '🧪 PAPER accounts (not in the total)',
            '• IBKR USD 2,000.00',
            '• LongBridge: no balance available',
        ])
        self.assertEqual(lines[-1], '✅ Nothing to do')
        self.assertNotRegex(text, r'Dormant|Risk tier|Return|Bad|N/A')

        # Any configured platform and base currency works; nothing is tied to known brokers.
        other = {**context, 'base_currency': 'EUR', 'accounts': [row('new-broker2', 'live', 10, 'USD', 9)]}
        text, _ = self.report([_candidate(self.live, 100)], ['present', 'missing'], portfolio_context=other)
        self.assertIn('All accounts: EUR 9.00\n• New-broker2 USD 10.00 (≈ EUR 9.00)', text)

        context['accounts'] = [*accounts, row('schwab', 'idle')]
        context['dormant'] = [{'platform': 'schwab', 'count': 1, 'drift_count': 1}]
        context['return_1d_pct'] = 1.5
        text, _ = self.report([_candidate(self.live, 100)], ['present', 'missing'], portfolio_context=context)
        self.assertIn('USD 255.27 (1 of 4 accounts missing)', text)
        self.assertIn('• Schwab: no balance available · not traded', text)
        self.assertIn('📈 Return (traded accounts): 1D +1.50%', text)
        self.assertIn('Schwab runtime drift', text)
        self.assertNotRegex(text, 'Dormant|Nothing to do')

    def test_drift_is_one_actionable_item_and_not_a_coverage_gap(self):
        context = {'dormant': [{'platform': 'schwab', 'count': 1, 'drift_count': 1,
                                'last_nav': [{'currency': 'USD', 'amount': '45.60'}]}]}
        for template in ('portfolio', 'account'):
            text, coverage = self.report([_candidate(self.live, 100)], ['present', 'missing'], template,
                                         portfolio_context=context)
            self.assertEqual(coverage, 'complete')
            self.assertEqual(text.count('runtime drift'), 1)
            self.assertIn('Dormant: Schwab · last NAV USD 45.60', text)
            self.assertNotRegex(text, r'missing|stale|unconfirmed')

    def test_non_dormant_failures_remain_visible_on_a_mixed_platform(self):
        self.config['targets']['schwab.legacy'] = {}
        for outcome in ('missing', 'stale'):
            text, coverage = self.report([_candidate(self.live, 100)], ['present', outcome])
            self.assertEqual(coverage, 'partial')
            self.assertIn('1/2 covered', text)
            self.assertIn('1 execution status(es) unconfirmed', text)
            self.assertIn('1 account snapshot(s) missing', text)

    def test_no_active_target_makes_no_trade_or_equity_claim(self):
        self.expected = [self.parked]
        text, coverage = self.report([], ['missing'])
        self.assertEqual(coverage, 'unavailable')
        self.assertIn('Dormant: Schwab', text)
        self.assertNotRegex(text, r'No trades|Equity|⚠️|missing|unconfirmed')

    def test_managed_console_paused_platform_is_quiet_via_worker_context(self):
        self.config['targets'] = {
            'schwab.primary': {'desired_state': 'managed'},
            'longbridge.hk': {'desired_state': 'managed'},
        }
        context = {
            'total_accounts': 1, 'covered_accounts': 1, 'total_equity': 100.0, 'currency': 'USD',
            'dormant': [{
                'platform': 'schwab', 'count': 1, 'drift_count': 0, 'all_paused': True,
                'last_nav': [{'currency': 'USD', 'amount': '50.00'}],
            }],
        }
        text, coverage = self.report([_candidate(self.live, 100)], ['present', 'missing'], portfolio_context=context)
        self.assertEqual(coverage, 'complete')
        self.assertIn('Equity: USD 100.00', text)
        self.assertIn('Dormant: Schwab · last NAV USD 50.00', text)
        self.assertNotRegex(text, r'missing|stale|unconfirmed|1/2')

    def test_paper_dormant_account_is_excluded_from_dormant_label_and_last_nav(self):
        paper = {**_binding('longbridge', 'lb-paper-uid', 'paper'), 'runtime_status_target_id': 'longbridge.paper'}
        self.expected = [self.live, paper]
        self.config['targets'] = {'longbridge.paper': {'desired_state': 'dormant'}}
        paper_row = _candidate(paper, 602842.94)
        text, coverage = self.report([_candidate(self.live, 895.51), paper_row], ['present', 'present'])
        self.assertEqual(coverage, 'complete')
        self.assertIn('Equity: USD 895.51', text)
        self.assertNotIn('Dormant:', text)
        self.assertNotIn('602,842.94', text)

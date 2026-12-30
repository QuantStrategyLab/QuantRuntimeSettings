"""Synthetic end-of-session messages."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from account_daily_digest import _portfolio_risk_line, render_portfolio_daily
from portfolio_digest_text import account_lines, fit_report
from unified_daily_digest import _units


class PortfolioReportTests(unittest.TestCase):
    def render(self, limit=4096, **changes):
        day = '2026-03-27'
        report = dict(session=day, as_of=day, start='2026-03-26', value=130, earned=10, index=1.1,
                      mix=1.035, weight=0.35, drawdown=0, level='one third', book='simplified',
                      deposit=30, withdrawal=10, manual_trades=1)
        report.update(changes)
        context = dict(report=report, total_equity=9000, currency='USD', return_1d_pct=90,
                       risk_tier='balanced', exposure_pct=65, risk_state='normal')
        payload = SimpleNamespace(business_day=day, runs=[])
        return render_portfolio_daily(payload, [], [], portfolio_context=context, max_units=limit)

    def test_every_loss_limit_names_its_own_mix(self):
        self.assertIn('vs 30% QQQ / 70% SHY +3.50%', self.render(weight=0.3))
        self.assertIn('vs mix unavailable', self.render(weight=None))

    def test_loss_limit_is_named_in_percent(self):
        self.assertIn('Largest bearable loss: 25% (Exposure 65%', _portfolio_risk_line(
            {'risk_tier': 'loss_limit_25', 'exposure_pct': 65}))
        self.assertIn('Unavailable', _portfolio_risk_line({'risk_tier': 'loss_limit_50'}))

    def test_long_account_list_never_hides_a_warning(self):
        lines = ['title', *(f'account {i}: $1' for i in range(500))]
        text = fit_report(lines, ['1 credential expired'], 1000)
        self.assertLessEqual(len(text), 1000)
        self.assertTrue(text.startswith('title'))
        self.assertIn('… more in the console', text)
        self.assertTrue(text.endswith('⚠️ Attention\n• 1 credential expired'))

    def test_only_verified_total_and_performance_are_shown(self):
        text = self.render()
        self.assertEqual(text.splitlines()[1:5], [
            'LIVE $130.00 USD · 2026-03-27',
            'Since 2026-03-26 net +10.00% ($10.00) vs 35% QQQ / 65% SHY +3.50%',
            'Below peak 0.00% · Pilot one third · Book simplified',
            'Booked deposit $30.00 · withdrawal $10.00 · 1 manual trade',
        ])
        self.assertIn('Configured risk tier: Balanced (Exposure 65% · Normal)', text)
        self.assertNotIn('9,000', text)
        self.assertNotIn('90.00%', text)
        for limit in (1, 50, 210, 3850, 4096):
            self.assertLessEqual(_units(self.render(limit)), limit)

    def test_the_accounts_stay_visible_beside_the_core_results(self):
        report = dict(session='2026-03-27', as_of='2026-03-27', value=130, index=1.1, level='full', book='full')
        context = dict(report=report, accounts=[
            dict(platform='schwab', kind='idle', currency='USD', amount=50, base_amount=50, date='2026-03-27')])
        text = render_portfolio_daily(SimpleNamespace(business_day='2026-03-27', runs=[]), [], [],
                                      portfolio_context=context)
        self.assertIn('All accounts: USD 50.00\n• Schwab USD 50.00 · not traded', text)
        self.assertIn('LIVE $130.00 USD', text)

    def test_accounts_of_one_broker_are_told_apart(self):
        row = dict(platform='longbridge', kind='idle', currency='USD', amount=5, base_amount=5, date='2026-03-27')
        text = '\n'.join(account_lines(dict(accounts=[
            dict(row, name='SG'), dict(row, name='HK'), dict(row, name='x\n<b>')]), '2026-03-27'))
        self.assertIn('• LongBridge SG USD 5.00', text)
        self.assertIn('• LongBridge HK USD 5.00', text)
        self.assertIn('• LongBridge USD 5.00', text)
        self.assertNotIn('<b>', text)

    def test_weekly_check_only_on_the_mark_date(self):
        weekly = dict(date='2026-03-27', dollars=-3.5, pp=-1.5)
        self.assertIn('behind vs mix since start · USD -3.50 · -1.50 pp', self.render(weekly=weekly))
        self.assertNotIn('Weekly', self.render(weekly=weekly, session='2026-03-26'))

    def test_missing_evidence_and_old_close(self):
        text = self.render(as_of='2026-03-26', level='unavailable', book=None, mix=None,
                           index=None, drawdown=None, earned=None, session='2026-03-26')
        self.assertIn('2026-03-26', text)
        self.assertIn('net Unavailable vs mix unavailable', text)
        self.assertIn('Pilot Unavailable · Book Unavailable', text)
        self.assertNotIn('Booked', text)
        self.assertIn('LIVE delayed', self.render(as_of='2026-03-26'))
        self.assertIn('LIVE total unavailable', self.render(as_of=None, value=None))

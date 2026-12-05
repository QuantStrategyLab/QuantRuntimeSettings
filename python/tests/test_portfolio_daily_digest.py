"""Unit tests for the final-state bilingual portfolio daily digest renderer."""
from __future__ import annotations

import json
import os
import sys
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / 'scripts'
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import account_daily_digest as digest  # noqa: E402
import cloud_run_daily_digest as app  # noqa: E402


def _binding(platform='ibkr', uid='acct-1', target='target-1', strategy='v2-core', *, snapshot_only=False):
    row = {
        'platform_id': platform,
        'opaque_account_uid': uid,
        'target_id': target,
        'strategy_profile': strategy,
        'candidate_slot': f'{platform}-{uid}',
    }
    if snapshot_only:
        row['snapshot_only'] = True
    return row


def _run(platform='ibkr', uid='acct-1', target='target-1', strategy='v2-core', *,
         order_count=0, fill_count=0, execution_mode='live', blocked=False,
         execution_status='ok_no_order', fill_count_status='known', order_count_status='known'):
    return SimpleNamespace(
        platform_id=platform,
        opaque_account_uid=uid,
        target_id=target,
        strategy_profile=strategy,
        execution_mode=execution_mode,
        order_count=order_count,
        order_count_status=order_count_status,
        fill_count=fill_count,
        fill_count_status=fill_count_status,
        execution_status='blocked' if blocked else execution_status,
        gate_state='blocked' if blocked else 'allowed',
        blocked=blocked,
        block_reason='fuse_halt' if blocked else '',
        rebalance_conclusion='blocked' if blocked else '',
        signal_summary='',
        status='blocked' if blocked else 'ok',
        outcome='blocked' if blocked else 'no_trade',
        reason_code='fuse_halt' if blocked else '',
        degraded=False,
        unconfirmed=False,
    )


class PortfolioDailyDigestTests(unittest.TestCase):
    def test_steady_state_zh_and_en_contain_no_account_ids_or_holdings(self):
        expected = [_binding('ibkr', 'U00000001', 't-1', 'semiconductor')]
        outcomes = ['present']
        facts = {
            ('ibkr', 'U00000001'): {
                'snapshots': [{
                    'equity': 50180.0,
                    'equity_currency': 'USD',
                    'holdings': [{'symbol': 'SCHD', 'quantity': 100, 'asset_type': 'etf'}],
                }],
                'orders': [],
                'fills': [],
            }
        }
        ctx = {
            'risk_tier': 'BALANCED_COMPOUNDING',
            'exposure_pct': 65,
            'risk_state': 'normal',
            'return_1d_pct': 0.48,
            'return_30d_pct': 3.18,
            'drawdown_pct': -1.2,
        }
        for locale, expected_lines in (
            ('zh', [
                '每日日报 · 2026-12-04（UTC+8）',
                '风险等级  平衡档（有效暴露 65% · 正常）',
                '总资产    USD 50,180.00',
                '收益率    日 +0.48%｜30日 +3.18%｜回撤 -1.20%',
                '今日交易  无交易',
            ]),
            ('en', [
                'Daily Report · 2026-12-04 (UTC+8)',
                'Risk Tier  Balanced (Exposure 65% · Normal)',
                'Equity     USD 50,180.00',
                'Return     1D +0.48% | 30D +3.18% | Drawdown -1.20%',
                'Trading    No trades',
            ]),
        ):
            payload = SimpleNamespace(
                business_day='2026-12-04',
                locale=locale,
                runs=[_run('ibkr', 'U00000001', 't-1', 'semiconductor')],
            )
            rendered = digest.render_portfolio_daily(
                payload, expected, outcomes, facts=facts, portfolio_context=ctx
            )
            self.assertEqual(rendered.splitlines(), expected_lines)
            self.assertNotIn('U00000001', rendered)
            self.assertNotIn('SCHD', rendered)
            self.assertNotIn('IBKR', rendered)
            self.assertNotIn('需要关注', rendered)
            self.assertNotIn('[Attention]', rendered)

    def test_fills_and_attention_items_render_cleanly_in_both_languages(self):
        expected = [
            _binding('ibkr', 'acct-1', 't-1', 'v2-core'),
            _binding('schwab', 'acct-2', 't-2', 'v2-core'),
        ]
        outcomes = ['present', 'present']
        facts = {
            ('ibkr', 'acct-1'): {
                'snapshots': [{'equity': 50180.0, 'equity_currency': 'USD'}],
                'orders': [{'id': 'o1', 'status': 'filled'}],
                'fills': [{'id': 'f1', 'order_id': 'o1'}, {'id': 'f2', 'order_id': 'o1'}],
            },
            ('schwab', 'acct-2'): {
                'snapshots': [],
                'orders': [],
                'fills': [],
            },
        }
        ctx = {
            'risk_tier': 'CAPITAL_PRESERVATION',
            'exposure_pct': 35,
            'risk_state': 'derisking',
            'return_1d_pct': -0.25,
            'return_30d_pct': 1.1,
            'attention_items': [{'kind': 'credential_expiry', 'days_remaining': 10}],
        }
        zh_payload = SimpleNamespace(
            business_day='2026-12-04',
            locale='zh',
            runs=[
                _run('ibkr', 'acct-1', 't-1', 'v2-core', order_count=1, fill_count=2),
                _run('schwab', 'acct-2', 't-2', 'v2-core'),
            ],
        )
        zh_text = digest.render_portfolio_daily(zh_payload, expected, outcomes, facts=facts, portfolio_context=ctx)
        self.assertIn('风险等级  保守档（有效暴露 35% · 降险）', zh_text)
        self.assertIn('总资产    USD 50,180.00（覆盖 1/2）', zh_text)
        self.assertIn('今日交易  有交易（2 笔）', zh_text)
        self.assertIn('【需要关注】', zh_text)
        self.assertIn('• 1 项资产快照未更新', zh_text)
        self.assertIn('• 1 项凭据剩余 10 天到期', zh_text)
        self.assertNotIn('acct-1', zh_text)
        self.assertNotIn('acct-2', zh_text)

        en_payload = SimpleNamespace(business_day='2026-12-04', locale='en', runs=zh_payload.runs)
        en_text = digest.render_portfolio_daily(en_payload, expected, outcomes, facts=facts, portfolio_context=ctx)
        self.assertIn('Risk Tier  Conservative (Exposure 35% · De-risking)', en_text)
        self.assertIn('Equity     USD 50,180.00 (1/2 covered)', en_text)
        self.assertIn('Trading    Trades recorded (2 fills)', en_text)
        self.assertIn('[Attention]', en_text)
        self.assertIn('• 1 account snapshot(s) missing', en_text)
        self.assertIn('• 1 credential expires in 10 days', en_text)

    def test_mixed_currency_fails_closed_without_fx_and_converts_with_fx(self):
        expected = [
            _binding('ibkr', 'acct-usd', 't-1', 'core', snapshot_only=True),
            _binding('longbridge', 'acct-hkd', 't-2', 'core', snapshot_only=True),
        ]
        outcomes = ['snapshot_only', 'snapshot_only']
        facts = {
            ('ibkr', 'acct-usd'): {'snapshots': [{'equity': 100.0, 'equity_currency': 'USD'}]},
            ('longbridge', 'acct-hkd'): {'snapshots': [{'equity': 780.0, 'equity_currency': 'HKD'}]},
        }
        payload = SimpleNamespace(business_day='2026-12-04', locale='zh', runs=[])
        no_fx = digest.render_portfolio_daily(payload, expected, outcomes, facts=facts, portfolio_context={})
        self.assertIn('风险等级  未启用', no_fx)
        self.assertIn('总资产    未知', no_fx)
        self.assertIn('收益率    日 未知｜30日 未知', no_fx)
        self.assertIn('今日交易  无交易', no_fx)

        with_fx = digest.render_portfolio_daily(
            payload, expected, outcomes, facts=facts,
            portfolio_context={'base_currency': 'USD', 'fx_to_base': {'HKD': 0.128205}},
        )
        self.assertIn('总资产    ≈ USD 200.00', with_fx)

    def test_attention_truncates_cleanly_within_max_units(self):
        expected = [_binding('ibkr', 'acct-1', 't-1', 'core', snapshot_only=True)]
        payload = SimpleNamespace(business_day='2026-12-04', locale='en', runs=[])
        ctx = {
            'risk_tier': 'balanced',
            'attention_items': [{'en': f'Notice number {i} requires check', 'zh': f'提醒 {i}'} for i in range(40)],
        }
        rendered = digest.render_portfolio_daily(
            payload, expected, ['snapshot_only'], facts={}, portfolio_context=ctx, max_units=420
        )
        self.assertLessEqual(len(rendered), 420)
        self.assertIn('more attention item(s) omitted', rendered)

    def test_cloud_run_configuration_and_report_wire_portfolio_template(self):
        expected = [_binding('ibkr', 'synthetic-acct', 'synthetic-target', 'synthetic-strategy', snapshot_only=True)]
        env = {
            'QRS_UNIFIED_NOTIFICATION_ENABLED': 'true',
            'DIGEST_DELIVERY_ENABLED': 'false',
            'DIGEST_DEADLINE_ALERT_ENABLED': 'true',
            'DIGEST_EXPECTED_TARGETS_JSON': json.dumps(expected),
            'DIGEST_SCHEDULER_JOB_NAME': 'projects/example-proj/locations/us-central1/jobs/daily-digest',
            'DIGEST_RECIPIENT_SCOPE': 'synthetic',
            'DIGEST_CUTOVER_REPORT_DATE': '2026-12-01',
            'QSL_NOTIFY_LANG': 'zh',
            'DIGEST_TEMPLATE_VERSION': 'portfolio',
            'DIGEST_PORTFOLIO_CONTEXT_JSON': json.dumps({
                'risk_tier': 'balanced',
                'exposure_pct': 65,
                'risk_state': 'normal',
                'total_equity': 50000,
                'currency': 'USD',
                'return_1d_pct': 0.0,
                'return_30d_pct': 2.5,
            }),
        }
        with patch.dict(os.environ, env, clear=True):
            cfg = app.Configuration.from_environment()
        self.assertEqual(cfg.template_version, 'portfolio')
        text, coverage = app._report(cfg, [], ['snapshot_only'], '2026-12-04', None)
        self.assertEqual(coverage, 'complete')
        self.assertIn('每日日报 · 2026-12-04（UTC+8）', text)
        self.assertIn('风险等级  平衡档（有效暴露 65% · 正常）', text)
        self.assertIn('总资产    USD 50,000.00', text)
        self.assertIn('收益率    日 0.00%｜30日 +2.50%', text)
        self.assertIn('今日交易  无交易', text)
        self.assertNotIn('synthetic-acct', text)

        with patch.dict(os.environ, {**env, 'DIGEST_TEMPLATE_VERSION': 'unknown'}, clear=True):
            with self.assertRaisesRegex(ValueError, 'digest_template_version_invalid'):
                app.Configuration.from_environment()

    def test_blocked_and_unconfirmed_runs_surface_in_trading_and_attention(self):
        expected = [
            _binding('ibkr', 'acct-b', 't-1', 'core'),
            _binding('schwab', 'acct-u', 't-2', 'core'),
        ]
        payload = SimpleNamespace(
            business_day='2026-12-04',
            locale='zh',
            runs=[
                _run('ibkr', 'acct-b', 't-1', 'core', blocked=True),
                _run('schwab', 'acct-u', 't-2', 'core', fill_count=None, fill_count_status='unknown'),
            ],
        )
        facts = {
            ('ibkr', 'acct-b'): {'snapshots': [{'equity': 1000.0, 'equity_currency': 'USD'}]},
            ('schwab', 'acct-u'): {'snapshots': [{'equity': 2000.0, 'equity_currency': 'USD'}]},
        }
        rendered = digest.render_portfolio_daily(payload, expected, ['present', 'present'], facts=facts)
        self.assertIn('总资产    USD 3,000.00', rendered)
        self.assertIn('今日交易  交易状态待核实', rendered)
        self.assertIn('• 1 项策略触发风控拦截', rendered)
        self.assertIn('• 1 项执行状态未确认', rendered)
        self.assertNotIn('acct-b', rendered)
        self.assertNotIn('acct-u', rendered)

    def test_unavailable_fallback_is_bilingual(self):
        zh = digest.render_portfolio_daily_unavailable('2026-12-04', 'zh')
        en = digest.render_portfolio_daily_unavailable('2026-12-04', 'en')
        self.assertIn('每日日报 · 2026-12-04（UTC+8）', zh)
        self.assertIn('即时告警', zh)
        self.assertIn('Daily Report · 2026-12-04 (UTC+8)', en)
        self.assertIn('real-time alerts', en)


if __name__ == '__main__':
    unittest.main()

"""Cloud Run delivery tests use synthetic rows, clocks, storage and transport."""
import hashlib
import io
import json
import os
import sys
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from http.client import IncompleteRead
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import cloud_run_daily_digest as app
from account_daily_digest import render_account_daily
from daily_digest_notify import DailyDigestInput
from project_digest_display_roster import (
    BINDING_FIELDS,
    CONFIG_IDENTITY_FIELDS,
    project_display_roster,
)
from test_daily_digest_ux import config
from test_notification_consolidation import candidate

try:
    import jsonschema
except ImportError:  # pragma: no cover - dependency is present in the digest test environment.
    jsonschema = None

NOW = datetime.fromisoformat('2026-10-16T07:00:00+08:00')
JOB = 'projects/synthetic/locations/synthetic/jobs/daily-digest'
HEADERS = {'X-CloudScheduler-JobName': JOB, 'X-CloudScheduler-ScheduleTime': NOW.isoformat()}
ROW = candidate()
EXPECTED = [{**{key: ROW[key] for key in app.IDENTITY}, 'candidate_slot': 'synthetic-slot'}]


class MemoryStore:
    def __init__(self, rows=None):
        self.rows = rows if rows is not None else {'schwab/2026-10-15/synthetic-slot.json': {'runs': [ROW]}}
        self.records, self.lock = {}, threading.Lock()
        self.unreadable = set()
        self.fail_finish = False

    def candidate(self, key, timeout):
        if key in self.unreadable:
            raise app.StoreUnavailable()
        return self.rows.get(key)

    def reserve(self, key, record):
        with self.lock:
            if key in self.records:
                return False, self.records[key]
            self.records[key] = dict(record)
            return True, 1

    def finish(self, key, generation, record):
        if self.fail_finish:
            raise app.StoreUnavailable()
        self.records[key] = dict(record)

    def delivery(self, key):
        return self.records.get(key)


class CloudRunDigestTests(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(os.environ, {'QRS_UNIFIED_NOTIFICATION_ENABLED': 'true'}, clear=True)
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.configuration = app.Configuration(EXPECTED, JOB, 'synthetic', '2026-10-16', False, 'zh')
        self.store, self.sent = MemoryStore(), []
        self.now = NOW

    def send(self, text):
        self.sent.append(text)
        return 123

    def run_request(self, *, preview=False, headers=None, configuration=None, sender=None, platform_config=None):
        return app.execute(headers or HEADERS, configuration or self.configuration, self.store,
                           sender or self.send, preview=preview, now=lambda: self.now,
                           platform_config=platform_config or config(EXPECTED))

    def enable(self):
        from dataclasses import replace
        return replace(self.configuration, enabled=True)

    def test_report_lists_unbound_platforms_without_reading_them(self):
        platform_config = {**config(EXPECTED), 'platforms': {'qmt': {}}}
        read = self.store.candidate

        def only_bound_candidate(key, timeout):
            self.assertEqual(key, 'schwab/2026-10-15/synthetic-slot.json')
            return read(key, timeout)

        self.store.candidate = only_bound_candidate
        self.run_request(configuration=self.enable(), platform_config=platform_config)
        text = self.sent[0]
        self.assertIn('未接入日报来源：IBKR、LongBridge、Binance、Firstrade、QMT', text)
        self.assertNotIn('管理站汇总平台数据', text)
        self.assertEqual(text.count('🏦 '), 1)

    def test_report_omits_not_configured_unbound_platforms(self):
        platform_config = {
            **config(EXPECTED),
            'platforms': {
                'qmt': {'deployment': {'runtime_model': 'not_configured', 'live_configured': False}},
            },
        }
        self.run_request(configuration=self.enable(), platform_config=platform_config)
        text = self.sent[0]
        self.assertIn('未接入日报来源：IBKR、LongBridge、Binance、Firstrade', text)
        self.assertNotIn('QMT', text)
        self.assertNotIn('管理站汇总平台数据', text)

    def test_binance_snapshot_shows_holdings_and_keeps_trade_counts_unknown(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'binance', 'snapshot_only': True,
                   'account_label': 'Binance'}
        cfg = replace(self.enable(), expected=[binding],
                      binance_snapshot_endpoint='https://console.example' + app.BINANCE_SNAPSHOT_PATH,
                      binance_snapshot_token='synthetic-read-only-token-for-tests')
        response = {'ok': True, 'business_day': '2026-10-15', 'as_of': '2026-10-15T16:00:00Z',
                    'account_key': binding['opaque_account_uid'], 'target_id': binding['target_id'],
                    'holdings': [{'asset': 'BTC', 'quantity': '0.0125'}, {'asset': '币', 'quantity': '1.5'},
                                 {'asset': 'A' * 128, 'quantity': '3'}]}
        with patch.object(app.urllib.request, 'build_opener') as opener:
            opener.return_value.open.return_value = io.BytesIO(json.dumps(response).encode())
            self.run_request(configuration=cfg, platform_config=config([binding]))
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual(request.full_url, cfg.binance_snapshot_endpoint + '?business_day=2026-10-15&include_valuation=1')
            self.assertEqual(request.get_header('User-agent'), 'QSL-Daily-Digest/1.0')
            self.assertIsNone(opener.call_args.args[0].redirect_request(None, None, 302, None, None, None))
        text, = self.sent
        self.assertIn('🏦 Binance · 账户 · 账户快照', text)
        self.assertIn('仅核实持仓快照，交易情况未知', text)
        self.assertIn('BTC 0.0125', text)
        self.assertIn('币 1.5', text)
        self.assertIn('A' * 128 + ' 3', text)
        self.assertNotIn('提交订单 未知｜成交回报 未知', text)
        self.assertNotIn('仅列已核实持仓', text)
        self.assertNotIn('策略未运行', text)

    def test_binance_empty_spot_and_earn_snapshot_preserves_scope_caveat(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'binance', 'snapshot_only': True}
        response = {
            'ok': True, 'business_day': '2026-10-15', 'as_of': '2026-10-15T16:00:00Z',
            'account_key': binding['opaque_account_uid'], 'target_id': binding['target_id'],
            'holdings': [],
        }
        for locale, expected_text, forbidden in (
            ('zh', '无现货与活期理财持仓', '持仓：空仓'),
            ('en', 'No spot or flexible Earn holdings', 'No holdings'),
        ):
            with self.subTest(locale=locale), patch.object(app.urllib.request, 'build_opener') as opener:
                self.store, self.sent = MemoryStore(), []
                cfg = replace(self.enable(), locale=locale, expected=[binding],
                              binance_snapshot_endpoint='https://console.example' + app.BINANCE_SNAPSHOT_PATH,
                              binance_snapshot_token='synthetic-read-only-token-for-tests')
                opener.return_value.open.return_value = io.BytesIO(json.dumps(response).encode())
                self.run_request(configuration=cfg, platform_config=config([binding]))
                text, = self.sent
                self.assertIn(expected_text, text)
                self.assertNotIn(forbidden, text)

    def test_sub_cent_fill_price_keeps_precision_while_equity_rounds_to_cents(self):
        key = next(iter(self.store.rows))
        snapshot = {
            'as_of': '2026-10-16T05:10:00+08:00',
            'equity': 30.137374132,
            'equity_currency': 'USD',
            'holdings_scope': 'account',
            'holdings_complete': True,
            'holdings': [],
        }
        fill = {
            'id': 'sub-cent-fill',
            'order_id': 'sub-cent-order',
            'symbol': 'SHIB',
            'side': 'buy',
            'quantity': 1000,
            'asset_type': 'crypto',
            'price': 0.0042,
            'currency': 'USD',
            'occurred_at': '2026-10-16T05:00:00+08:00',
        }
        row = {**ROW, 'order_count': 1, 'fill_count': 1,
               'account_daily_facts': {'fills': [fill], 'snapshots': [snapshot]}}
        row.pop('notification_event')
        self.store, self.sent = MemoryStore({key: {'runs': [row]}}), []
        self.run_request(configuration=self.enable())
        text, = self.sent
        self.assertIn('SHIB 1,000 @ USD 0.0042', text)
        self.assertIn('总资产：USD 30.14', text)

    def test_binance_wallet_valuation_is_dated_and_separate_from_holdings(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'binance', 'snapshot_only': True}
        cfg = replace(self.enable(), expected=[binding],
                      binance_snapshot_endpoint='https://console.example' + app.BINANCE_SNAPSHOT_PATH,
                      binance_snapshot_token='synthetic-read-only-token-for-tests')
        valuation = {'amount': '25.5', 'currency': 'USDT', 'as_of': '2026-10-15T15:59:00Z'}
        response = {'ok': True, 'business_day': '2026-10-15', 'as_of': '2026-10-15T16:00:00Z',
                    'account_key': binding['opaque_account_uid'], 'target_id': binding['target_id'],
                    'holdings': [{'asset': 'BTC', 'quantity': '0.0125'}]}
        for change, expected in (({}, '钱包估值（券商返回范围）：USDT 25.50 · 快照 2026-10-15 23:59'),
                                 ({'amount': '1234.12345678901234567890123456789'},
                                  '钱包估值（券商返回范围）：USDT 1,234.12'),
                                 ({'currency': 'USD'}, '总资产：未取得'),
                                 ({'as_of': '2026-10-15T16:00:01Z'}, '总资产：未取得')):
            with self.subTest(change=change), patch.object(app.urllib.request, 'build_opener') as opener:
                self.store, self.sent = MemoryStore(), []
                opener.return_value.open.return_value = io.BytesIO(json.dumps({
                    **response, 'wallet_valuation': {**valuation, **change},
                }).encode())
                self.run_request(configuration=cfg, platform_config=config([binding]))
                text, = self.sent
                self.assertIn(expected, text)
                self.assertIn('BTC 0.0125', text)
                self.assertNotIn('提交订单 未知｜成交回报 未知', text)

    def test_binance_receipts_show_verified_runs_without_claiming_daily_totals(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'binance', 'snapshot_only': True,
                   'receipt_candidate': True, 'strategy_profile': 'crypto_live_pool_rotation'}
        cfg = replace(self.enable(), expected=[binding],
                      binance_snapshot_endpoint='https://console.example' + app.BINANCE_SNAPSHOT_PATH,
                      binance_snapshot_token='synthetic-read-only-token-for-tests')
        response = {'ok': True, 'business_day': '2026-10-15', 'as_of': '2026-10-15T16:00:00Z',
                    'account_key': binding['opaque_account_uid'], 'target_id': binding['target_id'],
                    'holdings': [{'asset': 'BTC', 'quantity': '0.0125'}],
                    'wallet_valuation': {'amount': '25.5', 'currency': 'USDT', 'as_of': '2026-10-15T15:59:00Z'}}
        row = {k: v for k, v in ROW.items() if k != 'notification_event'}
        row.update({name: binding[name] for name in app.IDENTITY})
        row.update(status='ok', execution_status='no_action', execution_mode='live')
        key = 'binance/2026-10-15/synthetic-slot.json'
        for archived, verified in ((row, True), ({**row, 'target_id': 'wrong-target'}, False)):
            with self.subTest(verified=verified), patch.object(app.urllib.request, 'build_opener') as opener:
                self.store, self.sent = MemoryStore({key: {'runs': [archived]}}), []
                opener.return_value.open.return_value = io.BytesIO(json.dumps(response).encode())
                self.run_request(configuration=cfg, platform_config=config([binding]))
                text, = self.sent
                self.assertIn('钱包估值（券商返回范围）：USDT 25.50', text)
                self.assertNotIn('提交订单 未知｜成交回报 未知', text)
                self.assertEqual('已核实 1/1 轮无交易' in text, verified)

    def test_binance_snapshot_rejects_wrong_account_or_out_of_window(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'binance', 'snapshot_only': True}
        cfg = replace(self.configuration, expected=[binding],
                      binance_snapshot_endpoint='https://console.example' + app.BINANCE_SNAPSHOT_PATH,
                      binance_snapshot_token='synthetic-read-only-token-for-tests')
        valid = {'ok': True, 'business_day': '2026-10-15', 'as_of': '2026-10-15T16:00:00Z',
                 'account_key': binding['opaque_account_uid'], 'target_id': binding['target_id'],
                 'holdings': []}
        for fields in ({'account_key': 'wrong-account'}, {'as_of': '2026-10-15T22:00:00Z'}):
            with self.subTest(fields=fields), patch.object(app.urllib.request, 'build_opener') as opener:
                opener.return_value.open.return_value = io.BytesIO(json.dumps({**valid, **fields}).encode())
                with self.assertRaises(ValueError):
                    app._binance_snapshot(cfg, binding, '2026-10-15', 20)

    def test_missing_binance_credentials_do_not_block_existing_accounts(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'binance', 'snapshot_only': True}
        expected = [*EXPECTED, binding]
        cfg = replace(self.enable(), expected=expected)
        self.run_request(configuration=cfg, platform_config=config(expected))
        text, = self.sent
        self.assertIn('🏦 Schwab', text)
        self.assertIn('🏦 Binance', text)
        self.assertIn('报告读取失败', text)

    def test_incomplete_binance_http_body_does_not_block_other_accounts(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'binance', 'snapshot_only': True}
        expected = [*EXPECTED, binding]
        cfg = replace(self.enable(), expected=expected,
                      binance_snapshot_endpoint='https://console.example' + app.BINANCE_SNAPSHOT_PATH,
                      binance_snapshot_token='synthetic-read-only-token-for-tests')
        with patch.object(app.urllib.request, 'build_opener') as opener:
            response = opener.return_value.open.return_value.__enter__.return_value
            response.read.side_effect = IncompleteRead(b'{')
            self.run_request(configuration=cfg, platform_config=config(expected))
        text, = self.sent
        self.assertIn('🏦 Schwab', text)
        self.assertIn('报告读取失败', text)

    def test_filled_orders_count_distinct_orders_and_preserve_unknown_totals(self):
        key = next(iter(self.store.rows))
        fill = {'order_id': 'synthetic-order', 'occurred_at': '2026-10-15T22:00:00+08:00'}
        fills = [{**fill, 'id': 'synthetic-fill-a'}, {**fill, 'id': 'synthetic-fill-b'}]
        row = {**ROW, 'order_count': 1, 'fill_count': 2}
        row.pop('notification_event')
        for records, count in ((fills, '已见 1 笔，总数未知'), (fills[:1], '已见 1 笔，总数未知'), ([], '未知')):
            with self.subTest(records=len(records)):
                self.store = MemoryStore({key: {'runs': [
                    {**row, 'account_daily_facts': {'fills': records}},
                ]}})
                self.sent = []
                self.run_request(configuration=self.enable())
                text = self.sent[0]
                self.assertIn('成交回报 2笔', text)
                self.assertIn(f'成交订单 {count}', text)
                self.assertNotIn('synthetic-order', text)

    def test_report_keeps_execution_and_evidence_failures_distinct(self):
        key = next(iter(self.store.rows))
        row = {**ROW, 'execution_status': 'blocked', 'evidence_persistence_status': 'persistence_failed',
               'evidence_delivery_status': 'delivery_failed'}
        self.store = MemoryStore({key: {'runs': [row]}})
        self.run_request(configuration=self.enable())
        text = self.sent[0]
        self.assertIn('执行已拦截', text)
        self.assertIn('证据留存失败', text)
        self.assertIn('证据传递失败', text)

    def test_schwab_confirmed_risk_block_keeps_run_scope(self):
        row = {**ROW, 'status': 'alert', 'execution_status': 'blocked',
               'order_count': None, 'fill_count': None,
               'block_reason': {'reason_code': 'strategy_risk_rejected',
                                'order_submitted_this_run': False}}
        row.pop('notification_event')
        self.store.rows[next(iter(self.store.rows))] = {'runs': [row]}
        self.run_request(configuration=self.enable())
        text, = self.sent
        self.assertIn('策略风控拦截 · 本轮 0 单', text)
        self.assertNotIn('执行异常', text)
        self.assertIn('提交订单 未知｜成交回报 未知', text)

    def test_platform_order_and_longbridge_snapshot_do_not_depend_on_roster_order(self):
        from dataclasses import replace

        longbridge = {**EXPECTED[0], 'platform_id': 'longbridge', 'account_label': 'HK'}
        fact = {k: longbridge[k] for k in app.IDENTITY}
        fact.update(business_day=ROW['business_day'], actually_ran=False,
                    account_daily_facts={'snapshots': [{
                        'as_of': '2026-10-16T05:55:00+08:00',
                        'equity': 250, 'equity_currency': 'HKD', 'holdings_scope': 'stocks_only',
                        'holdings': [
                            {'symbol': 'AAPL261120C345000.US', 'quantity': -1, 'asset_type': 'stock'},
                            {'symbol': 'SYN.US', 'quantity': 3, 'asset_type': 'stock'},
                        ],
                    }]})
        self.store.rows['longbridge/2026-10-15/synthetic-slot.json'] = {'runs': [fact]}
        self.run_request(configuration=replace(self.enable(), expected=[longbridge, *EXPECTED]))
        text, = self.sent
        self.assertLess(text.index('🏦 Schwab'), text.index('🏦 LongBridge'))
        self.assertIn('仅核实账户快照，交易情况未知', text)
        self.assertIn('AAPL261120C345000.US -1张', text)
        self.assertIn('SYN.US 3股', text)
        self.assertNotIn('空仓', text)

    def test_legacy_reported_assets_retain_unknown_snapshot_time(self):
        key = next(iter(self.store.rows))
        self.store = MemoryStore({key: {'runs': [
            {**ROW, 'equity': 250, 'equity_currency': 'USD', 'as_of': NOW.isoformat()},
        ]}})
        self.run_request(configuration=self.enable())
        self.assertIn('总资产：USD 250.00 · 快照时间未知', self.sent[0])
        self.assertIn('持仓：未取得', self.sent[0])

    def test_account_snapshot_keeps_independently_verified_fields(self):
        position = {'symbol': 'TQQQ', 'asset_type': 'etf', 'quantity': 3}
        snapshot = {'as_of': '2026-10-16T05:10:00+08:00', 'equity': 250,
                    'equity_currency': 'USD', 'holdings_scope': 'account',
                    'holdings_complete': True, 'holdings': [position]}
        cases = (
            ({'equity_currency': None}, ('总资产：未取得', 'TQQQ 3股'), ('USD 250.00',)),
            ({'holdings': None}, ('总资产：USD 250.00', '持仓：未取得'), ('空仓',)),
            ({'holdings': [position, {'symbol': 'BOXX'}]},
             ('总资产：USD 250.00', '持仓：TQQQ 3股'), ('空仓',)),
        )
        for changes, included, excluded in cases:
            with self.subTest(changes=changes):
                key = 'schwab/2026-10-15/synthetic-slot.json'
                row = {**ROW, 'account_daily_facts': {'snapshots': [{**snapshot, **changes}]}}
                self.store, self.sent = MemoryStore({key: {'runs': [row]}}), []
                status, result = self.run_request(configuration=self.enable())
                self.assertEqual((status, result['delivery']), (200, 'accepted'))
                self.assertIn('2026-10-16 05:10 UTC+8', self.sent[0])
                for part in included:
                    self.assertIn(part, self.sent[0])
                for part in excluded:
                    self.assertNotIn(part, self.sent[0])

    def test_ibkr_empty_stock_snapshot_does_not_claim_full_account_empty(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'ibkr'}
        configuration = replace(self.enable(), expected=[binding])
        key = f"ibkr/{ROW['business_day']}/{binding['candidate_slot']}.json"
        snapshot = {'as_of': '2026-10-16T05:10:00+08:00',
                    'holdings_scope': 'stocks_only', 'holdings': []}
        for complete, label in ((True, '持仓：无股票持仓'), (False, '持仓：未取得')):
            with self.subTest(complete=complete):
                row = {**ROW, 'platform_id': 'ibkr', 'account_daily_facts': {
                    'snapshots': [{**snapshot, 'holdings_complete': complete}],
                }}
                row.pop('notification_event')
                self.store, self.sent = MemoryStore({key: {'runs': [row]}}), []
                self.run_request(configuration=configuration)
                self.assertIn(label, self.sent[0])
                self.assertNotIn('持仓：空仓', self.sent[0])

    def test_ibkr_account_report_reads_cash_without_changing_run_coverage(self):
        from dataclasses import replace
        binding = {**EXPECTED[0], 'platform_id': 'ibkr'}
        configuration = replace(self.enable(), expected=[binding])
        key = f"ibkr/{ROW['business_day']}/{binding['candidate_slot']}.json"
        snapshot = {'as_of': (NOW - timedelta(hours=2)).isoformat(),
                    'equity': 250, 'equity_currency': 'USD',
                    'holdings': [{'symbol': 'TQQQ', 'quantity': 3, 'asset_type': 'etf'}]}
        row = {**ROW, 'platform_id': 'ibkr', 'fill_count': None,
               'account_daily_facts': {'snapshots': [snapshot]}}
        row.pop('notification_event')
        cash_key = f"ibkr/flex-cash/{binding['candidate_slot']}.json"
        cash = {'schema_version': 'ibkr_digest_settled_cash.v1', 'currency': 'USD', 'amount': '0.00',
                'statement_date': '2026-10-14', 'target_id': binding['target_id'],
                'opaque_account_uid': binding['opaque_account_uid']}
        self.store = MemoryStore({key: {'runs': [row]}, cash_key: cash})
        read = self.store.candidate

        def ordinary_candidate(requested, timeout):
            self.assertIn(requested, (key, cash_key))
            return read(requested, timeout)

        self.store.candidate = ordinary_candidate
        self.assertEqual(self.run_request(configuration=configuration)[1]['delivery'], 'accepted')
        self.assertEqual(self.run_request(configuration=configuration)[1]['delivery'], 'duplicate')
        self.now = NOW + timedelta(minutes=30)
        headers = {**HEADERS, 'X-CloudScheduler-ScheduleTime': self.now.isoformat()}
        self.store.candidate = lambda *args: self.fail('deadline check read financial inputs')
        self.assertEqual(self.run_request(configuration=configuration, headers=headers)[1]['delivery'], 'confirmed')
        self.assertEqual(len(self.sent), 1)
        self.assertIn('总资产：USD 250.00', self.sent[0])
        self.assertIn('已结算现金：USD 0.00 · Flex 结单 2026-10-14', self.sent[0])
        self.assertIn('TQQQ 3股', self.sent[0])
        self.assertIn('成交回报 未知', self.sent[0])
        self.assertNotIn('成交回报 0笔', self.sent[0])

    def test_ibkr_cash_rejects_wrong_identity_future_date_and_non_decimal(self):
        binding = {**EXPECTED[0], 'platform_id': 'ibkr'}
        cash = {'schema_version': 'ibkr_digest_settled_cash.v1', 'currency': 'USD', 'amount': '-12.34',
                'statement_date': '2026-10-15', 'target_id': binding['target_id'],
                'opaque_account_uid': binding['opaque_account_uid']}
        for change in ({'opaque_account_uid': 'different'}, {'target_id': 'different'},
                       {'statement_date': '2026-10-16'}, {'amount': '1e4'}, {'currency': 'HKD'}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                app._ibkr_settled_cash({**cash, **change}, binding, '2026-10-15')

    def test_locale_variants_are_normalized_at_the_production_boundary(self):
        from dataclasses import replace
        for locale, expected in (("zh", "zh"), ("zh-CN", "zh"), (" ZH_hans ", "zh"),
                                 ("en", "en"), ("en-US", "en"), (" EN_gb ", "en")):
            with self.subTest(locale=locale):
                self.assertEqual(replace(self.configuration, locale=locale).locale, expected)
                env = dict(DIGEST_EXPECTED_TARGETS_JSON=json.dumps(EXPECTED),
                           DIGEST_SCHEDULER_JOB_NAME=JOB, DIGEST_RECIPIENT_SCOPE="synthetic",
                           DIGEST_CUTOVER_REPORT_DATE="2026-10-16", QSL_NOTIFY_LANG=locale)
                with patch.dict(os.environ, env):
                    self.assertEqual(app.Configuration.from_environment().locale, expected)
        for locale in ("", "fr", "zh-", "english", "zh/secret", None, True):
            with self.subTest(invalid_locale=locale):
                with self.assertRaisesRegex(ValueError, "^digest_locale_invalid$"):
                    replace(self.configuration, locale=locale)

    def test_locale_change_does_not_create_a_second_daily_delivery(self):
        from dataclasses import replace
        first = replace(self.enable(), locale="EN-us")
        second = replace(self.enable(), locale="zh-CN")
        self.run_request(configuration=first)
        self.run_request(configuration=second)
        self.assertEqual(len(self.sent), 1)
        self.assertNotRegex(self.sent[0], r"[\u4e00-\u9fff]")
        self.assertEqual(list(self.store.records), ["synthetic/2026-10-16.json"])

    def test_candidate_source_map_is_optional_and_validated_at_startup(self):
        env = {'DIGEST_EXPECTED_TARGETS_JSON': json.dumps(EXPECTED),
               'DIGEST_SCHEDULER_JOB_NAME': JOB, 'DIGEST_RECIPIENT_SCOPE': 'synthetic',
               'DIGEST_CUTOVER_REPORT_DATE': '2026-10-16'}
        with patch.dict(os.environ, env):
            self.assertEqual(app.Configuration.from_environment().candidate_uris, {})
            source = {ROW['platform_id']: 'gs://synthetic-isolated/candidates'}
            with patch.dict(os.environ, DIGEST_CANDIDATES_BY_PLATFORM_JSON=json.dumps(source)):
                self.assertEqual(app.Configuration.from_environment().candidate_uris, source)
            for raw in ('', '{private', 'null', '[]', 'true',
                        '{"unknown": "gs://synthetic/candidates"}',
                        json.dumps({ROW['platform_id']: None}),
                        json.dumps({ROW['platform_id']: 'gs://synthetic'}),
                        json.dumps({ROW['platform_id']: 'gs://synthetic/a/../b'})):
                with (self.subTest(raw=raw), patch.dict(os.environ, DIGEST_CANDIDATES_BY_PLATFORM_JSON=raw),
                      self.assertRaisesRegex(ValueError, '^digest_candidate_sources_invalid$')):
                    app.Configuration.from_environment()

    def test_candidate_source_change_preserves_preview_and_delivery_reservation(self):
        from dataclasses import replace
        self.run_request(configuration=self.enable())
        isolated = replace(self.enable(), candidate_uris={ROW['platform_id']: 'gs://synthetic-isolated/candidates'})
        _, preview = self.run_request(preview=True, configuration=isolated)
        self.assertEqual(preview['delivery'], 'preview')
        _, repeated = self.run_request(configuration=isolated)
        self.assertEqual(repeated['delivery'], 'duplicate')
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(list(self.store.records), ['synthetic/2026-10-16.json'])

    def test_preview_never_reserves_or_sends_and_returns_no_financial_body(self):
        self.store.rows[next(iter(self.store.rows))]['runs'][0] = dict(ROW, equity_usd=123456)
        status, result = self.run_request(preview=True)
        self.assertEqual((status, result['delivery']), (200, 'preview'))
        self.assertFalse(self.sent or self.store.records)
        self.assertNotIn('123456', json.dumps(result))
        self.assertNotIn('text', result)

    def test_sdk_reads_do_not_require_an_actions_candidate_status_variable(self):
        with patch.dict(os.environ, {'DIGEST_CANDIDATES_GCS_URI': 'gs://synthetic/candidates'}):
            _, result = self.run_request(configuration=self.enable())
        self.assertEqual(result['coverage'], 'complete')
        self.assertIn('😴 无交易（已核验策略范围）', self.sent[0])
        self.assertNotIn('覆盖不完整', self.sent[0])

    def test_disabled_real_delivery_does_not_read_or_reserve(self):
        self.store.candidate = lambda *args: self.fail('disabled path read candidates')
        status, result = self.run_request()
        self.assertEqual((status, result['delivery']), (200, 'disabled'))
        self.assertFalse(self.store.records)

    def test_same_slot_and_concurrent_invocations_send_once(self):
        configured = self.enable()
        in_flight, release = threading.Event(), threading.Event()

        def held_send(text):
            in_flight.set()
            self.assertTrue(release.wait(5))
            return self.send(text)

        with ThreadPoolExecutor(max_workers=1) as pool:
            first = pool.submit(self.run_request, configuration=configured, sender=held_send)
            self.assertTrue(in_flight.wait(5))
            with ThreadPoolExecutor(max_workers=7) as overlap:
                overlapping = list(overlap.map(lambda _: self.run_request(configuration=configured), range(7)))
            release.set()
            first_status, first_result = first.result(5)
        # An overlapping call cannot see the outcome yet, so it fails visibly without resending.
        self.assertTrue(all((status, result['delivery']) == (502, 'unknown') for status, result in overlapping))
        self.assertEqual((first_status, first_result['delivery']), (200, 'accepted'))
        status, after = self.run_request(configuration=configured)
        self.assertEqual((status, after['delivery']), (200, 'duplicate'))
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(len(self.store.records), 1)
        self.assertEqual(next(iter(self.store.records.values()))['delivery'], 'accepted')

    def test_receipt_keeps_source_at_first_send_when_candidate_is_replaced(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'ibkr', 'candidate_slot': 'ibkr-slot'}
        candidate_key = 'ibkr/2026-10-15/ibkr-slot.json'
        cash_key = 'ibkr/flex-cash/ibkr-slot.json'
        row = {**ROW, 'platform_id': 'ibkr', 'notification_events': []}
        row.pop('notification_event', None)
        old = {'runs': [row]}
        cash = {'schema_version': 'ibkr_digest_settled_cash.v1', 'currency': 'USD', 'amount': '123456.75',
                'statement_date': '2026-10-14', **{k: binding[k] for k in ('target_id', 'opaque_account_uid')}}
        self.store = MemoryStore({candidate_key: old, cash_key: cash})
        configured = replace(self.enable(), expected=[binding])
        key = 'synthetic/2026-10-16.json'

        def verify_before_send(text):
            pending = self.store.records[key]
            self.assertEqual(pending['delivery'], 'sending')
            self.assertEqual([x['source'] for x in pending['source_evidence']], ['candidate', 'settled_cash'])
            self.assertEqual([x['status'] for x in pending['source_evidence']], ['present', 'present'])
            self.assertEqual(pending['source_evidence'][1]['sha256'], hashlib.sha256(
                json.dumps(cash, sort_keys=True, separators=(',', ':')).encode()).hexdigest())
            self.assertNotIn(cash['amount'], json.dumps(pending))
            self.assertNotIn(binding['opaque_account_uid'], json.dumps(pending))
            return self.send(text)

        _, first = self.run_request(configuration=configured, sender=verify_before_send)
        self.assertEqual(first['delivery'], 'accepted')
        self.assertNotIn('source_evidence', first)
        receipt = self.store.records[key]
        self.store.rows[cash_key] = {**cash, 'statement_date': '2026-10-15', 'amount': '222222.75'}
        _, repeat = self.run_request(configuration=configured)
        self.assertEqual(repeat['delivery'], 'duplicate')
        self.assertEqual(self.store.records[key], receipt)
        self.assertEqual(len(self.sent), 1)

    def test_telegram_unknown_is_not_automatically_resent(self):
        def uncertain(text):
            self.sent.append(text)
            raise TimeoutError()
        _, first = self.run_request(configuration=self.enable(), sender=uncertain)
        _, second = self.run_request(configuration=self.enable())
        self.assertEqual((first['delivery'], second['delivery']), ('unknown', 'unknown'))
        self.assertEqual(len(self.sent), 1)

    def test_accepted_but_receipt_write_failed_stays_reserved(self):
        self.store.fail_finish = True
        _, first = self.run_request(configuration=self.enable())
        _, second = self.run_request(configuration=self.enable())
        self.assertEqual((first['delivery'], second['delivery']), ('unknown', 'unknown'))
        self.assertEqual(len(self.sent), 1)

    def test_one_missing_target_keeps_valid_target_without_a_fake_global_zero(self):
        from dataclasses import replace
        another = {**EXPECTED[0], 'target_id': 'synthetic-target-2', 'opaque_account_uid': 'synthetic-account-2',
                   'candidate_slot': 'synthetic-slot-2'}
        configuration = replace(self.enable(), expected=[*EXPECTED, another])
        _, result = self.run_request(configuration=configuration)
        self.assertEqual((result['coverage'], result['delivery']), ('partial', 'accepted'))
        self.assertIn('成交回报 未知', self.sent[0])
        self.assertIn('报告缺失', self.sent[0])
        self.assertIn('成交回报 0笔', self.sent[0])
        self.assertEqual(self.sent[0].count('🏦 Schwab · '), 2)
        self.assertNotIn('全部已核验账户无交易', self.sent[0])

    def test_invalid_or_unreadable_target_does_not_discard_another_platform(self):
        from dataclasses import replace
        other = {**EXPECTED[0], 'platform_id': 'ibkr', 'candidate_slot': 'other'}
        configuration = replace(self.enable(), expected=[*EXPECTED, other])
        for value in ({'runs': [{'private': 'must-not-leak'}]}, {'runs': [dict(ROW, platform_id='ibkr', target_id='wrong')]}):
            with self.subTest(value=value):
                self.store = MemoryStore({
                    'schwab/2026-10-15/synthetic-slot.json': {'runs': [ROW]},
                    'ibkr/2026-10-15/other.json': value,
                })
                _, result = self.run_request(configuration=configuration)
                self.assertEqual(result['coverage'], 'partial')
                self.assertNotIn('must-not-leak', self.sent[-1])

    def test_no_source_still_sends_explicit_unavailable_report(self):
        self.store.rows = {}
        _, result = self.run_request(configuration=self.enable())
        self.assertEqual((result['coverage'], result['delivery']), ('unavailable', 'accepted'))
        self.assertNotIn('订单：0', self.sent[0])
        self.assertIn('未知', self.sent[0])

    def test_sdk_read_failure_overrides_legacy_loaded_state(self):
        self.store.unreadable.add(next(iter(self.store.rows)))
        with patch.dict(os.environ, {'DIGEST_CANDIDATES_STORE_STATUS': 'loaded'}):
            _, result = self.run_request(configuration=self.enable())
        self.assertEqual(result['coverage'], 'unavailable')
        self.assertIn('报告读取失败', self.sent[0])
        self.assertNotIn('订单：0', self.sent[0])

    def test_explicit_non_run_is_distinct_from_missing_without_inventing_its_cause(self):
        idle = {**ROW, 'actually_ran': False}
        for key in ('notification_event', 'source_run_id'):
            idle.pop(key, None)
        self.store.rows[next(iter(self.store.rows))] = {'runs': [idle]}
        _, result = self.run_request(configuration=self.enable())
        self.assertEqual(result['coverage'], 'complete')
        self.assertIn('策略未运行，账户交易未知', self.sent[0])
        self.assertIn('未运行', self.sent[0])
        self.assertNotIn('无交易', self.sent[0])
        self.assertNotIn('成交回报 0笔', self.sent[0])
        self.assertNotIn('休市', self.sent[0])

    def test_partial_non_run_reports_do_not_establish_window_outcome(self):
        from dataclasses import replace
        idle = {**ROW, 'actually_ran': False}
        for key in ('notification_event', 'source_run_id'):
            idle.pop(key, None)
        self.store.rows[next(iter(self.store.rows))] = {'runs': [idle]}
        missing = {**EXPECTED[0], 'target_id': 'fixture-missing', 'candidate_slot': 'fixture-missing'}
        _, result = self.run_request(configuration=replace(self.enable(), expected=[*EXPECTED, missing]))
        self.assertEqual(result['coverage'], 'partial')
        text = self.sent[0]
        self.assertIn('未运行', text)
        self.assertIn('报告缺失', text)
        self.assertIn('成交回报 未知', text)
        self.assertNotIn('全部已核验账户无交易', text)
        self.assertNotIn('无交易', text)

    def test_retry_keeps_original_report_date_and_rejects_another_day(self):
        self.now = NOW + timedelta(days=1)
        status, result = self.run_request(configuration=self.enable())
        self.assertEqual((status, result['delivery']), (200, 'expired_slot'))
        self.assertEqual(result['report_date'], '2026-10-16')
        self.assertFalse(self.sent)

    def test_wrong_job_missing_time_future_or_wrong_slot_is_rejected(self):
        for headers in ({'X-CloudScheduler-JobName': 'wrong'},
                        {**HEADERS, 'X-CloudScheduler-ScheduleTime': '2026-10-16T08:00:00+08:00'},
                        {**HEADERS, 'X-CloudScheduler-ScheduleTime': '2026-10-17T07:00:00+08:00'}):
            status, _ = self.run_request(headers=headers, configuration=self.enable())
            self.assertEqual(status, 400)
        self.assertFalse(self.sent or self.store.records)

    def test_scheduler_seconds_and_fraction_preserve_send_slot_and_deduplication(self):
        self.now = NOW + timedelta(seconds=5)
        stamp = NOW + timedelta(seconds=2, microseconds=131439)
        headers = {**HEADERS, 'X-CloudScheduler-ScheduleTime': stamp.isoformat()}
        status, result = self.run_request(headers=headers, configuration=self.enable())
        self.assertEqual((status, result['delivery']), (200, 'accepted'))
        record = self.store.records['synthetic/2026-10-16.json']
        self.assertEqual(record['scheduled_at'], stamp.isoformat())
        _, repeated = self.run_request(headers=headers, configuration=self.enable())
        self.assertEqual(repeated['delivery'], 'duplicate')
        self.assertEqual(len(self.sent), 1)

    def test_exact_short_job_name_shares_full_name_reservation(self):
        headers = {**HEADERS, 'X-CloudScheduler-JobName': JOB.rsplit('/', 1)[-1]}
        status, result = self.run_request(headers=headers, configuration=self.enable())
        self.assertEqual((status, result['delivery']), (200, 'accepted'))
        _, repeated = self.run_request(configuration=self.enable())
        self.assertEqual(repeated['delivery'], 'duplicate')
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(list(self.store.records), ['synthetic/2026-10-16.json'])

    def test_short_job_receipt_slot_remains_read_only(self):
        self.run_request(configuration=self.enable())
        self.now = NOW + timedelta(minutes=30, seconds=5)
        headers = {'X-CloudScheduler-JobName': JOB.rsplit('/', 1)[-1],
                   'X-CloudScheduler-ScheduleTime': self.now.isoformat()}
        self.store.candidate = lambda *args: self.fail('receipt slot read financial inputs')
        self.store.reserve = lambda *args: self.fail('receipt slot reserved a new send')
        status, result = self.run_request(headers=headers, configuration=self.enable())
        self.assertEqual((status, result['delivery']), (200, 'confirmed'))
        self.assertEqual(len(self.sent), 1)

    def test_other_full_names_and_near_short_names_remain_rejected(self):
        for job in ('projects/other/locations/synthetic/jobs/daily-digest',
                    'projects/synthetic/locations/other/jobs/daily-digest',
                    'daily-digest-other', ' daily-digest', 'daily-digest ', 'jobs/daily-digest'):
            with self.subTest(job=job):
                headers = {**HEADERS, 'X-CloudScheduler-JobName': job}
                status, result = self.run_request(headers=headers, configuration=self.enable())
                self.assertEqual((status, result['reason_code']), (400, 'digest_scheduler_job_mismatch'))
        self.assertFalse(self.sent or self.store.records)

    def test_fractional_receipt_slot_remains_read_only(self):
        self.run_request(configuration=self.enable())
        self.now = NOW + timedelta(minutes=30, seconds=5)
        stamp = NOW + timedelta(minutes=30, seconds=2, microseconds=131439)
        headers = {**HEADERS, 'X-CloudScheduler-ScheduleTime': stamp.isoformat()}
        self.store.candidate = lambda *args: self.fail('receipt slot read financial inputs')
        self.store.reserve = lambda *args: self.fail('receipt slot reserved a new send')
        status, result = self.run_request(headers=headers, configuration=self.enable())
        self.assertEqual((status, result['delivery']), (200, 'confirmed'))
        self.assertEqual(len(self.sent), 1)

    def test_fractional_time_does_not_allow_other_minutes_or_future_time(self):
        self.now = NOW + timedelta(minutes=3)
        for stamp in (NOW + timedelta(minutes=1, seconds=2), NOW + timedelta(minutes=4)):
            with self.subTest(stamp=stamp):
                headers = {**HEADERS, 'X-CloudScheduler-ScheduleTime': stamp.isoformat()}
                status, result = self.run_request(headers=headers, configuration=self.enable())
                self.assertEqual((status, result['delivery']), (400, 'invalid_slot'))
        self.assertFalse(self.sent or self.store.records)

    def test_slot_errors_expose_only_fixed_reason_codes(self):
        private = 'private-header-value-not-for-logs'
        for headers, expected in (
            ({'X-CloudScheduler-ScheduleTime': NOW.isoformat()}, 'digest_scheduler_job_missing'),
            ({'X-CloudScheduler-JobName': private}, 'digest_scheduler_job_mismatch'),
            ({'X-CloudScheduler-JobName': JOB}, 'digest_schedule_header_missing'),
            ({**HEADERS, 'X-CloudScheduler-ScheduleTime': private}, 'digest_schedule_header_invalid'),
        ):
            with self.subTest(reason=expected):
                status, result = self.run_request(headers=headers, configuration=self.enable())
                self.assertEqual(status, 400)
                self.assertEqual(result['reason_code'], expected)
                self.assertNotIn(private, json.dumps(result))
        self.assertFalse(self.sent or self.store.records)

    def test_after_cutoff_sends_one_late_notice_without_reading_candidates(self):
        self.now = NOW + timedelta(hours=2)
        self.store.candidate = lambda *args: self.fail('late path read candidates')
        for _ in range(2):
            self.run_request(configuration=self.enable())
        self.assertEqual(len(self.sent), 1)
        self.assertIn('交易、资产和持仓无法确认', self.sent[0])

    def test_different_language_or_release_does_not_bypass_daily_reservation(self):
        from dataclasses import replace
        self.run_request(configuration=self.enable())
        self.run_request(configuration=replace(self.enable(), locale='en'))
        self.assertEqual(len(self.sent), 1)

    def test_preview_can_validate_archived_inputs_after_cutoff_without_delivery(self):
        self.now = NOW + timedelta(days=1, hours=5)
        status, result = self.run_request(preview=True)
        self.assertEqual((status, result['coverage'], result['delivery']), (200, 'complete', 'preview'))
        self.assertEqual(result['report_date'], '2026-10-16')
        self.assertFalse(self.sent or self.store.records)

    def test_transport_ack_after_deadline_is_reported_as_late(self):
        def slow_send(text):
            self.sent.append(text)
            self.now = NOW + timedelta(minutes=30, seconds=1)
            return 123
        _, result = self.run_request(configuration=self.enable(), sender=slow_send)
        self.assertTrue(result['late'])
        self.assertTrue(next(iter(self.store.records.values()))['late'])

    def test_source_budget_retains_earlier_valid_sources(self):
        from dataclasses import replace
        other = {**EXPECTED[0], 'platform_id': 'ibkr', 'candidate_slot': 'other'}
        configuration = replace(self.enable(), expected=[*EXPECTED, other])
        original = self.store.candidate
        def slow_read(key, timeout):
            value = original(key, timeout)
            self.now = NOW + timedelta(minutes=21)
            return value
        self.store.candidate = slow_read
        _, result = self.run_request(configuration=configuration)
        self.assertEqual((result['coverage'], result['delivery']), ('partial', 'accepted'))
        self.assertIn('报告读取失败', self.sent[0])

    def test_configuration_rejects_ambiguous_slots_and_target_bindings(self):
        from dataclasses import replace
        for expected in ([EXPECTED[0], EXPECTED[0]], [{**EXPECTED[0], 'candidate_slot': '../wrong'}]):
            with self.assertRaises(ValueError):
                replace(self.configuration, expected=expected)

    def test_stdout_contains_no_message_or_private_source_values(self):
        stream = io.StringIO()
        from contextlib import redirect_stdout
        with redirect_stdout(stream):
            self.run_request(configuration=self.enable())
        self.assertNotIn(ROW['opaque_account_uid'], stream.getvalue())
        self.assertNotIn('昨日账户日报', stream.getvalue())

    def test_five_platform_raw_account_ids_are_not_rendered(self):
        from contextlib import redirect_stdout, redirect_stderr
        from dataclasses import replace
        identities = {'ibkr': 'U0000001', 'schwab': '00000002', 'firstrade': '00000003',
                      'longbridge': 'LB000004', 'binance': 'fake-binance-user'}
        expected, sources, mappings = [], {}, {}
        for platform, identity in identities.items():
            item = {**ROW, 'platform_id': platform, 'order_count': 1, 'fill_count': 1}
            item.pop('notification_event')
            expected.append({**{key: item[key] for key in app.IDENTITY}, 'candidate_slot': 'synthetic-slot'})
            sources[f'{platform}/2026-10-15/synthetic-slot.json'] = {'runs': [item]}
            mappings[platform] = {item['opaque_account_uid']: identity}
        self.store = MemoryStore(sources)
        configuration = replace(self.enable(), expected=expected)
        output, errors = io.StringIO(), io.StringIO()
        with (patch.dict(os.environ, QSL_DISPLAY_NAMES_JSON=json.dumps({'accounts': mappings})),
              redirect_stdout(output), redirect_stderr(errors)):
            code, result = self.run_request(configuration=configuration)
        self.assertEqual((code, result['delivery']), (200, 'accepted'))
        public = output.getvalue() + errors.getvalue() + json.dumps(result) + json.dumps(self.store.records)
        for identity in identities.values():
            self.assertNotIn(identity, self.sent[0])
            self.assertNotIn(identity, public)
        self.assertEqual(self.sent[0].count('提交订单 1笔｜成交回报 1笔'), 5)

    def test_approved_private_binding_hint_is_applied_to_its_exact_target(self):
        from dataclasses import replace
        active = {**ROW, 'order_count': 1, 'fill_count': 1}
        active.pop('notification_event')
        self.store = MemoryStore({'schwab/2026-10-15/synthetic-slot.json': {'runs': [active]}})
        configured = replace(self.enable(), expected=[{**EXPECTED[0], 'account_hint': '00000007'}])
        self.run_request(configuration=configured)
        self.assertIn('Schwab · ***07', self.sent[0])
        self.assertNotIn('00000007', self.sent[0])

    def test_binding_hint_cannot_replace_valid_producer_identity(self):
        from dataclasses import replace
        for hint in ('****0007', 'XXXX0007', '00000007'):
            with self.subTest(binding_hint=hint):
                active = {**ROW, 'order_count': 1, 'fill_count': 1, 'account_hint': '00000008'}
                active.pop('notification_event')
                self.store = MemoryStore({'schwab/2026-10-15/synthetic-slot.json': {'runs': [active]}})
                self.sent = []
                configured = replace(self.enable(), expected=[{**EXPECTED[0], 'account_hint': hint}])
                self.run_request(configuration=configured)
                self.assertIn('Schwab · ***08', self.sent[0])
                self.assertNotIn('00000008', self.sent[0])
                self.assertNotIn('·' + hint, self.sent[0])

    def test_deadline_check_confirms_persisted_receipt_without_another_send(self):
        self.run_request(configuration=self.enable())
        self.now = NOW + timedelta(minutes=30)
        headers = {**HEADERS, 'X-CloudScheduler-ScheduleTime': self.now.isoformat()}
        self.store.candidate = lambda *args: self.fail('deadline check read financial inputs')
        _, result = self.run_request(headers=headers, configuration=self.enable())
        self.assertEqual((result['delivery'], result['phase']), ('confirmed', 'deadline_check'))
        self.assertEqual(len(self.sent), 1)

    def test_deadline_check_missing_or_uncertain_receipt_does_not_send_or_reserve(self):
        self.now = NOW + timedelta(minutes=30)
        headers = {**HEADERS, 'X-CloudScheduler-ScheduleTime': self.now.isoformat()}
        _, result = self.run_request(headers=headers, configuration=self.enable())
        self.assertEqual(result['delivery'], 'receipt_unverified')
        self.assertFalse(self.sent or self.store.records)

    def test_standby_outcomes_and_summary_keep_standby_separate_from_verified_no_trades(self):
        from dataclasses import replace

        idle_binding = {**EXPECTED[0], 'platform_id': 'ibkr', 'target_id': 'ibkr-1', 'candidate_slot': 'ibkr-1',
                        'opaque_account_uid': 'ibkr-uid-1'}
        closed_binding = {**EXPECTED[0], 'platform_id': 'firstrade', 'target_id': 'ft-1', 'candidate_slot': 'ft-1',
                          'opaque_account_uid': 'ft-uid-1'}
        missing_binding = {**EXPECTED[0], 'platform_id': 'schwab', 'target_id': 'sw-1', 'candidate_slot': 'sw-1',
                           'opaque_account_uid': 'sw-uid-1'}
        idle_row = {**{k: v for k, v in ROW.items() if k != 'notification_event'},
                    **{k: idle_binding[k] for k in app.IDENTITY},
                    'actually_ran': False, 'status': 'ok', 'scheduled_idle': True,
                    'execution_status': 'not_run', 'reason_code': 'not_due'}
        closed_row = {**{k: v for k, v in ROW.items() if k != 'notification_event'},
                      **{k: closed_binding[k] for k in app.IDENTITY},
                      'actually_ran': False, 'status': 'ok', 'scheduled_idle': True,
                      'execution_status': 'not_run', 'reason_code': 'market_closed'}
        self.store = MemoryStore({
            f"ibkr/{ROW['business_day']}/ibkr-1.json": {'runs': [idle_row]},
            f"firstrade/{ROW['business_day']}/ft-1.json": {'runs': [closed_row]},
        })
        self.sent = []
        cfg = replace(self.enable(), expected=[idle_binding, closed_binding, missing_binding])
        self.run_request(configuration=cfg, platform_config=config([idle_binding, closed_binding, missing_binding]))
        text, = self.sent
        self.assertIn('📋 总览：3 账户｜2 待机｜1 待核实', text)
        self.assertIn('⏸️ 当日无排班，待机', text)
        self.assertIn('⏸️ 休市待机', text)
        self.assertNotIn('无交易', text)

    def test_paused_reason_code_is_covered_and_rendered_as_paused(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'schwab'}
        row = {**{key: value for key, value in ROW.items() if key != 'notification_event'},
               **{key: binding[key] for key in app.IDENTITY},
               'actually_ran': False, 'status': 'ok', 'execution_status': 'not_run',
               'reason_code': 'paused'}
        key = f"schwab/{ROW['business_day']}/{binding['candidate_slot']}.json"
        self.store, self.sent = MemoryStore({key: {'runs': [row]}}), []
        status, result = self.run_request(
            configuration=replace(self.enable(), expected=[binding]), platform_config=config([binding]))
        text, = self.sent
        self.assertEqual((status, result['coverage']), (200, 'complete'))
        self.assertIn('⏸️ 已暂停，未运行', text)
        self.assertNotIn('全天交易未确认', text)
        self.assertNotIn('提交订单 未知', text)

    def test_paused_or_archived_digest_mode_without_candidate_renders_paused(self):
        from dataclasses import replace

        for mode in ('paused', 'archived'):
            with self.subTest(mode=mode):
                binding = {**EXPECTED[0], 'platform_id': 'schwab', 'digest_mode': mode}
                self.store, self.sent = MemoryStore({}), []
                status, _ = self.run_request(
                    configuration=replace(self.enable(), expected=[binding]), platform_config=config([binding]))
                text, = self.sent
                self.assertEqual(status, 200)
                self.assertIn('⏸️ 已暂停，未运行', text)
                self.assertNotIn('报告缺失', text)
                self.assertNotIn('提交订单 未知', text)

    def test_paused_digest_mode_still_surfaces_unexpected_receipt(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'schwab', 'digest_mode': 'paused'}
        active = {**ROW, 'order_count': 1, 'fill_count': 1}
        active.pop('notification_event')
        key = f"schwab/{ROW['business_day']}/{binding['candidate_slot']}.json"
        self.store, self.sent = MemoryStore({key: {'runs': [active]}}), []
        self.run_request(configuration=replace(self.enable(), expected=[binding]),
                         platform_config=config([binding]))
        text, = self.sent
        self.assertIn('提交订单 1笔｜成交回报 1笔', text)
        self.assertNotIn('已暂停，未运行', text)

    def test_configuration_rejects_invalid_digest_mode(self):
        for mode in ('retired', None, True, ['active']):
            with self.subTest(mode=mode), self.assertRaisesRegex(ValueError, 'digest_mode_invalid'):
                app.Configuration([{**EXPECTED[0], 'digest_mode': mode}], JOB, 'synthetic', '2026-10-16')
        for mode in ('active', 'paused', 'snapshot_only', 'archived'):
            with self.subTest(mode=mode):
                configuration = app.Configuration(
                    [{**EXPECTED[0], 'digest_mode': mode}], JOB, 'synthetic', '2026-10-16')
                self.assertEqual(configuration.expected[0]['digest_mode'], mode)

    def test_binance_filters_ld_receipts_preserves_ldo_and_compacts_over_six_holdings(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'binance', 'snapshot_only': True}
        cfg = replace(self.enable(), expected=[binding],
                      binance_snapshot_endpoint='https://console.example' + app.BINANCE_SNAPSHOT_PATH,
                      binance_snapshot_token='synthetic-read-only-token-for-tests')
        response = {
            'ok': True, 'business_day': '2026-10-15', 'as_of': '2026-10-15T16:00:00Z',
            'account_key': binding['opaque_account_uid'], 'target_id': binding['target_id'],
            'holdings': [
                {'asset': 'BTC', 'quantity': '0.5'},
                {'asset': 'LDBTC', 'quantity': '0.5'},
                {'asset': 'BNB', 'quantity': '1'},
                {'asset': 'LDBNB', 'quantity': '1'},
                {'asset': 'O', 'quantity': '2'},
                {'asset': 'LDO', 'quantity': '3.5'},
                {'asset': 'SOL', 'quantity': '4'},
                {'asset': 'ETH', 'quantity': '0.2'},
                {'asset': 'ADA', 'quantity': '10'},
                {'asset': 'XRP', 'quantity': '5'},
            ],
        }
        with patch.object(app.urllib.request, 'build_opener') as opener:
            self.store, self.sent = MemoryStore(), []
            opener.return_value.open.return_value = io.BytesIO(json.dumps(response).encode())
            self.run_request(configuration=cfg, platform_config=config([binding]))
        text, = self.sent
        self.assertNotIn('LDBTC', text)
        self.assertNotIn('LDBNB', text)
        self.assertIn('LDO 3.5', text)
        self.assertIn(' · ', text.split('📦 持仓', 1)[1])

    def test_generalized_receipt_candidate_uses_expected_runs_denominator(self):
        from dataclasses import replace

        binding = {**EXPECTED[0], 'platform_id': 'schwab', 'receipt_candidate': True,
                   'expected_runs': 22, 'strategy_profile': 'crypto_live_pool_rotation'}
        cfg = replace(self.enable(), expected=[binding])
        row = {**{k: v for k, v in ROW.items() if k != 'notification_event'},
               **{k: binding[k] for k in app.IDENTITY},
               'status': 'ok', 'execution_status': 'no_action', 'execution_mode': 'live'}
        key = f"schwab/{ROW['business_day']}/{binding['candidate_slot']}.json"
        self.store, self.sent = MemoryStore({key: {'runs': [row]}}), []
        self.run_request(configuration=cfg, platform_config=config([binding]))
        text, = self.sent
        self.assertIn('已核实 1/22 轮无交易（未核实 21 轮），全天交易未确认', text)
        self.assertNotIn('提交订单 未知｜成交回报 未知', text)

    def test_deadline_alert_enabled_sends_single_alert_when_receipt_missing(self):
        from dataclasses import replace

        self.now = NOW + timedelta(minutes=30)
        headers = {**HEADERS, 'X-CloudScheduler-ScheduleTime': self.now.isoformat()}
        cfg = replace(self.enable(), deadline_alert_enabled=True)
        self.run_request(headers=headers, configuration=cfg)
        self.run_request(headers=headers, configuration=cfg)
        self.assertEqual(len(self.sent), 1)
        self.assertIn('⚠️ 昨日账户日报未按时确认', self.sent[0])

    def test_unknown_delivery_and_deadline_alert_record_closed_send_error_code(self):
        import urllib.error
        from dataclasses import replace

        def fail_http(*_args, **_kwargs):
            raise urllib.error.HTTPError(
                'https://api.telegram.org/botSECRET_TOKEN/sendMessage',
                403,
                'Forbidden: bot was kicked from supergroup chat SECRET_CHAT',
                {},
                io.BytesIO(b'{"description":"Forbidden: secret"}'),
            )

        status, first = self.run_request(configuration=self.enable(), sender=fail_http)
        # An unconfirmed send fails visibly instead of exiting cleanly.
        self.assertEqual((status, first['delivery'], first['send_error_code']), (502, 'unknown', 'http_403'))
        delivery_record = self.store.records['synthetic/2026-10-16.json']
        self.assertEqual(delivery_record['send_error_code'], 'http_403')
        self.assertNotIn('SECRET_TOKEN', json.dumps(delivery_record))
        self.assertNotIn('Forbidden', json.dumps(delivery_record))

        self.now = NOW + timedelta(minutes=30)
        headers = {**HEADERS, 'X-CloudScheduler-ScheduleTime': self.now.isoformat()}
        cfg = replace(self.enable(), deadline_alert_enabled=True)
        check_status, check = self.run_request(headers=headers, configuration=cfg, sender=lambda _t: 'bad-id')
        self.assertEqual((check_status, check['delivery']), (502, 'receipt_unverified'))
        alert_record = self.store.records['synthetic/deadline-alerts/2026-10-16.json']
        self.assertEqual((alert_record['delivery'], alert_record['send_error_code']), ('unknown', 'digest_ack_invalid'))


    def test_retry_after_unconfirmed_send_stays_failed_and_does_not_resend(self):
        def fail(_text):
            raise OSError('telegram unreachable')
        status, first = self.run_request(configuration=self.enable(), sender=fail)
        self.assertEqual((status, first['delivery']), (502, 'unknown'))
        sent = []
        status, retry = self.run_request(configuration=self.enable(), sender=lambda text: sent.append(text) or 1)
        self.assertEqual((status, retry['delivery']), (502, 'unknown'), 'an unconfirmed report keeps failing')
        self.assertEqual(sent, [], 'the reservation still prevents a duplicate send')

    def test_confirmed_send_and_duplicate_stay_successful(self):
        status, first = self.run_request(configuration=self.enable(), sender=lambda _t: 7)
        self.assertEqual((status, first['delivery']), (200, 'accepted'))
        status, again = self.run_request(configuration=self.enable(), sender=lambda _t: 8)
        self.assertEqual((status, again['delivery']), (200, 'duplicate'))


_OMITTED = object()


def roster_fixture(digest_mode=_OMITTED):
    binding = {
        'platform_id': 'schwab', 'candidate_slot': 'synthetic-slot',
        'opaque_account_uid': 'uid-synthetic-roster', 'target_id': 'synthetic-roster-target',
        'strategy_profile': 'synthetic_core', 'account_label': 'original label',
    }
    config = {
        'key': 'synthetic-key', 'label': 'Synthetic account', 'account_selector': 'synthetic-selector',
        'deployment_selector': 'synthetic-key', 'service_name': 'schwab-synthetic-key',
        'runtime_status_target_id': 'schwab.synthetic-key',
    }
    if digest_mode is not _OMITTED:
        config['digest_mode'] = digest_mode
    management = {
        'initialized': True,
        'instances': [{'kind': 'existing', 'platform': 'schwab', 'config': config}],
    }
    links = [{
        **{field: binding[field] for field in BINDING_FIELDS},
        'account_key': config['key'],
        'config_identity': {field: config[field] for field in CONFIG_IDENTITY_FIELDS},
    }]
    return binding, management, links


class DigestModeProjectionTests(unittest.TestCase):
    def test_projects_configured_digest_mode_and_preserves_omission(self):
        binding, management, links = roster_fixture()
        projected = project_display_roster([binding], management, links)
        self.assertNotIn('digest_mode', projected[0])
        self.assertNotIn('digest_mode', binding)

        binding, management, links = roster_fixture('paused')
        self.assertEqual(project_display_roster([binding], management, links)[0]['digest_mode'], 'paused')
        self.assertNotIn('digest_mode', binding)

    def test_preserves_digest_mode_already_on_the_binding(self):
        binding, management, links = roster_fixture()
        binding = {**binding, 'digest_mode': 'archived'}
        self.assertEqual(project_display_roster([binding], management, links)[0]['digest_mode'], 'archived')

    def test_configured_digest_mode_overrides_the_binding(self):
        binding, management, links = roster_fixture('active')
        binding = {**binding, 'digest_mode': 'archived'}
        self.assertEqual(project_display_roster([binding], management, links)[0]['digest_mode'], 'active')

    def test_rejects_invalid_configured_digest_mode(self):
        for mode in ('retired', None, True, ['active']):
            with self.subTest(mode=mode):
                binding, management, links = roster_fixture(mode)
                with self.assertRaisesRegex(ValueError, 'invalid_digest_mode'):
                    project_display_roster([binding], management, links)


class PausedAccountDigestTests(unittest.TestCase):
    def bindings(self):
        paused = {**EXPECTED[0], 'platform_id': 'schwab', 'candidate_slot': 'paused-slot',
                  'opaque_account_uid': 'paused-uid-1', 'target_id': 'paused-target-1'}
        missing = {**EXPECTED[0], 'platform_id': 'ibkr', 'candidate_slot': 'missing-slot',
                   'opaque_account_uid': 'missing-uid-2', 'target_id': 'missing-target-2'}
        return paused, missing

    def test_single_paused_target_without_receipt_keeps_complete_coverage(self):
        paused_target = {**EXPECTED[0], 'platform_id': 'schwab', 'digest_mode': 'paused'}
        cfg = app.Configuration([paused_target], JOB, 'synthetic', '2026-10-16', True, 'zh')
        text, coverage = app._report(cfg, [], ['paused'], '2026-10-15', config([paused_target]))
        self.assertEqual(coverage, 'complete')
        self.assertIn('⏸️ 已暂停，未运行', text)

    def test_snapshot_only_receipt_candidate_preserves_paused_outcome(self):
        from datetime import timezone
        from unittest import mock

        binding = {
            **EXPECTED[0], 'platform_id': 'binance', 'candidate_slot': 'binance-paused',
            'snapshot_only': True, 'receipt_candidate': True, 'digest_mode': 'paused',
        }
        cfg = app.Configuration([binding], JOB, 'synthetic', '2026-10-16', True, 'zh')
        fake_snapshot = {
            'schema_version': 'qsl_daily_digest_candidate.v1', 'platform_id': 'binance',
            'target_id': binding['target_id'], 'opaque_account_uid': binding['opaque_account_uid'],
            'strategy_profile': binding['strategy_profile'], 'business_day': '2026-10-15',
            'as_of': '2026-10-16T05:00:00+08:00', 'actually_ran': False, 'status': 'ok',
            'reason_code': 'snapshot_only',
        }
        with mock.patch.object(app, '_binance_snapshot', return_value=(fake_snapshot, None)):
            store = mock.Mock()
            store.candidate.return_value = None
            rows, outcomes, _ = app._sources(
                cfg, store, ROW['business_day'], datetime(2026, 10, 16, 1, 0, tzinfo=timezone.utc),
                now=lambda: datetime(2026, 10, 16, 0, 0, tzinfo=timezone.utc),
                monotonic=lambda: 0.0,
            )
            self.assertEqual(outcomes, ['paused'])
            self.assertEqual(len(rows), 1)

            paused_row = {
                **{key: value for key, value in ROW.items() if key != 'notification_event'},
                **{key: binding[key] for key in app.IDENTITY},
                'actually_ran': False, 'status': 'ok', 'execution_status': 'not_run',
                'reason_code': 'paused',
            }
            store.candidate.return_value = {'runs': [paused_row]}
            rows2, outcomes2, _ = app._sources(
                cfg, store, ROW['business_day'], datetime(2026, 10, 16, 1, 0, tzinfo=timezone.utc),
                now=lambda: datetime(2026, 10, 16, 0, 0, tzinfo=timezone.utc),
                monotonic=lambda: 0.0,
            )
            self.assertEqual(outcomes2, ['paused'])
            self.assertGreaterEqual(len(rows2), 1)

    def test_paused_accounts_count_as_standby_and_keep_snapshot_facts(self):
        paused, second = self.bindings()
        facts = {('schwab', paused['opaque_account_uid']): {'snapshots': [{
            'as_of': '2026-10-16T05:10:00+08:00', 'equity': 12345.67, 'equity_currency': 'USD',
            'holdings_scope': 'account', 'holdings_complete': True,
            'holdings': [{'symbol': 'TQQQ', 'quantity': 3, 'asset_type': 'stock'}],
        }]}}
        zh = render_account_daily(DailyDigestInput('2026-10-15', locale='zh'), [paused, second],
                                  ['paused', 'paused'], facts=facts)
        self.assertIn('⏸️ 已暂停，未运行', zh)
        self.assertIn('📋 总览：2 账户｜2 待机', zh)
        self.assertNotIn('待核实', zh)
        self.assertNotIn('提交订单 未知', zh)
        self.assertIn('总资产：USD 12,345.67', zh)
        self.assertIn('TQQQ 3股', zh)

        en = render_account_daily(DailyDigestInput('2026-10-15', locale='en'), [paused], ['paused'], facts=facts)
        self.assertIn('⏸️ Paused; not running', en)
        self.assertIn('Total assets: USD 12,345.67', en)
        self.assertIn('TQQQ 3 shares', en)
        self.assertNotIn('Orders submitted:', en)

    def test_paused_does_not_count_as_unconfirmed_while_missing_does(self):
        paused, missing = self.bindings()
        text = render_account_daily(DailyDigestInput('2026-10-15', locale='zh'), [paused, missing],
                                    ['paused', 'missing'])
        self.assertIn('📋 总览：2 账户｜1 待机｜1 待核实', text)


class ControlPlaneAlertTests(unittest.TestCase):
    def test_control_plane_alert_redacts_secrets_and_dedupes_within_cooldown(self):
        import tempfile
        import control_plane_alert as alert

        raw_token = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ12345678'
        hex_id = 'a' * 64
        msg = alert.build_alert_message(
            source='platform-health-monitor',
            summary=f'failed with Bearer mysecrettoken999 and bot{raw_token} binding={hex_id}',
            run_url='https://github.com/QuantStrategyLab/QuantRuntimeSettings/actions/runs/987654321',
            locale='zh',
            extra_secrets=('9988776655',),
        )
        self.assertNotIn(raw_token, msg)
        self.assertNotIn('mysecrettoken999', msg)
        self.assertNotIn(hex_id, msg)
        self.assertIn('https://github.com/QuantStrategyLab/QuantRuntimeSettings/actions/runs/987654321', msg)
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / 'state.json'
            calls = []

            class _Resp:
                status = 200
                def __enter__(self):
                    return self
                def __exit__(self, *args):
                    return False

            def opener(req, timeout=15):
                calls.append(req)
                return _Resp()

            env = {'TELEGRAM_TOKEN': raw_token, 'QSL_GLOBAL_TELEGRAM_CHAT_ID': '9988776655'}
            first = alert.send_telegram_alert(
                source='platform-health-monitor', summary='health failed',
                state_path=state, opener=opener, env=env,
            )
            second = alert.send_telegram_alert(
                source='platform-health-monitor', summary='health failed',
                state_path=state, opener=opener, env=env,
            )
            self.assertTrue(first['sent'])
            self.assertFalse(second['sent'])
            self.assertEqual(second['reason'], 'deduped')
            self.assertEqual(len(calls), 1)


class OldSenderRetirementTests(unittest.TestCase):
    def test_cloud_run_owner_blocks_legacy_real_delivery_before_history_or_credentials(self):
        from contextlib import redirect_stderr

        import send_daily_digest_telegram as legacy
        with patch.dict(os.environ, {'DIGEST_DELIVERY_RUNTIME': 'cloud_run'}, clear=True), \
             patch.object(legacy.resend_guard, 'evaluate', side_effect=AssertionError('history was read')), \
             patch.object(legacy, 'resolve_telegram_token', side_effect=AssertionError('credential was read')), \
             redirect_stderr(io.StringIO()):
            self.assertEqual(legacy.main([]), 2)

    def test_cloud_run_owner_allows_only_manual_preview_in_actions(self):
        import subprocess
        import tempfile
        import textwrap
        source = (Path(__file__).resolve().parents[2] / '.github/workflows/daily-digest-notify.yml').read_text()
        step = source.split('      - name: Require explicit manual preview', 1)[1].split('\n      - name:', 1)[0]
        script = textwrap.dedent(step.split('        run: |\n', 1)[1])
        for event, dry, expected in (('schedule', 'false', False), ('workflow_dispatch', 'false', False),
                                      ('workflow_dispatch', 'true', True)):
            with tempfile.TemporaryDirectory() as directory:
                output = Path(directory) / 'output'
                environment = {'PATH': os.environ['PATH'], 'DIGEST_DELIVERY_RUNTIME': 'cloud_run',
                               'DIGEST_EVENT_NAME': event, 'DIGEST_INPUT_DRY_RUN': dry,
                               'DIGEST_EVENT_SCHEDULE': '0 23 * * *', 'QRS_UNIFIED_NOTIFICATION_ENABLED': 'true',
                               'GITHUB_OUTPUT': str(output)}
                result = subprocess.run(['bash', '-c', script], env=environment, capture_output=True, text=True, check=False)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(output.read_text(), f'proceed={str(expected).lower()}\n')


if __name__ == '__main__':
    unittest.main()

"""Unit tests for the final-state bilingual portfolio daily digest renderer."""
from __future__ import annotations

import io
import json
import os
import sys
import unittest
import urllib.error
from datetime import date, datetime
from http.client import IncompleteRead
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / 'scripts'
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import account_daily_digest as digest  # noqa: E402
import cloud_run_daily_digest as app  # noqa: E402

JOB = 'projects/example-proj/locations/us-central1/jobs/daily-digest'
REPORT_DATE = '2026-12-04'
DAY = '2026-12-03'
NOW = datetime.fromisoformat('2026-12-04T08:00:00+08:00')
TOKEN = 'synthetic-read-only-token-for-tests'
PORTFOLIO_ENDPOINT = 'https://console.example' + app.PORTFOLIO_CONTEXT_PATH
STALE_CONTEXT = {
    'risk_tier': 'CAPITAL_PRESERVATION',
    'exposure_pct': 10,
    'risk_state': 'halted',
    'total_equity': 999999,
    'currency': 'USD',
    'return_1d_pct': -9.99,
    'return_30d_pct': -99.0,
}


class _Response:
    def __init__(self, body=b'', read_error=None):
        self.body, self.read_error, self.read_amount = body, read_error, None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, amount):
        self.read_amount = amount
        if self.read_error is not None:
            raise self.read_error
        return self.body[:amount]


class _Opener:
    def __init__(self, *, body=b'', error=None, read_error=None):
        self.body, self.error, self.read_error = body, error, read_error
        self.calls, self.response = [], None

    def open(self, request, timeout):
        self.calls.append((request, timeout))
        if self.error is not None:
            raise self.error
        self.response = _Response(self.body, self.read_error)
        return self.response


class MemoryStore:
    def __init__(self, rows=None):
        self.rows, self.records = rows or {}, {}

    def candidate(self, key, timeout):
        return self.rows.get(key)

    def reserve(self, key, record):
        if key in self.records:
            return False, self.records[key]
        self.records[key] = dict(record)
        return True, 1

    def finish(self, key, generation, record):
        self.records[key] = dict(record)

    def delivery(self, key):
        return self.records.get(key)


def _platform_config(expected):
    return {'strategies': {}, 'notifications': {'quant_sentinel': {'daily_digest': {
        'aggregator': {'expected_targets': list(expected)},
    }}}}


def _candidate(binding, equity, currency='USD'):
    return {
        **{name: binding[name] for name in
           ('platform_id', 'opaque_account_uid', 'target_id', 'strategy_profile')},
        'business_day': DAY,
        'actually_ran': True,
        'source_run_id': 'synthetic-run',
        'order_count': 0,
        'fill_count': 0,
        'cycle_count': 1,
        'execution_mode': 'live',
        'account_daily_facts': {'snapshots': [{
            'as_of': f'{DAY}T05:00:00+08:00',
            'equity': equity,
            'equity_currency': currency,
            'holdings': [],
            'holdings_scope': 'account',
            'holdings_complete': True,
        }]},
    }


def _configuration(*, endpoint=PORTFOLIO_ENDPOINT, token=TOKEN, **overrides):
    values = {
        'expected': [_binding()],
        'scheduler_job': JOB,
        'recipient_scope': 'synthetic',
        'cutover_date': '2026-12-01',
        'enabled': True,
        'locale': 'zh',
        'template_version': 'portfolio',
        'portfolio_context': dict(STALE_CONTEXT),
        'portfolio_context_endpoint': endpoint,
        'portfolio_context_token': token,
    }
    values.update(overrides)
    return app.Configuration(**values)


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
                '📊 Daily Report · 2026-12-04 (UTC+8)',
                '',
                '🛡️ Configured risk tier: Balanced (Exposure 65% · Normal)',
                '💰 Equity: USD 50,180.00',
                '📈 Return: 1D +0.48% · 30D +3.18% · Drawdown -1.20%',
                '🔁 Trading: No trades',
            ]),
            ('en', [
                '📊 Daily Report · 2026-12-04 (UTC+8)',
                '',
                '🛡️ Configured risk tier: Balanced (Exposure 65% · Normal)',
                '💰 Equity: USD 50,180.00',
                '📈 Return: 1D +0.48% · 30D +3.18% · Drawdown -1.20%',
                '🔁 Trading: No trades',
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
            self.assertNotIn('Attention', rendered)
            self.assertNotIn('⚠️ Attention', rendered)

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
        self.assertIn('Configured risk tier: Conservative (Exposure 35% · De-risking)', zh_text)
        self.assertIn('Equity: USD 50,180.00 (1/2 covered)', zh_text)
        self.assertIn('Trading: Trades recorded (2 fills)', zh_text)
        self.assertIn('⚠️ Attention', zh_text)
        self.assertIn('• 1 account snapshot(s) missing', zh_text)
        self.assertIn('• 1 credential expires in 10 days', zh_text)
        self.assertNotIn('acct-1', zh_text)
        self.assertNotIn('acct-2', zh_text)

        en_payload = SimpleNamespace(business_day='2026-12-04', locale='en', runs=zh_payload.runs)
        en_text = digest.render_portfolio_daily(en_payload, expected, outcomes, facts=facts, portfolio_context=ctx)
        self.assertIn('Configured risk tier: Conservative (Exposure 35% · De-risking)', en_text)
        self.assertIn('Equity: USD 50,180.00 (1/2 covered)', en_text)
        self.assertIn('Trading: Trades recorded (2 fills)', en_text)
        self.assertIn('⚠️ Attention', en_text)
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
        self.assertIn('Risk tier: Unavailable', no_fx)
        self.assertIn('Equity: Unavailable', no_fx)
        self.assertIn('Return: 1D N/A · 30D N/A', no_fx)
        self.assertIn('Trading: No trades', no_fx)

        with_fx = digest.render_portfolio_daily(
            payload, expected, outcomes, facts=facts,
            portfolio_context={'base_currency': 'USD', 'fx_to_base': {'HKD': 0.128205}},
        )
        self.assertIn('Equity: ≈ USD 200.00', with_fx)

    def test_attention_truncates_cleanly_within_max_units(self):
        expected = [_binding('ibkr', 'acct-1', 't-1', 'core', snapshot_only=True)]
        payload = SimpleNamespace(business_day='2026-12-04', locale='en', runs=[])
        ctx = {
            'risk_tier': 'balanced',
            'attention_items': [{'en': f'Notice number {i} requires check'} for i in range(40)],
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
        self.assertIn('Daily Report · 2026-12-04 (UTC+8)', text)
        self.assertIn('Configured risk tier: Balanced (Exposure 65% · Normal)', text)
        self.assertIn('Equity: USD 50,000.00', text)
        self.assertIn('Return: 1D 0.00% · 30D +2.50%', text)
        self.assertIn('Trading: No trades', text)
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
        self.assertIn('Equity: USD 3,000.00', rendered)
        self.assertIn('Trading: Trading status unconfirmed', rendered)
        self.assertIn('• 1 run(s) blocked by risk controls', rendered)
        self.assertIn('• 1 execution status(es) unconfirmed', rendered)
        self.assertNotIn('acct-b', rendered)
        self.assertNotIn('acct-u', rendered)

    def _execute(self, configuration, opener):
        self.sent = []
        self.now = getattr(self, 'now', NOW)

        def send(text):
            self.sent.append(text)
            return 123

        with patch.object(app.urllib.request, 'build_opener', return_value=opener) as build:
            status, result = app.execute_slot(
                date.fromisoformat(REPORT_DATE), DAY, False, {'scheduled_at': NOW.isoformat()},
                configuration, self.store, send, now=lambda: self.now,
                platform_config=_platform_config(configuration.expected))
        return status, result, build

    def test_configuration_reads_dynamic_endpoint_and_defers_validation_to_fetch(self):
        base = {
            'QRS_UNIFIED_NOTIFICATION_ENABLED': 'true',
            'DIGEST_DELIVERY_ENABLED': 'false',
            'DIGEST_DEADLINE_ALERT_ENABLED': 'true',
            'DIGEST_EXPECTED_TARGETS_JSON': json.dumps([_binding()]),
            'DIGEST_SCHEDULER_JOB_NAME': JOB,
            'DIGEST_RECIPIENT_SCOPE': 'synthetic',
            'DIGEST_CUTOVER_REPORT_DATE': '2026-12-01',
            'QSL_NOTIFY_LANG': 'zh',
            'DIGEST_TEMPLATE_VERSION': 'portfolio',
        }
        with patch.dict(os.environ, {
                **base,
                'DIGEST_PORTFOLIO_CONTEXT_ENDPOINT': '  ' + PORTFOLIO_ENDPOINT + '  ',
                'DIGEST_PORTFOLIO_CONTEXT_TOKEN': '  ' + TOKEN + '  '}, clear=True):
            configuration = app.Configuration.from_environment()
        self.assertEqual(configuration.portfolio_context_endpoint, PORTFOLIO_ENDPOINT)
        self.assertEqual(configuration.portfolio_context_token, TOKEN)
        self.assertNotIn(TOKEN, repr(configuration))

        for endpoint, token in (
            ('http://console.example' + app.PORTFOLIO_CONTEXT_PATH, TOKEN),
            ('https://console.example:8443' + app.PORTFOLIO_CONTEXT_PATH, TOKEN),
            (PORTFOLIO_ENDPOINT + '?business_day=' + DAY, TOKEN),
            (PORTFOLIO_ENDPOINT, 'too-short'),
        ):
            with self.subTest(endpoint=endpoint, token=token):
                with patch.dict(os.environ, {
                        **base, 'DIGEST_PORTFOLIO_CONTEXT_ENDPOINT': endpoint,
                        'DIGEST_PORTFOLIO_CONTEXT_TOKEN': token}, clear=True):
                    configuration = app.Configuration.from_environment()
                self.assertEqual(
                    app._fetch_portfolio_context(configuration, DAY, 5, opener=_Opener()),
                    (None, 'invalid_config'))

    def test_dynamic_portfolio_context_renders_live_data_in_both_locales_with_evidence(self):
        expected = [
            _binding('ibkr', 'acct-usd', 't-1', 'core'),
            _binding('longbridge', 'acct-hkd', 't-2', 'core'),
        ]
        rows = {
            f'ibkr/{DAY}/ibkr-acct-usd.json': {'runs': [_candidate(expected[0], 100.0, 'USD')]},
            f'longbridge/{DAY}/longbridge-acct-hkd.json': {'runs': [_candidate(expected[1], 780.0, 'HKD')]},
        }
        live_context = {
            'risk_tier': 'BALANCED_COMPOUNDING',
            'exposure_pct': 65,
            'risk_state': 'normal',
            'return_1d_pct': 0.48,
            'return_30d_pct': 3.18,
            'drawdown_pct': -1.2,
            'base_currency': 'USD',
            'fx_to_base': {'HKD': 0.128205},
            'attention_items': [{'kind': 'credential_expiry', 'days_remaining': 10}],
        }
        body = json.dumps({
            'ok': True,
            'business_day': DAY,
            'as_of': f'{DAY}T16:00:00Z',
            'schema_version': 'qsl.digest_portfolio_context.v1',
            'portfolio_context': live_context,
        }).encode()
        cases = (
            ('zh', [
                'Configured risk tier: Balanced (Exposure 65% · Normal)',
                'Equity: ≈ USD 200.00',
                'Return: 1D +0.48% · 30D +3.18% · Drawdown -1.20%',
                '• 1 credential expires in 10 days',
            ], 'Conservative'),
            ('en', [
                'Configured risk tier: Balanced (Exposure 65% · Normal)',
                'Equity: ≈ USD 200.00',
                'Return: 1D +0.48% · 30D +3.18% · Drawdown -1.20%',
                '• 1 credential expires in 10 days',
            ], 'Conservative'),
        )
        for locale, expected_lines, stale_label in cases:
            with self.subTest(locale=locale):
                self.store = MemoryStore(rows)
                opener = _Opener(body=body)
                configuration = _configuration(expected=expected, locale=locale)
                status, result, _ = self._execute(configuration, opener)
                self.assertEqual((status, result['delivery']), (200, 'accepted'))
                request, timeout = opener.calls[0]
                self.assertEqual(request.full_url, PORTFOLIO_ENDPOINT + '?business_day=' + DAY)
                self.assertEqual(request.get_header('Authorization'), 'Bearer ' + TOKEN)
                self.assertEqual(request.get_header('Accept'), 'application/json')
                self.assertEqual(request.get_header('User-agent'), 'QSL-Daily-Digest/1.0')
                self.assertTrue(1 <= timeout <= 15)
                self.assertEqual(opener.response.read_amount, 128 * 1024 + 1)
                text, = self.sent
                for line in expected_lines:
                    self.assertIn(line, text)
                self.assertNotIn(stale_label, text)
                self.assertNotIn('999,999', text)
                record = self.store.records[f'synthetic/{REPORT_DATE}.json']
                self.assertIn({'source': 'portfolio_context', 'status': 'present'}, record['source_evidence'])
                self.assertNotIn(TOKEN, json.dumps(record))
                self.assertNotIn(TOKEN, text)

    def test_dynamic_context_failures_fail_closed_without_static_fallback(self):
        valid = {'ok': True, 'business_day': DAY, 'portfolio_context': {'risk_tier': 'balanced'}}
        http_500 = urllib.error.HTTPError(
            PORTFOLIO_ENDPOINT, 500, 'Server Error', {}, io.BytesIO(b'SECRET-RESPONSE-BODY'))
        redirect_302 = urllib.error.HTTPError(
            PORTFOLIO_ENDPOINT, 302, 'Found', {'Location': 'https://evil.example/'}, io.BytesIO(b''))
        cases = (
            ('http_500', {'error': http_500}, {}, 'read_failed', True),
            ('network_timeout', {'error': TimeoutError('timed out')}, {}, 'read_failed', True),
            ('incomplete_read', {'read_error': IncompleteRead(b'{')}, {}, 'read_failed', True),
            ('redirect_302', {'error': redirect_302}, {}, 'read_failed', True),
            ('oversized', {'body': b'{' + b' ' * (128 * 1024)}, {}, 'invalid', True),
            ('invalid_json', {'body': b'not-json'}, {}, 'invalid', True),
            ('nan_json', {'body': b'{"ok":true,"business_day":"2026-12-03","portfolio_context":{"return_1d_pct":NaN}}'},
             {}, 'invalid', True),
            ('infinity_json', {'body': b'{"ok":true,"business_day":"2026-12-03","portfolio_context":{"return_1d_pct":Infinity}}'},
             {}, 'invalid', True),
            ('wrong_business_day', {'body': json.dumps({**valid, 'business_day': '2026-12-02'}).encode()},
             {}, 'invalid', True),
            ('unexpected_top_level_key', {'body': json.dumps({**valid, 'extra': 1}).encode()},
             {}, 'invalid', True),
            ('non_https', {'body': json.dumps(valid).encode()},
             {'endpoint': 'http://console.example' + app.PORTFOLIO_CONTEXT_PATH}, 'invalid_config', False),
            ('wrong_path', {'body': json.dumps(valid).encode()},
             {'endpoint': 'https://console.example/api/internal/other'}, 'invalid_config', False),
            ('embedded_port', {'body': json.dumps(valid).encode()},
             {'endpoint': 'https://console.example:8443' + app.PORTFOLIO_CONTEXT_PATH}, 'invalid_config', False),
            ('malformed_bracket_host', {'body': json.dumps(valid).encode()},
             {'endpoint': 'https://[bad' + app.PORTFOLIO_CONTEXT_PATH}, 'invalid_config', False),
            ('trailing_empty_query', {'body': json.dumps(valid).encode()},
             {'endpoint': PORTFOLIO_ENDPOINT + '?'}, 'invalid_config', False),
            ('trailing_empty_fragment', {'body': json.dumps(valid).encode()},
             {'endpoint': PORTFOLIO_ENDPOINT + '#'}, 'invalid_config', False),
            ('bad_token', {'body': json.dumps(valid).encode()}, {'token': 'too-short'}, 'invalid_config', False),
        )
        for name, transport, overrides, expected_status, expect_open in cases:
            with self.subTest(case=name):
                self.store = MemoryStore()
                opener = _Opener(**transport)
                configuration = _configuration(**overrides)
                status, result, _ = self._execute(configuration, opener)
                self.assertEqual((status, result['delivery']), (200, 'accepted'))
                self.assertEqual(len(opener.calls), 1 if expect_open else 0)
                if expect_open and opener.response is not None:
                    self.assertEqual(opener.response.read_amount, 128 * 1024 + 1)
                record = self.store.records[f'synthetic/{REPORT_DATE}.json']
                self.assertEqual(
                    [entry for entry in record['source_evidence'] if entry['source'] == 'portfolio_context'],
                    [{'source': 'portfolio_context', 'status': expected_status}])
                text, = self.sent
                self.assertIn('Risk tier: Unavailable', text)
                self.assertIn('Equity: Unavailable', text)
                self.assertNotIn('Conservative', text)
                self.assertNotIn('999,999', text)
                serialized = json.dumps({'record': record, 'result': result, 'text': text})
                self.assertNotIn(TOKEN, serialized)
                self.assertNotIn('SECRET-RESPONSE-BODY', serialized)

    def test_dynamic_fetch_skips_when_time_budget_is_exhausted(self):
        self.store = MemoryStore()
        self.now = datetime.fromisoformat('2026-12-04T08:21:00+08:00')
        opener = _Opener(body=json.dumps({'ok': True, 'business_day': DAY,
                                          'portfolio_context': {'risk_tier': 'balanced'}}).encode())
        status, result, _ = self._execute(_configuration(), opener)
        self.assertEqual((status, result['delivery']), (200, 'accepted'))
        self.assertEqual(opener.calls, [])
        record = self.store.records[f'synthetic/{REPORT_DATE}.json']
        self.assertEqual(
            [entry for entry in record['source_evidence'] if entry['source'] == 'portfolio_context'],
            [{'source': 'portfolio_context', 'status': 'read_failed'}])
        self.assertIn('Risk tier: Unavailable', self.sent[0])

    def test_static_portfolio_context_remains_when_endpoint_is_empty(self):
        self.store = MemoryStore()
        opener = _Opener(body=json.dumps({'ok': True, 'business_day': DAY,
                                          'portfolio_context': {'risk_tier': 'balanced'}}).encode())
        status, result, _ = self._execute(_configuration(endpoint=''), opener)
        self.assertEqual((status, result['delivery']), (200, 'accepted'))
        self.assertEqual(opener.calls, [])
        text, = self.sent
        self.assertIn('Configured risk tier: Conservative (Exposure 10% · Halted)', text)
        self.assertIn('Equity: USD 999,999.00', text)
        self.assertIn('Return: 1D -9.99% · 30D -99.00%', text)
        record = self.store.records[f'synthetic/{REPORT_DATE}.json']
        self.assertFalse([entry for entry in record['source_evidence']
                          if entry['source'] == 'portfolio_context'])

    def test_fetch_portfolio_context_clamps_timeout(self):
        payload = json.dumps({'ok': True, 'business_day': DAY,
                              'portfolio_context': {'risk_tier': 'balanced'}}).encode()
        lower, upper = _Opener(body=payload), _Opener(body=payload)
        configuration = _configuration()
        self.assertEqual(app._fetch_portfolio_context(configuration, DAY, 0, opener=lower),
                         ({'risk_tier': 'balanced'}, 'present'))
        self.assertEqual(lower.calls[0][1], 1)
        self.assertEqual(app._fetch_portfolio_context(configuration, DAY, 90, opener=upper),
                         ({'risk_tier': 'balanced'}, 'present'))
        self.assertEqual(upper.calls[0][1], 15)

    def test_no_redirect_handler_refuses_redirects(self):
        self.assertIsNone(app._NoRedirect().redirect_request(
            None, None, 302, 'Found', {}, 'https://evil.example/'))

    def test_fetch_portfolio_context_uses_no_redirect_opener(self):
        payload = json.dumps({'ok': True, 'business_day': DAY,
                              'portfolio_context': {'risk_tier': 'balanced'}}).encode()
        fake = _Opener(body=payload)
        captured = []

        def fake_build_opener(*handlers):
            captured.extend(handlers)
            return fake

        with unittest.mock.patch.object(app.urllib.request, 'build_opener', side_effect=fake_build_opener):
            result = app._fetch_portfolio_context(_configuration(), DAY, 10)
        self.assertEqual(result, ({'risk_tier': 'balanced'}, 'present'))
        self.assertEqual(len(captured), 1)
        self.assertIsInstance(captured[0], app._NoRedirect)

    def test_unavailable_fallback_is_bilingual(self):
        zh = digest.render_portfolio_daily_unavailable('2026-12-04', 'zh')
        en = digest.render_portfolio_daily_unavailable('2026-12-04', 'en')
        self.assertIn('Daily Report · 2026-12-04 (UTC+8)', zh)
        self.assertIn('real-time alerts', zh)
        self.assertIn('Daily Report · 2026-12-04 (UTC+8)', en)
        self.assertIn('real-time alerts', en)

    def test_weekend_not_run_renders_market_closed_without_attention(self):
        expected = [
            {'platform_id': 'ibkr', 'opaque_account_uid': 'acct-a', 'target_id': 'ibkr/a', 'strategy_profile': 'v2_s0'},
        ]
        facts = {('ibkr', 'acct-a'): {'snapshots': [{'as_of': '2026-12-06T19:00:00+08:00', 'equity': 1000.0, 'equity_currency': 'USD'}]}}
        weekend_zh = digest.render_portfolio_daily(
            SimpleNamespace(business_day='2026-12-06', locale='zh', runs=[]), expected, ['not_run'], facts=facts,
            portfolio_context={'total_equity': 1000.0, 'currency': 'USD', 'covered_accounts': 1, 'total_accounts': 1},
        )
        self.assertIn('Trading: Market closed; no trades', weekend_zh)
        self.assertNotIn('⚠️ Attention', weekend_zh)
        self.assertNotIn('Trading status unconfirmed', weekend_zh)

        weekend_en = digest.render_portfolio_daily(
            SimpleNamespace(business_day='2026-12-06', locale='en', runs=[]), expected, ['not_run'], facts=facts,
            portfolio_context={'total_equity': 1000.0, 'currency': 'USD', 'covered_accounts': 1, 'total_accounts': 1},
        )
        self.assertIn('Trading: Market closed; no trades', weekend_en)
        self.assertNotIn('⚠️ Attention', weekend_en)

        # Weekday not_run still fails closed as unconfirmed with an attention alert.
        weekday_zh = digest.render_portfolio_daily(
            SimpleNamespace(business_day='2026-12-07', locale='zh', runs=[]), expected, ['not_run'], facts=facts,
            portfolio_context={'total_equity': 1000.0, 'currency': 'USD', 'covered_accounts': 1, 'total_accounts': 1},
        )
        self.assertIn('Trading status unconfirmed', weekday_zh)
        self.assertIn('⚠️ Attention', weekday_zh)

    def test_weekday_control_plane_paused_standby_clears_unconfirmed_and_rejects_alert_status(self):
        expected = [
            _binding('ibkr', 'acct-1', 't-1', 'tqqq_growth_income'),
            _binding('schwab', 'acct-2', 't-2', 'soxl_soxx_trend_income'),
            _binding('firstrade', 'acct-3', 't-3', 'ibit_smart_dca'),
        ]
        facts = {
            ('ibkr', 'acct-1'): {'snapshots': [{'equity': 500.0, 'equity_currency': 'USD'}]},
            ('schwab', 'acct-2'): {'snapshots': [{'equity': 500.0, 'equity_currency': 'USD'}]},
            ('firstrade', 'acct-3'): {'snapshots': [{'equity': 500.0, 'equity_currency': 'USD'}]},
        }
        ctx = {'total_equity': 1500.0, 'currency': 'USD', 'covered_accounts': 3, 'total_accounts': 3}
        rendered_zh = digest.render_portfolio_daily(
            SimpleNamespace(business_day='2026-12-08', locale='zh', runs=[]),
            expected,
            ['paused', 'paused', 'scheduled_idle'],
            facts=facts,
            portfolio_context=ctx,
        )
        self.assertIn('Trading: No trades', rendered_zh)
        self.assertNotIn('Trading status unconfirmed', rendered_zh)
        self.assertNotIn('⚠️ Attention', rendered_zh)

        rendered_en = digest.render_portfolio_daily(
            SimpleNamespace(business_day='2026-12-08', locale='en', runs=[]),
            expected,
            ['paused', 'paused', 'scheduled_idle'],
            facts=facts,
            portfolio_context=ctx,
        )
        self.assertIn('Trading: No trades', rendered_en)
        self.assertNotIn('⚠️ Attention', rendered_en)

        # End-to-end collection: paused status='ok' classifies as 'paused', while status='alert' fails closed to 'not_run'.
        binding = _binding('schwab', 'acct-2', 't-2', 'soxl_soxx_trend_income')
        paused_row = {
            'platform_id': 'schwab',
            'opaque_account_uid': 'acct-2',
            'target_id': 't-2',
            'strategy_profile': 'soxl_soxx_trend_income',
            'business_day': DAY,
            'actually_ran': False,
            'cycle_count': 0,
            'order_count': None,
            'fill_count': None,
            'status': 'ok',
            'execution_status': 'not_run',
            'reason_code': 'paused',
            'notification_events': [],
        }
        cfg = _configuration(expected=[binding])
        end = datetime.fromisoformat(f'{REPORT_DATE}T08:10:00+08:00')
        slot = binding['candidate_slot']
        with patch.dict(os.environ, {'QRS_UNIFIED_NOTIFICATION_ENABLED': 'true'}, clear=False):
            ok_store = MemoryStore({f'schwab/{DAY}/{slot}.json': {'schema_version': 'qsl.digest_candidates.v1', 'producer_status': 'projected', 'runs': [paused_row]}})
            _, ok_outcomes, _ = app._sources(cfg, ok_store, DAY, end, now=lambda: NOW, monotonic=lambda: 0.0)
            self.assertEqual(ok_outcomes, ['paused'])

            alert_row = {**paused_row, 'status': 'alert'}
            alert_store = MemoryStore({f'schwab/{DAY}/{slot}.json': {'schema_version': 'qsl.digest_candidates.v1', 'producer_status': 'projected', 'runs': [alert_row]}})
            _, alert_outcomes, _ = app._sources(cfg, alert_store, DAY, end, now=lambda: NOW, monotonic=lambda: 0.0)
            self.assertEqual(alert_outcomes, ['not_run'])

    def test_no_action_zero_order_with_unknown_fill_count_does_not_false_alarm(self):
        expected = [_binding('ibkr', 'acct-1', 't-1', 'tqqq_growth_income')]
        facts = {('ibkr', 'acct-1'): {'snapshots': [{'equity': 1500.0, 'equity_currency': 'USD'}]}}
        no_action_payload = SimpleNamespace(
            business_day='2026-12-07',
            locale='zh',
            runs=[_run(
                'ibkr', 'acct-1', 't-1', 'tqqq_growth_income',
                order_count=0, order_count_status='known',
                fill_count=None, fill_count_status='unknown',
                execution_status='no_action',
            )],
        )
        rendered = digest.render_portfolio_daily(
            no_action_payload, expected, ['present'], facts=facts,
            portfolio_context={'total_equity': 1500.0, 'currency': 'USD', 'covered_accounts': 1, 'total_accounts': 1},
        )
        self.assertIn('Trading: No trades', rendered)
        self.assertNotIn('Trading status unconfirmed', rendered)
        self.assertNotIn('⚠️ Attention', rendered)

        # Known non-zero order_count, unknown order_count, fill read failure/contradiction,
        # degraded/unconfirmed, or non-ok status still fail closed.
        for label, overrides in (
            ('nonzero_orders', {'order_count': 2, 'order_count_status': 'known'}),
            ('unknown_orders', {'order_count': None, 'order_count_status': 'unknown'}),
            ('fill_read_failed', {'order_count': 0, 'order_count_status': 'known', 'fill_count_status': 'read_failed'}),
            ('contradictory_fill', {'order_count': 0, 'order_count_status': 'known', 'fill_count': 1, 'fill_count_status': 'unknown'}),
            ('degraded', {'order_count': 0, 'order_count_status': 'known', 'degraded': True}),
            ('unconfirmed', {'order_count': 0, 'order_count_status': 'known', 'unconfirmed': True}),
            ('non_ok_status', {'order_count': 0, 'order_count_status': 'known', 'status': 'error'}),
        ):
            with self.subTest(case=label):
                run = _run(
                    'ibkr', 'acct-1', 't-1', 'tqqq_growth_income',
                    order_count=overrides['order_count'],
                    order_count_status=overrides['order_count_status'],
                    fill_count=overrides.get('fill_count', None),
                    fill_count_status=overrides.get('fill_count_status', 'unknown'),
                    execution_status='no_action',
                )
                for attr in ('degraded', 'unconfirmed', 'status'):
                    if attr in overrides:
                        setattr(run, attr, overrides[attr])
                fail_closed = digest.render_portfolio_daily(
                    SimpleNamespace(business_day='2026-12-07', locale='zh', runs=[run]),
                    expected, ['present'], facts=facts,
                    portfolio_context={'total_equity': 1500.0, 'currency': 'USD', 'covered_accounts': 1, 'total_accounts': 1},
                )
                self.assertIn('• 1 execution status(es) unconfirmed', fail_closed)
                if label != 'nonzero_orders':
                    self.assertIn('Trading: Trading status unconfirmed', fail_closed)
                else:
                    self.assertIn('Trading: Orders pending confirmation', fail_closed)


class PortfolioReturnIconTest(unittest.TestCase):
    def test_negative_daily_return_uses_down_icon(self):
        self.assertTrue(digest._portfolio_return_line({'return_1d_pct': -5.64, 'drawdown_pct': -35.15})
                        .startswith('📉 Return: 1D -5.64% · 30D N/A · Drawdown -35.15%'))
        self.assertTrue(digest._portfolio_return_line({}).startswith('📈 Return: 1D N/A · 30D N/A'))

    def test_return_line_appends_short_as_of_date(self):
        ctx = {'return_1d_pct': -1.42, 'return_1d_as_of': '2026-12-11'}
        self.assertIn('1D -1.42% (12-11) · 30D N/A', digest._portfolio_return_line(ctx))

    def test_return_line_ignores_missing_or_malformed_as_of(self):
        for as_of in (None, '12/11', '2026-12-1', 20261211, '2026-12-11x'):
            ctx = {'return_1d_pct': -1.42, 'return_1d_as_of': as_of}
            self.assertIn('1D -1.42% · 30D', digest._portfolio_return_line(ctx))
        self.assertIn('1D N/A · 30D', digest._portfolio_return_line({'return_1d_as_of': '2026-12-11'}))


class PortfolioDigestTruthfulnessTests(unittest.TestCase):
    """Synthetic contexts only: staleness, FX loss, non-trading days, short history and drawdown caveat."""

    def _render(self, ctx, business_day='2026-12-14', accounts=3):
        expected = [_binding('ibkr', f'acct-{i}', f't-{i}', 'tqqq_growth_income') for i in range(accounts)]
        return digest.render_portfolio_daily(
            SimpleNamespace(business_day=business_day, locale='en', runs=[]),
            expected, ['scheduled_idle'] * accounts, facts={}, portfolio_context=ctx,
        )

    def test_missing_fx_is_not_reported_as_stale_snapshot(self):
        ctx = {'total_equity': 900.0, 'currency': 'USD', 'covered_accounts': 1, 'total_accounts': 3,
               'fx_missing_accounts': 2}
        text = self._render(ctx)
        self.assertIn('2 non-USD account(s) excluded: FX rate unavailable', text)
        self.assertNotIn('snapshot(s) missing', text)

    def test_missing_fx_and_missing_snapshot_are_reported_separately(self):
        ctx = {'total_equity': 900.0, 'currency': 'USD', 'covered_accounts': 1, 'total_accounts': 3,
               'fx_missing_accounts': 1}
        text = self._render(ctx)
        self.assertIn('1 non-USD account(s) excluded: FX rate unavailable', text)
        self.assertIn('1 account snapshot(s) missing', text)
        plain = self._render({k: v for k, v in ctx.items() if k != 'fx_missing_accounts'})
        self.assertIn('2 account snapshot(s) missing', plain)

    def test_coverage_shows_stale_accounts(self):
        ctx = {'total_equity': 900.0, 'currency': 'USD', 'covered_accounts': 3, 'total_accounts': 3,
               'stale_accounts': 2}
        self.assertIn('(3/3 covered, 2 of them not updated for over 36 h)', self._render(ctx))
        partial = dict(ctx, covered_accounts=2, stale_accounts=1)
        self.assertIn('(2/3 covered, 1 of them not updated for over 36 h)', self._render(partial))
        clean = dict(ctx, stale_accounts=0)
        self.assertNotIn('covered', self._render(clean))
        self.assertIn('(2/3 covered)', self._render(dict(clean, covered_accounts=2)))

    def test_non_trading_day_shows_last_session_return(self):
        ctx = {'return_1d_pct': -1.42, 'return_1d_as_of': '2026-12-11'}
        ctx = dict(ctx, business_day_is_session=False)
        self.assertIn('1D Market closed (last session 12-11: -1.42%)', digest._portfolio_return_line(ctx, '2026-12-12'))
        self.assertIn('1D -1.42% (12-11)', digest._portfolio_return_line(ctx, '2026-12-11'))
        self.assertIn('1D -1.42% (12-11)', digest._portfolio_return_line(ctx))
        self.assertIn('Market closed (last session 12-11', self._render(ctx, business_day='2026-12-13'))

    def test_closed_versus_delayed_depends_on_the_trading_calendar(self):
        base = {'return_1d_pct': -1.42, 'return_1d_as_of': '2026-12-11', 'stale_accounts': 2,
                'total_equity': 100.0, 'currency': 'USD', 'covered_accounts': 3, 'total_accounts': 3}
        cases = (
            ('2026-12-13', False, 'Market closed (last session 12-11: -1.42%)'),   # weekend
            ('2026-12-25', False, 'Market closed (last session 12-11: -1.42%)'),   # XNYS holiday
            ('2026-12-14', True, 'Data delayed (last session 12-11: -1.42%)'),      # stale weekday
        )
        for day, is_session, needle in cases:
            with self.subTest(day=day):
                text = self._render(dict(base, business_day_is_session=is_session), business_day=day)
                self.assertIn(needle, text)
                delayed_item = '2 account(s) not updated for over 36 h' in text and 'Data delayed:' in text
                self.assertEqual(delayed_item, is_session)
                self.assertEqual('Market closed (last' in text, not is_session)
        # No calendar answer: the return is shown without a market claim.
        text = self._render(base, business_day='2026-12-14')
        self.assertIn('1D -1.42% (12-11)', text)
        self.assertNotIn('Market closed (last', text)
        self.assertNotIn('Data delayed', text)
        # Delayed without a stale count still tells the reader.
        text = self._render({k: v for k, v in dict(base, business_day_is_session=True).items() if k != 'stale_accounts'},
                            business_day='2026-12-14')
        self.assertIn('Data delayed: latest observation 12-11', text)

    def test_multi_session_return_is_labelled_with_its_start(self):
        ctx = {'return_1d_pct': -0.63, 'return_1d_as_of': '2026-12-14', 'return_1d_from': '2026-12-11'}
        self.assertIn('1D -0.63% (12-14, since 12-11)', digest._portfolio_return_line(ctx, '2026-12-14'))

    def test_short_history_names_its_start(self):
        ctx = {'history_start': '2026-12-01', 'drawdown_pct': -2.0}
        self.assertIn('30D History under 30 days (since 12-01)', digest._portfolio_return_line(ctx))
        both = dict(ctx, return_30d_pct=3.0)
        self.assertIn('30D +3.00%', digest._portfolio_return_line(both))
        self.assertIn('30D N/A', digest._portfolio_return_line({'history_start': 'bad'}))

    def test_drawdown_caveat_only_when_flagged(self):
        ctx = {'drawdown_pct': -13.0, 'drawdown_flow_incomplete': True}
        self.assertIn('Drawdown -13.00% (cash flows not fully adjusted; for reference only)',
                      digest._portfolio_return_line(ctx))
        self.assertNotIn('for reference only', digest._portfolio_return_line({'drawdown_pct': -13.0}))
        self.assertNotIn('for reference only', digest._portfolio_return_line({'drawdown_flow_incomplete': True}))

    def test_weekend_replay_with_synthetic_context(self):
        ctx = {'total_equity': 100.0, 'currency': 'USD', 'covered_accounts': 6, 'total_accounts': 8,
               'fx_missing_accounts': 2, 'stale_accounts': 2, 'return_1d_pct': -1.42,
               'return_1d_as_of': '2026-12-11', 'history_start': '2026-12-03', 'drawdown_pct': -13.0,
               'drawdown_flow_incomplete': True, 'business_day_is_session': False}
        text = self._render(ctx, business_day='2026-12-13', accounts=8)
        for needle in ('6/8 covered, 2 of them not updated for over 36 h', '2 non-USD account(s) excluded: FX rate unavailable',
                       'Market closed (last session 12-11: -1.42%)', 'History under 30 days (since 12-03)',
                       'for reference only'):
            self.assertIn(needle, text)
        self.assertNotIn('snapshot(s) missing', text)


if __name__ == '__main__':
    unittest.main()

"""Offline unified rendering, guard and no-send regression tests."""
from dataclasses import replace
import io
import json
import os
import unittest
import tempfile
from pathlib import Path
from contextlib import redirect_stdout
from unittest.mock import patch
import daily_digest_notify as digest
from unified_daily_digest import render


def payload(*runs):
    return digest.DailyDigestInput(business_day="2026-10-15", runs=runs,
        evidence_coverage=digest.EvidenceCoverage(candidates_loaded=True))


def row(platform="schwab", **kwargs):
    return digest.DigestRunEntry(platform_id=platform, strategy_profile="synthetic_core", **kwargs)


def test_idle_is_silent_and_trading_is_bilingual_without_diagnostics():
    assert render(payload(row())) == ""
    text = render(payload(row(fill_count=2, order_count=2), row("ibkr")))
    assert "订单 Orders 2" in text and "成交 Fills 2" in text
    assert "ibkr" not in text and "Diagnostics" not in text and "心跳" not in text


def test_all_platforms_fit_one_message_and_real_issue_is_visible():
    rows = [row(p, fill_count=1, order_count=1) for p in ("schwab", "ibkr", "longbridge", "firstrade")]
    text = render(payload(*rows))
    assert all(p in text for p in ("Schwab", "IBKR", "LongBridge", "Firstrade"))
    assert "Diagnostics" not in text
    text = render(payload(*rows, row("other", status="alert")))
    assert "需关注 / Diagnostics" in text and "执行异常 / Execution issue" in text


def test_unknown_does_not_become_idle_and_source_errors_are_specific():
    text = render(payload(row(order_count=None, order_count_status="unknown")))
    assert "Incomplete execution evidence" in text
    source = replace(payload(), evidence_coverage=digest.EvidenceCoverage(candidate_failures=({"reason": "read_failed"},)))
    assert "Source read failure" in render(source)


def test_large_digest_stays_below_telegram_utf16_budget():
    text = render(payload(*(row(f"synthetic-{i}", strategy_label="🚀" * 100, fill_count=1, order_count=1) for i in range(100))))
    assert len(text.encode("utf-16-le")) // 2 <= 3900
    assert "more items omitted" in text



# The repository CI uses unittest discovery; keep these cases visible there.
class UnifiedDailyDigestTests(unittest.TestCase):
    test_idle = staticmethod(test_idle_is_silent_and_trading_is_bilingual_without_diagnostics)
    test_five_platforms = staticmethod(test_all_platforms_fit_one_message_and_real_issue_is_visible)
    test_unknown = staticmethod(test_unknown_does_not_become_idle_and_source_errors_are_specific)
    test_length = staticmethod(test_large_digest_stays_below_telegram_utf16_budget)

class UnifiedFillFactsTests(unittest.TestCase):
    def test_completed_execution_without_fill_count_keeps_fill_uncertainty_visible(self):
        text = render(payload(row(order_count=1, fill_count=None, fill_count_status="unknown", execution_status="executed")))
        self.assertIn("订单 Orders 1", text)
        self.assertIn("Fill count unknown", text)
        self.assertNotIn("Fills 1", text)
        self.assertIn("Diagnostics", text)


class UnifiedCoverageTests(unittest.TestCase):
    def test_declared_target_inventory_is_required_and_missing_targets_are_visible(self):
        import daily_digest_aggregator as aggregator
        from test_daily_digest_ux import config
        expected = [dict(platform_id='schwab', strategy_profile='synthetic_core', target_id='synthetic-a'),
                    dict(platform_id='ibkr', strategy_profile='synthetic_core', target_id='synthetic-b')]
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {'QSL_ROUTINE_NOTIFICATION_MODE': 'daily_digest'}, clear=True), patch.object(aggregator, 'load_platform_config', return_value=config()):
            path = Path(directory) / 'candidates.json'
            path.write_text(json.dumps({'runs': [dict(expected[0], actually_ran=True, business_day='2026-10-15', order_count=1, fill_count=1, status='ok')]}))
            with self.assertRaisesRegex(ValueError, 'digest_expected_targets_required'):
                aggregator.build_digest_payload(business_day='2026-10-15', candidates_path=path)
            os.environ['DIGEST_EXPECTED_TARGETS_JSON'] = json.dumps(expected)
            result, text, collected = aggregator.build_digest_payload(business_day='2026-10-15', candidates_path=path)
            self.assertEqual(len(collected.coverage.missing_targets), 1)
            self.assertIn('Target report missing', text)

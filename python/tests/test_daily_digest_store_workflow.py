from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "python/scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
import daily_digest_aggregator as aggregator


class DailyDigestStoreWorkflowTests(unittest.TestCase):
    def digest_receipt(self, env, layout="sections_v2"):
        with mock.patch.dict(os.environ, env, clear=True):
            payload, text, collected = aggregator.build_digest_payload(
                business_day="2026-10-12", layout=layout, locale="zh",
            )
        return aggregator.build_receipt(payload, collected, message_chars=len(text)), text

    def test_configured_store_without_valid_outcome_cannot_claim_complete_coverage(self):
        for state in ["", "disabled", "private-target-invalid"]:
            with self.subTest(state=state), mock.patch.dict(os.environ, {
                "DIGEST_CANDIDATES_GCS_URI": "gs://synthetic-private/digest-candidates",
                "DIGEST_CANDIDATES_STORE_STATUS": state,
                "DIGEST_CANDIDATES_STORE_REASON": "private-target-secret",
            }, clear=True):
                payload, text, collected = aggregator.build_digest_payload(
                    business_day="2026-10-12", locale="zh")
                receipt = aggregator.build_receipt(payload, collected, message_chars=len(text))
                self.assertTrue(receipt["source_coverage"]["has_source_failures"])
                self.assertNotIn("private-target", json.dumps(receipt))

    def test_disabled_store_preserves_default_unknown_and_legacy_idle(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            payload, text, collected = aggregator.build_digest_payload(
                business_day="2026-10-12", locale="zh")
        self.assertFalse(collected.coverage.has_source_failures)
        self.assertEqual(payload.evidence_status, "evidence_unknown")
        self.assertIn("证据未知", text)
        with tempfile.TemporaryDirectory() as tmp:
            empty = Path(tmp) / "empty.json"
            empty.write_text('{"runs":[]}')
            receipt, _ = self.digest_receipt({"DIGEST_CANDIDATES_PATH": str(empty), "DIGEST_CANDIDATES_STORE_STATUS": "disabled"})
            self.assertEqual(receipt["evidence_status"], "verified_idle")

    def test_unmarked_bad_candidate_input_remains_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.json"
            bad.write_text("{invalid legacy JSON")
            for state in ["", "disabled", "loaded"]:
                with self.subTest(state=state), self.assertRaises(json.JSONDecodeError):
                    self.digest_receipt({"DIGEST_CANDIDATES_PATH": str(bad), "DIGEST_CANDIDATES_STORE_STATUS": state})

    def test_required_row_fields_reject_invalid_source_without_registry_allowlist(self):
        valid = {"platform_id": "synthetic-platform", "strategy_profile": "synthetic-strategy",
                 "business_day": "2026-10-12", "actually_ran": True, "fill_count": 0}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "candidates.json"
            for field in ["platform_id", "strategy_profile", "actually_ran"]:
                path.write_text(json.dumps({"runs": [{key: value for key, value in valid.items() if key != field}]}))
                with self.subTest(missing=field), self.assertRaises(ValueError):
                    self.digest_receipt({"DIGEST_CANDIDATES_PATH": str(path)})
                with self.subTest(failed_missing=field):
                    receipt, text = self.digest_receipt({
                        "DIGEST_CANDIDATES_PATH": str(path), "DIGEST_CANDIDATES_STORE_STATUS": "failed",
                        "DIGEST_CANDIDATES_STORE_REASON": "candidate_store_merge_failed",
                    })
                    self.assertEqual(receipt["evidence_status"], "evidence_unknown")
                    self.assertIsNone(receipt["total_fills"])
                    self.assertFalse(receipt["source_coverage"]["candidates_loaded"])
                    self.assertIn("候选读取失败", text)
            for actually_ran in [True, False]:
                path.write_text(json.dumps({"runs": [{**valid, "actually_ran": actually_ran}]}))
                receipt, _ = self.digest_receipt({"DIGEST_CANDIDATES_PATH": str(path)})
                self.assertEqual(receipt["evidence_status"], "has_runs" if actually_ran else "verified_idle")
                self.assertEqual(receipt["total_fills"], 0)
                self.assertFalse(receipt["source_coverage"]["has_source_failures"])

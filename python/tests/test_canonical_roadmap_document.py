from __future__ import annotations

import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
CANONICAL_ROADMAP = ROOT / "docs" / "qsl-p0-p6-current-state-and-driver-policy.md"
HISTORICAL_POINTER = ROOT / "docs" / "quant-roadmap.md"


class CanonicalRoadmapDocumentTest(unittest.TestCase):
    def test_canonical_document_preserves_required_governance_boundaries(self):
        text = CANONICAL_ROADMAP.read_text(encoding="utf-8")

        for required_text in (
            "ARCHITECTURE_AND_DATED_EVIDENCE_REFERENCE",
            "Runtime, broker, and strategy facts must always be re-read from authoritative sources before acting.",
            "without expanding into other stages, repositories, or execution targets",
            "Keep one writer per repository; serialize public contract updates, shared environments, and same-account capital operations.",
            "NO_DRIVER_PARKED",
            "P0",
            "Automated GitHub Codex PR review callers were retired",
            "P1–P3",
            "TQQQ/Alpaca track is **non-live**",
            "tqqq_core_only_p2_v5",
            "Automated paper risk-control contract implemented",
            "Shadow risk-control contract, create-only shadow ledger",
            "P4",
        ):
            with self.subTest(required_text=required_text):
                self.assertIn(required_text, text)

        self.assertNotIn("/Users/", text)
        self.assertNotIn("/home/", text)

    def test_historical_pointer_targets_the_repo_local_canonical_document(self):
        text = HISTORICAL_POINTER.read_text(encoding="utf-8")

        self.assertIn("HISTORICAL_POINTER_ONLY", text)
        self.assertIn("qsl-p0-p6-current-state-and-driver-policy.md", text)
        self.assertNotIn("/Users/", text)
        self.assertNotIn("/home/", text)


if __name__ == "__main__":
    unittest.main()

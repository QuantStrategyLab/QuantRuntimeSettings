"""Missing infrastructure configuration fails before external operations."""

import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python/scripts"))
import promotion_signature



class InfrastructureConfigurationTests(unittest.TestCase):


    def test_missing_benchmark_url_stops_before_fetching_prices(self):
        result = subprocess.run(
            ["node", str(ROOT / "scripts/sync_market_benchmark_closes.mjs")],
            env={"PATH": os.environ["PATH"]}, capture_output=True, text=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("MARKET_BENCHMARK_SYNC_URL is required", result.stderr)
        self.assertNotIn("fetched series=", result.stdout)

    def test_missing_or_invalid_promotion_project_mapping_fails_closed(self):
        for value in ("", "[]", '{"ibkr":"../../other"}', '{"ibkr":null}'):
            with self.subTest(value=value), patch.dict(os.environ, {"QSL_PROMOTION_ROOT_PROJECTS_JSON": value}):
                with self.assertRaisesRegex(ValueError, "QSL_PROMOTION_ROOT_PROJECTS_JSON"):
                    promotion_signature.load_trusted_root("ibkr", {"ibkr": "a" * 64})

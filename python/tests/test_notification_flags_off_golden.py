import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import daily_digest_aggregator as aggregator
from test_daily_digest_ux import config

GOLDEN = Path(__file__).with_name("fixtures") / "notification_main_golden.json"
DAY = "2026-10-15"

LEGACY_PRESENTATION_HASHES = {
    "immediate/zh/v1/blocked": "07f7d22774271a7049208d12ebb7b6bad1962d5d3fba61ce701357e91247ea4a",
    "immediate/zh/sections_v2/blocked": "ba5ac99e92d4e4f800156841b5b40500beda9b12e45689160764dae0f95a6db6",
    "immediate/en/v1/blocked": "8455c862edeb0d7c76c79a5d5bf1d5adc194dd89d9c1749c0a12747af0567dbc",
    "immediate/en/sections_v2/blocked": "0c9a77a1c0fd36bc4b863e613d659e54702c68838ec3ff7901eaadeda34409d3",
}

for _locale in ("zh", "en"):
    for _layout in ("v1", "sections_v2"):
        for _scenario, _digest in {
            "orders": "3a9c65f38b1d95b1a11a391136b297909137668657486e235bb9915b84779615",
            "blocked": "926f12e5febb7a49eb513f8ad797b00571518689601c43bdbac7b401e8b30a35",
            "unknown": "b284c7ac837cbe07cee3ca08cccb515d7e6f51a6883e67d7409f997ba53c4dd1",
        }.items():
            LEGACY_PRESENTATION_HASHES[f"daily_digest/{_locale}/{_layout}/{_scenario}"] = _digest


def record_main_behavior(flag=None):
    records = {}
    for mode in ("immediate", "daily_digest"):
        for locale in ("zh", "en"):
            for layout in ("v1", "sections_v2"):
                for scenario in ("idle", "orders", "blocked", "unknown"):
                    row = dict(platform_id="schwab", strategy_profile="synthetic_core",
                               target_id="synthetic-target", opaque_account_uid="synthetic-account",
                               actually_ran=True, business_day=DAY, order_count=0, fill_count=0,
                               cycle_count=1)
                    if scenario == "orders":
                        row.update(order_count=2, fill_count=1, execution_status="executed")
                    elif scenario == "blocked":
                        row.update(status="alert", execution_status="blocked", rebalance_conclusion="blocked",
                                   block_reason=dict(reason_code="strategy_risk_rejected",
                                                     order_submitted_this_run=False))
                    elif scenario == "unknown":
                        row.update(fill_count=None, order_count=None, reason_code="schwab_fills_not_connected")
                    env = {"QSL_ROUTINE_NOTIFICATION_MODE": mode}
                    if flag is not None:
                        env["QRS_UNIFIED_NOTIFICATION_ENABLED"] = flag
                    with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, env, clear=True):
                        path = Path(directory) / "input.json"
                        path.write_text(json.dumps({"runs": [row]}))
                        with patch.object(aggregator, "load_platform_config", return_value=config([row])):
                            _, text, _ = aggregator.build_digest_payload(
                                business_day=DAY, locale=locale, layout=layout, candidates_path=path)
                    records["/".join((mode, locale, layout, scenario))] = hashlib.sha256(text.encode()).hexdigest()
    return records


class FlagsOffGoldenTests(unittest.TestCase):
    def test_render_unchanged_when_off(self):
        expected = {key: row["render_sha256"] for key, row in json.loads(GOLDEN.read_text())["records"].items()}
        expected.update(LEGACY_PRESENTATION_HASHES)
        for value in (None, "", "false", "invalid"):
            with self.subTest(flag=value):
                self.assertEqual(record_main_behavior(value), expected)

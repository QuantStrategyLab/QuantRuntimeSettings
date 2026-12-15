from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).parents[2]
MODULE_PATH = ROOT / "python" / "scripts" / "runtime_target_lifecycle.py"
SPEC = importlib.util.spec_from_file_location("runtime_target_lifecycle", MODULE_PATH)
assert SPEC and SPEC.loader
lifecycle = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = lifecycle
SPEC.loader.exec_module(lifecycle)


def _snapshot(**overrides: object) -> dict[str, object]:
    values: dict[str, object] = {
        "source_id": "longbridge.sg",
        "target_id": "longbridge.sg",
        "platform": "longbridge",
        "configured_state": "disabled",
        "execution_mode": "dry_run",
        "runtime_guard": "pass",
        "execution_heartbeat": "not_applicable",
        "observed_at": "2026-08-30T00:00:00Z",
    }
    values.update(overrides)
    return lifecycle.build_runtime_target_lifecycle_source_snapshot(**values)


class RuntimeTargetLifecycleTest(unittest.TestCase):
    def test_console_runtime_status_board_uses_only_the_read_only_central_api(self) -> None:
        src_root = ROOT / "web" / "strategy-switch-console" / "frontend" / "src"
        sources = "\n".join(
            path.read_text(encoding="utf-8")
            for path in sorted(src_root.rglob("*"))
            if path.suffix in {".ts", ".tsx"}
        )
        self.assertNotIn('id="runtime-target-lifecycle-list"', sources)
        self.assertNotIn("function renderRuntimeTargetLifecycle()", sources)
        self.assertNotIn("/api/runtime-target-lifecycle", sources)

    def test_disabled_target_remains_in_no_order_validation_lane(self) -> None:
        snapshot = _snapshot()

        target = snapshot["targets"][0]
        self.assertEqual(
            snapshot["schema_version"],
            "qsl_runtime_target_lifecycle_source_snapshot.v1",
        )
        self.assertEqual(target["target"]["configured_state"], "disabled")
        self.assertEqual(
            target["disposition"],
            {
                "code": "continue_disabled_validation",
                "reason_code": "target_intentionally_disabled",
            },
        )
        self.assertIs(target["no_order"], True)


    def test_enabled_target_continues_monitoring_when_checks_pass(self) -> None:
        snapshot = _snapshot(
            configured_state="enabled",
            execution_mode="paper",
            execution_heartbeat="pass",
        )

        self.assertEqual(
            snapshot["targets"][0]["disposition"],
            {
                "code": "continue_enabled_monitoring",
                "reason_code": "none",
            },
        )


    def test_monitoring_failures_park_without_changing_target_state(self) -> None:
        cases = [
        ("attention", "pass", "runtime_guard_attention"),
        ("pass", "attention", "execution_heartbeat_attention"),
        ("unavailable", "pass", "monitoring_unavailable"),
        ]
        for runtime_guard, execution_heartbeat, reason_code in cases:
            with self.subTest(
                runtime_guard=runtime_guard,
                execution_heartbeat=execution_heartbeat,
            ):
                snapshot = _snapshot(
                    configured_state="enabled",
                    execution_mode="paper",
                    runtime_guard=runtime_guard,
                    execution_heartbeat=execution_heartbeat,
                )

                self.assertEqual(
                    snapshot["targets"][0]["disposition"],
                    {
                        "code": "parked",
                        "reason_code": reason_code,
                    },
                )
                self.assertIs(snapshot["targets"][0]["no_order"], True)


    def test_disabled_target_rejects_an_execution_heartbeat_claim(self) -> None:
        with self.assertRaisesRegex(lifecycle.RuntimeTargetLifecycleError, "not_applicable"):
            _snapshot(execution_heartbeat="pass")

class DeploymentObservationTest(unittest.TestCase):
    def test_real_deployment_is_separate_from_desired_state(self):
        observation = {'runtime_enabled': False, 'scheduler_state': 'paused',
                       'strategy_profile': 'soxl_soxx_trend_income', 'execution_mode': 'live'}
        snapshot = _snapshot(deployment=observation)
        self.assertEqual(snapshot['targets'][0]['deployment'], observation)

    def test_unknown_is_not_disabled(self):
        observation = {'runtime_enabled': None, 'scheduler_state': 'unknown',
                       'strategy_profile': None, 'execution_mode': None}
        self.assertIsNone(_snapshot(deployment=observation)['targets'][0]['deployment']['runtime_enabled'])

    def test_raw_provider_fields_and_non_boolean_switch_are_rejected(self):
        base = {'runtime_enabled': False, 'scheduler_state': 'paused',
                'strategy_profile': None, 'execution_mode': None}
        for change in [{'runtime_enabled': 'false'}, {'project': 'not-publishable'}, {'scheduler_state': 'success'}]:
            with self.assertRaises(lifecycle.RuntimeTargetLifecycleError):
                _snapshot(deployment={**base, **change})

    def test_extended_observation_is_optional_and_closed(self):
        deployment = dict(
            runtime_enabled=False, scheduler_state="paused", strategy_profile=None, execution_mode="live",
            effective_runtime_enabled=False, effective_dry_run_only=True, gate_sources="qsl_prefixed",
            execution_jobs=[{"role": "main", "state": "paused"}],
            read_only_jobs=[{"role": "probe", "state": "enabled"}], observed_at="2026-08-30T00:00:00Z",
            coverage=dict(serving_revision_confirmed=True, identity_verified=True, jobs_complete=True,
                          required_execution_roles=["main"]),
        )
        self.assertEqual(_snapshot(deployment=deployment)["targets"][0]["deployment"], deployment)
        for change in [
            {"effective_runtime_enabled": 0}, {"effective_dry_run_only": "true"}, {"gate_sources": "both"},
            {"execution_jobs": [{"role": "main", "state": "ok"}]}, {"read_only_jobs": [{}]},
            {"execution_jobs": [{"role": "main", "state": "paused", "uri": "hidden"}]},
            {"coverage": {"jobs_complete": 1}}, {"coverage": {"required_execution_roles": ["bad role"]}},
            {"observed_at": None}, {"observed_at": "invalid"},
        ]:
            with self.subTest(change=change), self.assertRaises(lifecycle.RuntimeTargetLifecycleError):
                _snapshot(deployment={**deployment, **change})

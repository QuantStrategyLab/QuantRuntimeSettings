"""Unit tests for generic platform-config overlay loading and 23x5/multi-market validation."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python" / "scripts"))

import build_config
import build_platform_config
import build_runtime_switch
import config_overlay
import runtime_settings


class ConfigOverlayTests(unittest.TestCase):
    def test_retired_runtime_targets(self):
        config = build_config.load_config()
        for value in ([], ["schwab.primary"], ["longbridge.hk", "firstrade.primary"], ["ibkr.soxl", "ibkr.tqqq"]):
            self.assertEqual(build_config.validate(dict(config, retired_runtime_targets=value)), [])
        for value in (None, "schwab.primary", ["schwab.other"], ["ibkr.unknown"], [{}], ["schwab.primary"] * 2):
            errors = build_config.validate(dict(config, retired_runtime_targets=value))
            self.assertTrue(any("retired_runtime_targets" in error for error in errors), value)

    def test_default_load_without_overlay_matches_base_file(self):
        base = json.loads((ROOT / "platform-config.json").read_text(encoding="utf-8"))
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("QSL_CONFIG_OVERLAY_PATH", None)
            os.environ.pop("QSL_CONFIG_OVERLAY_JSON", None)
            loaded = build_config.load_config()
        self.assertEqual(loaded, base)
        self.assertEqual(build_config.validate(loaded), [])

    def test_inline_json_overlay_merges_and_validates_multi_market_and_23x5(self):
        overlay_text = (ROOT / "examples" / "platform-config.overlay.example.json").read_text(
            encoding="utf-8"
        )
        loaded = config_overlay.load_platform_config(
            ROOT / "platform-config.json",
            env={"QSL_CONFIG_OVERLAY_JSON": overlay_text},
        )
        self.assertEqual(
            loaded["platforms"]["ibkr"]["default_account"]["target_name"],
            "acct_example_01",
        )
        self.assertEqual(
            loaded["platforms"]["ibkr"]["repository"],
            "QuantStrategyLab/InteractiveBrokersPlatform",
        )
        self.assertIn("futures_us", loaded["domains"])
        self.assertIn("us_23x5_overnight", loaded["scheduling"]["profiles"])
        self.assertEqual(build_config.validate(loaded), [])

    def test_file_path_overlay_applies_cleanly(self):
        overlay = {
            "scheduling": {
                "profiles": {
                    "us_23x5_night_only": {
                        "timezone": "America/New_York",
                        "main_time": "10 21 * * 0,1-5",
                        "probe_time": "5 21 * * 0,1-5",
                        "precheck_time": "0 21 * * 0,1-5",
                    }
                }
            }
        }
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "overlay.json"
            path.write_text(json.dumps(overlay), encoding="utf-8")
            loaded = config_overlay.load_platform_config(
                ROOT / "platform-config.json",
                env={"QSL_CONFIG_OVERLAY_PATH": str(path)},
            )
        self.assertEqual(build_config.validate(loaded), [])

    def test_rejects_secret_bearing_keys(self):
        for bad_key in ("API_KEY", "CLIENT_SECRET", "BOT_TOKEN", "private_key", "password_hash"):
            with self.subTest(bad_key=bad_key):
                payload = json.dumps({"platforms": {"ibkr": {bad_key: "synthetic"}}})
                with self.assertRaisesRegex(ValueError, "secret-bearing"):
                    config_overlay.load_platform_config(
                        ROOT / "platform-config.json",
                        env={"QSL_CONFIG_OVERLAY_JSON": payload},
                    )

    def test_rejects_conflicting_overlay_env_vars_and_non_object_payloads(self):
        with self.assertRaisesRegex(ValueError, "at most one"):
            config_overlay.load_overlay_payload(
                {
                    "QSL_CONFIG_OVERLAY_PATH": "/tmp/a.json",
                    "QSL_CONFIG_OVERLAY_JSON": "{}",
                }
            )
        with self.assertRaisesRegex(ValueError, "JSON object"):
            config_overlay.load_overlay_payload({"QSL_CONFIG_OVERLAY_JSON": "[]"})

    def test_overlay_propagates_across_console_and_runtime_consumers(self):
        base = json.loads((ROOT / "platform-config.json").read_text(encoding="utf-8"))
        overlay = json.loads(
            (ROOT / "examples" / "platform-config.overlay.example.json").read_text(encoding="utf-8")
        )
        overlay["platforms"]["ibkr"]["default_account"].update(
            {
                "account_selector": ["U0000999"],
                "deployment_selector": "priv-ibkr",
                "account_scope": "PRIV",
            }
        )
        strategy_key = next(iter(base["strategies"]))
        base_strategy = dict(base["strategies"][strategy_key])
        overlay["strategies"] = {
            strategy_key: {
                **base_strategy,
                "domain": "futures_us",
                "scheduler_profile": "us_23x5_overnight",
            }
        }
        env_patch = {"QSL_CONFIG_OVERLAY_JSON": json.dumps(overlay)}
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp, patch.dict(os.environ, env_patch, clear=False):
            os.environ.pop("QSL_CONFIG_OVERLAY_PATH", None)
            tmp_dir = Path(tmp)
            profiles_path = tmp_dir / "profiles_from_build_config.json"
            target_js = tmp_dir / "config.js"
            strategy_js = tmp_dir / "strategy_profiles_asset.js"
            strategy_json = tmp_dir / "strategy-profiles.example.json"
            projection_json = tmp_dir / "runtime-catalog-projection.json"

            with (
                patch.object(build_config, "STRATEGY_PROFILES_PATH", profiles_path),
                patch.object(build_platform_config, "TARGET", target_js),
                patch.object(build_platform_config, "STRATEGY_TARGET", strategy_js),
                patch.object(build_platform_config, "STRATEGY_EXAMPLE_TARGET", strategy_json),
                patch.object(build_platform_config, "RUNTIME_CATALOG_PROJECTION_TARGET", projection_json),
                patch.object(
                    build_config,
                    "run_sync_script",
                    side_effect=lambda: self.assertEqual(build_platform_config.main(), 0),
                ),
                patch.object(sys, "argv", ["build_config.py"]),
            ):
                self.assertEqual(build_config.main(), 0)

            for artifact in (target_js, strategy_js, strategy_json, projection_json):
                text = artifact.read_text(encoding="utf-8")
                for secret_routing in ("acct_example_01", "U0000999", "priv-ibkr", "PRIV"):
                    self.assertNotIn(secret_routing, text, (artifact.name, secret_routing))
            self.assertIn('"domain": "futures_us"', strategy_js.read_text(encoding="utf-8"))
            rendered_profiles = {
                entry["profile"]: entry
                for entry in json.loads(strategy_json.read_text(encoding="utf-8"))
            }
            self.assertEqual(rendered_profiles[strategy_key]["domain"], "futures_us")
            projection = json.loads(projection_json.read_text(encoding="utf-8"))
            projection_strategies = {
                entry["profile"]: entry for entry in projection["strategies"]
            }
            self.assertEqual(
                projection_strategies[strategy_key]["domain"],
                "futures_us",
            )

            with patch.object(sys, "argv", ["build_platform_config.py", "--check"]):
                with (
                    patch.object(build_platform_config, "TARGET", target_js),
                    patch.object(build_platform_config, "STRATEGY_TARGET", strategy_js),
                    patch.object(build_platform_config, "STRATEGY_EXAMPLE_TARGET", strategy_json),
                    patch.object(build_platform_config, "RUNTIME_CATALOG_PROJECTION_TARGET", projection_json),
                ):
                    self.assertEqual(build_platform_config.main(), 0)

            scheduler = build_runtime_switch._scheduler_plan_for_strategy(strategy_key)
            self.assertEqual(scheduler["main_time"], "15 21 * * 0-5")
            market = build_runtime_switch._market_plan_for_strategy(strategy_key)
            self.assertEqual(market["market"], "CME")
            self.assertEqual(market["market_calendar"], "CME_GLOBEX")
            loaded_settings = runtime_settings.load_platform_config()
            ibkr_default = loaded_settings["platforms"]["ibkr"]["default_account"]
            self.assertEqual(ibkr_default["target_name"], "acct_example_01")
            self.assertEqual(ibkr_default["account_selector"], ["U0000999"])

    def test_build_config_module_excludes_private_account_routing_fields(self):
        base = json.loads((ROOT / "platform-config.json").read_text(encoding="utf-8"))
        base["platforms"]["ibkr"]["default_account"].update(
            {
                "account_selector": ["U0000999"],
                "deployment_selector": "priv-ibkr",
                "account_scope": "PRIV",
            }
        )
        rendered = build_platform_config.build_config_module(base)
        for field in ('"account_selector"', '"deployment_selector"', '"account_scope"', "U0000999", "priv-ibkr"):
            self.assertNotIn(field, rendered)

    def test_relative_overlay_path_survives_build_subprocess_cwd(self):
        with tempfile.TemporaryDirectory() as outside_tmp:
            outside_dir = Path(outside_tmp)
            overlay_file = outside_dir / "overlay.json"
            overlay_file.write_text('{"scheduling": {"profiles": {}}}', encoding="utf-8")
            original_cwd = Path.cwd()
            try:
                os.chdir(outside_dir)
                child_env = config_overlay.normalized_overlay_environ(
                    {**os.environ, "QSL_CONFIG_OVERLAY_PATH": "overlay.json"}
                )
            finally:
                os.chdir(original_cwd)

            resolved_path = Path(child_env["QSL_CONFIG_OVERLAY_PATH"])
            self.assertTrue(resolved_path.is_absolute())
            self.assertEqual(resolved_path, overlay_file.resolve())
            result = subprocess.run(
                [sys.executable, str(ROOT / "python" / "scripts" / "build_platform_config.py"), "--check"],
                cwd=ROOT,
                env=child_env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_us_23x5_overlay_allows_live_ibkr_target_validation(self):
        base = json.loads((ROOT / "platform-config.json").read_text(encoding="utf-8"))
        overlay = json.loads(
            (ROOT / "examples" / "platform-config.overlay.example.json").read_text(encoding="utf-8")
        )
        strategy_key = "tqqq_growth_income"
        base_strategy = dict(base["strategies"][strategy_key])
        base_strategy["scheduler_profile"] = "us_23x5_overnight"
        overlay["strategies"] = {strategy_key: base_strategy}

        with patch.dict(os.environ, {"QSL_CONFIG_OVERLAY_JSON": json.dumps(overlay)}, clear=False):
            os.environ.pop("QSL_CONFIG_OVERLAY_PATH", None)
            args = build_runtime_switch.build_parser().parse_args(
                [
                    "--platform",
                    "ibkr",
                    "--target-name",
                    "live",
                    "--strategy-profile",
                    strategy_key,
                ]
            )
            target = build_runtime_switch.build_switch_target(args)
            self.assertEqual(target["runtime_target"]["scheduler"]["main_time"], "15 21 * * 0-5")
            self.assertEqual(runtime_settings.validate_target(target), [])

            target["runtime_target"]["scheduler"]["main_time"] = "15 21 * * *"
            self.assertIn(
                "runtime_target.scheduler.main_time must be a two-field time or Sun-Fri 23x5 cron for live IBKR US 23x5 targets",
                runtime_settings.validate_target(target),
            )

    def test_workflows_wire_overlay_variables(self):
        switch_workflow = (ROOT / ".github/workflows/manual-strategy-switch.yml").read_text(encoding="utf-8")
        self.assertIn("QSL_CONFIG_OVERLAY_PATH: ${{ vars.QSL_CONFIG_OVERLAY_PATH }}", switch_workflow)
        self.assertIn("QSL_CONFIG_OVERLAY_JSON: ${{ vars.QSL_CONFIG_OVERLAY_JSON }}", switch_workflow)

        console_workflow = (ROOT / ".github/workflows/deploy-strategy-switch-console.yml").read_text(encoding="utf-8")
        self.assertIn("QSL_CONFIG_OVERLAY_PATH: ${{ vars.QSL_CONFIG_OVERLAY_PATH }}", console_workflow)
        self.assertIn("QSL_CONFIG_OVERLAY_JSON: ${{ vars.QSL_CONFIG_OVERLAY_JSON }}", console_workflow)

    def test_us_23x5_plugin_override_with_service_inventory_repository_scope(self):
        base = json.loads((ROOT / "platform-config.json").read_text(encoding="utf-8"))
        overlay = json.loads(
            (ROOT / "examples" / "platform-config.overlay.example.json").read_text(encoding="utf-8")
        )
        strategy_key = "ibit_smart_dca"
        base_strategy = json.loads(json.dumps(base["strategies"][strategy_key]))
        base_strategy["scheduler_profile_by_plugin"] = {"ibit_zscore_exit": "us_23x5_overnight"}
        overlay["strategies"] = {strategy_key: base_strategy}

        mount_payload = {
            "strategy_plugins": [
                {
                    "strategy": strategy_key,
                    "plugin": "ibit_zscore_exit",
                    "enabled": True,
                    "expected_mode": "shadow",
                    "signal_path": "gs://example/ibit-zscore-plugin.json",
                }
            ]
        }

        for shape in ("flat", "nested_env"):
            with self.subTest(shape=shape), tempfile.TemporaryDirectory() as temp_dir:
                tmp_path = Path(temp_dir)
                mounts_path = tmp_path / "mounts.json"
                mounts_path.write_text(json.dumps(mount_payload), encoding="utf-8")
                targets_path = tmp_path / "service-targets.json"
                entry = {"service": "interactive-brokers-live-service", "ACCOUNT_GROUP": "LIVE"}
                if shape == "nested_env":
                    entry["env"] = {"IBKR_DRY_RUN": "false"}
                targets_path.write_text(json.dumps({"targets": [entry]}), encoding="utf-8")

                with patch.dict(os.environ, {"QSL_CONFIG_OVERLAY_JSON": json.dumps(overlay)}, clear=False):
                    os.environ.pop("QSL_CONFIG_OVERLAY_PATH", None)
                    args = build_runtime_switch.build_parser().parse_args(
                        [
                            "--platform",
                            "ibkr",
                            "--target-name",
                            "live",
                            "--strategy-profile",
                            strategy_key,
                            "--execution-mode",
                            "live",
                            "--variable-scope",
                            "repository",
                            "--existing-service-targets-json-file",
                            str(targets_path),
                            "--plugin-mode",
                            "current",
                            "--current-plugin-mounts-json-file",
                            str(mounts_path),
                        ]
                    )
                    target = build_runtime_switch.build_switch_target(args)
                    self.assertNotIn("plugin_mounts", target)
                    self.assertEqual(target["runtime_target"]["scheduler"]["main_time"], "15 21 * * 0-5")
                    self.assertEqual(runtime_settings.validate_target(target), [])


    def _dormant_config(self):
        from intent import dormant_inventory
        base = build_config.load_config()
        return {**base, "targets": dormant_inventory()}

    def test_dormant_floor_is_per_target_and_cannot_be_removed_or_overlaid(self):
        expected = {
            "schwab.primary", "firstrade.primary", "longbridge.sg", "longbridge.hk",
            "longbridge.paper",
        }
        base = build_config.load_config()
        self.assertEqual(set(base["targets"]), expected)
        for key in expected:
            self.assertEqual(base["targets"][key]["desired_state"], "managed")
            config = {**base, "targets": dict(base["targets"])}
            del config["targets"][key]
            self.assertIn("desired_state", " ".join(build_config.validate(config)))
            with self.assertRaisesRegex(ValueError, "desired_state"):
                build_platform_config.build_config_module(config)
        for row in [{}, {"desired_state": None}, {"desired_state": "live"}, {"desired_state": "paper"}]:
            changed = {**base, "targets": {**base["targets"], "schwab.primary": row}}
            self.assertIn("desired_state", " ".join(build_config.validate(changed)))
        overlay = {"targets": {"longbridge.sg": {"desired_state": None}}}
        with patch.dict(os.environ, {"QSL_CONFIG_OVERLAY_JSON": json.dumps(overlay)}):
            self.assertIn("desired_state", " ".join(build_config.validate(build_config.load_config())))

    def test_switch_and_apply_reject_live_before_writing_anything(self):
        args = build_runtime_switch.build_parser().parse_args([
            "--platform", "schwab", "--target-name", "alias", "--strategy-profile", "tqqq_growth_income",
        ])
        with patch("intent.load_platform_config", return_value=self._dormant_config()):
            with patch.dict(os.environ, {"APPLY_SWITCH": "false"}):
                target = build_runtime_switch.build_switch_target(args)
            with patch.dict(os.environ, {"APPLY_SWITCH": "true"}):
                with self.assertRaisesRegex(ValueError, "runtime_target_dormant"):
                    build_runtime_switch.build_switch_target(args)
                args.variable_scope = "environment"
                args.github_environment = "custom"
                with self.assertRaisesRegex(ValueError, "runtime_target_dormant"):
                    build_runtime_switch.build_switch_target(args)
                args.execution_mode = "dry_run"
                safe = build_runtime_switch.build_switch_target(args)
            apply = runtime_settings.build_parser().parse_args(["apply", "--yes"])
            with patch.object(runtime_settings, "load_targets", return_value=[(None, safe), (None, target)]), \
                    patch.object(runtime_settings.subprocess, "run") as write:
                with self.assertRaisesRegex(ValueError, "runtime_target_dormant"):
                    runtime_settings.command_apply(apply)
                write.assert_not_called()

    def test_shared_repository_cannot_enable_dormant_sibling_from_ibkr(self):
        mapping = {"RUNTIME_SETTINGS_SCHWAB_REPO": "example/synthetic-shared",
                   "RUNTIME_SETTINGS_IBKR_REPO": "example/synthetic-shared", "GITHUB_REF": "refs/heads/main"}
        args = build_runtime_switch.build_parser().parse_args([
            "--platform", "ibkr", "--target-name", "sample", "--service-name", "example-service",
            "--strategy-profile", "tqqq_growth_income",
            "--execution-mode", "dry_run", "--variable-scope", "environment", "--github-environment", "synthetic",
        ])
        with patch.dict(os.environ, mapping, clear=True), patch.object(runtime_settings.subprocess, "run") as write:
            with self.assertRaisesRegex(ValueError, "must not share repository"):
                build_runtime_switch.build_switch_target(args)
            write.assert_not_called()

    def test_dormant_disallows_gate_overrides_in_either_scope(self):
        from intent import require_tightening
        with patch("intent.load_platform_config", return_value=self._dormant_config()):
            for platform in ("longbridge", "schwab", "firstrade"):
                with self.assertRaisesRegex(ValueError, "runtime_target_dormant"):
                    require_tightening(enable={"runtime_target": {"platform_id": platform},
                                               "github": {"repository": runtime_settings.platform_repository(platform)}})
            dry = {"platform_id": "longbridge", "execution_mode": "dry_run", "dry_run_only": True}
            repo = runtime_settings.platform_repository("longbridge")
            target = {"target_id": "longbridge/sg", "runtime_target": dry,
                      "github": {"repository": repo, "variable_scope": "environment", "environment": "longbridge-sg"}}
            for scope in ("extra_variables", "repository_variables"):
                for variables in [
                    {"RUNTIME_TARGET_ENABLED": "true"}, {"QSL_RUNTIME_TARGET_ENABLED": "1"},
                    {"QSL_LONGBRIDGE_DRY_RUN_ONLY": False}, {"LONGBRIDGE_DRY_RUN_ONLY": "false"},
                    {"QSL_RUNTIME_TARGET_JSON": json.dumps({**dry, "dry_run_only": False})},
                    {"CLOUD_RUN_SERVICE_TARGETS_JSON": [{"runtime_target": dry, "env": {"QSL_RUNTIME_TARGET_ENABLED": "true"}}]},
                ]:
                    with self.assertRaisesRegex(ValueError, "runtime_target_dormant"):
                        environment = "longbridge-sg" if scope == "extra_variables" else None
                        variable_scope = "environment" if environment else "repository"
                        writes = [runtime_settings.Assignment(target["target_id"], repo, variable_scope, environment,
                                                              key, runtime_settings.env_string(value))
                                  for key, value in variables.items()]
                        require_tightening([target], writes)

    def test_ibkr_alone_cannot_enable_shared_custom_longbridge_environment(self):
        # Platforms may not share a repository, so a shared custom environment cannot exist.
        mapping = {"RUNTIME_SETTINGS_LONGBRIDGE_REPO": "example/shared",
                   "RUNTIME_SETTINGS_IBKR_REPO": "example/shared", "GITHUB_REF": "refs/heads/main"}
        args = build_runtime_switch.build_parser().parse_args([
            "--platform", "ibkr", "--target-name", "sample", "--service-name", "synthetic-ibkr",
            "--strategy-profile", "tqqq_growth_income", "--execution-mode", "dry_run",
            "--variable-scope", "environment", "--github-environment", "synthetic-shared",
        ])
        with patch.dict(os.environ, mapping, clear=True), patch.object(runtime_settings.subprocess, "run") as api:
            with self.assertRaisesRegex(ValueError, "must not share repository"):
                build_runtime_switch.build_switch_target(args)
            api.assert_not_called()

    def test_only_shared_gate_triples_are_protected(self):
        from intent import require_tightening
        repo = runtime_settings.platform_repository("schwab")
        write = runtime_settings.Assignment
        with patch("intent.load_platform_config", return_value=self._dormant_config()):
            require_tightening(assignments=[
                write("ibkr/sample", repo, "environment", "isolated", "RUNTIME_TARGET_ENABLED", "true"),
                write("ibkr/sample", repo, "repository", None, "QSL_IBKR_DRY_RUN_ONLY", "false"),
                write("ibkr/sample", "example/other", "repository", None, "RUNTIME_TARGET_ENABLED", "true"),
                write("ibkr/sample", repo, "repository", None, "QSL_RUNTIME_TARGET_ENABLED", "false"),
            ])
            with self.assertRaisesRegex(ValueError, "runtime_target_dormant"):
                require_tightening(assignments=[
                    write("ibkr/sample", repo.lower(), "repository", None, "qsl_runtime_target_enabled", "true"),
                ])


if __name__ == "__main__":
    unittest.main()

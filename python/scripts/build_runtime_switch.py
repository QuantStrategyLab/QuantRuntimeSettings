#!/usr/bin/env python3
"""Build a transient runtime target for a manual strategy switch."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))
ROOT = SCRIPT_DIR.parents[1]

from cloud_run_name_budget import validate_service_inventory, validate_service_name  # noqa: E402
from config_overlay import load_platform_config  # noqa: E402
from intent import require_tightening
from runtime_settings import (  # noqa: E402
    LIVE_CONTINUITY_STATES,
    SUPPORTED_PLATFORMS,
    build_assignments,
    compact_json,
    env_string,
    platform_repository,
    runtime_target_fingerprint,
    select_service_target_entry_index,
    validate_target,
)


DEFAULT_ARTIFACT_BUCKET_URI = os.environ.get("QSL_ARTIFACT_BUCKET_URI", "").strip()
PLATFORM_CONFIG_PATH = ROOT / "platform-config.json"
IBIT_ZSCORE_EXIT_STRATEGY_PROFILE = "ibit_smart_dca"
PLATFORM_MARKET_SIGNAL_PREFIXES = {
    "schwab": "SCHWAB",
    "longbridge": "LONGBRIDGE",
    "ibkr": "IBKR",
    "firstrade": "FIRSTRADE",
}


def _platform_variables(suffix: str) -> dict[str, str]:
    return {platform: f"{prefix}_{suffix}" for platform, prefix in PLATFORM_MARKET_SIGNAL_PREFIXES.items()}


PLATFORM_DRY_RUN_VARIABLES = _platform_variables("DRY_RUN_ONLY")
PLATFORM_RESERVED_CASH_RATIO_VARIABLES = _platform_variables("RESERVED_CASH_RATIO")
PLATFORM_MIN_RESERVED_CASH_VARIABLES = _platform_variables("MIN_RESERVED_CASH_USD")
PLATFORM_CASH_ONLY_EXECUTION_VARIABLES = _platform_variables("CASH_ONLY_EXECUTION")
PLATFORM_FEATURE_SNAPSHOT_VARIABLES = {
    platform: (f"{prefix}_FEATURE_SNAPSHOT_PATH", f"{prefix}_FEATURE_SNAPSHOT_MANIFEST_PATH")
    for platform, prefix in PLATFORM_MARKET_SIGNAL_PREFIXES.items()
}
INCOME_LAYER_VARIABLES = (
    "INCOME_LAYER_ENABLED",
    "INCOME_LAYER_START_USD",
    "INCOME_LAYER_MAX_RATIO",
)
MARKET_SIGNAL_RUNTIME_SUFFIXES = (
    "MARKET_SIGNAL_HANDOFF_INDEX_URI",
    "MARKET_SIGNAL_HANDOFF_MANIFEST_URI",
    "MARKET_SIGNAL_CONSUMPTION_AUDIT_URI",
    "MARKET_SIGNAL_CACHE_DIR",
    "MARKET_SIGNAL_REQUIRED",
    "MARKET_SIGNAL_FALLBACK_MODE",
    "MARKET_SIGNAL_MAX_STALE_DAYS",
)
MARKET_SIGNAL_RUNTIME_VARIABLES = MARKET_SIGNAL_RUNTIME_SUFFIXES + tuple(
    f"{prefix}_{suffix}"
    for prefix in PLATFORM_MARKET_SIGNAL_PREFIXES.values()
    for suffix in MARKET_SIGNAL_RUNTIME_SUFFIXES
)
CASH_ONLY_EXECUTION_VARIABLE = "CASH_ONLY_EXECUTION"
CASH_ONLY_EXECUTION_MODES = frozenset({"current", "enabled", "disabled"})
CASH_ONLY_EXECUTION_CONTROL_FIELD = "cash_only_execution_mode"
LEGACY_INCOME_LAYER_VARIABLES = (
    "INCOME_THRESHOLD_USD",
    "QQQI_INCOME_RATIO",
    "INCOME_LAYER_QQQI_WEIGHT",
    "INCOME_LAYER_SPYI_WEIGHT",
)
LEGACY_INCOME_LAYER_CONTROL_FIELDS = tuple(name.lower() for name in LEGACY_INCOME_LAYER_VARIABLES)
OPTION_OVERLAY_CONTROL_FIELDS = (
    "option_overlay_enabled",
    "option_growth_overlay_enabled",
    "option_growth_overlay_recipe",
    "option_growth_overlay_start_usd",
    "option_growth_overlay_nav_budget_ratio",
    "option_income_overlay_enabled",
    "option_income_overlay_recipe",
    "option_income_overlay_start_usd",
    "option_income_overlay_nav_risk_ratio",
)
OPTION_OVERLAY_VARIABLES = tuple(field.upper() for field in OPTION_OVERLAY_CONTROL_FIELDS)
OPTION_OVERLAY_MODES = frozenset({"current", "enabled", "disabled"})
RUNTIME_TARGET_VARIABLES = ("RUNTIME_TARGET_ENABLED",)
DCA_PROFILES = frozenset({"nasdaq_sp500_smart_dca", "ibit_smart_dca"})
DCA_SUPPORTED_PLATFORMS = frozenset({"longbridge", "ibkr", "schwab", "firstrade"})
DCA_MODES = frozenset({"fixed", "smart"})
DCA_MODE_VARIABLE = "DCA_MODE"
DCA_BASE_INVESTMENT_VARIABLE = "DCA_BASE_INVESTMENT_USD"
DCA_RUNTIME_VARIABLES = (
    DCA_MODE_VARIABLE,
    DCA_BASE_INVESTMENT_VARIABLE,
)
DCA_MODE_CONTROL_FIELD = "dca_mode"
DCA_BASE_INVESTMENT_CONTROL_FIELD = "dca_base_investment_usd"
IBIT_ZSCORE_EXIT_ENABLED_VARIABLE = "IBIT_ZSCORE_EXIT_ENABLED"
IBIT_ZSCORE_EXIT_MODE_VARIABLE = "IBIT_ZSCORE_EXIT_MODE"
IBIT_ZSCORE_EXIT_PARKING_SYMBOL_VARIABLE = "IBIT_ZSCORE_EXIT_PARKING_SYMBOL"
IBIT_ZSCORE_EXIT_RISK_REDUCED_EXPOSURE_VARIABLE = "IBIT_ZSCORE_EXIT_RISK_REDUCED_EXPOSURE"
IBIT_ZSCORE_EXIT_RISK_OFF_EXPOSURE_VARIABLE = "IBIT_ZSCORE_EXIT_RISK_OFF_EXPOSURE"
IBIT_ZSCORE_EXIT_ALLOW_OUTSIDE_WINDOW_VARIABLE = "IBIT_ZSCORE_EXIT_ALLOW_OUTSIDE_EXECUTION_WINDOW"
IBIT_ZSCORE_EXIT_RUNTIME_VARIABLES = (
    IBIT_ZSCORE_EXIT_ENABLED_VARIABLE,
    IBIT_ZSCORE_EXIT_MODE_VARIABLE,
    IBIT_ZSCORE_EXIT_PARKING_SYMBOL_VARIABLE,
    IBIT_ZSCORE_EXIT_RISK_REDUCED_EXPOSURE_VARIABLE,
    IBIT_ZSCORE_EXIT_RISK_OFF_EXPOSURE_VARIABLE,
    IBIT_ZSCORE_EXIT_ALLOW_OUTSIDE_WINDOW_VARIABLE,
)
IBIT_ZSCORE_EXIT_CONTROL_FIELDS = tuple(
    name.lower() for name in IBIT_ZSCORE_EXIT_RUNTIME_VARIABLES if name != IBIT_ZSCORE_EXIT_ENABLED_VARIABLE
)
DEFAULT_VARIABLE_SCOPE = {
    "longbridge": "environment",
    "ibkr": "repository",
    "schwab": "repository",
    "firstrade": "repository",
}
REPOSITORY_SCOPED_SERVICE_INVENTORY_PLATFORMS = frozenset(
    {"longbridge", "schwab", "firstrade"}
)
DEFAULT_SERVICE_NAME = {
    "schwab": "charles-schwab-quant-service",
    "firstrade": "firstrade-quant-service",
}
PLATFORM_ALIASES = {
    "firsttrade": "firstrade",
}


def _normalize_platform(value: str) -> str:
    platform = str(value or "").strip().lower()
    platform = PLATFORM_ALIASES.get(platform, platform)
    if platform not in SUPPORTED_PLATFORMS:
        supported = ", ".join(sorted(SUPPORTED_PLATFORMS))
        raise ValueError(f"unsupported platform {value!r}; supported: {supported}")
    return platform


def _normalize_target_name(value: str) -> str:
    text = str(value or "").strip()
    if not text:
        raise ValueError("target_name is required")
    return re.sub(r"[^A-Za-z0-9._=-]+", "-", text).strip("-")


def _deployment_selector_default(platform: str, target_name: str) -> str:
    if platform == "firstrade":
        return platform
    return target_name.upper() if target_name.lower() in {"sg", "hk", "paper"} else target_name


def _default_service_name(platform: str, target_name: str) -> str:
    if platform in DEFAULT_SERVICE_NAME:
        return DEFAULT_SERVICE_NAME[platform]
    normalized = target_name.lower()
    if platform == "longbridge":
        return f"longbridge-quant-{normalized}-service"
    if platform == "ibkr":
        return f"interactive-brokers-{normalized}-service"
    raise ValueError(f"no default service_name for platform {platform!r}")


def _default_github_environment(platform: str, target_name: str, variable_scope: str) -> str | None:
    if variable_scope != "environment":
        return None
    if platform == "longbridge":
        return f"longbridge-{target_name.lower()}"
    return target_name


def _split_csv(value: str | None) -> list[str]:
    if not value:
        return []
    return [item.strip() for item in value.replace(";", ",").split(",") if item.strip()]


def _load_json_object(value: str, *, field_name: str) -> dict[str, Any]:
    text = str(value or "").strip()
    if not text:
        return {}
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"{field_name} must be valid JSON") from exc
    if not isinstance(payload, dict):
        raise ValueError(f"{field_name} must decode to an object")
    return payload


def _load_json_from_file(path: str | None, *, field_name: str) -> dict[str, Any] | list[Any]:
    if not path:
        return {}
    try:
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"{field_name} must be valid JSON") from exc
    if not isinstance(payload, (dict, list)):
        raise ValueError(f"{field_name} must decode to an object or array")
    return payload


def _parse_extra_variables(pairs: list[str], raw_json: str) -> dict[str, Any]:
    extras = _load_json_object(raw_json, field_name="extra_variables_json")
    for pair in pairs:
        name, sep, value = pair.partition("=")
        if not sep or not name.strip():
            raise ValueError(f"extra variable must be NAME=VALUE, got: {pair!r}")
        extras[name.strip()] = value
    return extras


def _normalize_dca_mode(value: str) -> str:
    mode = str(value or "").strip().lower()
    aliases = {
        "ordinary": "fixed",
        "ordinary_dca": "fixed",
        "fixed_dca": "fixed",
        "smart_dca": "smart",
    }
    mode = aliases.get(mode, mode)
    if mode not in DCA_MODES:
        raise ValueError("dca_mode must be fixed or smart")
    return mode


def _validate_dca_platform(platform: str, strategy_profile: str) -> None:
    profile = str(strategy_profile or "").strip().lower()
    if profile in DCA_PROFILES and platform not in DCA_SUPPORTED_PLATFORMS:
        supported = ", ".join(sorted(DCA_SUPPORTED_PLATFORMS))
        raise ValueError(
            f"DCA strategy profiles are only supported on {supported}; "
            f"got platform={platform!r}, strategy_profile={profile!r}"
        )


def _normalize_positive_decimal(value: str, *, field_name: str) -> str:
    text = str(value or "").strip()
    if not text or not re.fullmatch(r"(?:\d+|\d*\.\d+)", text):
        raise ValueError(f"{field_name} must be a positive decimal number")
    numeric = float(text)
    if not numeric > 0:
        raise ValueError(f"{field_name} must be greater than 0")
    return text


def _normalize_ratio_decimal(value: str, *, field_name: str) -> str:
    text = str(value or "").strip()
    if not text or not re.fullmatch(r"(?:\d+|\d*\.\d+)", text):
        raise ValueError(f"{field_name} must be a decimal number")
    numeric = float(text)
    if numeric < 0 or numeric > 1:
        raise ValueError(f"{field_name} must be between 0 and 1")
    return text


def _normalize_optional_bool_text(value: str, *, field_name: str) -> str:
    text = str(value if value is not None else "").strip().lower()
    if text in {"1", "true", "yes", "y", "on"}:
        return "true"
    if text in {"0", "false", "no", "n", "off"}:
        return "false"
    raise ValueError(f"{field_name} must be true or false")


def _normalize_symbol_text(value: str, *, field_name: str) -> str:
    text = str(value or "").strip().upper().removesuffix(".US")
    if not text or not re.fullmatch(r"[A-Z0-9.-]{1,12}", text):
        raise ValueError(f"{field_name} must be a symbol")
    return text


def _cash_only_extra_variables(args: argparse.Namespace, platform: str) -> dict[str, str]:
    mode = str(getattr(args, "cash_only_execution_mode", None) or "current").strip().lower()
    if mode not in CASH_ONLY_EXECUTION_MODES:
        raise ValueError("cash_only_execution_mode must be current, enabled, or disabled")
    if mode == "current":
        return {}
    variable = PLATFORM_CASH_ONLY_EXECUTION_VARIABLES.get(platform)
    if not variable:
        return {}
    return {variable: env_string(mode == "enabled")}


def _disabled_option_overlay_extra_variables() -> dict[str, str]:
    return {name: "false" if name.endswith("_ENABLED") else "" for name in OPTION_OVERLAY_VARIABLES}


def _option_overlay_extra_variables(args: argparse.Namespace, strategy_profile: str) -> dict[str, str]:
    mode = str(getattr(args, "option_overlay_mode", None) or "current").strip().lower()
    if mode not in OPTION_OVERLAY_MODES:
        raise ValueError("option_overlay_mode must be current, enabled, or disabled")
    if mode == "current":
        return {}
    if mode == "disabled":
        return _disabled_option_overlay_extra_variables()

    raise ValueError("option overlay is retired; migrate existing option settings and obligations explicitly")


def _dca_extra_variables(profile: str, mode: str, base: str) -> dict[str, str]:
    if profile not in DCA_PROFILES:
        if mode or base:
            raise ValueError("DCA settings are only supported for DCA strategy profiles")
        return {variable: "" for variable in DCA_RUNTIME_VARIABLES}
    values = {}
    if mode:
        values[DCA_MODE_VARIABLE] = mode
    if base:
        values[DCA_BASE_INVESTMENT_VARIABLE] = _normalize_positive_decimal(
            base, field_name=DCA_BASE_INVESTMENT_CONTROL_FIELD,
        )
    return values


def _reject_direct_variables(variables: dict[str, Any]) -> None:
    # Blank derived values can clear stale settings. Retired controls are forbidden even when blank.
    for names, message in (
        (DCA_RUNTIME_VARIABLES,
         "use dca_mode and dca_base_investment_usd control fields instead of extra_variables_json for "),
        (IBIT_ZSCORE_EXIT_RUNTIME_VARIABLES,
         "IBIT_ZSCORE_EXIT variables are derived from ibit_smart_dca smart DCA mode; do not set them directly: "),
    ):
        provided = [name for name in names if name in variables and str(variables[name] or "").strip()]
        if provided:
            raise ValueError(message + ", ".join(provided))
    retired = (*OPTION_OVERLAY_CONTROL_FIELDS, *OPTION_OVERLAY_VARIABLES,
               *LEGACY_INCOME_LAYER_CONTROL_FIELDS, *LEGACY_INCOME_LAYER_VARIABLES)
    blocked = [name for name in retired if name in variables]
    if blocked:
        raise ValueError(
            "direct option overlay settings and legacy income controls are research-only "
            f"and are not supported by live strategy switch settings: {', '.join(blocked)}"
        )


def _ibit_zscore_exit_extra_variables(
    strategy_profile: str,
    plugin_mode: str,
    dca_mode: str,
) -> dict[str, Any]:
    if strategy_profile != IBIT_ZSCORE_EXIT_STRATEGY_PROFILE:
        return {variable: "" for variable in IBIT_ZSCORE_EXIT_RUNTIME_VARIABLES}

    enabled = plugin_mode not in {"none", "auto"} and dca_mode == "smart"
    return {
        IBIT_ZSCORE_EXIT_ENABLED_VARIABLE: "true" if enabled else "false",
        IBIT_ZSCORE_EXIT_MODE_VARIABLE: "live" if enabled else "paper",
        IBIT_ZSCORE_EXIT_PARKING_SYMBOL_VARIABLE: _normalize_symbol_text(
            "BOXX",
            field_name="ibit_zscore_exit_parking_symbol",
        ),
        IBIT_ZSCORE_EXIT_RISK_REDUCED_EXPOSURE_VARIABLE: _normalize_ratio_decimal(
            "0.50",
            field_name="ibit_zscore_exit_risk_reduced_exposure",
        ),
        IBIT_ZSCORE_EXIT_RISK_OFF_EXPOSURE_VARIABLE: _normalize_ratio_decimal(
            "0.25",
            field_name="ibit_zscore_exit_risk_off_exposure",
        ),
        IBIT_ZSCORE_EXIT_ALLOW_OUTSIDE_WINDOW_VARIABLE: _normalize_optional_bool_text(
            "true",
            field_name="ibit_zscore_exit_allow_outside_execution_window",
        ),
    }


def _auto_plugin_mounts(strategy_profile: str, artifact_bucket_uri: str, dca_mode: str = "") -> list[dict[str, Any]]:
    """Retire name-based plugin selection without expanding runtime authority."""
    del strategy_profile, artifact_bucket_uri, dca_mode
    return []


def _current_plugin_mounts(args: argparse.Namespace, strategy_profile: str) -> list[dict[str, Any]]:
    path = str(getattr(args, "current_plugin_mounts_json_file", "") or "").strip()
    if not path:
        raise ValueError("plugin_mode=current requires current_plugin_mounts_json_file")
    payload = _load_json_from_file(path, field_name="current_plugin_mounts_json_file")
    if not isinstance(payload, dict):
        raise ValueError("current_plugin_mounts_json_file must contain an object")
    mounts = payload.get("strategy_plugins")
    if not isinstance(mounts, list) or any(not isinstance(item, dict) for item in mounts):
        raise ValueError("current_plugin_mounts_json_file.strategy_plugins must be an array of objects")
    unexpected = {
        str(item.get("strategy") or "").strip()
        for item in mounts
        if str(item.get("strategy") or "").strip() != strategy_profile
    }
    if unexpected:
        raise ValueError(
            "plugin_mode=current only preserves mounts for the selected strategy; "
            f"found: {', '.join(sorted(unexpected))}"
        )
    return [dict(item) for item in mounts]


def _plugin_mounts(args: argparse.Namespace, strategy_profile: str, dca_mode: str = "") -> list[dict[str, Any]]:
    mode = str(args.plugin_mode or "none").strip().lower()
    if mode == "none":
        return []
    if mode == "auto":
        return _auto_plugin_mounts(strategy_profile, args.artifact_bucket_uri, dca_mode)
    if mode == "current":
        return _current_plugin_mounts(args, strategy_profile)
    if mode == "custom":
        raise ValueError(
            "legacy custom plugin mounts are retired; a P1/P2/P3-bound strategy_plugin_signal.v2 adapter is required"
        )
    raise ValueError(f"unsupported plugin_mode {args.plugin_mode!r}")


def _execution_mode_and_dry_run(raw_mode: str) -> tuple[str, bool]:
    mode = str(raw_mode or "").strip().lower()
    if mode == "live":
        return "live", False
    if mode in {"paper", "dry_run", "dry-run"}:
        # Platform sync adapters currently consume this legacy no-order
        # envelope. Policy validation maps it back to the canonical dry_run
        # control mode; do not alter deployed payload compatibility here.
        return "paper", True
    raise ValueError("execution_mode must be live, paper, or dry_run")


def _validate_requested_execution_mode(strategy_profile: str, raw_mode: str) -> None:
    """Keep legacy ``paper`` requests within their original strategy scope.

    The emitted no-order envelope is intentionally compatible with deployed
    platform parsers. A new ``dry_run`` request may use it for any strategy;
    an explicit old ``paper`` request must still be listed in the strategy
    profile so it cannot broaden a historical mode allowance.
    """
    if str(raw_mode or "").strip().lower() != "paper":
        return
    config = _load_platform_config()
    strategies = config.get("strategies")
    strategy = strategies.get(strategy_profile) if isinstance(strategies, dict) else None
    if not isinstance(strategy, dict):
        return
    allowed_modes = strategy.get("allowed_execution_modes")
    if isinstance(allowed_modes, str):
        allowed = {part.strip().lower() for part in re.split(r"[,\s/|]+", allowed_modes) if part.strip()}
    elif isinstance(allowed_modes, (list, tuple, set)):
        allowed = {str(part or "").strip().lower() for part in allowed_modes if str(part or "").strip()}
    else:
        allowed = set()
    if allowed and "paper" not in allowed:
        raise ValueError(f"strategy {strategy_profile!r} does not allow paper execution; use dry_run")


def _load_platform_config() -> dict[str, Any]:
    try:
        payload = load_platform_config(PLATFORM_CONFIG_PATH)
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        raise ValueError(f"unable to load platform config {PLATFORM_CONFIG_PATH}: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError("platform-config.json must contain an object")
    return payload


def _scheduler_plan_for_strategy(
    strategy_profile: str,
    plugin_mounts: list[dict[str, Any]] | tuple[dict[str, Any], ...] = (),
) -> dict[str, str]:
    profile = str(strategy_profile or "").strip().lower()
    config = _load_platform_config()
    scheduling = config.get("scheduling")
    strategies = config.get("strategies")
    domains = config.get("domains")
    if not isinstance(scheduling, dict) or not isinstance(strategies, dict) or not isinstance(domains, dict):
        raise ValueError("platform-config.json must define scheduling, strategies, and domains")
    scheduler_profiles = scheduling.get("profiles")
    strategy = strategies.get(profile)
    if not isinstance(scheduler_profiles, dict) or not isinstance(strategy, dict):
        raise ValueError(f"strategy {profile!r} is missing from the scheduling catalog")

    domain = domains.get(strategy.get("domain"))
    if not isinstance(domain, dict):
        raise ValueError(f"strategy {profile!r} has no configured scheduling domain")
    scheduler_profile = strategy.get("scheduler_profile") or domain.get("scheduler_profile")
    plugin_overrides = strategy.get("scheduler_profile_by_plugin") or {}
    if not isinstance(plugin_overrides, dict):
        raise ValueError(f"strategy {profile!r} scheduler_profile_by_plugin must be an object")
    for mount in plugin_mounts:
        if (
            not isinstance(mount, dict)
            or mount.get("strategy") != profile
            or mount.get("enabled") is not True
        ):
            continue
        plugin = str(mount.get("plugin") or "").strip()
        if plugin in plugin_overrides:
            scheduler_profile = plugin_overrides[plugin]

    scheduler = scheduler_profiles.get(scheduler_profile)
    if not isinstance(scheduler, dict):
        raise ValueError(
            f"strategy {profile!r} references unknown scheduler profile {scheduler_profile!r}"
        )
    return {str(key): str(value) for key, value in scheduler.items()}


def _market_plan_for_strategy(strategy_profile: str) -> dict[str, str]:
    profile = str(strategy_profile or "").strip().lower()
    config = _load_platform_config()
    strategies = config.get("strategies")
    domains = config.get("domains")
    strategy = strategies.get(profile) if isinstance(strategies, dict) else None
    if not isinstance(strategy, dict) or not isinstance(domains, dict):
        raise ValueError(f"strategy {profile!r} is missing from the market catalog")
    domain = domains.get(strategy.get("domain"))
    if not isinstance(domain, dict):
        raise ValueError(f"strategy {profile!r} has no configured market domain")
    market = {
        field: str(domain.get(field) or "").strip()
        for field in ("market", "market_calendar", "market_timezone")
    }
    missing = [field for field, value in market.items() if not value]
    if missing:
        raise ValueError(
            f"strategy {profile!r} market domain is missing {', '.join(missing)}"
        )
    return market


def _feature_snapshot_extra_variables(
    platform: str,
    strategy_profile: str,
    extra_variables: dict[str, Any],
) -> dict[str, str]:
    variable_names = PLATFORM_FEATURE_SNAPSHOT_VARIABLES.get(platform)
    if not variable_names:
        return {}
    snapshot_variable, manifest_variable = variable_names

    config = _load_platform_config()
    strategies = config.get("strategies")
    strategy = strategies.get(strategy_profile) if isinstance(strategies, dict) else None
    if not isinstance(strategy, dict):
        raise ValueError(f"strategy {strategy_profile!r} is missing from the runtime artifact catalog")
    runtime_artifacts = strategy.get("runtime_artifacts") or {}
    if not isinstance(runtime_artifacts, dict):
        raise ValueError(f"strategy {strategy_profile!r} runtime_artifacts must be an object")
    feature_snapshot = runtime_artifacts.get("feature_snapshot") or {}
    if not isinstance(feature_snapshot, dict):
        raise ValueError(
            f"strategy {strategy_profile!r} runtime_artifacts.feature_snapshot must be an object"
        )

    explicit = snapshot_variable in extra_variables or manifest_variable in extra_variables
    if explicit:
        snapshot_path = extra_variables.get(snapshot_variable)
        manifest_path = extra_variables.get(manifest_variable)
    else:
        snapshot_path = feature_snapshot.get("path")
        manifest_path = feature_snapshot.get("manifest_path")
    snapshot_path = snapshot_path.strip() if isinstance(snapshot_path, str) else ""
    manifest_path = manifest_path.strip() if isinstance(manifest_path, str) else ""
    if explicit and not feature_snapshot and (snapshot_path or manifest_path):
        raise ValueError(
            f"strategy {strategy_profile!r} does not accept feature snapshot artifacts"
        )
    if bool(snapshot_path) != bool(manifest_path):
        raise ValueError(
            f"strategy {strategy_profile!r} feature snapshot path and manifest path must be configured together"
        )
    if feature_snapshot.get("required") is True and not (snapshot_path and manifest_path):
        raise ValueError(
            f"strategy {strategy_profile!r} requires feature snapshot path and manifest path"
        )
    return {
        snapshot_variable: snapshot_path,
        manifest_variable: manifest_path,
    }


def _build_runtime_target(args: argparse.Namespace) -> dict[str, Any]:
    platform = _normalize_platform(args.platform)
    target_name = _normalize_target_name(args.target_name)
    execution_mode, dry_run_only = _execution_mode_and_dry_run(args.execution_mode)
    deployment_selector = (
        args.deployment_selector.strip()
        if args.deployment_selector
        else _deployment_selector_default(platform, target_name)
    )
    default_scope = "US" if platform == "firstrade" else deployment_selector
    account_scope = args.account_scope.strip() if args.account_scope else default_scope
    default_selector = platform if platform == "firstrade" else account_scope
    account_selector = _split_csv(args.account_selector) or [default_selector]
    service_name = args.service_name.strip() if args.service_name else _default_service_name(platform, target_name)
    validate_service_name(service_name)
    strategy_profile = args.strategy_profile.strip().lower()
    _validate_requested_execution_mode(strategy_profile, args.execution_mode)
    _validate_dca_platform(platform, strategy_profile)
    runtime_target: dict[str, Any] = {
        "platform_id": platform,
        "strategy_profile": strategy_profile,
        "dry_run_only": dry_run_only,
        "deployment_selector": deployment_selector,
        "account_selector": account_selector,
        "account_scope": account_scope,
        "service_name": service_name,
        "execution_mode": execution_mode,
        "scheduler": _scheduler_plan_for_strategy(strategy_profile),
        **_market_plan_for_strategy(strategy_profile),
    }
    execution_windows = _load_json_object(args.execution_windows_json, field_name="execution_windows_json")
    if execution_windows:
        runtime_target["execution_windows"] = execution_windows
    raw_decision_data = str(args.decision_data_json or "").strip()
    if raw_decision_data:
        # This is a public-safe identity summary, never an artifact location
        # or a credential. validate_target() applies the exact contract before
        # the switch can be emitted.
        runtime_target["decision_data"] = _load_json_object(
            raw_decision_data,
            field_name="decision_data_json",
        )
    _apply_live_continuity(runtime_target, args)
    return runtime_target


def _apply_live_continuity(runtime_target: dict[str, Any], args: argparse.Namespace) -> None:
    """Attach a frozen legacy baseline without granting new live authority."""

    state = str(getattr(args, "live_continuity_state", "") or "").strip().upper()
    if not state or state == "NONE":
        return
    if state not in LIVE_CONTINUITY_STATES:
        raise ValueError(f"live_continuity_state must be one of NONE, {', '.join(sorted(LIVE_CONTINUITY_STATES))}")
    if runtime_target.get("execution_mode") != "live" or runtime_target.get("dry_run_only") is not False:
        raise ValueError("live_continuity is only valid for an execution_mode=live, non-dry-run target")
    baseline_id = str(getattr(args, "live_continuity_baseline_id", "") or "").strip()
    captured_at = str(getattr(args, "live_continuity_captured_at", "") or "").strip()
    if not baseline_id or not captured_at:
        raise ValueError(
            "live_continuity_baseline_id and live_continuity_captured_at are required when live_continuity_state is set"
        )
    runtime_target["live_continuity"] = {
        "state": state,
        "baseline_kind": "legacy_authorized",
        "baseline_id": baseline_id,
        "baseline_target_sha256": runtime_target_fingerprint(runtime_target),
        "captured_at": captured_at,
    }


def _build_target_entry(
    *,
    platform: str,
    runtime_target: dict[str, Any],
    mounts_variable: str,
    mounts: list[dict[str, Any]],
    extra_variables: dict[str, Any],
) -> dict[str, Any]:
    service_name = str(runtime_target["service_name"])
    entry: dict[str, Any] = {"service": service_name, "runtime_target": dict(runtime_target)}
    if platform == "ibkr":
        entry["ACCOUNT_GROUP"] = runtime_target["account_scope"]
    dry_run_variable = PLATFORM_DRY_RUN_VARIABLES.get(platform)
    if dry_run_variable:
        entry[dry_run_variable] = env_string(runtime_target["dry_run_only"])
    if mounts_variable:
        entry[mounts_variable] = {"strategy_plugins": mounts}
    entry.update(extra_variables)
    return entry


def _merge_service_entry(platform, current_entry, replacement):
    for variable in (
        PLATFORM_MIN_RESERVED_CASH_VARIABLES.get(platform),
        PLATFORM_RESERVED_CASH_RATIO_VARIABLES.get(platform),
        PLATFORM_CASH_ONLY_EXECUTION_VARIABLES.get(platform),
        CASH_ONLY_EXECUTION_VARIABLE,
        *INCOME_LAYER_VARIABLES,
        *OPTION_OVERLAY_VARIABLES,
        *RUNTIME_TARGET_VARIABLES,
        *DCA_RUNTIME_VARIABLES,
        *IBIT_ZSCORE_EXIT_RUNTIME_VARIABLES,
        *MARKET_SIGNAL_RUNTIME_VARIABLES,
    ):
        if variable and variable not in replacement and variable in current_entry:
            replacement[variable] = current_entry[variable]

    # Keep migrated environment values nested. Top-level overrides would shadow them at deploy time.
    current_env = current_entry.get("env")
    if isinstance(current_env, dict):
        structural = {"service", "service_name", "cloud_run_service", "runtime_target", "ACCOUNT_GROUP"}
        nested = dict(current_env)
        for name in tuple(replacement):
            if name not in structural:
                nested[name] = replacement.pop(name)
        current_entry = {**current_entry, "env": nested}
    return {**current_entry, **replacement}


def _patch_service_targets(
    *,
    current_payload: dict[str, Any] | list[Any],
    platform: str,
    runtime_target: dict[str, Any],
    mounts_variable: str,
    mounts: list[dict[str, Any]],
    extra_variables: dict[str, Any],
    allow_create: bool,
) -> dict[str, Any] | list[dict[str, Any]]:
    payload = dict(current_payload) if isinstance(current_payload, dict) else None
    if payload is not None:
        raw_entries = payload.get("targets", [])
        if not isinstance(raw_entries, list):
            raise ValueError("service targets must be an array")
    else:
        raw_entries = current_payload
    if any(not isinstance(item, dict) for item in raw_entries):
        raise ValueError("service target entries must be objects")
    entries = [dict(item) for item in raw_entries]
    replacement = _build_target_entry(
        platform=platform, runtime_target=runtime_target, mounts_variable=mounts_variable,
        mounts=mounts, extra_variables=extra_variables,
    )
    matched_index = select_service_target_entry_index(
        runtime_target, entries, allow_account_scope_fallback=not allow_create,
    )
    if matched_index is not None:
        entries[matched_index] = _merge_service_entry(platform, entries[matched_index], replacement)
    elif not allow_create:
        platform_label = "IBKR " if platform == "ibkr" else ""
        raise ValueError(
            f"existing {platform_label}service target was not found; "
            "use --allow-create-service-target to append a new target"
        )
    else:
        entries.append(replacement)
    if payload is None:
        return entries
    payload["targets"] = entries
    return payload


def _dca_modes(profile, requested, fallback):
    # Mounts need a default mode, but only an explicit mode should be written.
    mode = str(requested or "").strip() or str(fallback or "").strip()
    if profile not in DCA_PROFILES:
        return mode, ""
    if mode:
        mode = _normalize_dca_mode(mode)
    return mode, mode or "fixed"


def _platform_execution_variables(args, platform, runtime_target):
    extra_variables = {}
    if args.set_platform_dry_run_variable and platform in PLATFORM_DRY_RUN_VARIABLES:
        extra_variables[PLATFORM_DRY_RUN_VARIABLES[platform]] = env_string(runtime_target["dry_run_only"])
    if args.reserved_cash_ratio:
        extra_variables[PLATFORM_RESERVED_CASH_RATIO_VARIABLES[platform]] = args.reserved_cash_ratio
    if args.min_reserved_cash_usd:
        extra_variables[PLATFORM_MIN_RESERVED_CASH_VARIABLES[platform]] = args.min_reserved_cash_usd
    if args.income_layer_start_usd:
        extra_variables["INCOME_LAYER_START_USD"] = args.income_layer_start_usd
    if args.income_layer_max_ratio:
        extra_variables["INCOME_LAYER_MAX_RATIO"] = args.income_layer_max_ratio
    return extra_variables


def _switch_variables(args, platform, runtime_target):
    extra_variables = _parse_extra_variables(args.extra_variable, args.extra_variables_json)
    profile = runtime_target["strategy_profile"]
    cash_mode = extra_variables.pop(CASH_ONLY_EXECUTION_CONTROL_FIELD, None)
    mode = extra_variables.pop(DCA_MODE_CONTROL_FIELD, "")
    base = extra_variables.pop(DCA_BASE_INVESTMENT_CONTROL_FIELD, "")
    for name in IBIT_ZSCORE_EXIT_CONTROL_FIELDS:
        extra_variables.pop(name, None)

    mode, effective_mode = _dca_modes(profile, args.dca_mode, mode)
    mounts = _plugin_mounts(args, profile, effective_mode)
    runtime_target["scheduler"] = _scheduler_plan_for_strategy(profile, mounts)
    mounts_variable = f"{SUPPORTED_PLATFORMS[platform]['plugin_mounts_prefix']}STRATEGY_PLUGIN_MOUNTS_JSON"
    if cash_mode:
        args.cash_only_execution_mode = str(cash_mode).strip().lower()
    _reject_direct_variables(extra_variables)
    extra_variables.update(_feature_snapshot_extra_variables(platform, profile, extra_variables))

    extra_variables.update(_platform_execution_variables(args, platform, runtime_target))
    extra_variables.update(_cash_only_extra_variables(args, platform))
    extra_variables.update(_option_overlay_extra_variables(args, profile))
    base = str(args.dca_base_investment_usd or "").strip() or str(base or "").strip()
    extra_variables.update(_dca_extra_variables(profile, mode, base))
    plugin_mode = str(args.plugin_mode or "none").strip().lower()
    extra_variables.update(_ibit_zscore_exit_extra_variables(profile, plugin_mode, effective_mode))
    return extra_variables, mounts, mounts_variable


def build_switch_target(args: argparse.Namespace) -> dict[str, Any]:
    platform = _normalize_platform(args.platform)
    target_name = _normalize_target_name(args.target_name)
    variable_scope = args.variable_scope or DEFAULT_VARIABLE_SCOPE[platform]
    if variable_scope not in {"repository", "environment"}:
        raise ValueError("variable_scope must be repository or environment")
    github_environment = args.github_environment or _default_github_environment(platform, target_name, variable_scope)
    runtime_target = _build_runtime_target(args)
    extra_variables, mounts, mounts_variable = _switch_variables(args, platform, runtime_target)
    repository_variables = {}
    if args.existing_service_targets_json_file:
        service_targets = _load_json_from_file(
            args.existing_service_targets_json_file, field_name="existing_service_targets_json_file",
        )
        patched = _patch_service_targets(
            current_payload=service_targets, platform=platform, runtime_target=runtime_target,
            mounts_variable=mounts_variable, mounts=mounts, extra_variables=extra_variables,
            allow_create=args.allow_create_service_target,
        )
        inventory = {"CLOUD_RUN_SERVICE_TARGETS_JSON": patched}
        if variable_scope == "environment" and platform in REPOSITORY_SCOPED_SERVICE_INVENTORY_PLATFORMS:
            repository_variables = inventory
        else:
            extra_variables = inventory
            mounts_variable = None

    target: dict[str, Any] = {
        "target_id": f"{platform}/{target_name}",
        "description": "Generated by build_runtime_switch.py for manual workflow dispatch.",
        "github": {
            "repository": platform_repository(platform),
            "variable_scope": variable_scope,
        },
        "runtime_target": runtime_target,
        "extra_variables": extra_variables,
    }
    if github_environment:
        target["github"]["environment"] = github_environment
    if mounts_variable:
        target["plugin_mounts_variable"] = mounts_variable
        target["plugin_mounts"] = mounts
    if repository_variables:
        target["repository_variables"] = repository_variables
    for variables in (extra_variables, repository_variables):
        if "CLOUD_RUN_SERVICE_TARGETS_JSON" in variables:
            validate_service_inventory(variables["CLOUD_RUN_SERVICE_TARGETS_JSON"])
    if os.environ.get("APPLY_SWITCH") == "true":
        require_tightening([target], build_assignments(target))
    else:
        errors = validate_target(target)
        if errors:
            raise ValueError("; ".join(errors))
    return target


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", required=True, choices=sorted((*SUPPORTED_PLATFORMS, *PLATFORM_ALIASES)))
    parser.add_argument("--target-name", required=True)
    parser.add_argument("--strategy-profile", required=True)
    parser.add_argument("--execution-mode", choices=("live", "paper", "dry_run"), default="live")
    parser.add_argument("--variable-scope", choices=("repository", "environment"))
    for option in ("github-environment", "deployment-selector", "account-selector", "account-scope"):
        parser.add_argument(f"--{option}", default="")
    parser.add_argument(
        "--service-name", default="",
        help="Exact service name; must fit the 46-character budget with cand-{sha8} (13 characters).",
    )
    parser.add_argument("--execution-windows-json", default="")
    parser.add_argument(
        "--decision-data-json",
        default="",
        help=(
            "Public-safe frozen decision-data binding summary; excludes URLs, "
            "credentials, accounts, raw bars, and artifact locations."
        ),
    )
    parser.add_argument(
        "--live-continuity-state",
        choices=("NONE", *sorted(LIVE_CONTINUITY_STATES)),
        default="NONE",
        help="Freeze an already authorised legacy baseline; does not create new live authority.",
    )
    parser.add_argument("--live-continuity-baseline-id", default="")
    parser.add_argument("--live-continuity-captured-at", default="")
    parser.add_argument("--plugin-mode", choices=("auto", "current", "none", "custom"), default="none")
    parser.add_argument("--current-plugin-mounts-json-file", default="")
    parser.add_argument("--custom-plugin-mounts-json", default="")
    parser.add_argument("--artifact-bucket-uri", default=DEFAULT_ARTIFACT_BUCKET_URI)
    parser.add_argument("--extra-variables-json", default="", help="JSON object of non-secret extra variables")
    parser.add_argument("--extra-variable", action="append", default=[], help="NAME=VALUE non-secret extra variable")
    parser.add_argument("--reserved-cash-ratio", default="")
    parser.add_argument("--min-reserved-cash-usd", default="")
    parser.add_argument(
        "--cash-only-execution-mode",
        choices=sorted(CASH_ONLY_EXECUTION_MODES),
        default="current",
    )
    parser.add_argument("--income-layer-start-usd", default="")
    parser.add_argument("--income-layer-max-ratio", default="")
    parser.add_argument("--option-overlay-mode", choices=sorted(OPTION_OVERLAY_MODES), default="current")
    for option in ("dca-mode", "dca-base-investment-usd", "existing-service-targets-json-file"):
        parser.add_argument(f"--{option}", default="")
    parser.add_argument("--allow-create-service-target", action="store_true")
    parser.add_argument("--no-platform-dry-run-variable", dest="set_platform_dry_run_variable", action="store_false")
    parser.set_defaults(set_platform_dry_run_variable=True)
    parser.add_argument("--output", default="-", help="output path, or '-' for stdout")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        target = build_switch_target(args)
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    payload = compact_json(target)
    if args.output == "-":
        print(payload)
    else:
        Path(args.output).write_text(payload + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

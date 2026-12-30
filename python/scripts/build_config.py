#!/usr/bin/env python3
"""Build pipeline: platform-config.json → all derived files.

Usage:
    python3 python/scripts/build_config.py            # full build
    python3 python/scripts/build_config.py --check    # only validate config

Adds/modifies:
    web/strategy-switch-console/strategy-profiles.example.json
    web/strategy-switch-console/strategy_profiles_asset.js
    web/strategy-switch-console/config.js
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import subprocess
import sys
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

try:
    from intent import intent_errors
    from config_overlay import load_platform_config, normalized_overlay_environ
except ImportError:  # pragma: no cover - package import fallback
    from .intent import intent_errors
    from .config_overlay import load_platform_config, normalized_overlay_environ

ROOT = Path(__file__).resolve().parents[2]
CONFIG_PATH = ROOT / "platform-config.json"
STRATEGY_PROFILES_PATH = ROOT / "web" / "strategy-switch-console" / "strategy-profiles.example.json"
_CANDIDATE_STAGES = {
    "live_candidate": (0, "verify_preauthorized_policy_and_evidence"),
    "shadow_candidate": (1, "collect_shadow_evidence"),
    "ai_monitored_candidate": (2, "continue_ai_monitoring"),
}
LIVE_CANDIDATE_QUEUE_STAGES = set(_CANDIDATE_STAGES)
AUTOMATION_REGISTRY_SCHEMA_VERSION = "strategy_automation_registry.v2"
CRITICAL_STRATEGY_PROFILE_FIELDS = {
    "profile",
    "domain",
    "runtime_enabled",
    "frozen",
    "lifecycle_stage",
    "can_switch_live",
    "allowed_execution_modes",
    "blocked_live_reason",
    "live_continuity",
    "research_candidate_identity",
}
LIVE_CONTINUITY_POLICY_FIELDS = {"eligible", "allowed_platforms"}
RESEARCH_CANDIDATE_IDENTITY_FIELDS = {"candidate_id", "config_sha256"}
SCHEDULER_FIELDS = {"timezone", "main_time", "probe_time", "precheck_time"}
MARKET_FIELDS = {"market", "market_calendar", "market_timezone"}
FEATURE_SNAPSHOT_FIELDS = {"required", "path", "manifest_path", "max_age_days"}
# These platforms have a runtime variable pair through which an immutable
# feature snapshot and its manifest can be supplied to a generated target.
# Keep this small, explicit set next to the config validation so coverage does
# not claim that a strategy needing data artifacts is runnable on an unwired
# platform.
FEATURE_SNAPSHOT_RUNTIME_PLATFORMS = {"schwab", "longbridge", "ibkr", "firstrade"}
RUNTIME_MODELS = {"cloud_run", "not_configured"}
EXECUTION_MODES = {"live", "paper", "dry_run"}
# ``paper`` remains a future P4 capability. The executable non-live path is
# the no-order ``dry_run`` route declared by every registered platform.
CONTROL_EXECUTION_MODES = {"live", "dry_run"}
SETTINGS_ACTIVATION_MODES = {
    "cloud_run_sync_workflow",
    "not_wired",
}
RUNTIME_AUTHORITY_STATUS_FIELDS = {
    "schema_version",
    "scope",
    "status",
    "status_as_of",
    "active_preauthorized_autonomy_policy",
    "execution_metadata_is_runtime_authority",
    "p1_p3_non_live_data_acquisition_authority",
    "p4_p6_definition",
}
CURRENT_RUNTIME_AUTHORITY_STATUS = {
    "schema_version": "qsl.runtime_authority_status.v1",
    "scope": "p0_p6_control_plane",
    "status": "P0_CONTROL_PLANE_NOT_RUNTIME_WIRED",
    "active_preauthorized_autonomy_policy": False,
    "execution_metadata_is_runtime_authority": False,
    "p1_p3_non_live_data_acquisition_authority": "INDEPENDENT_CONTRACT_REQUIRED",
    "p4_p6_definition": "UNDEFINED",
}

TELEGRAM_CHAT_ID_ROUTE_SOURCE = "runtime_environment"
TELEGRAM_CHAT_ID_PREFERRED_ENV = "QSL_GLOBAL_TELEGRAM_CHAT_ID"
TELEGRAM_CHAT_ID_FALLBACK_ENVS = (
    "GLOBAL_TELEGRAM_CHAT_ID",
    "STRATEGY_PLUGIN_ALERT_TELEGRAM_CHAT_IDS",
)


def load_config() -> dict:
    return load_platform_config(CONFIG_PATH)


def validate(config: dict) -> list[str]:
    errors: list[str] = []
    validate_runtime_authority_status(config, errors)
    validate_notification_references(config, errors)
    platforms = config.get("platforms", {})
    if not isinstance(platforms, dict):
        errors.append("platforms must be an object")
        platforms = {}
    scheduler_profiles = _validate_scheduling(config, errors)
    _validate_platforms(platforms, errors)
    domains = config.get("domains", {})
    _validate_domains(domains, scheduler_profiles, errors)
    for sid, sdata in config.get("strategies", {}).items():
        _validate_strategy(sid, sdata, platforms, domains, scheduler_profiles, errors)
    return errors


def _validate_scheduling(config: dict, errors: list[str]) -> dict:
    scheduling = config.get("scheduling")
    scheduler_profiles = scheduling.get("profiles") if isinstance(scheduling, dict) else None
    if not isinstance(scheduler_profiles, dict) or not scheduler_profiles:
        errors.append("scheduling.profiles must be a non-empty object")
        return {}
    for profile, scheduler in scheduler_profiles.items():
        if not isinstance(scheduler, dict):
            errors.append(f"scheduler profile {profile}: must be an object")
            continue
        if set(scheduler) != SCHEDULER_FIELDS:
            errors.append(f"scheduler profile {profile}: fields must be {sorted(SCHEDULER_FIELDS)}")
            continue
        timezone = scheduler.get("timezone")
        try:
            ZoneInfo(str(timezone or ""))
        except (ZoneInfoNotFoundError, ValueError):
            errors.append(f"scheduler profile {profile}: invalid timezone {timezone!r}")
        _validate_scheduler_times(profile, scheduler, errors)
    return scheduler_profiles


def _validate_scheduler_times(profile, scheduler, errors):
    for field in SCHEDULER_FIELDS - {"timezone"}:
        value = scheduler.get(field)
        cron = value.split() if isinstance(value, str) else []
        if len(cron) not in {2, 5}:
            errors.append(f"scheduler profile {profile}: {field} must have 2 time fields or 5 cron fields")
            continue
        if profile.startswith("us_23x5_"):
            days, label = {"1-5", "0-5", "0,1-5"}, "Sun-Fri 23x5"
        elif profile.startswith("us_"):
            days, label = {"1-5"}, "Mon-Fri"
        else:
            continue
        if len(cron) != 5 or cron[2] != "*" or cron[4] not in days:
            errors.append(f"scheduler profile {profile}: {field} must be {label} cron with day-of-month '*'")


def _validate_platforms(platforms: dict, errors: list[str]) -> None:
    for pid, pdata in platforms.items():
        for field in ("capabilities", "default_account", "supported_domains"):
            if field not in pdata:
                errors.append(f"platform {pid}: missing {field}")
        deployment = pdata.get("deployment")
        if not isinstance(deployment, dict):
            errors.append(f"platform {pid}: missing deployment")
            continue
        runtime_model = deployment.get("runtime_model")
        settings_activation = deployment.get("settings_activation")
        if runtime_model not in RUNTIME_MODELS:
            errors.append(f"platform {pid}: unsupported runtime_model {runtime_model!r}")
        if settings_activation not in SETTINGS_ACTIVATION_MODES:
            errors.append(f"platform {pid}: unsupported settings_activation {settings_activation!r}")
        if not isinstance(deployment.get("live_configured"), bool):
            errors.append(f"platform {pid}: live_configured must be boolean")
        _validate_execution_modes(pid, deployment, errors)
        if settings_activation == "cloud_run_sync_workflow" and runtime_model != "cloud_run":
            errors.append(
                f"platform {pid}: settings_activation {settings_activation!r} "
                "requires runtime_model 'cloud_run'"
            )
        if settings_activation == "not_wired" and deployment.get("live_configured") is not False:
            errors.append(f"platform {pid}: settings_activation 'not_wired' requires live_configured false")


def _validate_execution_modes(pid, deployment, errors):
    supported_execution_modes = deployment.get("supported_execution_modes")
    if not isinstance(supported_execution_modes, list) or not supported_execution_modes:
        errors.append(f"platform {pid}: supported_execution_modes must be a non-empty list")
        supported_execution_modes = []
    elif any(
        not isinstance(mode, str) or mode not in CONTROL_EXECUTION_MODES
        for mode in supported_execution_modes
    ):
        errors.append(
            f"platform {pid}: supported_execution_modes must only contain "
            f"{sorted(CONTROL_EXECUTION_MODES)}"
        )
    elif len(set(supported_execution_modes)) != len(supported_execution_modes):
        errors.append(f"platform {pid}: supported_execution_modes must not contain duplicates")
    default_execution_mode = deployment.get("default_execution_mode")
    if default_execution_mode not in EXECUTION_MODES:
        errors.append(f"platform {pid}: unsupported default_execution_mode {default_execution_mode!r}")
    elif default_execution_mode not in supported_execution_modes:
        errors.append(
            f"platform {pid}: default_execution_mode {default_execution_mode!r} "
            "must be listed in supported_execution_modes"
        )
    if deployment.get("live_configured") is False and "live" in supported_execution_modes:
        errors.append(f"platform {pid}: live_configured false cannot advertise live execution")
    if deployment.get("dry_run_only") is True and supported_execution_modes != ["dry_run"]:
        errors.append(f"platform {pid}: dry_run_only true requires supported_execution_modes ['dry_run']")


def _check_scheduler_timezone(owner, scheduler, market_timezone, errors):
    timezone = scheduler.get("timezone") if isinstance(scheduler, dict) else None
    if isinstance(timezone, str) and isinstance(market_timezone, str) and timezone != market_timezone:
        errors.append(f"{owner} scheduler timezone {timezone!r} must match market_timezone {market_timezone!r}")


def _validate_domains(domains: dict, scheduler_profiles: dict, errors: list[str]) -> None:
    for domain, domain_data in domains.items():
        if not isinstance(domain_data, dict):
            errors.append(f"domain {domain}: must be an object")
            continue
        scheduler_profile = domain_data.get("scheduler_profile")
        if not isinstance(scheduler_profile, str) or scheduler_profile not in scheduler_profiles:
            errors.append(f"domain {domain}: unknown scheduler_profile {scheduler_profile!r}")
        for field in MARKET_FIELDS:
            value = domain_data.get(field)
            if not isinstance(value, str) or not value.strip():
                errors.append(f"domain {domain}: {field} must be a non-empty string")
        market_timezone = domain_data.get("market_timezone")
        try:
            ZoneInfo(str(market_timezone or ""))
        except (ZoneInfoNotFoundError, ValueError):
            errors.append(f"domain {domain}: invalid market_timezone {market_timezone!r}")
        if isinstance(scheduler_profile, str):
            scheduler = scheduler_profiles.get(scheduler_profile)
            _check_scheduler_timezone(f"domain {domain}:", scheduler, market_timezone, errors)


def _validate_strategy(sid, sdata, platforms, domains, scheduler_profiles, errors):
    if "frozen" in sdata and not isinstance(sdata["frozen"], bool):
        errors.append(f"strategy {sid}: frozen must be boolean")
    validate_live_continuity_policy(sid, sdata, platforms, errors)
    if "domain" not in sdata:
        errors.append(f"strategy {sid}: missing domain")
        return
    domain_data = _strategy_domain(sid, sdata, domains, errors)
    _validate_strategy_schedule(sid, sdata, domain_data, scheduler_profiles, errors)
    allowed_execution_modes = _normalize_allowed_execution_modes(sdata.get("allowed_execution_modes"))
    if not allowed_execution_modes:
        errors.append(f"strategy {sid}: allowed_execution_modes must be a non-empty list")
    elif any(mode not in EXECUTION_MODES for mode in allowed_execution_modes):
        errors.append(f"strategy {sid}: allowed_execution_modes must only contain {sorted(EXECUTION_MODES)}")
    elif "dry_run" not in allowed_execution_modes:
        errors.append(f"strategy {sid}: allowed_execution_modes must include dry_run for the universal no-order path")
    _validate_candidate_identity(sid, sdata, allowed_execution_modes, errors)
    _validate_plugin_schedules(sid, sdata, scheduler_profiles, domain_data.get("market_timezone"), errors)
    _validate_artifacts(sid, sdata, errors)


def _strategy_domain(sid, sdata, domains, errors):
    domain_ref = sdata["domain"]
    if not isinstance(domain_ref, str):
        errors.append(f"strategy {sid}: domain must be a string")
        return {}
    if domain_ref not in domains:
        errors.append(f"strategy {sid}: unknown domain {domain_ref!r}")
        return {}
    domain_data = domains[domain_ref]
    return domain_data if isinstance(domain_data, dict) else {}


def _validate_strategy_schedule(sid, sdata, domain_data, scheduler_profiles, errors):
    market_timezone = domain_data.get("market_timezone")
    strategy_scheduler_profile = sdata.get("scheduler_profile")
    if strategy_scheduler_profile is not None and not isinstance(strategy_scheduler_profile, str):
        errors.append(f"strategy {sid}: scheduler_profile must be a string")
        scheduler_profile = None
    else:
        scheduler_profile = strategy_scheduler_profile or domain_data.get("scheduler_profile")
    if not isinstance(scheduler_profile, str) or scheduler_profile not in scheduler_profiles:
        errors.append(f"strategy {sid}: unknown scheduler_profile {scheduler_profile!r}")
    else:
        _check_scheduler_timezone(
            f"strategy {sid}:", scheduler_profiles.get(scheduler_profile), market_timezone, errors
        )


def _validate_plugin_schedules(sid, sdata, scheduler_profiles, market_timezone, errors):
    plugin_overrides = sdata.get("scheduler_profile_by_plugin", {})
    if not isinstance(plugin_overrides, dict):
        errors.append(f"strategy {sid}: scheduler_profile_by_plugin must be an object")
    else:
        for plugin, override in plugin_overrides.items():
            if not isinstance(override, str) or override not in scheduler_profiles:
                errors.append(f"strategy {sid}: plugin {plugin} references unknown scheduler_profile {override!r}")
                continue
            _check_scheduler_timezone(
                f"strategy {sid}: plugin {plugin}", scheduler_profiles.get(override), market_timezone, errors
            )


def _validate_candidate_identity(sid, sdata, allowed_execution_modes, errors):
    candidate_identity = sdata.get("research_candidate_identity")
    if candidate_identity is None:
        return
    if not isinstance(candidate_identity, dict):
        errors.append(f"strategy {sid}: research_candidate_identity must be an object")
        return
    unsupported_identity = sorted(set(candidate_identity) - RESEARCH_CANDIDATE_IDENTITY_FIELDS)
    if unsupported_identity:
        errors.append(f"strategy {sid}: unsupported research_candidate_identity fields {unsupported_identity}")
    candidate_id = candidate_identity.get("candidate_id")
    config_sha256 = candidate_identity.get("config_sha256")
    if candidate_id != sid:
        errors.append(f"strategy {sid}: research_candidate_identity.candidate_id must match profile")
    if (
        not isinstance(config_sha256, str)
        or len(config_sha256) != 64
        or any(char not in "0123456789abcdefABCDEF" for char in config_sha256)
    ):
        errors.append(f"strategy {sid}: research_candidate_identity.config_sha256 must be a 64-character sha256")
    live = sdata.get("runtime_enabled") is True or sdata.get("can_switch_live") is True
    if live or "live" in allowed_execution_modes:
        errors.append(f"strategy {sid}: research_candidate_identity requires a non-live research-only profile")


def _validate_artifacts(sid, sdata, errors):
    runtime_artifacts = sdata.get("runtime_artifacts")
    if runtime_artifacts is None:
        return
    if not isinstance(runtime_artifacts, dict):
        errors.append(f"strategy {sid}: runtime_artifacts must be an object")
        return
    unsupported_artifacts = sorted(set(runtime_artifacts) - {"feature_snapshot"})
    if unsupported_artifacts:
        errors.append(f"strategy {sid}: unsupported runtime_artifacts {unsupported_artifacts}")
    feature_snapshot = runtime_artifacts.get("feature_snapshot")
    if feature_snapshot is None:
        return
    if not isinstance(feature_snapshot, dict):
        errors.append(f"strategy {sid}: runtime_artifacts.feature_snapshot must be an object")
        return
    unsupported_fields = sorted(set(feature_snapshot) - FEATURE_SNAPSHOT_FIELDS)
    if unsupported_fields:
        errors.append(f"strategy {sid}: unsupported feature snapshot fields {unsupported_fields}")
    required = feature_snapshot.get("required")
    if not isinstance(required, bool):
        errors.append(f"strategy {sid}: runtime_artifacts.feature_snapshot.required must be boolean")
    _validate_snapshot_paths(sid, feature_snapshot, sdata.get("can_switch_live"), errors)
    max_age_days = feature_snapshot.get("max_age_days")
    if required is True and not isinstance(max_age_days, int):
        errors.append(f"strategy {sid}: required feature snapshot max_age_days must be an integer")
    elif isinstance(max_age_days, bool) or (
        isinstance(max_age_days, int) and max_age_days < 1
    ):
        errors.append(f"strategy {sid}: feature snapshot max_age_days must be at least 1")


def _validate_snapshot_paths(sid, feature_snapshot, can_switch_live, errors):
    snapshot_path = feature_snapshot.get("path")
    manifest_path = feature_snapshot.get("manifest_path")
    for field, value in (("path", snapshot_path), ("manifest_path", manifest_path)):
        if value is not None and (
            not isinstance(value, str) or not value.startswith("gs://")
        ):
            errors.append(f"strategy {sid}: runtime_artifacts.feature_snapshot.{field} must be a gs:// URI")
    has_snapshot_path = isinstance(snapshot_path, str) and bool(snapshot_path.strip())
    has_manifest_path = isinstance(manifest_path, str) and bool(manifest_path.strip())
    if has_snapshot_path != has_manifest_path:
        errors.append(f"strategy {sid}: feature snapshot path and manifest_path must be configured together")
    needs_paths = feature_snapshot.get("required") is True and can_switch_live is True
    if needs_paths and not (has_snapshot_path and has_manifest_path):
        errors.append(f"strategy {sid}: live feature snapshot requires path and manifest_path")


def validate_live_continuity_policy(
    strategy_id: str,
    strategy: object,
    platforms: dict,
    errors: list[str],
) -> None:
    """Validate optional incumbent-continuity metadata independently of P0--P6."""

    if not isinstance(strategy, dict):
        return
    continuity = strategy.get("live_continuity")
    if continuity is None:
        return
    if not isinstance(continuity, dict):
        errors.append(f"strategy {strategy_id}: live_continuity must be an object")
        return
    unsupported = sorted(set(continuity) - LIVE_CONTINUITY_POLICY_FIELDS)
    if unsupported:
        errors.append(f"strategy {strategy_id}: unsupported live_continuity fields {unsupported}")
    eligible = continuity.get("eligible")
    if not isinstance(eligible, bool):
        errors.append(f"strategy {strategy_id}: live_continuity.eligible must be boolean")
    allowed_platforms = continuity.get("allowed_platforms")
    if not isinstance(allowed_platforms, list) or not all(
        isinstance(platform, str) and platform in platforms for platform in allowed_platforms
    ):
        errors.append(f"strategy {strategy_id}: live_continuity.allowed_platforms must contain configured platforms")
    elif len(set(allowed_platforms)) != len(allowed_platforms):
        errors.append(f"strategy {strategy_id}: live_continuity.allowed_platforms must not contain duplicates")
    elif eligible is True and not allowed_platforms:
        errors.append(f"strategy {strategy_id}: live_continuity.eligible requires allowed_platforms")


def _buildable_routes(strategy: dict, declared: list[str]) -> tuple[list[str], str]:
    artifacts = strategy.get("runtime_artifacts")
    snapshot = artifacts.get("feature_snapshot") if isinstance(artifacts, dict) else None
    if not isinstance(snapshot, dict) or snapshot.get("required") is not True:
        return declared.copy(), ""
    for field in ("path", "manifest_path"):
        path = snapshot.get(field)
        if not isinstance(path, str) or not path.startswith("gs://"):
            return [], "required_feature_snapshot_artifact_unconfigured"
    unwired = sorted(platform for platform in declared if platform not in FEATURE_SNAPSHOT_RUNTIME_PLATFORMS)
    if not unwired:
        return declared.copy(), ""
    wired = [platform for platform in declared if platform in FEATURE_SNAPSHOT_RUNTIME_PLATFORMS]
    return wired, "required_feature_snapshot_platform_unwired: " + ", ".join(unwired)


def build_strategy_platform_dry_run_coverage(config: dict | None = None) -> dict[str, object]:
    """Report declared and default-buildable no-order platform routes.

    This is a control-plane coverage proof, not a claim that P4 paper, P5
    shadow, broker credentials, or a scheduler is active. A route exists only
    when the strategy domain and both sides' ``dry_run`` declarations agree.
    A route is *buildable* only when every required runtime artifact has a
    safe configured default.  A manually supplied artifact can make a parked
    route buildable for that invocation, but is intentionally not treated as
    an always-ready automation route here.
    """
    config = config if config is not None else load_config()
    platforms = config.get("platforms", {})
    strategies = config.get("strategies", {})
    rows: list[dict[str, object]] = []
    declared_uncovered_profiles: list[str] = []
    uncovered_profiles: list[str] = []
    artifact_blocked_profiles: list[str] = []
    frozen_profiles: list[str] = []
    declared_route_count = 0
    buildable_route_count = 0

    for profile, strategy in sorted(strategies.items()):
        if not isinstance(strategy, dict):
            declared_uncovered_profiles.append(str(profile))
            uncovered_profiles.append(str(profile))
            continue
        domain = str(strategy.get("domain") or "")
        strategy_modes = _normalize_allowed_execution_modes(strategy.get("allowed_execution_modes"))
        declared_platforms: list[str] = []
        for platform_id, platform in sorted(platforms.items()):
            if not isinstance(platform, dict) or domain not in platform.get("supported_domains", []):
                continue
            deployment = platform.get("deployment")
            platform_modes = (
                deployment.get("supported_execution_modes", [])
                if isinstance(deployment, dict)
                else []
            )
            if "dry_run" in strategy_modes and "dry_run" in platform_modes:
                declared_platforms.append(str(platform_id))

        buildable_platforms, required_artifact_reason = _buildable_routes(strategy, declared_platforms)
        if declared_platforms and required_artifact_reason:
            artifact_blocked_profiles.append(str(profile))

        if strategy.get("frozen") is True:
            frozen_profiles.append(str(profile))
            buildable_platforms = []
            required_artifact_reason = "frozen_for_new_selection"

        declared_route_count += len(declared_platforms)
        buildable_route_count += len(buildable_platforms)
        if not declared_platforms:
            declared_uncovered_profiles.append(str(profile))
        if not buildable_platforms and strategy.get("frozen") is not True:
            uncovered_profiles.append(str(profile))
        rows.append(
            {
                "profile": str(profile),
                "domain": domain,
                # Retained as the safe default for existing report consumers.
                "dry_run_platforms": buildable_platforms,
                "declared_dry_run_platforms": declared_platforms,
                "buildable_dry_run_platforms": buildable_platforms,
                "blocked_reason": required_artifact_reason,
            }
        )

    return {
        "schema_version": "strategy_platform_dry_run_coverage.v1",
        "summary": {
            "strategy_count": len(rows),
            "covered_strategy_count": len(rows) - len(uncovered_profiles) - len(frozen_profiles),
            "uncovered_strategy_count": len(uncovered_profiles),
            "declared_covered_strategy_count": len(rows) - len(declared_uncovered_profiles),
            "declared_uncovered_strategy_count": len(declared_uncovered_profiles),
            "dry_run_route_count": buildable_route_count,
            "declared_dry_run_route_count": declared_route_count,
            "buildable_dry_run_route_count": buildable_route_count,
        },
        "declared_uncovered_profiles": declared_uncovered_profiles,
        "uncovered_profiles": uncovered_profiles,
        "frozen_profiles": frozen_profiles,
        "artifact_blocked_profiles": artifact_blocked_profiles,
        "profiles": rows,
        "boundary": (
            "Buildable no-order dry_run coverage only; it does not assert P4/P5/P6 "
            "runtime authority, broker connectivity, or artifact content quality."
        ),
    }


def validate_notification_references(config: dict, errors: list[str]) -> None:
    """Keep every Telegram notification route in runtime configuration."""
    notifications = config.get("notifications")
    if notifications is None:
        return
    if not isinstance(notifications, dict):
        errors.append("notifications must be an object")
        return
    for notification_name, notification in notifications.items():
        path = f"notifications.{notification_name}"
        if not isinstance(notification, dict):
            errors.append(f"{path} must be an object")
            continue
        if "telegram_chat_id" in notification:
            errors.append(f"{path} must not contain telegram_chat_id; use telegram_chat_id_ref")
        if "telegram_chat_id_ref" not in notification:
            continue
        reference = notification["telegram_chat_id_ref"]
        if not isinstance(reference, dict):
            errors.append(f"{path}.telegram_chat_id_ref must be an object")
            continue
        for field, expected in (
            ("source", TELEGRAM_CHAT_ID_ROUTE_SOURCE),
            ("preferred_env", TELEGRAM_CHAT_ID_PREFERRED_ENV),
            ("fallback_envs", list(TELEGRAM_CHAT_ID_FALLBACK_ENVS)),
        ):
            if reference.get(field) != expected:
                errors.append(f"{path}.telegram_chat_id_ref.{field} must be {expected!r}")
        aliases = notification.get("env_aliases")
        if not isinstance(aliases, dict) or aliases.get("chat_id") != [
            TELEGRAM_CHAT_ID_PREFERRED_ENV,
            *TELEGRAM_CHAT_ID_FALLBACK_ENVS,
        ]:
            errors.append(f"{path}.env_aliases.chat_id must match telegram_chat_id_ref")

        bot_secret = notification.get("telegram_bot_token_secret_name")
        execution_secret = notification.get("execution_telegram_bot_token_secret_name")
        if execution_secret is not None and bot_secret is not None and execution_secret != bot_secret:
            errors.append(
                f"{path}.execution_telegram_bot_token_secret_name must match "
                "telegram_bot_token_secret_name"
            )
        daily = notification.get("daily_digest")
        if daily is None:
            continue
        if not isinstance(daily, dict):
            errors.append(f"{path}.daily_digest must be an object")
            continue
        path += ".daily_digest"
        digest_secret = daily.get("telegram_bot_token_secret_name")
        if bot_secret is not None and digest_secret is not None and digest_secret != bot_secret:
            errors.append(f"{path}.telegram_bot_token_secret_name must match telegram_bot_token_secret_name")
        locales = daily.get("locales")
        if locales is not None and locales != ["zh", "en"]:
            errors.append(f"{path}.locales must be ['zh', 'en']")
        inclusion = daily.get("inclusion")
        if isinstance(inclusion, dict):
            for field in ("require_actual_run", "heartbeat_only_when_no_runs_or_no_fills"):
                if inclusion.get(field) is not True:
                    errors.append(f"{path}.inclusion.{field} must be true")
        aggregator = daily.get("aggregator")
        if aggregator is None:
            continue
        if not isinstance(aggregator, dict):
            errors.append(f"{path}.aggregator must be an object")
            continue
        for field, expected in (
            ("schema_version", "qsl.daily_digest_aggregator.v1"),
            ("counts_policy", "never_invent_fills_or_orders"),
        ):
            if aggregator.get(field) != expected:
                errors.append(f"{path}.aggregator.{field} must be {expected!r}")


def validate_runtime_authority_status(config: dict, errors: list[str]) -> None:
    """Keep legacy execution metadata distinct from P0--P6 runtime authority."""
    errors.extend(intent_errors(config))
    meta = config.get("meta")
    authority = meta.get("runtime_authority") if isinstance(meta, dict) else None
    if not isinstance(authority, dict):
        errors.append("meta.runtime_authority must be an object")
        return
    if set(authority) != RUNTIME_AUTHORITY_STATUS_FIELDS:
        errors.append(
            "meta.runtime_authority fields must be "
            f"{sorted(RUNTIME_AUTHORITY_STATUS_FIELDS)}"
        )
        return
    for field, expected in CURRENT_RUNTIME_AUTHORITY_STATUS.items():
        if authority.get(field) != expected:
            errors.append(f"meta.runtime_authority.{field} must be {expected!r}")
    status_as_of = authority.get("status_as_of")
    if not isinstance(status_as_of, str):
        errors.append("meta.runtime_authority.status_as_of must be an ISO date")
        return
    try:
        dt.date.fromisoformat(status_as_of)
    except ValueError:
        errors.append("meta.runtime_authority.status_as_of must be an ISO date")


def _strategy_catalog_by_profile(strategy_catalog: object | None) -> dict[str, dict]:
    if strategy_catalog is None:
        if not STRATEGY_PROFILES_PATH.exists():
            return {}
        try:
            strategy_catalog = json.loads(STRATEGY_PROFILES_PATH.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return {}
    if isinstance(strategy_catalog, dict):
        if all(isinstance(value, dict) for value in strategy_catalog.values()):
            return {str(profile): value for profile, value in strategy_catalog.items()}
        return {}
    if not isinstance(strategy_catalog, list):
        return {}

    catalog: dict[str, dict] = {}
    for item in strategy_catalog:
        if not isinstance(item, dict):
            continue
        profile = item.get("profile")
        if isinstance(profile, str) and profile.strip():
            catalog[profile] = item
    return catalog


def build_live_candidate_queue(strategy_catalog: object | None = None) -> list[dict[str, object]]:
    """Build a control-plane queue of profiles that need policy-and-evidence verification."""
    catalog = _strategy_catalog_by_profile(strategy_catalog)
    queue: list[dict[str, object]] = []
    for profile, strategy in catalog.items():
        lifecycle_stage = str(strategy.get("lifecycle_stage") or "").strip()
        if lifecycle_stage not in LIVE_CANDIDATE_QUEUE_STAGES:
            continue
        can_switch_live = strategy.get("can_switch_live") is True
        blocked_reason = str(strategy.get("blocked_live_reason") or "").strip()
        _, recommended_action = _CANDIDATE_STAGES[lifecycle_stage]
        queue.append(
            {
                "profile": profile,
                "label": strategy.get("label_zh") or strategy.get("label") or profile,
                "domain": strategy.get("domain", ""),
                "lifecycle_stage": lifecycle_stage,
                "can_switch_live": can_switch_live,
                "allowed_execution_modes": strategy.get("allowed_execution_modes") or [],
                "blocked_live_reason": blocked_reason,
                "operating_policy_required": True,
                "operating_policy_status": "UNVERIFIED",
                "recommended_action": recommended_action,
            }
        )

    return sorted(queue, key=lambda item: (
        _CANDIDATE_STAGES[item["lifecycle_stage"]][0], str(item["domain"]), str(item["profile"])
    ))


def _automation_policy_for_strategy(profile: str, strategy: dict) -> dict[str, object]:
    """Build lane metadata for research automation.

    ``scheduled_retest`` / ``scheduled_research`` mean the lane may respond to a
    human- or drift-triggered retest/research request. They are **not** calendar
    cron hooks that independently start parameter reoptimization.
    """
    lifecycle_stage = str(strategy.get("lifecycle_stage") or "").strip()
    can_switch_live = strategy.get("can_switch_live") is True
    runtime_enabled = strategy.get("runtime_enabled") is True
    blocked_reason = str(strategy.get("blocked_live_reason") or "").strip()
    features = strategy.get("features") if isinstance(strategy.get("features"), dict) else {}
    continuity = strategy.get("live_continuity") if isinstance(strategy.get("live_continuity"), dict) else {}
    if runtime_enabled and can_switch_live and lifecycle_stage == "runtime_enabled":
        lane = "live_equivalent_optimization"
        # scheduled_retest: allow drift/human-gated retest on this lane — not blind cron reopt
        triggers = ["health_degradation", "parameter_drift", "scheduled_retest", "market_regime_shift"]
        max_autonomy = "auto_pr_or_trusted_live_equivalent"
        evidence_required = ["backtest", "shadow_or_regression", "rollback_plan"]
    elif lifecycle_stage == "live_candidate":
        lane = "promotion_review"
        triggers = ["evidence_package_ready"]
        max_autonomy = "preauthorized_policy_and_evidence_required"
        evidence_required = ["live_candidate_evidence", "preauthorized_operating_policy_receipt"]
    elif lifecycle_stage in {"shadow_candidate", "ai_monitored_candidate"}:
        lane = "shadow_research"
        # scheduled_retest: lane may accept drift/human retest — not a reopt calendar
        triggers = ["shadow_disagreement", "web_research_signal", "scheduled_retest"]
        max_autonomy = "auto_pr_research_only"
        evidence_required = ["shadow_metrics", "preauthorized_operating_policy_receipt"]
    else:
        lane = "research_backlog"
        # scheduled_research: backlog may queue human/drift research — not blind optimize
        triggers = ["web_research_signal", "manual_request", "scheduled_research"]
        max_autonomy = "auto_pr_research_only"
        evidence_required = ["backtest", "design_review"]
    return {
        "profile": profile,
        "label": strategy.get("label_zh") or strategy.get("label") or profile,
        "domain": strategy.get("domain", ""),
        "lifecycle_stage": lifecycle_stage,
        "automation_lane": lane,
        "max_autonomy": max_autonomy,
        "operating_policy_required": lane != "research_backlog",
        "operating_policy_status": "NOT_APPLICABLE_RESEARCH_ONLY" if lane == "research_backlog" else "UNVERIFIED",
        "can_switch_live": can_switch_live,
        "blocked_live_reason": blocked_reason,
        "live_continuity": {
            "eligible": continuity.get("eligible") is True,
            "allowed_platforms": list(continuity.get("allowed_platforms") or []),
        },
        "triggers": triggers,
        "evidence_required": evidence_required,
        "position_control_sensitive": bool(features.get("combo") or features.get("option_overlay")),
    }


def build_strategy_automation_registry(config: dict | None = None) -> dict[str, object]:
    """Build strategy-level automation policy for AIAuditBridge and management UIs."""
    config = config if config is not None else load_config()
    profiles = [
        _automation_policy_for_strategy(profile, strategy)
        for profile, strategy in sorted(config.get("strategies", {}).items())
        if isinstance(strategy, dict)
    ]
    lane_counts: dict[str, int] = {}
    for item in profiles:
        lane = str(item["automation_lane"])
        lane_counts[lane] = lane_counts.get(lane, 0) + 1
    return {
        "schema_version": AUTOMATION_REGISTRY_SCHEMA_VERSION,
        "summary": {
            "strategy_profile_count": len(profiles),
            "lane_counts": lane_counts,
            "live_switchable_count": sum(1 for item in profiles if item["can_switch_live"]),
            "operating_policy_required_count": sum(1 for item in profiles if item["operating_policy_required"]),
        },
        "profiles": profiles,
        "guardrails": [
            "Do not auto-promote new or reconstructed strategies to live.",
            "Live-equivalent optimization still requires trusted proof before auto-merge.",
            "Position-control-sensitive changes require deterministic risk-policy proof; AI has no delegated discretion to widen them.",
        ],
    }


def report_strategy_profile_derivation_drift(config: dict, strategy_catalog: object | None = None) -> list[str]:
    """Report whether the generated strategy profile catalog drifts from platform-config.json."""
    expected = strategy_to_json_compat(config.get("strategies", {}))
    expected_by_profile = {entry["profile"]: entry for entry in expected}
    catalog = _strategy_catalog_by_profile(strategy_catalog)
    missing = [entry["profile"] for entry in expected if entry["profile"] not in catalog]
    errors: list[str] = []
    if missing:
        errors.append(f"strategy_profiles: missing generated profiles: {', '.join(sorted(missing))}")
    if len(catalog) != len(expected):
        errors.append(f"strategy_profiles: profile count {len(catalog)} does not match platform-config strategies {len(expected)}")
    for profile, expected_entry in expected_by_profile.items():
        actual_entry = catalog.get(profile)
        if actual_entry is None:
            continue
        for field in sorted(CRITICAL_STRATEGY_PROFILE_FIELDS):
            if actual_entry.get(field) != expected_entry.get(field):
                errors.append(
                    f"strategy_profiles: {profile}.{field}={actual_entry.get(field)!r} "
                    f"does not match platform-config value {expected_entry.get(field)!r}"
                )
                break
        if errors and errors[-1].startswith(f"strategy_profiles: {profile}."):
            break
    unexpected = sorted(set(catalog) - set(expected_by_profile))
    if unexpected:
        errors.append(f"strategy_profiles: unexpected generated profiles: {', '.join(unexpected)}")
    return errors


def build_platform_health_report(
    config: dict | None = None,
    strategy_catalog: object | None = None,
) -> dict[str, object]:
    """Build a machine-readable platform health report for scheduled automation."""
    config = config if config is not None else load_config()
    catalog = _strategy_catalog_by_profile(strategy_catalog)
    config_errors = validate(config)
    derivation_errors = report_strategy_profile_derivation_drift(config, catalog)
    dry_run_coverage = build_strategy_platform_dry_run_coverage(config)
    live_candidate_queue = build_live_candidate_queue(catalog)
    automation_registry = build_strategy_automation_registry(config)
    runtime_enabled_profiles = [
        profile
        for profile, strategy in catalog.items()
        if strategy.get("runtime_enabled") is True and strategy.get("can_switch_live") is True
    ]
    uncovered = dry_run_coverage["uncovered_profiles"]
    blocked = dry_run_coverage["artifact_blocked_profiles"]
    coverage_messages = []
    if uncovered:
        coverage_messages.append("no default-buildable no-order platform route for: " + ", ".join(uncovered))
    if blocked:
        coverage_messages.append("required external runtime artifact is not configured for: " + ", ".join(blocked))
    checks = [
        {"name": name, "status": "fail" if failed else "pass", "severity": "critical", "messages": messages}
        for name, failed, messages in (
            ("platform_config_schema", config_errors, config_errors),
            ("strategy_profile_derivation", derivation_errors, derivation_errors),
            ("strategy_platform_dry_run_coverage", uncovered, coverage_messages),
        )
    ]
    queue_message = f"{len(live_candidate_queue)} profiles require promotion/shadow review"
    checks.append({
        "name": "live_candidate_queue",
        "status": "warn" if live_candidate_queue else "pass",
        "severity": "warning",
        "messages": [queue_message] if live_candidate_queue else [],
    })
    failed_checks = [check for check in checks if check["status"] == "fail"]
    warning_checks = [check for check in checks if check["status"] == "warn"]
    status = "unhealthy" if failed_checks else "attention_required" if warning_checks else "healthy"
    external_artifact_blocked = bool(blocked)
    repairable_config_failure = bool(
        config_errors
        or derivation_errors
        or dry_run_coverage["declared_uncovered_profiles"]
    )
    recommended_action = (
        "supply_verified_runtime_artifact"
        if external_artifact_blocked and not repairable_config_failure
        else "attempt_codex_fix"
        if failed_checks
        else "review_candidates"
        if warning_checks
        else "continue"
    )
    return {
        "schema_version": "platform_health_report.v1",
        "status": status,
        "recommended_action": recommended_action,
        "checks": checks,
        "summary": {
            "platform_count": len(config.get("platforms", {})),
            "strategy_profile_count": len(catalog),
            "runtime_enabled_switchable_count": len(runtime_enabled_profiles),
            "live_candidate_queue_count": len(live_candidate_queue),
            "dry_run_covered_strategy_count": dry_run_coverage["summary"]["covered_strategy_count"],
            "dry_run_uncovered_strategy_count": dry_run_coverage["summary"]["uncovered_strategy_count"],
            "dry_run_route_count": dry_run_coverage["summary"]["dry_run_route_count"],
            "declared_dry_run_route_count": dry_run_coverage["summary"]["declared_dry_run_route_count"],
            "buildable_dry_run_route_count": dry_run_coverage["summary"]["buildable_dry_run_route_count"],
            "artifact_blocked_strategy_count": len(blocked),
            "automation_lane_counts": automation_registry["summary"]["lane_counts"],
        },
        "live_candidate_queue": live_candidate_queue,
        "strategy_platform_dry_run_coverage": dry_run_coverage,
        "automation_registry": automation_registry,
        "codex_repair_context": {
            "safe_to_attempt": bool(failed_checks) and not external_artifact_blocked,
            "scope": "QuantRuntimeSettings platform-config and generated strategy switch assets",
            "suggested_commands": [
                "python3 python/scripts/build_config.py --check",
                "python3 python/scripts/runtime_settings.py validate",
                "python3 python/scripts/build_config.py",
                "node tests/strategy_switch_worker_validation.mjs",
            ],
            "instructions": [
                "Keep fixes limited to platform-config, generated strategy profile assets, tests, or docs unless a failing check proves a wider change is required.",
                "Do not enable paper, shadow, or live switching without fresh evidence and a verified preauthorized operating policy.",
                "If the failure affects secrets, broker credentials, or live execution permissions, park execution and preserve the evidence boundary.",
                "Never invent a missing required artifact URI. Publish and validate the artifact and its manifest through its owning pipeline before configuring a default route.",
            ],
        },
    }


def strategy_to_json_compat(strategies: dict) -> list[dict]:
    """Convert internal config format to strategy-profiles.example.json format."""
    def sort_key(item):
        strategy = item[1]
        return strategy.get("domain") != "us_equity", strategy.get("label", "")

    out = []
    for sid, s in sorted(strategies.items(), key=sort_key):
        entry = {
            "profile": sid,
            "label": s.get("label_en", s["label"]),
            "label_en": s.get("label_en", s["label"]),
            "label_zh": s["label"],
            "domain": s["domain"],
            "runtime_enabled": s.get("runtime_enabled", False),
        }
        if "frozen" in s:
            entry["frozen"] = s["frozen"]
        entry.update(_strategy_profile_gate_fields(s))
        candidate_identity = s.get("research_candidate_identity")
        if isinstance(candidate_identity, dict):
            entry["research_candidate_identity"] = {
                "candidate_id": candidate_identity.get("candidate_id"),
                "config_sha256": candidate_identity.get("config_sha256"),
            }
        f = s.get("features", {})
        if f.get("income_layer"):
            entry["income_layer_enabled"] = True
            defaults = s.get("income_layer_defaults", {})
            entry["income_layer_start_usd"] = defaults.get("start_usd", "250000")
            entry["income_layer_max_ratio"] = defaults.get("max_ratio", "0.55")
            if defaults.get("allocations"):
                entry["income_layer_allocations"] = defaults["allocations"]
        if f.get("option_overlay"):
            entry["option_overlay_enabled"] = True
            od = s.get("option_overlay_defaults", {})
            entry["option_overlay_live_gate"] = od.get("live_gate", "promotion_required")
            entry["option_overlay_live_status"] = od.get("live_status", "research_only")
            for family, start, ratio, default in (
                ("growth", "250000", "nav_budget_ratio", 0.03),
                ("income", "150000", "nav_risk_ratio", 0.01),
            ):
                if od.get(f"{family}_enabled"):
                    prefix = f"option_{family}_overlay_"
                    entry[prefix + "enabled"] = True
                    entry[prefix + "recipe"] = od[f"{family}_recipe"]
                    entry[prefix + "start_usd"] = od.get(f"{family}_start_usd", start)
                    entry[prefix + ratio] = od.get(ratio, default)
        if f.get("dca"):
            entry["dca_enabled"] = True
            dca_defaults = s.get("dca_defaults", {})
            entry["dca_default_mode"] = dca_defaults.get("default_mode", "fixed")
            entry["dca_default_base_investment_usd"] = dca_defaults.get("default_base_investment_usd", "1000")
        if f.get("combo"):
            entry["combo_enabled"] = True
            entry["combo_mode"] = f.get("combo_mode", "dynamic")

        out.append(entry)
    return out


def _normalize_allowed_execution_modes(raw_modes: object) -> list[str]:
    if isinstance(raw_modes, str):
        raw_modes = [raw_modes]
    elif isinstance(raw_modes, set):
        raw_modes = sorted(raw_modes)
    elif not isinstance(raw_modes, (list, tuple)):
        raw_modes = []
    return [mode for value in raw_modes if (mode := str(value).strip())] or ["paper", "dry_run"]


def _strategy_profile_gate_fields(sdata: dict) -> dict[str, object]:
    runtime_enabled = sdata.get("runtime_enabled", False)
    lifecycle_stage = str(
        sdata.get("lifecycle_stage") or ("runtime_enabled" if runtime_enabled else "research_active")
    ).strip()
    blocked_live_reason = sdata.get("blocked_live_reason")
    can_switch_live = sdata.get(
        "can_switch_live",
        runtime_enabled and lifecycle_stage in {"live_enabled", "runtime_enabled"},
    )
    if blocked_live_reason is None and not can_switch_live:
        blocked_live_reason = lifecycle_stage or "not_runtime_enabled"
    continuity = sdata.get("live_continuity") if isinstance(sdata.get("live_continuity"), dict) else {}
    return {
        "lifecycle_stage": lifecycle_stage,
        "can_switch_live": can_switch_live,
        "allowed_execution_modes": _normalize_allowed_execution_modes(sdata.get("allowed_execution_modes")),
        "blocked_live_reason": "" if blocked_live_reason is None else str(blocked_live_reason).strip(),
        "live_continuity": {
            "eligible": continuity.get("eligible") is True,
            "allowed_platforms": list(continuity.get("allowed_platforms") or []),
        },
    }


def write_strategy_profiles(strategies: list[dict]) -> None:
    with open(STRATEGY_PROFILES_PATH, "w") as f:
        json.dump(strategies, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")
    print(f"  Generated: {STRATEGY_PROFILES_PATH.relative_to(ROOT)} ({len(strategies)} profiles)")


def run_sync_script() -> None:
    """Regenerate the platform catalog. Private strategy eligibility stays in that generator."""
    build_platform_config_script = ROOT / "python" / "scripts" / "build_platform_config.py"
    if build_platform_config_script.exists():
        subprocess.run(
            [sys.executable, str(build_platform_config_script)],
            cwd=ROOT,
            env=normalized_overlay_environ(),
            check=True,
        )
        print("  Ran build_platform_config.py")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build all derived config files from platform-config.json")
    parser.add_argument("--check", action="store_true", help="Only validate config, don't write files")
    parser.add_argument("--live-candidate-queue", action="store_true", help="Print live-candidate queue JSON and exit")
    parser.add_argument("--platform-health-report", action="store_true", help="Print platform health report JSON and exit")
    parser.add_argument("--automation-registry", action="store_true", help="Print strategy automation registry JSON and exit")
    args = parser.parse_args()

    config = load_config()
    if args.platform_health_report:
        report = build_platform_health_report(config)
        print(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True))
        return 0 if report["status"] != "unhealthy" else 1
    if args.automation_registry:
        print(json.dumps(build_strategy_automation_registry(config), ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    errors = validate(config)
    if errors:
        print("Validation ERRORS:")
        for e in errors:
            print(f"  ❌ {e}")
        return 1

    if args.live_candidate_queue:
        print(json.dumps(build_live_candidate_queue(), ensure_ascii=False, indent=2, sort_keys=True))
        return 0

    print("✅ Config validation passed")

    if args.check:
        return 0

    strategies = strategy_to_json_compat(config["strategies"])
    write_strategy_profiles(strategies)
    run_sync_script()
    print("\nBuild complete. Run `git diff` to review changes.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

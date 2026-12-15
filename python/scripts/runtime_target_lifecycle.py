#!/usr/bin/env python3
"""Build a bounded, no-order lifecycle snapshot for one runtime target.

This contract intentionally tracks configured target state separately from
execution evidence.  A target disabled by policy is not an unavailable broker,
and it must not be represented as a paper/live execution result.
"""

from __future__ import annotations

import argparse
import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


SOURCE_SCHEMA_VERSION = "qsl_runtime_target_lifecycle_source_snapshot.v1"
PLATFORMS = frozenset({"alpaca", "binance", "firstrade", "ibkr", "longbridge", "qmt", "schwab"})
CONFIGURED_STATES = frozenset({"enabled", "disabled"})
EXECUTION_MODES = frozenset({"dry_run", "paper", "live"})
CHECK_STATUSES = frozenset({"pass", "attention", "not_due", "not_applicable", "unavailable"})
DISPOSITIONS = frozenset({"continue_enabled_monitoring", "continue_disabled_validation", "parked"})
REASON_CODES = frozenset(
    {
        "none",
        "target_intentionally_disabled",
        "runtime_guard_attention",
        "execution_heartbeat_attention",
        "monitoring_unavailable",
    }
)
_IDENTIFIER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._=-]{0,127}$")
_TIMESTAMP = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$")
_CYCLE_TIMESTAMP = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{6})?Z$")
_SHA256 = re.compile(r"^[a-f0-9]{64}$")


class RuntimeTargetLifecycleError(ValueError):
    """Raised when a lifecycle snapshot would be ambiguous or unsafe."""


def _identifier(value: object, field: str) -> str:
    text = str(value or "").strip()
    if not _IDENTIFIER.fullmatch(text):
        raise RuntimeTargetLifecycleError(f"{field} must be a stable non-sensitive identifier")
    return text


def _choice(value: object, choices: frozenset[str], field: str) -> str:
    text = str(value or "").strip()
    if text not in choices:
        raise RuntimeTargetLifecycleError(f"{field} is unsupported")
    return text


def _timestamp(value: object | None, *, allow_microseconds: bool = False) -> str:
    if value is None:
        return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    text = str(value).strip()
    pattern = _CYCLE_TIMESTAMP if allow_microseconds else _TIMESTAMP
    if not pattern.fullmatch(text) or (allow_microseconds and text.endswith(".000000Z")):
        raise RuntimeTargetLifecycleError("observed_at must be an RFC3339 UTC timestamp")
    try:
        datetime.strptime(text, "%Y-%m-%dT%H:%M:%S.%fZ" if "." in text else "%Y-%m-%dT%H:%M:%SZ")
    except ValueError as exc:
        raise RuntimeTargetLifecycleError("observed_at must be a valid calendar timestamp") from exc
    return text


def normalize_cycle_health(value: object) -> dict[str, Any]:
    """Check the bounded transport shape; source and receiver validators own semantics."""
    fields = {"schema_version", "configuration_sha256", "schedule", "coverage", "cycles", "resolutions"}
    if not isinstance(value, dict) or set(value) != fields:
        raise RuntimeTargetLifecycleError("cycle_health package must contain exactly six members")
    if value["schema_version"] != "qsl.runtime_cycle_health.v1" or not isinstance(value["configuration_sha256"], str) or not _SHA256.fullmatch(value["configuration_sha256"]):
        raise RuntimeTargetLifecycleError("cycle_health identity is invalid")
    schedule = value["schedule"]
    if not isinstance(schedule, dict) or set(schedule) != {"state", "reason", "timezone", "latest_due_at", "next_due_at", "deadline_at"}:
        raise RuntimeTargetLifecycleError("cycle_health schedule shape is invalid")
    coverage = value["coverage"]
    if not isinstance(coverage, dict) or set(coverage) != {"from", "through", "listed_count", "read_count", "terminal_page_seen", "limit_hit", "errors_present"}:
        raise RuntimeTargetLifecycleError("cycle_health coverage shape is invalid")
    _timestamp(coverage["through"], allow_microseconds=True)
    _timestamp(coverage["from"], allow_microseconds=True)
    counts = (coverage["listed_count"], coverage["read_count"])
    if any(type(n) is not int or n < 0 for n in counts) or counts[0] > 41 or counts[1] > 20 or counts[1] > counts[0]:
        raise RuntimeTargetLifecycleError("cycle_health coverage exceeds its bounded transport budget")
    if any(type(coverage[k]) is not bool for k in ("terminal_page_seen", "limit_hit", "errors_present")):
        raise RuntimeTargetLifecycleError("cycle_health coverage flags are invalid")
    if not isinstance(value["cycles"], list) or len(value["cycles"]) > 20 or not isinstance(value["resolutions"], list) or value["resolutions"]:
        raise RuntimeTargetLifecycleError("cycle_health arrays exceed the admitted transport scope")
    return json.loads(json.dumps(value))


def _target_disposition(
    *,
    configured_state: str,
    runtime_guard: str,
    execution_heartbeat: str,
) -> tuple[str, str]:
    if runtime_guard == "attention":
        return "parked", "runtime_guard_attention"
    if execution_heartbeat == "attention":
        return "parked", "execution_heartbeat_attention"
    if runtime_guard == "unavailable" or execution_heartbeat == "unavailable":
        return "parked", "monitoring_unavailable"
    if configured_state == "disabled":
        if execution_heartbeat != "not_applicable":
            raise RuntimeTargetLifecycleError(
                "disabled targets require a not_applicable execution heartbeat"
            )
        return "continue_disabled_validation", "target_intentionally_disabled"
    if runtime_guard not in {"pass", "not_due"} or execution_heartbeat not in {"pass", "not_due"}:
        raise RuntimeTargetLifecycleError("enabled target monitoring state is incomplete")
    return "continue_enabled_monitoring", "none"


_GATE_FIELDS = {"effective_runtime_enabled", "effective_dry_run_only"}
_JOB_FIELDS = {"execution_jobs", "read_only_jobs"}
_OBSERVATION_FIELDS = _GATE_FIELDS | _JOB_FIELDS | {"gate_sources", "coverage", "observed_at"}


def _role(value):
    return isinstance(value, str) and re.fullmatch(r"[a-z][a-z0-9_]{0,31}", value)


def _validate_jobs(jobs):
    if not isinstance(jobs, list) or len(jobs) > 64:
        raise RuntimeTargetLifecycleError("invalid deployment job list")
    for job in jobs:
        if not isinstance(job, dict) or set(job) != {"role", "state"} or not _role(job["role"]):
            raise RuntimeTargetLifecycleError("invalid deployment job")
        if job["state"] not in ("enabled", "paused", "unknown"):
            raise RuntimeTargetLifecycleError("unsupported deployment job state")


def _validate_coverage(coverage):
    flags = {"serving_revision_confirmed", "identity_verified", "jobs_complete"}
    if not isinstance(coverage, dict) or set(coverage) - flags - {"required_execution_roles"}:
        raise RuntimeTargetLifecycleError("invalid deployment coverage")
    if any(type(coverage[k]) is not bool for k in flags & coverage.keys()):
        raise RuntimeTargetLifecycleError("invalid coverage flag")
    roles = coverage.get("required_execution_roles", [])
    if not isinstance(roles, list) or len(roles) > 64 or not all(map(_role, roles)):
        raise RuntimeTargetLifecycleError("invalid required execution roles")


def _observation(value):
    result = {k: value[k] for k in _OBSERVATION_FIELDS & value.keys()}
    for key in _GATE_FIELDS & result.keys():
        if result[key] is not None and type(result[key]) is not bool:
            raise RuntimeTargetLifecycleError(f"{key} must be boolean or null")
    if "gate_sources" in result and result["gate_sources"] not in ("plain", "qsl_prefixed", "both_conflicting"):
        raise RuntimeTargetLifecycleError("unsupported deployment gate_sources")
    for key in _JOB_FIELDS & result.keys():
        _validate_jobs(result[key])
    if "coverage" in result:
        _validate_coverage(result["coverage"])
    if "observed_at" in result:
        if not isinstance(result["observed_at"], str):
            raise RuntimeTargetLifecycleError("deployment observed_at must be a timestamp")
        result["observed_at"] = _timestamp(result["observed_at"])
    return result


def normalize_deployment(value: object) -> dict[str, Any]:
    fields = {"runtime_enabled", "scheduler_state", "strategy_profile", "execution_mode"}
    if not isinstance(value, dict) or not fields.issubset(value) or set(value) - fields - _OBSERVATION_FIELDS:
        raise RuntimeTargetLifecycleError("deployment has invalid fields")
    enabled = value["runtime_enabled"]
    if enabled is not None and not isinstance(enabled, bool):
        raise RuntimeTargetLifecycleError("deployment runtime_enabled must be boolean or null")
    return {
        **_observation(value),
        "runtime_enabled": enabled,
        "scheduler_state": _choice(value["scheduler_state"], frozenset({"enabled", "paused", "mixed", "missing", "unknown", "not_applicable"}), "scheduler_state"),
        "strategy_profile": None if value["strategy_profile"] is None else _identifier(value["strategy_profile"], "strategy_profile"),
        "execution_mode": None if value["execution_mode"] is None else _choice(value["execution_mode"], EXECUTION_MODES, "execution_mode"),
    }


def build_runtime_target_lifecycle_source_snapshot(
    *,
    source_id: object,
    target_id: object,
    platform: object,
    configured_state: object,
    execution_mode: object,
    runtime_guard: object,
    execution_heartbeat: object,
    observed_at: object | None = None,
    deployment: object | None = None,
    cycle_health: object | None = None,
) -> dict[str, Any]:
    """Create one sanitized target state record without execution authority."""
    normalized_source_id = _identifier(source_id, "source_id")
    normalized_target_id = _identifier(target_id, "target_id")
    normalized_platform = _choice(platform, PLATFORMS, "platform")
    normalized_state = _choice(configured_state, CONFIGURED_STATES, "configured_state")
    normalized_mode = _choice(execution_mode, EXECUTION_MODES, "execution_mode")
    normalized_guard = _choice(runtime_guard, CHECK_STATUSES, "runtime_guard")
    normalized_heartbeat = _choice(execution_heartbeat, CHECK_STATUSES, "execution_heartbeat")
    disposition, reason_code = _target_disposition(
        configured_state=normalized_state,
        runtime_guard=normalized_guard,
        execution_heartbeat=normalized_heartbeat,
    )
    normalized_cycle_health = normalize_cycle_health(cycle_health) if cycle_health is not None else None
    if normalized_cycle_health is not None:
        if normalized_platform != "longbridge" or normalized_target_id != "longbridge.paper" or normalized_mode != "paper":
            raise RuntimeTargetLifecycleError("cycle_health is limited to the existing LongBridge PAPER target")
        # This is the time the current source snapshot was generated, not the
        # historical cutoff of the page carried inside cycle_health.
        timestamp = _timestamp(observed_at, allow_microseconds=True)
    else:
        timestamp = _timestamp(observed_at)
    return {
        "schema_version": SOURCE_SCHEMA_VERSION,
        "source_id": normalized_source_id,
        "generated_at": timestamp,
        "computed_at": timestamp,
        "data_status": "ready",
        "targets": [
            {
                "target_id": normalized_target_id,
                "target": {
                    "platform": normalized_platform,
                    "configured_state": normalized_state,
                    "execution_mode": normalized_mode,
                },
                "monitoring": {
                    "runtime_guard": normalized_guard,
                    "execution_heartbeat": normalized_heartbeat,
                },
                "disposition": {"code": disposition, "reason_code": reason_code},
                "no_order": True,
                **({"deployment": normalize_deployment(deployment)} if deployment is not None else {}),
                **({"cycle_health": normalized_cycle_health} if normalized_cycle_health is not None else {}),
            }
        ],
        "errors": [],
    }


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-id", required=True)
    parser.add_argument("--target-id", required=True)
    parser.add_argument("--platform", required=True)
    parser.add_argument("--configured-state", required=True, choices=sorted(CONFIGURED_STATES))
    parser.add_argument("--execution-mode", required=True, choices=sorted(EXECUTION_MODES))
    parser.add_argument("--runtime-guard", required=True, choices=sorted(CHECK_STATUSES))
    parser.add_argument("--execution-heartbeat", required=True, choices=sorted(CHECK_STATUSES))
    parser.add_argument("--observed-at")
    parser.add_argument("--deployment-json")
    parser.add_argument("--cycle-health-json")
    parser.add_argument("--output", required=True)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    snapshot = build_runtime_target_lifecycle_source_snapshot(
        source_id=args.source_id,
        target_id=args.target_id,
        platform=args.platform,
        configured_state=args.configured_state,
        execution_mode=args.execution_mode,
        runtime_guard=args.runtime_guard,
        execution_heartbeat=args.execution_heartbeat,
        observed_at=args.observed_at,
        deployment=json.loads(args.deployment_json) if args.deployment_json else None,
        cycle_health=json.loads(Path(args.cycle_health_json).read_text(encoding="utf-8")) if args.cycle_health_json else None,
    )
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

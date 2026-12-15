"""Resolve only the allowlisted runtime gates shared by stop and observation."""
import json


def dry_run_name(platform):
    return "BINANCE_DRY_RUN" if platform == "binance" else f"{platform.upper()}_DRY_RUN_ONLY"


def effective_name(values, name):
    return "QSL_" + name if "QSL_" + name in values else name


def switch(value):
    text = str(value).strip().lower()
    if text in {"true", "1", "yes", "on"}:
        return True
    if text in {"false", "0", "no", "off"}:
        return False
    return None


def target_json(raw):
    try:
        target = json.loads(raw)
    except (TypeError, ValueError):
        return None
    return target if isinstance(target, dict) else None


def gate_source(values, platform):
    source = "plain"
    for name in ("RUNTIME_TARGET_ENABLED", dry_run_name(platform), "RUNTIME_TARGET_JSON"):
        prefixed = "QSL_" + name
        if prefixed not in values:
            continue
        source = "qsl_prefixed"
        parse = target_json if name == "RUNTIME_TARGET_JSON" else switch
        if name in values and (parse(values[name]) is None or parse(values[name]) != parse(values[prefixed])):
            return "both_conflicting"
    return source


def check_gate_conflict(values, platform):
    if gate_source(values, platform) == "both_conflicting":
        raise ValueError("runtime_gate_conflict")


def effective_enabled(values):
    return values.get(effective_name(values, "RUNTIME_TARGET_ENABLED"))


def require_disabled(values, platform):
    check_gate_conflict(values, platform)
    if effective_enabled(values) != "false":
        raise ValueError("target_not_disabled")


def set_inventory_switch(entry, platform, enabled):
    nested = entry.get("env") or {}
    keys = ["QSL_RUNTIME_TARGET_ENABLED", "RUNTIME_TARGET_ENABLED"]
    if platform == "ibkr":
        keys.append("runtime_target_enabled")
    if enabled:
        check_gate_conflict({**nested, **entry}, platform)
    for key in keys:
        for container in (entry, nested):
            if key not in container:
                continue
            current = container[key]
            if platform == "ibkr" and (current is None or not str(current).strip()):
                continue
            if switch(current) is not enabled:
                container[key] = enabled if isinstance(current, bool) else str(enabled).lower()
            return
    entry["RUNTIME_TARGET_ENABLED"] = str(enabled).lower()

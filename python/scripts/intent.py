"""Runtime target inventory and optional dormant enforcement."""
import json
from pathlib import Path

if __package__:
    from .repositories import platform_repositories
    from .config_overlay import load_platform_config
    from .gates import dry_run_name, switch, target_json
else:
    from repositories import platform_repositories
    from config_overlay import load_platform_config
    from gates import dry_run_name, switch, target_json

CONFIG = Path(__file__).resolve().parents[2] / "platform-config.json"
DORMANT = (
    "schwab.primary", "firstrade.primary", "longbridge.sg", "longbridge.hk",
    "longbridge.paper",
)
NO_RUNTIME = frozenset()
ALLOWED_DESIRED_STATES = ("managed", "dormant")


def dormant_inventory():
    return {
        key: {"desired_state": "dormant", **({"no_runtime": True} if key in NO_RUNTIME else {})}
        for key in DORMANT
    }


def _published_lifecycle_ids():
    # Some public lifecycle bindings have no managed runtime intent.
    path = CONFIG.parent / "web" / "strategy-switch-console" / "account-options.example.json"
    if not path.is_file():
        return set()
    options = json.loads(path.read_text(encoding="utf-8"))
    return {row["runtime_status_target_id"] for rows in options.values() for row in rows
            if row.get("runtime_status_target_id")}


def intent_errors(config):
    targets = config.get("targets")
    if not isinstance(targets, dict):
        return ["targets required: runtime target inventory missing"]
    errors = []
    retired = config.get("retired_runtime_targets", [])
    if not isinstance(retired, list) or not all(isinstance(key, str) for key in retired):
        errors.append("retired_runtime_targets must be a list of target IDs")
    elif len(set(retired)) != len(retired):
        errors.append("retired_runtime_targets must contain unique target IDs")
    elif (unmanaged := set(retired) - targets.keys()) and unmanaged - _published_lifecycle_ids():
        errors.append("retired_runtime_targets contains an unknown target ID")
    for key in DORMANT:
        row = targets.get(key)
        if not isinstance(row, dict) or row.get("desired_state") not in ALLOWED_DESIRED_STATES:
            errors.append(f"{key}: desired_state must be one of {', '.join(ALLOWED_DESIRED_STATES)}")
            continue
        expected = {"desired_state": row["desired_state"], **({"no_runtime": True} if key in NO_RUNTIME else {})}
        if row != expected or ("no_runtime" in row and row["no_runtime"] is not True):
            errors.append(f"{key}: invalid runtime inventory")
    if targets.keys() - set(DORMANT):
        errors.append("targets contains an unregistered runtime identity")
    return errors


def checked_inventory(config):
    errors = intent_errors(config)
    if errors:
        raise ValueError("; ".join(errors))
    return config["targets"]


def is_dormant(target_id, inventory):
    return inventory.get(target_id, {}).get("desired_state") == "dormant"


def _scope(repository, environment):
    return repository.casefold(), environment.casefold() if environment else None


def _dormant_variables(scopes, bindings):
    """Index the protected GitHub destinations in a proposed batch."""
    config = load_platform_config(CONFIG)
    inventory = checked_inventory(config)
    repositories = platform_repositories()
    protected = {}
    dormant = {key.split(".", 1)[0] for key in inventory if is_dormant(key, inventory)}
    for platform in dormant & repositories.keys():
        repo = repositories[platform].casefold()
        # Repository gates are inherited. Explicit bindings may add scopes,
        # but omitting a sibling descriptor cannot remove its configured gates.
        environments = {None}
        environments.update(row["github"]["environment"].casefold() for row in bindings
                            if row["runtime_target"]["platform_id"] == platform and row["github"].get("environment"))
        # Environment-scoped platforms accept custom names, with no bundled
        # list of private names. Include each proposed scope on that repository.
        if config["platforms"][platform]["variable_scope"] == "environment":
            environments.update(env for repository, env in scopes if repository == repo)
        names = ("RUNTIME_TARGET_ENABLED", dry_run_name(platform), "RUNTIME_TARGET_JSON",
                 "CLOUD_RUN_SERVICE_TARGETS_JSON")
        for environment in environments:
            for name in names:
                owners = protected.setdefault((repo, environment, name), set())
                owners.add(platform)
                protected[repo, environment, "QSL_" + name] = owners
    return protected


def _require_dry_target(runtime):
    if not isinstance(runtime, dict) or runtime.get("dry_run_only") is not True:
        raise ValueError("runtime_target_dormant")
    if runtime.get("enabled", False) is not False or runtime.get("execution_mode") == "live":
        raise ValueError("runtime_target_dormant")


def _check_variables(values, platform):
    for key, value in values.items():
        name = key.upper().removeprefix("QSL_")
        if name == "RUNTIME_TARGET_ENABLED" and switch(value) is not False:
            raise ValueError("runtime_target_dormant")
        if name == dry_run_name(platform) and switch(value) is not True:
            raise ValueError("runtime_target_dormant")
        if name == "RUNTIME_TARGET_JSON":
            _require_dry_target(target_json(value) if isinstance(value, str) else value)
        if name == "CLOUD_RUN_SERVICE_TARGETS_JSON":
            _check_inventory(value, platform)


def _check_inventory(value, platform):
    inventory = json.loads(value) if isinstance(value, str) else value
    if isinstance(inventory, dict):
        _check_variables(inventory.get("defaults", {}), platform)
        inventory = inventory.get("targets")
    if not isinstance(inventory, list) or not inventory:
        raise ValueError("runtime_target_dormant")
    for entry in inventory:
        _require_dry_target(entry.get("runtime_target"))
        _check_variables(entry, platform)
        _check_variables(entry.get("env", {}), platform)


def require_tightening(bindings=(), assignments=(), *, enable=None):
    """Preflight a variable batch or an enable before any GitHub access."""
    if enable is not None:
        # An enable can update either the external switch or an inherited
        # service inventory. Preflight both possible owners before reading.
        github = enable["github"]
        repo, env = _scope(github["repository"], github.get("environment"))
        protected = _dormant_variables({(repo, env)}, [enable])
        if ((repo, env, "RUNTIME_TARGET_ENABLED") in protected
                or (repo, None, "CLOUD_RUN_SERVICE_TARGETS_JSON") in protected):
            raise ValueError("runtime_target_dormant")
        return

    writes = [(_scope(item.repository, item.environment if item.variable_scope == "environment" else None), item)
              for item in assignments]
    protected = _dormant_variables({scope for scope, _ in writes}, bindings)
    for (repo, env), item in writes:
        for platform in protected.get((repo, env, item.name.upper()), ()):
            _check_variables({item.name: item.value}, platform)

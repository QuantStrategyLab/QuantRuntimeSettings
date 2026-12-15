"""Shared GitHub destinations for runtime validation and write authorization."""
import json
import os


SUPPORTED_PLATFORMS = {
    "schwab": {"plugin_mounts_prefix": "SCHWAB_", "repository": "QuantStrategyLab/CharlesSchwabPlatform"},
    "longbridge": {"plugin_mounts_prefix": "LONGBRIDGE_", "repository": "QuantStrategyLab/LongBridgePlatform"},
    "ibkr": {"plugin_mounts_prefix": "IBKR_", "repository": "QuantStrategyLab/InteractiveBrokersPlatform"},
    "firstrade": {"plugin_mounts_prefix": "FIRSTRADE_", "repository": "QuantStrategyLab/FirstradePlatform"},
    "qmt": {"plugin_mounts_prefix": "QMT_", "repository": "QuantStrategyLab/QmtPlatform"},
    "binance": {"plugin_mounts_prefix": "BINANCE_", "repository": "QuantStrategyLab/BinancePlatform"},
}
PLATFORM_REPOSITORY_ENV = {
    "schwab": "RUNTIME_SETTINGS_SCHWAB_REPO",
    "longbridge": "RUNTIME_SETTINGS_LONGBRIDGE_REPO",
    "ibkr": "RUNTIME_SETTINGS_IBKR_REPO",
    "firstrade": "RUNTIME_SETTINGS_FIRSTRADE_REPO",
    "qmt": "RUNTIME_SETTINGS_QMT_REPO",
    "binance": "RUNTIME_SETTINGS_BINANCE_REPO",
}


def is_repository_name(value: str) -> bool:
    if not isinstance(value, str) or "/" not in value or len(value) > 160:
        return False
    allowed = set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-")
    parts = value.split("/", 1)
    return all(part and set(part) <= allowed for part in parts)


def platform_repositories(env: dict[str, str] | None = None) -> dict[str, str]:
    env = env or os.environ
    repositories = {platform: config["repository"] for platform, config in SUPPORTED_PLATFORMS.items()}
    raw_json = str(env.get("RUNTIME_SETTINGS_PLATFORM_REPOSITORIES_JSON") or "").strip()
    if raw_json:
        try:
            payload = json.loads(raw_json)
        except json.JSONDecodeError as exc:
            raise ValueError("RUNTIME_SETTINGS_PLATFORM_REPOSITORIES_JSON must be valid JSON") from exc
        if not isinstance(payload, dict):
            raise ValueError("RUNTIME_SETTINGS_PLATFORM_REPOSITORIES_JSON must be a JSON object")
        for platform, repository in payload.items():
            if platform not in SUPPORTED_PLATFORMS:
                raise ValueError(f"unsupported platform repository override: {platform}")
            repository = str(repository or "").strip()
            if not is_repository_name(repository):
                raise ValueError(f"repository override for {platform} must be owner/repo")
            repositories[platform] = repository

    for platform, env_name in PLATFORM_REPOSITORY_ENV.items():
        repository = str(env.get(env_name) or "").strip()
        if not repository:
            continue
        if not is_repository_name(repository):
            raise ValueError(f"{env_name} must be owner/repo")
        repositories[platform] = repository
    _require_unique_repositories(repositories)
    return repositories


def _require_unique_repositories(repositories: dict[str, str]) -> None:
    # Each platform owns its repository. A shared repository would let one
    # platform's writes reach another platform's runtime gates.
    owners: dict[str, str] = {}
    for platform, repository in repositories.items():
        other = owners.setdefault(repository.casefold(), platform)
        if other != platform:
            raise ValueError(f"platforms {other} and {platform} must not share repository {repository}")


def platform_repository(platform: str, env: dict[str, str] | None = None) -> str:
    if platform not in SUPPORTED_PLATFORMS:
        raise ValueError(f"unsupported platform: {platform}")
    return platform_repositories(env)[platform]

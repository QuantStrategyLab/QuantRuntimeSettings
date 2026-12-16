"""Read an explicitly bound GCP deployment; emit only allowlisted fields.

This concrete workflow adapter never changes resources or invokes the service.
Provider responses and errors remain in memory, not logs or artifacts.
"""
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit


sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'python/scripts'))
from gates import dry_run_name, gate_source, switch, target_json


# The platform sync workflows schedule /run as the main trigger. Dry-run
# prechecks force validation mode. Probes and monitors cannot place orders.
_EXECUTION = {"/run": "main", "/paper-command-consumer": "paper_consumer"}
_READ_ONLY = {
    "/probe": "probe", "/dry-run": "precheck", "/monitor-dispatch": "monitor",
    "/reconcile": "reconcile",
}
_HEALTH = {"/health": "health", "/healthz": "health"}
# Each entry declares execution routes, read-only routes and required roles.
_SCHEDULERS = {
    "schwab": (
        {**_EXECUTION, "/": "main"},
        {**_READ_ONLY, **_HEALTH, "/precheck": "precheck"}, ["main"],
    ),
    "firstrade": (
        _EXECUTION,
        {**_READ_ONLY, "/session-renew": "session_renew", "/account-facts-sync": "account_facts"}, ["main"],
    ),
    "longbridge": (
        _EXECUTION,
        {**_READ_ONLY, **_HEALTH, "/account-snapshot": "account_snapshot", "/backfill": "backfill"}, ["main"],
    ),
    "ibkr": (
        {**_EXECUTION, "/v2-paper-execute": "paper_execute"},
        {**_READ_ONLY, **_HEALTH, "/quote-sample": "quote_sample", "/v2-paper-dry-run": "paper_dry_run",
         "/live-permission-probe": "permission_probe", "/settle": "settlement"}, ["main"],
    ),
}


def _gate_values(entries, platform):
    names = {"RUNTIME_TARGET_ENABLED", "RUNTIME_TARGET_JSON"}
    if platform in _SCHEDULERS:
        names.add(dry_run_name(platform))
    allowed = names | {"QSL_" + name for name in names}
    values = {}
    for entry in entries:
        name = entry.get("name")
        if name not in allowed:
            continue
        # A secret reference or duplicate key is unreadable. It must still
        # shadow a lower-priority literal, unlike an explicitly empty string.
        if name in values or "valueFrom" in entry or "valueSource" in entry:
            values[name] = None
            continue
        value = entry.get("value")
        if not isinstance(value, str):
            values[name] = None
        elif name.endswith("RUNTIME_TARGET_JSON"):
            values[name] = value
        else:
            values[name] = {"y": "true", "n": "false"}.get(value.strip().lower(), value)
    return {key: value for key, value in values.items() if value != ""}


def _effective(values, name):
    return values.get("QSL_" + name, values.get(name))


def _sources(values, platform):
    readable = {}
    for key, value in values.items():
        parse = target_json if key.endswith("RUNTIME_TARGET_JSON") else switch
        if parse(value) is not None:
            readable[key] = value
    source = gate_source(readable, platform)
    if source == "both_conflicting" or (readable and len(readable) == len(values)):
        return source
    return None


def _read_gates(result, entries, platform, service, target_id):
    values = _gate_values(entries, platform)
    target = target_json(_effective(values, "RUNTIME_TARGET_JSON")) or {}
    enabled = switch(_effective(values, "RUNTIME_TARGET_ENABLED"))
    result["runtime_enabled"] = enabled
    profile = target.get("strategy_profile")
    if isinstance(profile, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}", profile):
        result["strategy_profile"] = profile
    mode = target.get("execution_mode")
    if mode in ("live", "paper", "dry_run"):
        result["execution_mode"] = mode
    if platform not in _SCHEDULERS:
        return
    dry_run = switch(_effective(values, dry_run_name(platform)))
    if enabled is not None:
        result["effective_runtime_enabled"] = enabled
    if dry_run is not None:
        result["effective_dry_run_only"] = dry_run
    source = _sources(values, platform)
    if source:
        result["gate_sources"] = source
    coverage = result["coverage"] = {"serving_revision_confirmed": True}
    if target_id and target.get("platform_id") and target.get("service_name"):
        coverage["identity_verified"] = (
            target.get("platform_id") == platform and target.get("service_name") == service
            and target_id.startswith(platform + ".")
            and target.get("runtime_status_target_id", target_id) == target_id
        )


def _state(job):
    state = job.get("state")
    return state.lower() if state in ("ENABLED", "PAUSED") else "unknown"


def _job_path(job, hosts):
    if "httpTarget" not in job:
        if "pubsubTarget" in job or "appEngineHttpTarget" in job:
            return None
        raise ValueError("missing target")
    uri = urlsplit(job["httpTarget"]["uri"])
    if not uri.hostname or uri.username is not None or uri.scheme not in ("http", "https"):
        raise ValueError("invalid target")
    if uri.hostname not in hosts:
        return None
    if uri.scheme != "https" or uri.port not in (None, 443):
        raise ValueError("unverified endpoint")
    return uri.path.rstrip("/") or "/"


def _main_state(execution_jobs, readable):
    """Preserve the v1 summary independently of validation and probe jobs."""
    states = {job["state"] for job in execution_jobs if job["role"] == "main"}
    if not readable or "unknown" in states:
        return "unknown"
    if not states:
        return "missing"
    return "mixed" if len(states) > 1 else states.pop()


def _read_jobs(result, hosts, jobs, platform):
    execution, reads, required = _SCHEDULERS.get(platform, ({"/run": "main"}, {}, []))
    groups = {"execution_jobs": [], "read_only_jobs": []}
    complete = True
    readable = True
    for job in jobs:
        try:
            path = _job_path(job, hosts)
        except (ValueError, AttributeError, TypeError, KeyError):
            readable = False
            continue
        if path is None:
            continue
        if path in execution:
            groups["execution_jobs"].append({"role": execution[path], "state": _state(job)})
        elif path in reads:
            groups["read_only_jobs"].append({"role": reads[path], "state": _state(job)})
        else:
            complete = False
    result["scheduler_state"] = _main_state(groups["execution_jobs"], readable)
    if "coverage" in result:
        for name, rows in groups.items():
            if len(rows) <= 64:
                result[name] = rows
            else:
                complete = False
        result["coverage"].update(jobs_complete=complete and readable, required_execution_roles=required)


def _stamp(result, clock):
    observed = clock() if clock is not None else datetime.now(timezone.utc)
    result['observed_at'] = observed.astimezone(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')


def _service_hosts(description):
    status = description["status"]
    annotations = description.get("metadata", {}).get("annotations", {})
    aliases = json.loads(annotations.get("run.googleapis.com/urls", "[]"))
    if not isinstance(aliases, list):
        raise ValueError("invalid service URLs")
    urls = [status["url"], *aliases]
    urls.extend(t["url"] for t in status["traffic"] if t.get("url"))
    hosts = set()
    for url in urls:
        base = urlsplit(url)
        if base.scheme != "https" or not base.hostname or base.username is not None or base.port not in (None, 443):
            raise ValueError("invalid service URL")
        hosts.add(base.hostname)
    return hosts


def _observe_scheduler(read, result, description, location, platform):
    hosts = _service_hosts(description)
    jobs = read(["scheduler", "jobs", "list", f"--location={location}"])
    if not isinstance(jobs, list):
        return False
    _read_jobs(result, hosts, jobs, platform)
    return True


def observe(project, region, service, scheduler_location=None, *, platform=None, target_id=None, run=subprocess.run, clock=None):
    result = {'runtime_enabled': None, 'scheduler_state': 'unknown',
              'strategy_profile': None, 'execution_mode': None}
    if not all(isinstance(v, str) and re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]*', v)
               for v in (project, region, service, scheduler_location or region)):
        return result

    def read(args):
        response = run(['gcloud', *args, f'--project={project}', '--format=json', '--quiet'],
                       capture_output=True, text=True, timeout=45, check=False,
                       env={**os.environ, "CLOUDSDK_CORE_DISABLE_FILE_LOGGING": "1", "CLOUDSDK_CORE_LOG_HTTP": "false"})
        if response.returncode:
            raise ValueError('read unavailable')
        return json.loads(response.stdout)

    try:
        description = read(['run', 'services', 'describe', service, f'--region={region}'])
        status = description.get('status', {})
        traffic = [t for t in status.get('traffic', []) if t.get('percent', 0) > 0]
        # A pending service template is not the revision currently serving traffic.
        if len(traffic) != 1 or traffic[0].get('percent') != 100:
            return result
        revision = traffic[0].get('revisionName', '')
        if not re.fullmatch(r'[a-z][a-z0-9-]*', revision):
            return result
        deployed = read(['run', 'revisions', 'describe', revision, f'--region={region}'])
        containers = deployed.get('spec', {}).get('containers', [])
        if len(containers) != 1:
            return result
        _read_gates(result, containers[0].get('env', []), platform, service, target_id)
        if platform:
            _stamp(result, clock)
        if _observe_scheduler(read, result, description, scheduler_location or region, platform) and not platform:
            _stamp(result, clock)
    except (ValueError, TypeError, KeyError, AttributeError, OSError, subprocess.SubprocessError):
        # Keep independently successful fields; never invent disabled on read failure.
        pass
    return result


if __name__ == '__main__':
    print(json.dumps(observe(os.environ.get('INPUT_GCP_PROJECT', ''),
                             os.environ.get('INPUT_CLOUD_RUN_REGION', ''),
                             os.environ.get('INPUT_CLOUD_RUN_SERVICE', ''),
                             os.environ.get('INPUT_SCHEDULER_LOCATION', ''),
                             platform=os.environ.get('INPUT_PLATFORM'), target_id=os.environ.get('INPUT_TARGET_ID'))))

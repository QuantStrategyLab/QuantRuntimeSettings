"""Read an explicitly bound GCP deployment; emit only allowlisted fields.

This concrete workflow adapter never changes resources or invokes the service.
Provider responses and errors remain in memory, not logs or artifacts.
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from datetime import datetime, timezone
from urllib.parse import urlsplit


sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'python/scripts'))
from gates import dry_run_name, effective_enabled, effective_name, gate_source, switch, target_json


def _read_gates(result, env, platform, service, target_id):
    target = target_json(env.get(effective_name(env, 'RUNTIME_TARGET_JSON'))) or {}
    enabled = switch(effective_enabled(env))
    result['runtime_enabled'] = enabled
    profile = target.get('strategy_profile') or env.get('STRATEGY_PROFILE')
    if isinstance(profile, str) and re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}', profile):
        result['strategy_profile'] = profile
    mode = target.get('execution_mode') or env.get('EXECUTION_MODE')
    if mode in ('live', 'paper', 'dry_run'):
        result['execution_mode'] = mode
    if platform:
        result.update(
            effective_runtime_enabled=enabled,
            effective_dry_run_only=switch(env.get(effective_name(env, dry_run_name(platform)))),
            gate_sources=gate_source(env, platform),
            coverage={
                'serving_revision_confirmed': True,
                'identity_verified': (
                    target.get('platform_id') == platform and target.get('service_name') == service
                    and target.get('runtime_status_target_id', target_id) == target_id
                ),
                # Only /run is known here. Platforms must declare the full trigger set.
                'jobs_complete': False,
            },
        )


def _read_jobs(result, base, jobs):
    states = []
    for job in jobs:
        uri = urlsplit(job.get('httpTarget', {}).get('uri', ''))
        if uri.scheme == 'https' and uri.netloc == base.netloc and uri.path.rstrip('/') == '/run':
            state = job.get('state')
            states.append(state.lower() if state in ('ENABLED', 'PAUSED') else 'unknown')
    if 'coverage' in result:
        result['execution_jobs'] = [{'role': 'main', 'state': state} for state in states]
    if not states:
        result['scheduler_state'] = 'missing'
    elif 'unknown' not in states:
        result['scheduler_state'] = 'mixed' if len(set(states)) > 1 else states[0]


def _stamp(result, clock):
    observed = clock() if clock is not None else datetime.now(timezone.utc)
    result['observed_at'] = observed.astimezone(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')


def _observe_scheduler(read, result, status, location):
    base = urlsplit(status.get('url', ''))
    if base.scheme != 'https' or not base.hostname or base.username:
        return False
    jobs = read(['scheduler', 'jobs', 'list', f'--location={location}'])
    if not isinstance(jobs, list):
        return False
    _read_jobs(result, base, jobs)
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
        env = {e['name']: e.get('value') for e in containers[0].get('env', [])}
        _read_gates(result, env, platform, service, target_id)
        if platform:
            _stamp(result, clock)
        if _observe_scheduler(read, result, status, scheduler_location or region) and not platform:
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

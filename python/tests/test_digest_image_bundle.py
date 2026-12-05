"""Render from only Docker COPY inputs; the checkout must not supply missing assets."""
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class DigestImageBundleTests(unittest.TestCase):
    def test_notification_bundle_renders_without_the_source_checkout(self):
        dockerfile = (ROOT / 'python/Dockerfile.digest').read_text().replace('\\\n', ' ')
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory)
            for line in dockerfile.splitlines():
                if not line.startswith('COPY '):
                    continue
                tokens = shlex.split(line)[1:]
                destination = bundle / tokens[-1].lstrip('/')
                destination.mkdir(parents=True, exist_ok=True)
                for name in tokens[:-1]:
                    source = ROOT / name
                    if source.is_dir():
                        shutil.copytree(source, destination, dirs_exist_ok=True)
                    else:
                        shutil.copy2(source, destination / source.name)
            script = '''
import os, sys
from datetime import datetime, timezone
sys.path.insert(0, sys.argv[1])
os.environ['QRS_UNIFIED_NOTIFICATION_ENABLED'] = 'true'
import cloud_run_daily_digest as app

class _MemoryStore:
    def __init__(self):
        self.deliveries = {}
    def read_candidate(self, platform, slot, day):
        return None
    def delivery(self, key):
        return self.deliveries.get(key)
    def reserve(self, key, record):
        if key in self.deliveries:
            return False, self.deliveries[key]
        self.deliveries[key] = dict(record)
        return True, '1'
    def finish(self, key, generation, record):
        self.deliveries[key] = dict(record)

expected = [{'platform_id':'ibkr', 'opaque_account_uid':'synthetic-account',
             'target_id':'synthetic-target', 'strategy_profile':'synthetic-strategy',
             'candidate_slot':'synthetic-slot'}]
for template_version in ('account', 'portfolio'):
    configuration = app.Configuration(expected, 'projects/demo/locations/demo/jobs/digest',
                                      'synthetic', '2026-10-16', enabled=True,
                                      template_version=template_version,
                                      deadline_alert_enabled=True)
    text, coverage = app._report(configuration, [], ['missing'], '2026-10-15', None)
    assert coverage == 'unavailable'
    if template_version == 'account':
        assert 'unknown' in text
    else:
        assert 'Daily Report' in text
    store = _MemoryStore()
    sent = []
    # Exercise real Cloud Run / Azure execute() entrypoint (07:00 delivery + 07:30 deadline check).
    status, body = app.execute(
        {'X-CloudScheduler-JobName': 'digest', 'X-CloudScheduler-ScheduleTime': '2026-10-16T07:00:00+08:00'},
        configuration, store, lambda msg: (sent.append(msg), 101)[1],
        now=lambda: datetime(2026, 10, 15, 23, 5, tzinfo=timezone.utc),
    )
    assert status == 200 and body['delivery'] == 'accepted' and len(sent) == 1
    check_status, check_body = app.execute(
        {'X-CloudScheduler-JobName': 'digest', 'X-CloudScheduler-ScheduleTime': '2026-10-16T07:30:00+08:00'},
        configuration, store, lambda msg: 102,
        now=lambda: datetime(2026, 10, 15, 23, 31, tzinfo=timezone.utc),
    )
    assert check_status == 200 and check_body['delivery'] == 'confirmed'
    # Exercise 07:30 deadline-miss/alert branch when no prior delivery receipt exists.
    empty_store = _MemoryStore()
    alerts = []
    miss_status, miss_body = app.execute(
        {'X-CloudScheduler-JobName': 'digest', 'X-CloudScheduler-ScheduleTime': '2026-10-16T07:30:00+08:00'},
        configuration, empty_store, lambda msg: (alerts.append(msg), 103)[1],
        now=lambda: datetime(2026, 10, 15, 23, 31, tzinfo=timezone.utc),
    )
    assert miss_status == 502 and miss_body['delivery'] == 'receipt_unverified' and len(alerts) == 1
    # Exercise late 07:00 fallback delivery at 07:29:45 SGT.
    late_store = _MemoryStore()
    late_sent = []
    late_status, late_body = app.execute(
        {'X-CloudScheduler-JobName': 'digest', 'X-CloudScheduler-ScheduleTime': '2026-10-16T07:00:00+08:00'},
        configuration, late_store, lambda msg: (late_sent.append(msg), 104)[1],
        now=lambda: datetime(2026, 10, 15, 23, 29, 45, tzinfo=timezone.utc),
    )
    assert late_status == 200 and late_body['delivery'] == 'accepted' and late_body['late'] is True and len(late_sent) == 1
assert 'daily_digest_delivery_axes' not in sys.modules
assert 'daily_digest_deadline' not in sys.modules
assert 'digest_github_collector' not in sys.modules
assert 'digest_legacy_renderer' not in sys.modules
for disabled in (None, 'false'):
    if disabled is None:
        os.environ.pop('QRS_UNIFIED_NOTIFICATION_ENABLED', None)
    else:
        os.environ['QRS_UNIFIED_NOTIFICATION_ENABLED'] = disabled
    try:
        app.Configuration.from_environment()
        raise AssertionError('expected digest_unified_mode_required')
    except ValueError as exc:
        assert str(exc) == 'digest_unified_mode_required', str(exc)
print('bundle_render_verified')
'''
            result = subprocess.run([sys.executable, '-I', '-c', script, str(bundle / 'app/python/scripts')],
                                    cwd=bundle, env={'PATH': os.environ['PATH']},
                                    text=True, capture_output=True, check=False)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), 'bundle_render_verified')
            self.assertFalse((bundle / 'app/python/scripts/digest_github_collector.py').exists())
            for obsolete in ('send_daily_digest_telegram.py', 'daily_digest_resend_guard.py',
                             'daily_digest_deadline.py', 'daily_digest_delivery_axes.py',
                             'digest_legacy_renderer.py'):
                self.assertFalse((bundle / 'app/python/scripts' / obsolete).exists())
            # Prove no bundled runtime entrypoint reaches render_daily_digest(_sections)
            # except daily_digest_aggregator's disabled-consolidation legacy branch.
            callers = {}
            for py_file in sorted((bundle / 'app/python/scripts').rglob('*.py')):
                hits = [ln.strip() for ln in py_file.read_text(encoding='utf-8').splitlines()
                        if 'render_daily_digest' in ln and not ln.lstrip().startswith('#')]
                if hits:
                    callers[py_file.name] = hits
            self.assertEqual(set(callers), {'daily_digest_notify.py', 'daily_digest_aggregator.py'})
            self.assertEqual(len(callers['daily_digest_aggregator.py']), 1)
            self.assertIn('enabled()', callers['daily_digest_aggregator.py'][0])
            self.assertEqual(
                [ln for ln in callers['daily_digest_notify.py']
                 if not ln.startswith(('def render_daily_digest', 'from digest_legacy_renderer import',
                                       '"render_daily_digest', 'fields when producers'))],
                [],
            )


if __name__ == '__main__':
    unittest.main()

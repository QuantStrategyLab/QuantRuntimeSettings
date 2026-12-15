import importlib.util
import json
from pathlib import Path
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock

PATH = Path(__file__).resolve().parents[2] / 'actions/publish-runtime-target-lifecycle/gcp_observation.py'
SPEC = importlib.util.spec_from_file_location('gcp_observation', PATH)
observer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(observer)
LIFECYCLE_PATH = Path(__file__).resolve().parents[1] / 'scripts/runtime_target_lifecycle.py'
LIFECYCLE_SPEC = importlib.util.spec_from_file_location('runtime_target_lifecycle', LIFECYCLE_PATH)
lifecycle = importlib.util.module_from_spec(LIFECYCLE_SPEC)
LIFECYCLE_SPEC.loader.exec_module(lifecycle)

class GcpObservationTest(unittest.TestCase):
    def run_observation(self, jobs, *, traffic=None, env=None, clock=None, **kwargs):
        service = {'status': {'url':'https://example.run.app', 'traffic':traffic if traffic is not None else [{'revisionName':'example-001','percent':100}]}}
        revision = {'spec':{'containers':[{'env':env if env is not None else [{'name':'RUNTIME_TARGET_ENABLED','value':'false'},{'name':'RUNTIME_TARGET_JSON','value':json.dumps({'strategy_profile':'example','execution_mode':'live'})}]}]}}
        runner = Mock(side_effect=[Mock(returncode=0,stdout=json.dumps(x)) for x in [service,revision,jobs]])
        if clock is None:
            clock = lambda: datetime(2026, 9, 30, 12, 0, tzinfo=timezone.utc)
        result=observer.observe('example-project','example-region','example-service',run=runner,clock=clock,**kwargs)
        return result,runner

    def test_paused_jobs_and_deployed_revision_are_used(self):
        result,runner=self.run_observation([{'httpTarget':{'uri':'https://example.run.app/run'},'state':'PAUSED'}])
        self.assertEqual(result,{'runtime_enabled':False,'scheduler_state':'paused','strategy_profile':'example','execution_mode':'live','observed_at':'2026-09-30T12:00:00Z'})
        self.assertIn('revisions',runner.call_args_list[1].args[0])
        self.assertTrue(all('--project=example-project' in c.args[0] for c in runner.call_args_list))

    def test_observation_time_is_normalized_to_utc(self):
        local = datetime(2026, 9, 30, 12, 34, tzinfo=timezone(timedelta(hours=-4)))
        result,_=self.run_observation([],clock=lambda: local)
        self.assertEqual(result['observed_at'],'2026-09-30T16:34:00Z')
        self.assertEqual(result['scheduler_state'],'missing')

    def test_observation_time_with_microseconds_passes_runtime_contract(self):
        precise = datetime(2026, 9, 30, 12, 34, 56, 789123, tzinfo=timezone.utc)
        result,_=self.run_observation([{'httpTarget':{'uri':'https://example.run.app/run'},'state':'ENABLED'}],clock=lambda: precise)
        normalized = lifecycle.normalize_deployment(result)
        self.assertEqual(normalized['observed_at'],'2026-09-30T12:34:56Z')

    def test_unrelated_and_health_jobs_do_not_count(self):
        result,_=self.run_observation([{'httpTarget':{'uri':'https://other.run.app/run'},'state':'ENABLED'},{'httpTarget':{'uri':'https://example.run.app/health'},'state':'ENABLED'}])
        self.assertEqual(result['scheduler_state'],'missing')

    def test_mixed_schedulers_not_enabled(self):
        result,_=self.run_observation([{'httpTarget':{'uri':'https://example.run.app/run'},'state':s} for s in ['PAUSED','ENABLED']])
        self.assertEqual(result['scheduler_state'],'mixed')
        self.assertEqual(result['observed_at'],'2026-09-30T12:00:00Z')
        self.assertFalse(result['runtime_enabled'])

    def test_failure_and_missing_binding_stay_unknown_without_retry(self):
        runner=Mock(side_effect=TimeoutError('private provider detail'))
        result=observer.observe('p','r','s',run=runner)
        self.assertIsNone(result['runtime_enabled'])
        self.assertNotIn('observed_at',result)
        self.assertEqual(runner.call_count,1)
        runner.reset_mock()
        self.assertEqual(observer.observe('','','',run=runner)['scheduler_state'],'unknown')
        runner.assert_not_called()

    def test_multi_revision_and_missing_switch_are_unknown(self):
        result,_=self.run_observation([],traffic=[{'revisionName':'a','percent':50},{'revisionName':'b','percent':50}])
        self.assertIsNone(result['runtime_enabled'])
        self.assertNotIn('observed_at',result)
        result,_=self.run_observation([],env=[{'name':'UNRELATED_SECRET','value':'never-output'}])
        self.assertIsNone(result['runtime_enabled'])
        self.assertEqual(result['observed_at'],'2026-09-30T12:00:00Z')
        self.assertNotIn('never-output',json.dumps(result))

    def test_scheduler_read_failure_does_not_stamp_observation(self):
        service = {'status': {'url':'https://example.run.app', 'traffic':[{'revisionName':'example-001','percent':100}]}}
        revision = {'spec':{'containers':[{'env':[{'name':'RUNTIME_TARGET_ENABLED','value':'true'}]}]}}
        runner = Mock(side_effect=[
            Mock(returncode=0,stdout=json.dumps(service)),
            Mock(returncode=0,stdout=json.dumps(revision)),
            TimeoutError('private provider detail'),
        ])
        clock = Mock(return_value=datetime(2026, 9, 30, 12, 0, tzinfo=timezone.utc))
        result = observer.observe('example-project','example-region','example-service',run=runner,clock=clock)
        self.assertNotIn('observed_at',result)
        clock.assert_not_called()

    def test_prefixed_gates_win_and_conflict_is_reported_without_raw_values(self):
        target = dict(platform_id="schwab", service_name="example-service", execution_mode="live")
        env = {"RUNTIME_TARGET_ENABLED": "false", "QSL_RUNTIME_TARGET_ENABLED": "true",
               "SCHWAB_DRY_RUN_ONLY": "true", "QSL_SCHWAB_DRY_RUN_ONLY": "false",
               "RUNTIME_TARGET_JSON": json.dumps({**target, "execution_mode": "paper"}),
               "QSL_RUNTIME_TARGET_JSON": json.dumps(target)}
        jobs = [{"httpTarget": {"uri": "https://example.run.app/run"}, "state": "ENABLED"}]
        result, _ = self.run_observation(jobs, platform="schwab", target_id="schwab.primary",
                                         env=[{"name": k, "value": v} for k, v in env.items()])
        self.assertEqual(lifecycle.normalize_deployment(result), result)
        self.assertEqual(result["gate_sources"], "both_conflicting")
        self.assertTrue(result["effective_runtime_enabled"])
        self.assertFalse(result["effective_dry_run_only"])
        self.assertEqual(result["execution_mode"], "live")
        self.assertEqual(result["execution_jobs"], [{"role": "main", "state": "enabled"}])
        self.assertFalse(result["coverage"]["jobs_complete"])
        self.assertTrue(result["coverage"]["identity_verified"])
        self.assertNotIn("example-service", json.dumps(result))

    def test_failed_scheduler_keeps_timestamped_gate_violation_for_bound_publisher(self):
        target = {"platform_id": "schwab", "service_name": "example-service"}
        env = [{"name": "QSL_RUNTIME_TARGET_ENABLED", "value": "true"},
               {"name": "RUNTIME_TARGET_JSON", "value": json.dumps(target)}]
        result, _ = self.run_observation(None, platform="schwab", target_id="schwab.primary", env=env)
        self.assertEqual(result["gate_sources"], "qsl_prefixed")
        self.assertTrue(result["effective_runtime_enabled"])
        self.assertIsNone(result["effective_dry_run_only"])
        self.assertEqual(result["scheduler_state"], "unknown")
        self.assertIn("observed_at", result)

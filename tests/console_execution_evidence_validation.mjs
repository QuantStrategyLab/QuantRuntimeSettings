import assert from "node:assert/strict";
import { test } from "node:test";
import { accountExecutionEvidence, strategyTargetExecution } from "../web/strategy-switch-console/application/console_api/strategy_execution.js";
import { strategySummary } from "../web/strategy-switch-console/application/console_api/operations.js";
import { __test } from "../web/strategy-switch-console/worker.js";

const observedAt = "2026-10-22T22:00:00Z";
const current = target => ({ source: "RUNTIME_TARGET_JSON", strategy_execution: strategyTargetExecution(target) });
const live = current({ execution_mode: "live", dry_run_only: false });

test("explicit configuration and broker evidence, without runtime authority", () => {
  for (const [environment, target, value] of [
    ["live", live, "live"], ["paper", live, "paper"],
    ["paper", current({ execution_mode: "paper" }), "paper"],
    ["live", current({ execution_mode: "dry_run" }), "dry_run"],
    ["live", current({ execution_mode: "live", dry_run_only: true }), "dry_run"],
  ]) {
    const evidence = accountExecutionEvidence({ broker_environment: environment }, target, { observedAt });
    assert.equal(evidence.value, value);
    assert.equal(evidence.status, "confirmed");
    assert.equal(evidence.observed_at, observedAt);
    assert.equal(evidence.runtime_observation_status, "unknown");
    assert.equal(evidence.configuration_source, "RUNTIME_TARGET_JSON");
  }
});

test("missing, inconsistent and alias-only evidence never becomes a definite mode", () => {
  for (const [option, target, reason] of [
    [{ key: "live", label: "实盘", default_execution_mode: "live" }, live, "broker_environment_missing"],
    [{ broker_environment: "live" }, { source: "STRATEGY_PROFILE", execution_mode: "paper" }, "execution_config_missing"],
    [{ broker_environment: "live" }, current({ execution_mode: "live" }), "dry_run_flag_missing"],
    [{ broker_environment: "live" }, current({ execution_mode: "paper" }), "environment_conflict"],
    [{ broker_environment: "live" }, current({ execution_mode: "sandbox" }), "execution_config_missing"],
  ]) {
    const before = structuredClone({ option, target });
    const result = accountExecutionEvidence(option, target);
    assert.equal(result.value, "unknown");
    assert.ok(result.reason_codes.includes(reason));
    assert.equal(result.observed_at, null);
    assert.deepEqual({ option, target }, before);
  }
});

test("reader failures, missing reader, old alias inference and pagination failures remain unknown", async () => {
  const originalFetch = globalThis.fetch;
  const options = { longbridge: [{ key: "paper", target_name: "paper", broker_environment: "paper" }] };
  try {
    const missing = await __test.loadCurrentStrategies(options, {});
    assert.equal(missing.longbridge.paper.execution_evidence.status, "not_connected");
    for (const status of [403, 500]) {
      globalThis.fetch = async () => Response.json({ message: "private upstream body" }, { status });
      const result = await __test.loadCurrentStrategies(options, { RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic" });
      const evidence = result.longbridge.paper.execution_evidence;
      assert.equal(evidence.value, "unknown");
      assert.equal(evidence.status, status === 403 ? "permission_denied" : "read_failed");
      assert.ok(evidence.observed_at);
      assert.ok(!JSON.stringify(result).includes("private upstream body"));
    }
    globalThis.fetch = async url => String(url).includes("page=2")
      ? Response.json({}, { status: 500 })
      : Response.json({ variables: [{ name: "RUNTIME_TARGET_JSON", value: JSON.stringify({ execution_mode: "live", dry_run_only: false }) }] }, { headers: { Link: '<https://api.github.com/ignored>; rel="next"' } });
    const failedPage = await __test.loadCurrentStrategies(options, { RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic" });
    assert.equal(failedPage.longbridge.paper.execution_evidence.status, "read_failed");
    assert.equal(failedPage.longbridge.paper.execution_evidence.execution_mode, null);
    globalThis.fetch = async () => Response.json({ variables: [{ name: "STRATEGY_PROFILE", value: "synthetic" }] });
    const legacy = await __test.loadCurrentStrategies(options, { RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic" });
    assert.equal(legacy.longbridge.paper.execution_mode, "paper", "legacy interface retained");
    assert.equal(legacy.longbridge.paper.execution_evidence.value, "unknown", "new display ignores alias inference");
  } finally { globalThis.fetch = originalFetch; }
});

test("summary keeps configuration check time on account evidence only", async () => {
  const evidence = accountExecutionEvidence({ broker_environment: "live" }, live, { observedAt });
  const body = await strategySummary(new Request("https://console.example/api/strategies/summary"), {}, {
    profiles: async () => [{ profile: "synthetic", domain: "us_equity" }],
  }, [{ platform: "ibkr", key: "synthetic" }], { ibkr: { synthetic: { ...live, strategy_profile: "synthetic", execution_evidence: evidence } } });
  assert.deepEqual(body.strategies[0].configured_accounts[0].execution_evidence, evidence);
  assert.equal(body.as_of, undefined);
  assert.equal(body.execution_authority_granted, false);
  assert.equal(body.no_order, true);
});

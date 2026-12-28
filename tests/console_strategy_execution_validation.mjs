import assert from "node:assert/strict";
import { strategySummary } from "../web/strategy-switch-console/application/console_api/operations.js";
import { strategyTargetExecution, accountExecutionEvidence } from "../web/strategy-switch-console/application/console_api/strategy_execution.js";

// Synthetic configuration, never a runtime observation or authorization.
const account = { platform: "firstrade", key: "synthetic-legacy" };
const profile = { profile: "synthetic-rotation", domain: "us_equity",
  allowed_execution_modes: ["paper", "dry_run"],
  live_continuity: { eligible: true, allowed_platforms: ["firstrade"] } };
const request = new Request("https://console.example/api/strategies/summary");
const summarize = async (current, policy = profile, brokerEnvironment = "live") => {
  const body = await strategySummary(request, {}, { profiles: async () => [policy] }, [account], {
    firstrade: { [account.key]: { strategy_profile: profile.profile, ...current,
      execution_evidence: accountExecutionEvidence({ broker_environment: brokerEnvironment }, {
        source: "RUNTIME_TARGET_JSON", strategy_execution: current.strategy_execution || strategyTargetExecution(current),
      }) } },
  });
  assert.equal(body.no_order, true);
  assert.equal(body.execution_authority_granted, false);
  assert.deepEqual(body.strategies[0].allowed_execution_modes, ["paper", "dry_run"]);
  return body.strategies[0].configured_accounts[0];
};
const live = { source: "RUNTIME_TARGET_JSON", execution_mode: "live", dry_run_only: false,
  strategy_execution: { execution_mode: "live", dry_run_only: false,
    continuation_reason: "legacy_live_continuation" } };
assert.deepEqual(strategyTargetExecution({ execution_mode: "live", dry_run_only: false,
  live_continuity: { baseline_kind: "legacy_authorized", state: "RECONCILE_ONLY", baseline_id: "private-not-to-export" } }),
live.strategy_execution, "a frozen reconciliation state describes configuration, never effective runtime permission");
assert.equal(strategyTargetExecution({ dry_run_only: false }).execution_mode, "unknown");
assert.equal(strategyTargetExecution({ execution_mode: "live", dry_run_only: "false" }).dry_run_only, null);
assert.equal(strategyTargetExecution({ execution_mode: "live", dry_run_only: true,
  live_continuity: { baseline_kind: "legacy_authorized" } }).continuation_reason, null);
const actual = await summarize(live);
assert.equal(actual.execution_mode, "live", "the card must preserve real-money exposure even when catalog live is blocked");
assert.equal(actual.live_status, "configured_live");
assert.equal(actual.continuation_reason, "legacy_live_continuation");
assert.equal(actual.mode_source, "RUNTIME_TARGET_JSON");
assert.equal(actual.runtime_observation_status, "unknown", "configuration is not proof of a current live run");
for (const [current, mode, status] of [
  [{ execution_mode: "paper", dry_run_only: false }, "paper", "not_live"],
  [{ execution_mode: "dry_run" }, "dry_run", "not_live"],
  [{ execution_mode: "live", dry_run_only: true }, "dry_run", "not_live"],
  [{ dry_run_only: true }, "dry_run", "not_live"],
  [{}, "unknown", "unknown"],
  [{ dry_run_only: false }, "unknown", "unknown"],
  [{ execution_mode: "invalid" }, "unknown", "unknown"],
  [{ execution_mode: "live" }, "live", "unknown"],
]) {
  const result = await summarize(current);
  assert.equal(result.execution_mode, mode);
  assert.equal(result.live_status, status);
  assert.equal(result.continuation_reason, null);
}
assert.equal((await summarize({ execution_mode: "live", dry_run_only: false })).continuation_reason, null,
  "catalog eligibility and a live target alone do not prove a legacy baseline");
assert.equal((await summarize(live, { ...profile, live_continuity: { eligible: false } })).continuation_reason, null);
assert.equal((await summarize(live, { ...profile, live_continuity: { eligible: true, allowed_platforms: ["other"] } })).continuation_reason, null);

// A configured alias belongs to its canonical catalog entry.
const dcaCatalog = [{ profile: "ibit_smart_dca", domain: "us_equity", allowed_execution_modes: ["paper", "dry_run"] }];
const aliasAccount = { platform: "firstrade", key: "synthetic-alias" };
const aliasBody = await strategySummary(request, {}, { profiles: async () => dcaCatalog },
  [aliasAccount], { firstrade: { [aliasAccount.key]: { strategy_profile: "bitcoin_etf_smart_dca" } } });
assert.equal(aliasBody.strategies[0].configured_accounts[0]?.account_alias, aliasAccount.key,
  "legacy alias still resolves to the catalog profile");
assert.deepEqual(aliasBody.unmatched_strategy_assignments, []);

// A binding the catalog no longer declares is reported, never silently dropped.
const retiredAccount = { platform: "firstrade", key: "synthetic-retired" };
const retiredBody = await strategySummary(request, {}, { profiles: async () => dcaCatalog },
  [retiredAccount], { firstrade: { [retiredAccount.key]: { strategy_profile: "retired_synthetic_profile" } } });
assert.equal(retiredBody.strategies[0].configured_accounts.length, 0);
assert.equal(retiredBody.unmatched_strategy_assignments.length, 1);
assert.equal(retiredBody.unmatched_strategy_assignments[0].account_alias, retiredAccount.key);
assert.equal(retiredBody.unmatched_strategy_assignments[0].strategy_profile, "retired_synthetic_profile");

console.log("console_strategy_execution_validation: PASS");

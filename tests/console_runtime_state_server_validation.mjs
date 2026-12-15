// Moved from the retired legacy-console half of console_runtime_state_validation.mjs: Worker-side projections only
// (switch input normalisation, account schema, runtime account state, promotion ticket binding).
// Presentation labels and UI controllers (presentAccountState, activationFromProjection, buildSwitchInputs, ...) were removed with the legacy console.
import assert from "node:assert/strict";
import { test } from "node:test";
import { __test } from "../web/strategy-switch-console/worker.js";
import { normalizeAccountOptionsPayload as normalizeAccountSchema } from "../web/strategy-switch-console/account_options_schema.js";

test("runtime mode normalization keeps paper identity while dispatch stays fail closed", () => {
  const base = { platform: "ibkr", target_name: "example", strategy_profile: "tqqq_growth_income", apply: "false" };
  assert.equal(__test.normalizeSwitchInputs({ ...base, execution_mode: "paper" }).execution_mode, "dry_run");
  assert.equal(__test.normalizeSwitchInputs({ ...base, execution_mode: "dry_run" }).execution_mode, "dry_run");
  assert.throws(() => __test.normalizeSwitchInputs({ ...base, execution_mode: "sandbox" }));
});

test("account schema preserves broker identity and all U account selectors", () => {
  const normalized = normalizeAccountSchema({
    ibkr: [{ key: "example", label: "主账户", target_name: "example", supported_domains: ["us_equity"],
      account_selector: "U00000005, U00000006", broker_environment: "live" }],
  });
  assert.equal(normalized.ibkr[0].account_selector, "U00000005, U00000006");
  assert.equal(normalized.ibkr[0].broker_environment, "live");
});

test("missing optional strategy fields stay absent from the normalized account", () => {
  const normalized = normalizeAccountSchema({
    ibkr: [{ key: "example", label: "Example", target_name: "example", supported_domains: ["us_equity"] }],
  });
  assert.equal("broker_environment" in normalized.ibkr[0], false);
  assert.equal("default_strategy_profile" in normalized.ibkr[0], false);
});

const runtimeEntry = (deployment, monitoring, disposition, deploymentFreshness = "ready") => ({
  freshness: { data_status: "ready" },
  deployment_freshness: { data_status: deploymentFreshness },
  target: { target: { configured_state: "enabled" }, deployment, monitoring, disposition },
});
const disabledDeployment = { runtime_enabled: false, scheduler_state: "paused", observed_at: "2026-09-28T00:00:00Z" };

test("monitoring compares saved configuration without inventing runtime", () => {
  const mismatched = __test.projectRuntimeAccountState(runtimeEntry(disabledDeployment,
    { runtime_guard: "pass", execution_heartbeat: "not_applicable" }, { code: "continue_disabled_validation" }));
  assert.equal(mismatched.reason, "config_inconsistent");
  const savedOnly = __test.projectRuntimeAccountState({
    freshness: { data_status: "ready" },
    target: { target: { configured_state: "disabled" }, monitoring: {}, disposition: {} },
  });
  assert.equal(savedOnly.activation, "unknown");
});

test("application status requires deployment and scheduler agreement", () => {
  const agreed = __test.projectRuntimeAccountState(runtimeEntry(
    { runtime_enabled: true, scheduler_state: "enabled", strategy_profile: "example", observed_at: "2026-09-28T00:00:00Z" },
    { runtime_guard: "pass", execution_heartbeat: "pass" }, { code: "continue_enabled_monitoring" }));
  assert.equal(agreed.reason, "monitoring_agrees");
  const disagreed = __test.projectRuntimeAccountState(runtimeEntry(disabledDeployment,
    { runtime_guard: "pass", execution_heartbeat: "not_applicable" }, { code: "continue_disabled_validation" }));
  assert.equal(disagreed.reason, "config_inconsistent");
});

test("fresh publication cannot refresh an old runtime report", () => {
  const projected = __test.projectRuntimeAccountState(runtimeEntry(
    { runtime_enabled: true, scheduler_state: "enabled", observed_at: "2026-09-01T00:00:00Z" },
    { runtime_guard: "pass", execution_heartbeat: "pass" }, { code: "continue_enabled_monitoring" }, "stale"));
  assert.equal(projected.activation, "unknown");
  assert.equal(projected.health, "unknown");
});

test("unknown scheduler readback remains unknown when the switch agrees", () => {
  const projected = __test.projectRuntimeAccountState(runtimeEntry(
    { runtime_enabled: true, scheduler_state: "unknown", observed_at: "2026-09-28T00:00:00Z" },
    { runtime_guard: "pass", execution_heartbeat: "pass" }, { code: "continue_enabled_monitoring" }));
  assert.equal(projected.activation, "unknown");
});

test("saved settings stay separate from actual state", () => {
  const savedDisabled = __test.projectRuntimeAccountState({
    freshness: { data_status: "ready" },
    target: { target: { configured_state: "disabled" }, monitoring: {}, disposition: {} },
  });
  assert.equal(savedDisabled.activation, "unknown");
});

test("promotion ticket normalization gives a stable material binding", async () => {
  const ticket = { ticket_id: "open", state: "awaiting_human", strategy_profile: "example", domain: "us_equity" };
  const normalized = __test.normalizeResearchPromotionTicket(ticket);
  assert.equal(normalized.ticket_id, "open");
  const key = await __test.researchPromotionMaterialKey(normalized);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(await __test.researchPromotionMaterialKey(structuredClone(normalized)), key);
});

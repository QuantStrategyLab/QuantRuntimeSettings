import { normalizeRuntimeTargetLifecycleSourceSnapshot } from "../web/strategy-switch-console/application/runtime_target_lifecycle/helpers.js";
import { overviewProjection } from "../web/strategy-switch-console/application/desk/overview.js";
import assert from "node:assert/strict";
import worker from "./helpers/directory_worker.mjs";
import { __test } from "./helpers/directory_worker.mjs";
import { runtimeReadbackProjection } from "../web/strategy-switch-console/application/console_api/runtime_readback.js";
import { loadAccountOptionsConfig } from "../web/strategy-switch-console/application/worker/runtime_support/config_store.js";
import { deskPerformanceResponse } from "../web/strategy-switch-console/application/desk/performance.js";
import fixture from "../web/strategy-switch-console/account-options.example.json" with { type: "json" };

const now = Date.now(), observedAt = new Date(now - 1000).toISOString();
const account = { platform: "longbridge", key: "demo", runtime_status_target_id: "demo.target" };
const entry = { observed_at: observedAt,
  target: { target_id: "demo.target", target: { platform: "longbridge" }, deployment: {
    observed_at: observedAt, runtime_enabled: false, scheduler_state: "paused", strategy_profile: "demo_strategy",
  } },
  freshness: { data_status: "ready" }, deployment_freshness: { data_status: "ready" }, evidence_valid_for_seconds: 60,
};
const snapshot = { targets: [entry], errors: [] };
const project = (source = snapshot, accounts = [account]) => runtimeReadbackProjection(account, accounts, source, now);
assert.equal(project().runtime_enabled, false);
assert.equal(project().scheduler_state, "paused");
assert.equal(project().observed_at, observedAt);
assert.equal(project().data_status, "ready");
assert.equal(project(snapshot, [account, { ...account, key: "other" }]).reason, "runtime_binding_conflict");
for (const mutate of [
  item => { item.freshness.data_status = "stale"; },
  item => { item.observed_at = new Date(now + 1000).toISOString(); },
  item => { item.deployment_freshness.data_status = "stale"; },
  item => { item.target.deployment.observed_at = new Date(now - 120_000).toISOString(); },
  item => { delete item.target.deployment.observed_at; },
  item => { item.target.deployment.observed_at = new Date(now + 1000).toISOString(); },
  item => { delete item.target.deployment; },
  item => { item.target.target.platform = "ibkr"; },
  item => { item.freshness.data_status = "unavailable"; },
  item => { delete item.evidence_valid_for_seconds; },
]) {
  const changed = structuredClone(entry); mutate(changed);
  const result = project({ targets: [changed], errors: [] });
  assert.notEqual(result.data_status, "ready");
  assert.equal(result.runtime_enabled, null);
  assert.equal(result.scheduler_state, "unknown");
}
assert.equal(project({ targets: [], errors: [] }).reason, "runtime_observation_missing");
assert.equal(project({ targets: [entry, entry], errors: [] }).reason, "runtime_binding_conflict");

// Exercise the real handler with an in-memory source and no outbound service.
const source = {
  schema_version: "qsl_runtime_target_lifecycle_source_snapshot.v1", source_id: "demo",
  generated_at: observedAt, computed_at: observedAt, data_status: "ready", errors: [],
  targets: [{ target_id: "demo.target", target: { platform: "longbridge", configured_state: "disabled", execution_mode: "paper" },
    monitoring: { runtime_guard: "pass", execution_heartbeat: "not_applicable" },
    disposition: { code: "continue_disabled_validation", reason_code: "target_intentionally_disabled" },
    no_order: true, deployment: { ...entry.target.deployment, execution_mode: "paper" } }],
};
const bound = { ...account, runtime_status_target_id: "longbridge.sg" };
const coverage = { identity_verified: true, serving_revision_confirmed: true, jobs_complete: true,
  required_execution_roles: ["main"] };
const complete = { ...entry.target.deployment, execution_mode: "live", effective_runtime_enabled: false,
  effective_dry_run_only: true, gate_sources: "plain", coverage,
  execution_jobs: [{ role: "main", state: "paused" }], read_only_jobs: [{ role: "probe", state: "enabled" }] };
const boundTarget = { ...source.targets[0], target_id: bound.runtime_status_target_id, deployment: complete };
const normalized = normalizeRuntimeTargetLifecycleSourceSnapshot({ ...source, targets: [boundTarget] });
assert.deepEqual(normalized.targets[0].deployment, complete);
for (const invalid of [
  { effective_runtime_enabled: 1 }, { effective_dry_run_only: "true" }, { gate_sources: "both" },
  { execution_jobs: "paused" }, { read_only_jobs: [{ role: "probe", state: "invalid" }] },
  { execution_jobs: [{ role: "main", state: "enabled", uri: "private" }] },
  { coverage: { jobs_complete: "false" } }, { coverage: { secret: "invalid" } },
  { coverage: { required_execution_roles: ["invalid role"] } }, { observed_at: null },
]) {
  assert.throws(() => normalizeRuntimeTargetLifecycleSourceSnapshot({
    ...source, targets: [{ ...boundTarget, deployment: { ...complete, ...invalid } }],
  }));
}

const dormantRegistry = {
  "longbridge.sg": { desired_state: "dormant" },
  "longbridge.hk": { desired_state: "dormant" },
  "longbridge.paper": { desired_state: "dormant" },
};
function compare(deployment, extra = {}, errors = [], cohort = [bound], registry = dormantRegistry) {
  const row = { ...entry, evidence_valid_for_seconds: 36 * 3600, target: { ...boundTarget, deployment }, ...extra };
  return runtimeReadbackProjection(bound, cohort, { targets: [row], errors }, now, registry);
}
const matching = compare(complete);
assert.equal(matching.desired_state, "dormant");
assert.equal(matching.observed_state, "dormant");
assert.equal(matching.observed_reason, "stop_unconfirmed");
assert.deepEqual(matching.read_only_jobs, complete.read_only_jobs);
assert.equal(matching.observation_ttl_seconds, 7200);
const stale = new Date(now - 7200001).toISOString();
const enabled = { ...complete, effective_runtime_enabled: true };
const partial = { ...entry.target.deployment, coverage: { ...coverage, jobs_complete: false } };
for (const [change, reason] of [
  [{ effective_runtime_enabled: true }, "runtime_enabled"],
  [{ scheduler_state: "enabled" }, "scheduler_enabled"],
  [{ effective_dry_run_only: false }, "dry_run_disabled"],
  [{ gate_sources: "both_conflicting" }, "conflicting_gate_sources"],
  [{ runtime_enabled: null, execution_jobs: [{ role: "main", state: "enabled" }] }, "execution_job_enabled"],
  [{ coverage, execution_jobs: [] }, "required_execution_job_missing"],
]) {
  const result = compare({ ...partial, ...change });
  assert.equal(result.observed_state, "drift");
  assert.equal(result.observed_reason, reason);
}
for (const result of [
  compare(entry.target.deployment), compare(partial),
  compare({ ...partial, scheduler_state: "enabled", observed_at: stale }),
  compare({ ...partial, scheduler_state: "enabled", coverage: { ...coverage, identity_verified: false } }),
  compare({ ...complete, execution_jobs: [], coverage: { ...coverage, required_execution_roles: [] } }),
  compare({ ...complete, execution_jobs: [{ role: "main", state: "unknown" }] }),
  compare({ ...enabled, observed_at: stale }), compare(enabled, { observed_at: stale }),
  compare(enabled, {}, ["runtime_source_read_failed"]), compare(enabled, {}, [], [bound, bound]),
  compare(enabled, {}, [], [{ ...bound, key: "different" }]),
  compare({ ...enabled, coverage: { ...coverage, identity_verified: false } }),
  compare({ ...enabled, coverage: { ...coverage, serving_revision_confirmed: false } }),
]) {
  assert.equal(result.observed_state, "unknown", result.observed_reason);
  assert.ok(result.observed_reason);
}
const absent = { key: "synthetic", platform: "alpaca", runtime_status_target_id: "alpaca.primary" };
const noRuntimeRegistry = { "alpaca.primary": { desired_state: "managed", no_runtime: true } };
assert.equal(runtimeReadbackProjection(absent, [absent], null, now, noRuntimeRegistry).observed_state, "no_runtime");
assert.equal(runtimeReadbackProjection(absent, [absent, absent], null, now, noRuntimeRegistry).observed_state, "unknown");
assert.equal(project().desired_state, null);
assert.equal(runtimeReadbackProjection(account, [account], snapshot, now, dormantRegistry).desired_state, "dormant");
assert.equal(project().observed_state, "unknown");

const overview = overviewProjection({
  now, config: { ok: true, value: { options: { longbridge: [{ ...bound, target_name: "demo" }] } } },
  facts: { ok: false }, credential: { ok: false }, performance: { equity: { status: "unknown" } },
  runtimeLifecycle: { targets: [{ ...entry, target: { ...boundTarget, deployment: enabled } }], errors: [] },
  runtimeTargets: dormantRegistry,
});
assert.deepEqual(overview.book.value, []);
assert.equal(overview.dormant.find(group => group.platform === "longbridge").count, 2);
assert.equal(overview.needs_you.value.length, 1);
assert.equal(overview.needs_you.value[0].kind, "config_drift");
assert.match(overview.needs_you.value[0].detail, /runtime enabled/);

const env = {
  SESSION_SECRET: "synthetic-session-only", ALLOWED_GITHUB_LOGINS: "demo-reader",
  STRATEGY_SWITCH_ACCOUNT_OPTIONS_JSON: JSON.stringify({ longbridge: [{ key: "demo", label: "Demo", target_name: "demo", runtime_status_target_id: "demo.target", account_selector: "DEMO", deployment_selector: "demo", account_scope: "DEMO", service_name: "demo-service", supported_domains: ["us_equity"], broker_environment: "paper", default_execution_mode: "paper" }] }),
  STRATEGY_SWITCH_CONFIG: { get: async key => key.startsWith("runtime_target_lifecycle_source:") ? JSON.stringify(source) : null, put: async () => { throw Error("write attempted"); }, list: async () => ({ keys: [{ name: "runtime_target_lifecycle_source:demo" }] }) },
};
const cookie = `qsl_switch_session=${await __test.makeSession("demo-reader", [], env)}`;
const request = () => new Request("https://example.invalid/api/runtime/readback?scope=longbridge:demo", { headers: { Cookie: cookie } });
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw Error("outbound attempted"); };
try {
  const sourceCheck = await __test.aggregateRuntimeTargetLifecycleSources(env);
  assert.deepEqual(sourceCheck.errors, [], "fixture source must validate");
  let response = await worker.fetch(request(), env, {});
  let body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.data_status, "ready");
  assert.equal(body.runtime_enabled, false);
  assert.equal(body.observed_at, observedAt);
  assert.equal(JSON.stringify(body).includes("DEMO"), false);
  source.targets[0].deployment.observed_at = new Date(now - 30 * 86_400_000).toISOString();
  response = await worker.fetch(request(), env, {}); body = await response.json();
  assert.equal(body.data_status, "stale");
  assert.equal(body.runtime_enabled, null);
  env.STRATEGY_SWITCH_CONFIG.get = async key => { if (key.startsWith("runtime_target_lifecycle_source:")) throw Error("read failure"); return null; };
  assert.equal((await worker.fetch(request(), env, {})).status, 503);
  env.STRATEGY_SWITCH_CONFIG.list = async () => { throw Error("list failure"); };
  assert.equal((await worker.fetch(request(), env, {})).status, 503);
} finally { globalThis.fetch = originalFetch; }
// Managed platforms obey live console observation_role (failing closed to paused),
// while an explicit dormant registry still reports stored-role-active conflicts.
const schwabDormantRegistry = { "schwab.primary": { desired_state: "dormant" } };
for (const variant of ["bound", "unbound", "existing", "legacy", "instance"]) {
  const row = { ...fixture.schwab[0], default_execution_mode: "live", default_strategy_profile: "schd_dividend",
    observation_role: variant === "legacy" ? undefined : "paused" };
  if (variant === "bound") row.runtime_status_target_id = "schwab.synthetic";
  else delete row.runtime_status_target_id;
  const kv = new Map([["account_options", JSON.stringify({ schwab: fixture.schwab })]]);
  const roleKey = "account_observation_role:schwab/live";
  const env = { RUNTIME_CONTROL_CONFIG_READ_TOKEN: crypto.randomUUID(), STRATEGY_SWITCH_ADMIN_LOGINS: "example",
    SESSION_SECRET: crypto.randomUUID(), STRATEGY_SWITCH_CONFIG: {
      async get(key) { return kv.get(key) ?? null; },
      async put(key, value) { kv.set(key, value); },
    } };
  const origin = "https://example.invalid";
  async function post(path, body) {
    const response = await worker.fetch(new Request(origin + path, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json",
        Cookie: `qsl_switch_session=${await __test.makeSession("example", [], env)}` },
      body: JSON.stringify(body),
    }), env, {});
    assert.equal(response.status, 200, path);
  }
  async function readControl(expectedEnabled, expectedMode) {
    const req = new Request(origin + "/api/internal/runtime-control-config?platform=schwab&account=live",
      { headers: { Authorization: "Bearer " + env.RUNTIME_CONTROL_CONFIG_READ_TOKEN } });
    const response = await worker.fetch(req, env, {});
    assert.equal(response.status, 200);
    const { control } = await response.json();
    assert.equal(control.found, true);
    assert.equal(control.trading_enabled, expectedEnabled, variant);
    assert.equal(control.execution_mode, expectedMode, variant);
  }
  if (variant === "existing") kv.set(roleKey, JSON.stringify({ observation_role: "active" }));
  if (variant === "legacy") kv.set("account_observation_roles", JSON.stringify({ "schwab/live": "active" }));
  if (variant === "instance") {
    env.STRATEGY_SWITCH_RUNTIME_INSTANCES = { idFromName: id => id, get: () => ({ fetch: async () =>
      Response.json({ initialized: true, revision: 1, account_options: { schwab: [{ ...row, observation_role: "active" }] } }) }) };
  } else {
    await post("/api/admin/config", { account_options: { schwab: [row] } });
    if (variant === "bound" || variant === "unbound") {
      await readControl(false, "paused");
      await post("/api/desk/observation-roles", { target_id: "schwab/live", observation_role: "active" });
    }
  }
  await readControl(true, "live");
  const config = { ok: true, value: await loadAccountOptionsConfig(env) };
  const managedResult = overviewProjection({ now, config, runtimeLifecycle: null,
    facts: { ok: false }, credential: { ok: false }, performance: { equity: { status: "unknown" } } });
  assert.equal(managedResult.book.value.length, 1, variant);
  const dormantResult = overviewProjection({ now, config, runtimeLifecycle: null, runtimeTargets: schwabDormantRegistry,
    facts: { ok: false }, credential: { ok: false }, performance: { equity: { status: "unknown" } } });
  assert.deepEqual(dormantResult.book.value, [], variant);
  assert.equal(dormantResult.needs_you.value.length, 1, variant);
  assert.match(dormantResult.needs_you.value[0].detail, /stored role active/, variant);
}

{
  const kv = new Map([
    ["account_options", JSON.stringify({ schwab: fixture.schwab, binance: [{ key: "live", target_name: "live" }] })],
    ["account_observation_role:binance/live", JSON.stringify({ observation_role: "active" })],
  ]);
  const env = { STRATEGY_SWITCH_CONFIG: { get: async key => kv.get(key) ?? null, put: async () => assert.fail("unexpected write") } };
  const response = await deskPerformanceResponse(new Request("https://example.invalid/api/desk/performance"), env,
    { auth: async () => ({ login: "example" }), now: () => now, options: loadAccountOptionsConfig,
      runtimeTargets: { "schwab.primary": { desired_state: "dormant" }, "binance.live": { desired_state: "dormant", no_runtime: true } } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).equity.coverage.total, 0);
}
console.log("Runtime readback validation passed");

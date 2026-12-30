import assert from "node:assert/strict";
import { test } from "node:test";
import { RETIRED_RUNTIME_TARGETS } from "../web/strategy-switch-console/config.js";
import { aggregateRuntimeTargetLifecycleSourcesImpl as aggregate } from "../web/strategy-switch-console/application/runtime_target_lifecycle/http.js";
import { runtimeReadbackProjection } from "../web/strategy-switch-console/application/console_api/runtime_readback.js";
import { todaySummary } from "../web/strategy-switch-console/application/console_api/operations.js";
import { runControls } from "../web/strategy-switch-console/application/console_api/run_controls.js";
import { overviewProjection } from "../web/strategy-switch-console/application/desk/overview.js";
import { projectFleetExecutionMode, ribbonTape } from "../web/strategy-switch-console/application/desk/ribbon.js";
import { accountDiagnosisAccount, accountDiagnosisIdentityForTarget } from "../web/strategy-switch-console/application/account_diagnosis/context.js";
import { dispatchAccountDiagnosisRecheck } from "../web/strategy-switch-console/application/account_diagnosis/native.js";
import { runtimeControlSource } from "../web/strategy-switch-console/application/runtime_control/http.js";
import { loadHkStopAccount } from "../web/strategy-switch-console/application/hk_stop/http.js";
import { saveAccountObservationRoleResponse } from "../web/strategy-switch-console/application/runtime_control_config/http.js";

const id = "schwab.primary";
const account = { platform: "schwab", key: "alias", target_name: "live", target_id: "schwab/live",
  runtime_status_target_id: id, observation_role: "active", broker_environment: "live",
  service_name: "example", account_scope: "live", deployment_selector: "example", account_selector: "example" };
const other = { ...account, platform: "firstrade", target_id: "firstrade/live", runtime_status_target_id: "firstrade.primary" };
const options = { schwab: [account] };
const now = Date.now(), at = new Date(now - 1000).toISOString();
const target = row => ({
  target_id: row.runtime_status_target_id,
  target: { platform: row.platform, configured_state: "enabled", execution_mode: "live" },
  monitoring: { runtime_guard: "pass", execution_heartbeat: "pass" },
  disposition: { code: "continue_enabled_monitoring", reason_code: "none" }, no_order: true,
  deployment: { strategy_profile: "example", observed_at: at, runtime_enabled: true, execution_mode: "live", scheduler_state: "enabled" },
});
const source = (source_id, rows, time = at) => ({
  schema_version: "qsl_runtime_target_lifecycle_source_snapshot.v1", source_id, generated_at: time,
  computed_at: time, data_status: "ready", errors: [], targets: rows.map(target),
});
function read(records, reads = []) {
  return aggregate({}, {
    configStore: () => ({}),
    directoryList: async (_, prefix) => ({ keys: Object.keys(records).map(key => ({ name: prefix + key })) }),
    readConfigJson: async (_, key) => {
      const name = key.split(":")[1];
      reads.push(name);
      return records[name];
    },
  });
}

for (const retired of [true, false]) {
  const scenario = retired ? "retired" : "empty list";
  const check = (name, run) => test(scenario + " / " + name, async t => {
    const list = RETIRED_RUNTIME_TARGETS;
    const previous = list.splice(0, list.length, ...(retired ? [id] : []));
    t.after(() => list.splice(0, list.length, ...previous));
    await run();
  });

  check("stale, missing or corrupt records do not spoil other sources", async () => {
    for (const record of [source(id, [account], "2020-01-01T00:00:00Z"), null, {}]) {
      const reads = [];
      const result = await read({ [id]: record, current: source("current", [other]) }, reads);
      assert.equal(reads.includes(id), !retired);
      assert.equal(result.errors.length === 0, retired);
      assert.equal(result.targets.at(-1).target.target_id, other.runtime_status_target_id);
    }
    const only = await read({ [id]: source(id, [account]) });
    assert.deepEqual(only.errors, []);
    assert.equal(only.summary.target_count, retired ? 0 : 1);
  });

  check("mixed snapshots and fleet mode", async () => {
    const snapshot = await read({ mixed: source("mixed", [account, other]) });
    const count = retired ? 1 : 2;
    assert.equal(snapshot.summary.target_count, count);
    const fleet = projectFleetExecutionMode({ accounts: [account, other], snapshot, now });
    assert.deepEqual([fleet.status, fleet.cohort_count, fleet.observed_count], ["single_mode", count, count]);
    const empty = projectFleetExecutionMode({ accounts: [account, account], snapshot, now });
    assert.equal(empty.status, retired ? "verified_empty" : "incomplete");
  });

  check("book, daily run coverage and stale cached observations", async () => {
    const snapshot = { targets: [{ target: target(account), observed_at: at, evidence_valid_for_seconds: 60,
      freshness: { data_status: "ready" }, deployment_freshness: { data_status: "ready" } }], errors: [] };
    const rt = runtimeReadbackProjection(account, [account], snapshot, now);
    assert.equal(rt.execution_mode, retired ? null : "live");
    const summary = await todaySummary({}, {}, { dailyBindings: async () => [] }, [account], now);
    assert.equal(summary.counts.configured, retired ? 0 : 1);
    const view = overviewProjection({ config: { ok: true, value: { options } }, now,
      runtimeLifecycle: null, facts: { ok: false }, credential: { ok: false }, summary,
      performance: { equity: { status: "unknown" } } });
    assert.equal(view.book.value[0].target_id, account.target_id);
    assert.equal(view.book.value[0].observed_state, retired ? "no_runtime" : "unknown");
    assert.equal(view.totals.runs_today.coverage.total, retired ? 0 : 1);
    const { tape } = ribbonTape({ accounts: [account], days: [{ summary: null }], readAt: now });
    assert.equal(tape.coverage.total, retired ? 0 : 1);
  });

  check("account values, holdings, history and returns stay visible", () => {
    const balances = [{ currency: "USD", net_assets: "125.00", total_cash: "25" }];
    const day_change = { currency: "USD", ratio: "0.25" };
    const facts = { ok: true, model: {
      totals: { status: "by_currency", by_currency: balances },
      accounts: [{ platform: account.platform, account_key: account.key, binding_status: "bound", data_status: "fresh",
        observed_finished_at: at, observation_date: "2026-01-06", balances, positions_complete: true,
        positions: [{ symbol: "EXAMPLE", quantity: "1", market_value: "100", currency: "USD" }] }],
    } };
    const view = overviewProjection({ config: { ok: true, value: { options } }, now, facts,
      credential: { ok: false }, runtimeLifecycle: null, historyEnd: "2026-01-06",
      members: [{ target_id: account.target_id, series: [{ currency: "USD",
        points: [{ date: "2026-01-05", text: "100" }, { date: "2026-01-06", text: "125" }] }] }],
      performance: { equity: { status: "unknown" }, return_basis: { per_target: { [account.target_id]: "nav_change_unadjusted" } },
        observed_curves: { by_target: { [account.target_id]: { day_change } } } } });
    const row = view.book.value[0];
    assert.equal(view.totals.nav, "125.00");
    assert.equal(row.nav.amount, "125.00");
    assert.deepEqual(row.holdings.groups.map(group => group.value), [100, 25]);
    assert.deepEqual(row.sparkline_30d.points, ["100", "125"]);
    assert.deepEqual(row.day_change, day_change);
  });

  check("manual and automatic diagnosis and recheck", async () => {
    const deps = { loadAccountOptionsConfig: async () => ({ options }) };
    const identity = await accountDiagnosisIdentityForTarget({}, id, deps);
    assert.equal(identity?.targetId ?? null, retired ? null : id);
    const diagnose = accountDiagnosisAccount({}, account.platform, account.key, deps);
    if (retired) await assert.rejects(diagnose, /runtime_target_retired/);
    else assert.equal((await diagnose).targetId, id);
    let dispatched = false;
    const recheck = dispatchAccountDiagnosisRecheck({ RUNTIME_SETTINGS_DISPATCH_TOKEN: "example" },
      { platform: account.platform, target_id: id }, {
        githubHeaders: () => ({}), fetchWithTimeout: async () => { dispatched = true; return { ok: true }; },
      });
    if (retired) await assert.rejects(recheck, /runtime_target_retired/);
    else await recheck;
    assert.equal(dispatched, !retired);
  });

  check("control availability, server admission and Desk role changes", async () => {
    const controls = await runControls(account, { admin: true }, {
      dispatchAvailable: true, platformControl: async () => ({}), profileState: async () => ({}),
    });
    for (const name of ["enable", "stop"]) assert.equal(controls.actions[name].enabled, !retired);
    const control = runtimeControlSource({ STRATEGY_SWITCH_RUNTIME_INSTANCES: {} }, account.platform, account.target_name, {
      loadAccountOptionsConfig: async () => ({ options, revision: 1, source: "durable_object" }),
      accountSettingsIdentity: () => account,
    });
    if (retired) await assert.rejects(control, /runtime_target_retired/);
    else assert.equal((await control).item, account);
    for (const observation_role of ["active", "paused"]) {
      let wrote = false;
      const response = await saveAccountObservationRoleResponse({
        method: "POST", json: async () => ({ target_id: account.target_id, target_kind: "desk", observation_role }),
      }, {}, { requireSameOrigin() {}, readSession: async () => ({ admin: true }),
        loadAccountOptions: async () => ({ options }), writeConfigJson: async () => { wrote = true; } });
      assert.equal(response.status, retired ? 409 : 200);
      assert.equal(wrote, !retired);
    }
  });
}

test("another retirement keeps a sibling on the same platform observable", async t => {
  const hk = { ...account, platform: "longbridge", key: "hk", target_name: "hk", runtime_status_target_id: "longbridge.hk" };
  const sg = { ...hk, key: "sg", target_name: "sg", runtime_status_target_id: "longbridge.sg" };
  const previous = RETIRED_RUNTIME_TARGETS.splice(0, RETIRED_RUNTIME_TARGETS.length, id, hk.runtime_status_target_id);
  t.after(() => RETIRED_RUNTIME_TARGETS.splice(0, RETIRED_RUNTIME_TARGETS.length, ...previous));
  const mixed = source("mixed", [hk, sg]);
  delete mixed.targets[0].monitoring;
  const snapshot = await read({ mixed });
  assert.deepEqual(snapshot.errors, []);
  assert.equal(snapshot.summary.target_count, 1);
  assert.equal(runtimeReadbackProjection(sg, [hk, sg], snapshot, now).execution_mode, "live");
  await assert.rejects(loadHkStopAccount({ STRATEGY_SWITCH_RUNTIME_INSTANCES: {} }, {
    loadAccountOptionsConfig: async () => ({ source: "durable_object", revision: 1, options: { longbridge: [hk, sg] } }),
  }), /runtime_target_retired/);
});

test("Worker rejects old runtime actions before a command or outbound request", async t => {
  const { default: worker, __test } = await import("../web/strategy-switch-console/worker.js");
  const previous = RETIRED_RUNTIME_TARGETS.splice(0, RETIRED_RUNTIME_TARGETS.length, id);
  t.after(() => RETIRED_RUNTIME_TARGETS.splice(0, RETIRED_RUNTIME_TARGETS.length, ...previous));
  const outbound = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected outbound request"));
  const env = {
    SESSION_SECRET: crypto.randomUUID(), STRATEGY_SWITCH_ADMIN_LOGINS: "example",
    RUNTIME_SETTINGS_DISPATCH_TOKEN: "example",
    ACCOUNT_DIAGNOSIS_NATIVE_BINDING_JSON: JSON.stringify({
      schema_version: "qrs.account-diagnosis-native.v1", project: "QuantStrategyLab/QuantRuntimeSettings",
      resource: "https://example.invalid", audience: "example", provider: "example",
      profile: "account-diagnosis", model: "example", worker: "example",
    }),
    ACCOUNT_DIAGNOSIS_NATIVE_TRANSPORT: { fetch: outbound },
    STRATEGY_SWITCH_RUNTIME_INSTANCES: { idFromName: key => key, get: () => ({
      fetch: async (_, init) => {
        assert.equal(init.method, undefined);
        return Response.json({ initialized: true, revision: 1, account_options: options });
      },
    }) },
  };
  const origin = "https://example.invalid";
  const headers = { Origin: origin, "Content-Type": "application/json",
    Cookie: `qsl_switch_session=${await __test.makeSession("example", [], env)}` };
  for (const operation of ["enable", "disable", "inspect", undefined]) {
    const confirm = operation === "inspect" ? "READ_ONLY" : operation ? "CONTROL_ONLY" : "STOP_ONLY";
    const body = JSON.stringify({ platform: account.platform, target_name: account.target_name, operation, confirm });
    const request = new Request(origin + "/api/runtime-stop", { method: "POST", headers, body });
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "runtime_target_retired");
  }
  const query = "?platform=schwab&key=alias";
  const controls = await worker.fetch(new Request(origin + "/api/accounts/run-controls" + query, { headers }), env);
  assert.equal(controls.status, 200);
  const { actions } = await controls.json();
  for (const action of [actions.enable, actions.stop, actions.resume]) {
    assert.equal(action.enabled, false);
    assert.equal(action.reason, "runtime_target_retired");
  }
  const manual = await worker.fetch(new Request(origin + "/api/account-diagnosis", {
    method: "POST", headers, body: JSON.stringify({ platform: "schwab", key: "alias", trigger: "manual_check" }),
  }), env);
  assert.equal(manual.status, 409);
  assert.equal((await manual.json()).reason_code, "runtime_target_retired");
  const diagnosis = await worker.fetch(new Request(origin + "/api/account-diagnosis" + query, { headers }), env);
  assert.equal(diagnosis.status, 409);
  assert.equal((await diagnosis.json()).reason_code, "runtime_target_retired");
  const read = await worker.fetch(new Request(origin + "/api/runtime/readback?scope=schwab:alias", { headers }), env);
  assert.equal(read.status, 200);
  assert.equal((await read.json()).observed_state, "no_runtime");
  assert.equal(outbound.mock.callCount(), 0);
});

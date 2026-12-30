import assert from "node:assert/strict";
import worker, { __test } from "../web/strategy-switch-console/worker.js";
import { createStore, requestKey } from "./helpers/account_management_harness.mjs";

const platform = "ibkr";
const account = "synthetic-key";
const target_id = "ibkr/synthetic-target";
const roleKey = `account_observation_role:ibkr/${account}`;
const config = {
  key: account, target_name: "synthetic-target", observation_role: "active", broker_environment: "live",
  default_execution_mode: "live", default_strategy_profile: "synthetic_strategy", service_name: "synthetic-service",
  account_selector: "synthetic-selector", deployment_selector: "synthetic-deployment", account_scope: "synthetic-scope",
};
const instance = { kind: "existing", platform, key: account, config };
const other = { ...instance, key: "other", config: { ...config, key: "other", target_name: "other" } };
const store = createStore({ instances: [instance, other], revision: 7 });
const bindings = [{
  platform, target_name: config.target_name, scope_id: "ibkr--synthetic-target",
  profile_selection: { risk_preference: "BALANCED_COMPOUNDING", profile_id: "balanced_compounding_v1" },
  no_order: true, execution_authority_granted: false,
}];
store.db.prepare("INSERT INTO risk_profile_authority VALUES (1, 3, 1, ?)").run(JSON.stringify(bindings));
const kv = new Map();
let failRead = false;
let failWrite = false;
let duringRoleRead;
let duringRoleWrite;
let roleWrites = 0;
const token = "synthetic_pilot_read_token_for_testing_only";
const env = {
  PILOT_RUNTIME_CONTROL_TOKEN: "synthetic-executor", PILOT_RUNTIME_CONTROL_READ_TOKEN: "synthetic-reader",
  PILOT_STATUS_SYNC_TOKEN: "synthetic-monitor", RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic-relay",
  SESSION_SECRET: "synthetic-session", ALLOWED_GITHUB_LOGINS: "operator,viewer", STRATEGY_SWITCH_ADMIN_LOGINS: "operator",
  RUNTIME_CONTROL_CONFIG_READ_TOKEN: token, RUNTIME_CONTROL_PILOT_ACCOUNT_KEY: account,
  STRATEGY_SWITCH_CONFIG: {
    async get(key) {
      if (failRead && key === roleKey) throw Error("read failure");
      const value = kv.get(key) ?? null;
      if (key === roleKey && duringRoleRead) {
        const interrupt = duringRoleRead;
        duringRoleRead = null;
        await interrupt();
      }
      return value;
    },
    async put(key, value) {
      if (key === roleKey) {
        if (failWrite) throw Error("write failure");
        roleWrites++;
        if (duringRoleWrite) {
          const interrupt = duringRoleWrite;
          duringRoleWrite = null;
          await interrupt();
        }
      }
      kv.set(key, value);
    },
  },
  STRATEGY_SWITCH_RUNTIME_INSTANCES: {
    idFromName: name => name,
    get: () => ({ fetch: (url, init) => store.object.fetch(new Request(url, init)) }),
  },
};
store.object.pilotRoleStore = env.STRATEGY_SWITCH_CONFIG;
const origin = "https://console.invalid";
async function call(request, settings = env) {
  const response = await worker.fetch(request, settings);
  return { status: response.status, ...await response.json() };
}
async function overview() {
  const headers = { Cookie: `qsl_switch_session=${await __test.makeSession("operator", [], env)}` };
  const result = await call(new Request(origin + "/api/desk/overview", { headers }));
  assert.equal(result.status, 200);
  const rows = result.book.value;
  assert.equal(Object.hasOwn(rows.find(row => row.target_id === "ibkr/other"), "pilot_stop"), false);
  return rows.find(row => row.target_id === target_id);
}
async function post(body, login = "operator", from = origin) {
  const headers = { Origin: from, "Content-Type": "application/json" };
  if (login) headers.Cookie = `qsl_switch_session=${await __test.makeSession(login, [], env)}`;
  return call(new Request(origin + "/api/desk/observation-roles", {
    method: "POST", headers, body: JSON.stringify({ target_id, target_kind: "desk", request_id: requestKey(), ...body }),
  }));
}
const read = (params = {}, settings = env, auth = token) => call(new Request(
  origin + "/api/internal/runtime-control-config?" + new URLSearchParams({ pilot: "1", platform, account, target_id, ...params }),
  { headers: { Authorization: `Bearer ${auth}` } },
), settings);
const ordinary = key => call(new Request(origin + "/api/internal/runtime-control-config?platform=ibkr&account=" + key,
  { headers: { Authorization: `Bearer ${token}` } }));
const pause = { observation_role: "paused", request_id: requestKey() };
const resume = expected_stop_revision => ({ observation_role: "active", action: "resume", reconciled: true,
  incident_closed: true, expected_stop_revision, request_id: requestKey() });
const endpoint = "/api/internal/pilot/runtime-control";
const internal = (body, auth = body ? env.PILOT_RUNTIME_CONTROL_TOKEN : env.PILOT_RUNTIME_CONTROL_READ_TOKEN, settings = env) =>
  call(new Request(origin + endpoint, { method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + auth }, body: body && JSON.stringify(body) }), settings);
const change = (expected_revision, enabled = true) => ({ service: "live", request_id: requestKey(), enabled, expected_revision });
const admin = async (path, body) => call(new Request(origin + path, {
  method: "POST", body: JSON.stringify(body), headers: { Origin: origin, "Content-Type": "application/json",
    Cookie: `qsl_switch_session=${await __test.makeSession("operator", [], env)}` },
}));
const stop = (kind = "pause") => ({ service: "live", request_id: requestKey(), kind });
const joint = input => admin("/api/desk/pilot/stop", input);
async function denied(response, error) {
  const result = await response;
  assert.equal(result.ok, false);
  assert.equal(result.error, error);
  assert.equal(result.trading_enabled, false);
  assert.notEqual(result.status, 200);
}

try {
  assert.equal((await read({}, { ...env, RUNTIME_CONTROL_CONFIG_READ_TOKEN: undefined })).status, 503);
  assert.equal((await read({}, env, "invalid")).status, 401);
  await denied(read({}, { ...env, RUNTIME_CONTROL_PILOT_ACCOUNT_KEY: undefined }), "pilot_unconfigured");
  await denied(read({ account: config.target_name }), "pilot_identity_conflict");
  await denied(read({ account: account.toUpperCase() }), "pilot_identity_conflict");
  await denied(read({ target_id: "ibkr/other" }), "pilot_identity_conflict");
  await denied(read({ platform: "schwab" }), "pilot_identity_conflict");
  await denied(read(), "pilot_stop_missing");
  assert.equal((await ordinary(config.target_name)).control.trading_enabled, true);
  assert.equal((await post(pause, null)).status, 401);
  assert.equal((await post(pause, "viewer")).status, 403);
  assert.equal((await post(pause, "operator", "https://elsewhere.invalid")).status, 403);
  for (const request_id of [[pause.request_id], null, 42, true]) {
    const invalid = await post({ ...pause, request_id });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.error, "pilot_request_invalid");
  }
  assert.equal((await post({ ...pause, target_id: "ibkr/other" })).ok, true);
  assert.equal((await ordinary("other")).control.observation_role, "paused");
  assert.equal(store.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'runtime_pilot_stop'").get(), undefined);
  await denied(read(), "pilot_stop_missing");

  assert.equal((await overview()).pilot_stop, null);
  store.faults.beforeCommit = () => true;
  assert.equal((await post(pause)).error, "pilot_stop_unconfirmed");
  assert.equal(store.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'runtime_pilot_stop'").get(), undefined);
  await denied(read(), "pilot_stop_missing");
  assert.equal(roleWrites, 0);
  store.faults.beforeCommit = null;
  const first = await post(pause);
  assert.equal(first.stop_revision, 1, JSON.stringify(first));
  assert.equal(first.halted, true);
  assert.equal(first.role_written, true);
  // A successful put alone is insufficient when its mirror cannot be confirmed.
  const paused = kv.get(roleKey);
  kv.delete(roleKey);
  assert.equal((await post(pause)).error, "pilot_role_write_unconfirmed");
  kv.set(roleKey, paused);
  assert.equal((await post(pause)).replayed, true);
  assert.equal(roleWrites, 1);
  assert.equal((await post({ ...pause, observation_role: "snapshot_only" })).error, "pilot_request_conflict");
  assert.equal((await post({ observation_role: "active" })).status, 403);
  assert.equal((await post(resume(1))).status, 403);
  assert.equal((await post({ ...resume(1), target_kind: "account_key", target_id: "ibkr/" + account })).status, 403);
  assert.equal((await post({ observation_role: "active", target_id: "ibkr/other" })).ok, true);
  assert.equal((await ordinary("other")).control.observation_role, "active");
  const enable = { platform, target_name: config.target_name, operation: "enable", confirm: "CONTROL_ONLY" };
  assert.equal((await admin("/api/runtime-stop", enable)).status, 403);
  assert.equal((await post(resume(1), "viewer")).status, 403);
  for (const auth of [token, env.PILOT_STATUS_SYNC_TOKEN, env.PILOT_RUNTIME_CONTROL_READ_TOKEN, "invalid"]) {
    assert.equal((await internal(change(1), auth)).status, 401);
  }
  assert.equal((await internal(undefined, env.PILOT_STATUS_SYNC_TOKEN)).status, 401);
  assert.equal((await internal(change(1), token, { ...env, PILOT_RUNTIME_CONTROL_TOKEN: token })).status, 503);
  assert.equal((await internal(change(1), undefined, { ...env, RUNTIME_CONTROL_PILOT_ACCOUNT_KEY: "" })).status, 503);
  for (const extra of [{ service: "paper" }, { account: "other" }, { target_id: "ibkr/other" },
    { enabled: 1 }, { expected_revision: "1" }, { request_id: "bad" }, { request_id: undefined, actor: "qio" }]) {
    assert.equal((await internal({ ...change(1), ...extra })).status, 400);
  }
  assert.equal((await internal(change(2))).status, 409);
  assert.equal((await internal(change(2, false))).status, 409);
  assert.equal((await internal()).stop_revision, 1);
  assert.equal(roleWrites, 1);
  await denied(read(), "pilot_stop_active");
  assert.deepEqual((await overview()).pilot_stop, { halted: true, stop_revision: 1, reason: "paused" });
  const release = change(1);
  assert.equal((await internal(release)).stop_revision, 2);
  assert.equal((await internal(release)).status, 409);
  assert.equal((await internal()).enabled, true);
  assert.equal((await internal()).kind, "resume");
  assert.equal((await post(pause)).error, "pilot_request_conflict");
  assert.equal(roleWrites, 2);

  store.object.storageInitialized = false;
  const permit = await read({ expected_revision: 7, expected_risk_revision: 3, expected_stop_revision: 2 });
  assert.equal(store.object.storageInitialized, false, "cold read must never run initialization");
  assert.equal(permit.status, 200, JSON.stringify(permit));
  assert.equal(permit.configured, true);
  assert.equal(permit.target_id, target_id);
  assert.equal(permit.account, account);
  assert.equal(permit.platform, platform);
  assert.ok(Number.isFinite(Date.parse(permit.as_of)));
  assert.deepEqual(permit.control, {
    found: true, trading_enabled: true, observation_role: "active", execution_mode: "live", halted: false,
    revision: 7, risk_revision: 3, stop_revision: 2, risk_tier: "BALANCED_COMPOUNDING",
    strategy_profile: config.default_strategy_profile, updated_at: JSON.parse(kv.get(roleKey)).updated_at,
    source: "durable_object", role_source: "account_observation_role",
  });
  // The strict read answers a loss limit as saved and refuses an unknown value or a foreign profile.
  const saveTier = (risk_preference, profile_id) => store.db.prepare("UPDATE risk_profile_authority SET bindings_json = ? WHERE id = 1")
    .run(JSON.stringify([{ ...bindings[0], profile_selection: { risk_preference, profile_id } }]));
  for (const percent of [15, 20, 25, 30, 35, 40]) {
    saveTier(`LOSS_LIMIT_${percent}`, `loss_limit_${percent}_v1`);
    assert.deepEqual((await read()).control, { ...permit.control, risk_tier: `LOSS_LIMIT_${percent}` });
  }
  for (const wrong of [["LOSS_LIMIT_50", "loss_limit_50_v1"], ["LOSS_LIMIT_25", "loss_limit_30_v1"]]) {
    saveTier(...wrong);
    await denied(read(), "pilot_risk_invalid");
  }
  store.db.prepare("UPDATE risk_profile_authority SET bindings_json = ? WHERE id = 1").run(JSON.stringify(bindings));
  for (const query of [{ expected_revision: 6 }, { expected_risk_revision: 4 }, { expected_stop_revision: 3 }]) {
    await denied(read(query), "pilot_revision_conflict");
  }
  const active = kv.get(roleKey);
  // Ordinary roles can still say paused after a resume, or during a transient read failure.
  for (const failed of [false, true]) {
    kv.set(roleKey, failed ? active : paused);
    failRead = failed;
    const row = await overview();
    assert.equal(row.observation_role, "paused");
    assert.deepEqual(row.pilot_stop, { halted: false, stop_revision: 2, reason: "resume" });
    failRead = false;
    kv.set(roleKey, active);
    assert.equal((await read()).control.trading_enabled, true);
  }
  kv.delete(roleKey);
  kv.set("account_observation_roles", JSON.stringify({ [target_id]: "active" }));
  assert.equal((await ordinary(account)).control.trading_enabled, true);
  await denied(read(), "pilot_role_missing");
  for (const change of [{ observation_role: "unknown" }, { stop_revision: 1 }, { target_id: "ibkr/other" }, { halted: true }]) {
    kv.set(roleKey, JSON.stringify({ ...JSON.parse(active), ...change }));
    await denied(read(), "pilot_role_invalid");
  }
  kv.set(roleKey, "{");
  await denied(read(), "pilot_role_unavailable");
  kv.set(roleKey, active);
  failRead = true;
  await denied(read(), "pilot_role_unavailable");
  failRead = false;
  await denied(read({}, { ...env, STRATEGY_SWITCH_RUNTIME_INSTANCES: null }), "pilot_control_unavailable");

  failWrite = true;
  let partial;
  duringRoleRead = async () => {
    partial = await post({ observation_role: "snapshot_only", target_id: "ibkr/" + account, target_kind: "account_key" });
  };
  await denied(read(), "pilot_stop_active");
  assert.equal(partial.status, 503);
  assert.equal(partial.halted, true);
  assert.equal(partial.role_written, false);
  assert.equal(partial.stop_revision, 3);
  await denied(read(), "pilot_stop_active");
  assert.equal((await internal(release)).status, 409);
  assert.equal((await internal(change(1))).error, "pilot_revision_conflict");
  assert.equal((await internal(change(3))).ok, false);
  await denied(read(), "pilot_role_invalid");
  failWrite = false;
  assert.equal((await post({ observation_role: "paused" })).stop_revision, 5);
  assert.equal((await internal(change(5))).stop_revision, 6);
  await denied(read({ expected_stop_revision: 2 }), "pilot_revision_conflict");
  assert.equal((await read()).control.stop_revision, 6);
  const events = store.rows("runtime_pilot_stop");
  assert.deepEqual(events.map(row => row.reason), ["paused", "resume", "snapshot_only", "resume", "paused", "resume"]);
  assert.ok(events.every(row => row.actor === (row.halted ? "operator" : "qio") && row.requested_at && row.updated_at));

  // Hold the earlier resume inside KV.put while the next stop commits.
  failRead = true;
  const unverified = await post({ observation_role: "paused" });
  failRead = false;
  assert.equal(unverified.status, 503);
  assert.equal(unverified.error, "pilot_role_write_unconfirmed");
  assert.equal(unverified.stop_revision, 7);
  assert.equal(unverified.role_written, false);
  assert.equal(JSON.parse(kv.get(roleKey)).stop_revision, 7);
  const entered = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  duringRoleWrite = () => { entered.resolve(); return unblock.promise; };
  const delayed = internal(change(7));
  await entered.promise;
  const committed = Promise.withResolvers();
  store.faults.beforeCommit = () => { committed.resolve(); return false; };
  const newer = post({ observation_role: "paused" });
  await committed.promise;
  store.faults.beforeCommit = null;
  assert.equal(store.rows("runtime_pilot_stop").at(-1).stop_revision, 9);
  await denied(read(), "pilot_stop_active");
  unblock.resolve();
  const [stale, latest] = await Promise.all([delayed, newer]);
  assert.equal(stale.status, 503);
  assert.equal(stale.error, "pilot_role_write_unconfirmed");
  assert.equal(stale.ok, false);
  assert.equal(stale.stop_revision, 8);
  assert.equal(latest.status, 200);
  assert.equal(latest.stop_revision, 9);
  assert.equal(JSON.parse(kv.get(roleKey)).stop_revision, 9);
  assert.equal(JSON.parse(kv.get(roleKey)).observation_role, "paused");
  assert.equal((await ordinary(account)).control.trading_enabled, false);
  assert.equal((await overview()).pilot_stop.stop_revision, 9);
  await denied(read(), "pilot_stop_active");

  // The same suffix is a Desk name on one account and the legacy key on another.
  const overlap = { ...other, key: config.target_name, config: { ...other.config, key: config.target_name } };
  store.db.prepare("UPDATE instance_state SET payload = ?").run(JSON.stringify([instance, overlap]));
  const collidingKey = "account_observation_role:" + target_id;
  const legacy = await post({ target_kind: undefined, observation_role: "paused" });
  assert.equal(legacy.ok, true);
  assert.equal(legacy.stop_revision, undefined);
  const ordinaryRole = kv.get(collidingKey);
  assert.equal(JSON.parse(ordinaryRole).observation_role, "paused");
  assert.equal((await post({ observation_role: "snapshot_only" })).stop_revision, 10);
  assert.equal(kv.get(collidingKey), ordinaryRole);
  assert.equal(JSON.parse(kv.get(roleKey)).observation_role, "snapshot_only");
  assert.equal((await post({ ...resume(10), target_kind: undefined })).error, "pilot_identity_conflict");
  assert.equal((await post({ observation_role: "paused", target_kind: "alias" })).status, 400);
  assert.equal((await internal(change(10))).stop_revision, 11);
  assert.equal(kv.get(collidingKey), ordinaryRole);
  assert.equal((await read()).control.trading_enabled, true);

  const duplicate = { ...other, config: { ...other.config, target_name: config.target_name } };
  store.db.prepare("UPDATE instance_state SET payload = ?").run(JSON.stringify([instance, duplicate]));
  assert.equal((await post({ observation_role: "paused" })).error, "pilot_identity_conflict");
  assert.equal(JSON.parse(kv.get(roleKey)).stop_revision, 11);

  const replace = fields => store.db.prepare("UPDATE instance_state SET payload = ?").run(JSON.stringify([
    { ...instance, config: { ...config, ...fields } }, other,
  ]));
  replace({ account_selector: "rebound" });
  await denied(read(), "pilot_identity_conflict");
  for (const change of [{ default_execution_mode: "paper" }, { default_execution_mode: "" },
    { default_strategy_profile: "" }, { observation_role: "archived" }, { snapshot_only: true }]) {
    replace(change);
    await denied(read(), "pilot_control_ineligible");
  }
  replace({});
  store.db.prepare("UPDATE risk_profile_authority SET bindings_json = '[]'").run();
  await denied(read(), "pilot_risk_invalid");
  store.db.prepare("UPDATE runtime_pilot_stop SET halted = 2 WHERE stop_revision = 11").run();
  await denied(read(), "pilot_control_unavailable");
  assert.equal((await overview()).pilot_stop, null);

  // LIVE starts both legs before either reply. Each leg retains its own UUID.
  store.db.prepare("UPDATE runtime_pilot_stop SET halted = 0 WHERE stop_revision = 11").run();
  const sent = [];
  const accepted = () => Response.json({ workflow_run_id: 123 });
  let reply = accepted;
  globalThis.fetch = async (url, init) => {
    assert.ok(url.endsWith("/pilot-ops-relay.yml/dispatches"));
    sent.push(JSON.parse(init.body).inputs);
    return reply();
  };
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  duringRoleWrite = () => { started.resolve(); return pending.promise; };
  const dispatch = Promise.withResolvers();
  const submitted = Promise.withResolvers();
  reply = () => { submitted.resolve(); return dispatch.promise; };
  const firstStop = stop("emergency");
  const response = joint(firstStop);
  await Promise.all([started.promise, submitted.promise]);
  const latched = await internal();
  assert.equal(latched.enabled, false);
  assert.equal(latched.stop_revision, 12);
  assert.equal(latched.request_id, firstStop.request_id);
  assert.equal(latched.kind, firstStop.kind);
  assert.notEqual(latched.runtime_request_id, firstStop.request_id);
  assert.deepEqual(sent, [{ ...firstStop, action: "stop" }]);
  pending.resolve();
  dispatch.resolve(accepted());
  const receipt = await response;
  assert.equal(receipt.runtime_request_id, latched.runtime_request_id);
  assert.equal(receipt.runtime_applied, true);
  assert.deepEqual(await joint(firstStop), { ...receipt, replayed: true });
  assert.equal(sent.length, 1);
  const older = change(12);
  reply = () => new Response(null, { status: 403 });
  const second = await joint(stop());
  assert.equal(second.phase, "rejected");
  assert.equal(second.runtime_applied, true);
  assert.equal(second.runtime_revision, 13);
  assert.notEqual(second.runtime_request_id, receipt.runtime_request_id);
  assert.equal((await internal(older)).status, 409);
  assert.equal((await internal()).request_id, second.request_id);
  assert.equal((await internal()).enabled, false);
  await denied(read(), "pilot_stop_active");
  reply = accepted;
  store.faults.exec = text => text.includes("INSERT INTO runtime_pilot_stop");
  const partialStop = await joint(stop());
  assert.equal(partialStop.phase, "accepted");
  assert.equal(partialStop.runtime_applied, false);
  assert.equal(partialStop.ok, false);
  assert.notEqual(partialStop.runtime_request_id, partialStop.request_id);
  assert.equal(sent.at(-1).request_id, partialStop.request_id);
  assert.equal((await internal()).stop_revision, 13);
  store.faults.exec = text => text.includes("INSERT INTO pilot_ops_receipt");
  const lost = stop();
  const lostReceipt = await joint(lost);
  assert.equal(lostReceipt.phase, "unknown");
  assert.equal(lostReceipt.ok, false);
  assert.equal(lostReceipt.runtime_applied, true);
  assert.equal(sent.at(-1).request_id, lost.request_id);
  assert.equal((await internal()).request_id, lost.request_id);
  store.faults.exec = null;
  const off = change(14, false);
  assert.equal((await internal(off)).stop_revision, 15);
  assert.equal((await internal()).request_id, off.request_id);
  assert.equal((await internal(off)).status, 409);
  assert.equal((await internal(change(15))).enabled, true);
  assert.equal((await internal()).stop_revision, 16);
  assert.equal((await internal()).enabled, true);
  const paper = await joint({ ...stop(), service: "paper" });
  assert.equal(paper.phase, "accepted");
  assert.equal(paper.runtime_request_id, undefined);
  assert.equal((await internal()).stop_revision, 16);
  const finalStop = await joint(stop());
  assert.equal(finalStop.runtime_revision, 17);
  const headers = { Cookie: `qsl_switch_session=${await __test.makeSession("operator", [], env)}` };
  store.object.storageInitialized = false;
  const before = store.faults.writes.length;
  const desk = await call(new Request(origin + "/api/desk/pilot/status", { headers }));
  const current = await internal();
  assert.equal(current.request_id, finalStop.request_id);
  assert.equal(current.runtime_request_id, finalStop.runtime_request_id);
  const { status, ...control } = current;
  assert.equal(status, 200);
  assert.deepEqual(desk.ops.live.runtime, control);
  assert.equal(store.faults.writes.length, before);
  assert.equal(store.object.storageInitialized, false);
  const unavailable = { ...env, STRATEGY_SWITCH_RUNTIME_INSTANCES: null };
  const offline = stop();
  const offlineResult = await call(new Request(origin + "/api/desk/pilot/stop", {
    method: "POST", headers: { ...headers, Origin: origin }, body: JSON.stringify(offline),
  }), unavailable);
  assert.equal(offlineResult.ok, false);
  assert.equal(sent.at(-1).request_id, offline.request_id);

  const cold = createStore({ init: false, seed: false });
  try {
    const result = await read({}, { ...env, STRATEGY_SWITCH_RUNTIME_INSTANCES: {
      idFromName: name => name,
      get: () => ({ fetch: (url, init) => cold.object.fetch(new Request(url, init)) }),
    } });
    assert.equal(result.status, 503);
    await denied(result, "pilot_control_unavailable");
    assert.equal(cold.object.storageInitialized, false);
  } finally {
    cold.close();
  }
} finally {
  store.close();
}
console.log("pilot_stop_validation: OK");

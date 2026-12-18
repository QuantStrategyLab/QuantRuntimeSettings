import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker, { __test } from "../web/strategy-switch-console/worker.js";
import * as support from "../web/strategy-switch-console/application/worker/runtime_support.js";
import * as constants from "../web/strategy-switch-console/application/pilot_status/constants.js";
import * as helpers from "../web/strategy-switch-console/application/pilot_status/helpers.js";
import { pilotStatusResponseImpl, syncPilotStatusResponseImpl } from "../web/strategy-switch-console/application/pilot_status/http.js";
import { createReadOnlyKv } from "./helpers/read_only_storage.mjs";
import { loadWorkerSurface, surfaceImportsModule } from "./helpers/worker_surface.mjs";

const modules = ["constants", "helpers", "http"].map(name => `pilot_status/${name}.js`);
const surface = await loadWorkerSurface({ applicationModules: modules.map(path => "application/" + path) });
for (const name of modules) assert.ok(surfaceImportsModule(surface, name));
for (const source of surface.moduleSources) assert.doesNotMatch(source, /(?:runtime_support|worker\.js)/);
for (const [key, value] of Object.entries({ ...constants, ...helpers })) assert.equal(support[key], value);

const sample = JSON.parse(await readFile(new URL("./fixtures/pilot-status.json", import.meta.url)));
const base = "https://desk.invalid";
const sync = base + "/api/internal/sync-pilot-status";
const status = base + "/api/desk/pilot/status";
const kv = {};
const writes = [];
const env = {
  SESSION_SECRET: "synthetic-session", ALLOWED_GITHUB_LOGINS: "owner,reader", STRATEGY_SWITCH_ADMIN_LOGINS: "owner",
  PILOT_STATUS_SYNC_TOKEN: "synthetic-pilot", STRATEGY_SWITCH_SYNC_TOKEN: "synthetic-other",
  STRATEGY_SWITCH_CONFIG: {
    async get(key) { return kv[key] ?? null; },
    async put(key, value) { writes.push(key); kv[key] = value; },
  },
};
function request(body, token = env.PILOT_STATUS_SYNC_TOKEN) {
  return new Request(sync, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: token ? { Authorization: "Bearer " + token } : {} });
}
const post = body => worker.fetch(request(body), env);
async function get(entries, login = "owner", fail = false) {
  const { namespace, violations } = createReadOnlyKv(entries);
  const read = namespace.get;
  namespace.get = async key => {
    if (fail && key.startsWith(constants.PILOT_STATUS_PREFIX)) throw new Error("private storage error");
    return read(key);
  };
  const headers = login ? { Cookie: `qsl_switch_session=${await __test.makeSession(login, [], env)}` } : {};
  const response = await worker.fetch(new Request(status, { headers }), { ...env, STRATEGY_SWITCH_CONFIG: namespace },
    { waitUntil() { violations.push("deferred"); } });
  assert.deepEqual(violations, []);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return { status: response.status, ...await response.json() };
}

assert.equal((await worker.fetch(new Request(sync), env)).status, 404);
assert.equal((await worker.fetch(new Request(status, { method: "POST" }), env)).status, 404);
assert.equal((await get({}, null)).status, 401);
assert.equal((await get({}, "reader")).status, 403);
assert.deepEqual((await get({})).services, { paper: null, live: null });
for (const token of [null, "wrong", env.STRATEGY_SWITCH_SYNC_TOKEN]) {
  assert.equal((await worker.fetch(request("invalid", token), env)).status, 401);
}
for (const token of [undefined, "", env.STRATEGY_SWITCH_SYNC_TOKEN]) {
  assert.equal((await worker.fetch(request(sample), { ...env, PILOT_STATUS_SYNC_TOKEN: token })).status, 503);
}
assert.equal((await worker.fetch(request(sample), { ...env, STRATEGY_SWITCH_CONFIG: null })).status, 503);
assert.equal((await post("broken")).status, 400);
assert.equal((await post(JSON.stringify(sample).padEnd(16385))).status, 413);
const declared = request(sample);
declared.headers.set("Content-Length", "16385");
assert.equal((await worker.fetch(declared, env)).status, 413);

async function reject(change) {
  const body = structuredClone(sample);
  const paper = body.services.paper;
  change(body, paper, paper.snapshot);
  const response = await post(body);
  assert.equal(response.status, 400, String(change));
  assert.deepEqual(await response.json(), { ok: false, error: "pilot_status_invalid" });
}
for (const path of ["", "services", "services.paper", ...["snapshot", "snapshot.fields", "snapshot.reasons", "run",
  "approval", "monitor", "decisions.0", "stop"].map(key => "services.paper." + key)]) {
  await reject(body => { (path ? path.split(".").reduce((value, key) => value[key], body) : body).account_id = "PRIVATE"; });
}
for (const code of ["U" + "1".repeat(7), crypto.randomUUID(), "RUN_12345", "123456", "https://desk.invalid", "a".repeat(64), "deadbeef",
  "5.00", "NOT A CODE", "", null, ["FAILED"], "a".repeat(49)]) {
  await reject((_, paper) => { paper.decisions[0].reason = code; });
  await reject((_, paper, snapshot) => { snapshot.reasons.unknown_attempts = code; });
}
for (const change of [
  body => { body.schema_version = "v2"; }, body => { body.services = {}; },
  body => { body.generated_at = "2030-02-30T14:59:00Z"; },
  body => { body.generated_at = "2030-01-08T14:59:00-05:00"; },
  body => { body.services.live.snapshot.fields.permit_enabled = true; },
  (_, paper) => { delete paper.run; }, (_, paper) => { paper.run.registered = 0; },
  (_, paper) => { paper.run.awaiting = "stop"; }, (_, paper) => { paper.approval.days_left = 1.2; },
  (_, paper) => { paper.monitor.last_run_at = null; }, (_, paper) => { paper.monitor.failed_calls = -1; },
  (_, paper) => { paper.stop.last_result = "accepted"; }, (_, paper) => { paper.stop.last_kind = "reset"; },
  (_, paper) => { paper.decisions.reverse(); }, (_, paper) => { paper.decisions = Array(6).fill(paper.decisions[0]); },
  (_, paper) => { paper.decisions[0].action = "pause"; }, (_, paper) => { paper.decisions[0].result = "done"; },
  (_, paper, s) => { s.sampled_at = "yesterday"; }, (_, paper, s) => { s.fields.lease_state = "unknown"; },
  (_, paper, s) => { s.fields.daily_locked = "true"; }, (_, paper, s) => { s.fields.working_orders = -1; },
  (_, paper, s) => { s.fields.stop_revision = "1234"; }, (_, paper, s) => { delete s.fields.permit_enabled; },
  (_, paper, s) => { s.reasons.halted = "UNKNOWN"; },
]) await reject(change);
assert.deepEqual(writes, []);
const liveOnly = { ...sample, services: { live: { ...sample.services.live, decisions: [
  { action: "register-capture", result: "opened", reason: "ok", at: "2030-01-08T14:58:00.000002Z" },
  { action: "reset-paper", result: "unknown", reason: "no_result", at: "2030-01-08T14:58:00.000001+00:00" },
] } } };
assert.ok(helpers.pilotStatusRecords(liveOnly));
// An emergency latch requires a PAPER reset; the producer reports it as awaiting reset.
const awaitingReset = structuredClone(sample);
awaitingReset.services.paper.run.awaiting = "reset";
assert.ok(helpers.pilotStatusRecords(awaitingReset));
// Double-zero evidence from the last stop is optional, at most two samples, null when incomplete.
const zeroChecks = structuredClone(sample);
zeroChecks.services.paper.stop.zero_checks = [
  { sampled_at: "2030-01-08T14:50:00Z", all_zero: true }, { sampled_at: "2030-01-08T14:51:05Z", all_zero: null },
];
assert.ok(helpers.pilotStatusRecords(zeroChecks));
for (const bad of [[{ sampled_at: "x", all_zero: true }], [{ sampled_at: "2030-01-08T14:50:00Z", all_zero: 1 }],
  Array(3).fill({ sampled_at: "2030-01-08T14:50:00Z", all_zero: true }), "both"]) {
  const changed = structuredClone(sample);
  changed.services.paper.stop.zero_checks = bad;
  assert.equal(helpers.pilotStatusRecords(changed), null);
}
liveOnly.services.live.decisions.reverse();
assert.equal(helpers.pilotStatusRecords(liveOnly), null);

const paperKey = constants.PILOT_STATUS_PREFIX + "paper";
const liveKey = constants.PILOT_STATUS_PREFIX + "live";
const first = await post(JSON.stringify(sample).padEnd(16384));
assert.deepEqual(await first.json(), { ok: true, updated: 2 });
assert.deepEqual(await (await post(sample)).json(), { ok: true, updated: 0 });
const newer = { ...sample, generated_at: "2030-01-08T15:00:00Z", services: { paper: structuredClone(sample.services.paper) } };
newer.services.paper.approval.days_left = -1;
newer.services.paper.decisions = Array(5).fill(newer.services.paper.decisions[0]);
assert.equal((await post(newer)).status, 200);
assert.equal((await post(sample)).status, 409);
assert.equal((await post({ ...newer, services: sample.services })).status, 409);
assert.deepEqual(writes, [paperKey, liveKey, paperKey]);
const result = await get(kv);
assert.equal(result.schema_version, "qsl.desk.pilot_status.v1");
assert.equal(result.complete, true);
assert.deepEqual(result.services.paper, { generated_at: newer.generated_at, status: newer.services.paper });
assert.deepEqual(result.services.live, { generated_at: sample.generated_at, status: sample.services.live });
for (const bad of [null, "{", kv[liveKey], { ...result.services.paper, run_id: "private" }]) {
  const partial = await get({ ...kv, [paperKey]: bad });
  assert.equal(partial.complete, false);
  assert.deepEqual(partial.services, { paper: null, live: result.services.live });
}
assert.deepEqual((await get(kv, "owner", true)).services, { paper: null, live: null });
let reads = 0;
const denied = await pilotStatusResponseImpl({ authorize() { throw Error("private"); }, read() { reads++; } });
assert.equal(reads, 0);
assert.equal(denied.status, 502);
assert.doesNotMatch(await denied.text(), /private/);
const storageFailure = await syncPilotStatusResponseImpl(request(newer), env, {
  json: support.json, readBoundedJson: support.readBoundedJson,
  configStore: () => ({ get: async () => null, put: async () => { throw Error("private"); } }),
});
assert.equal(storageFailure.status, 503);
assert.doesNotMatch(await storageFailure.text(), /private/);
console.log("pilot_status_extract_validation: PASS");

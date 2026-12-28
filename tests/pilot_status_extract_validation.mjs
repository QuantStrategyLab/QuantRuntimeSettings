import { phoneSummary, confirmedAt, checkId, stopId } from "./helpers/pilot-phone.mjs";
import { pilotZeroConfirmed } from "../web/strategy-switch-console/contracts/pilot-status.js";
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
// Intraday evidence is additive. Unreadable sleeve evidence never drops the core status.
const sleeve = { mode: "paper", state: "holding", paused: false, stop_request_id: null,
  sampled_at: "2030-01-08T09:58:55.120000-05:00", generated_at: "2030-01-08T09:59:00.123456-05:00",
  position_value: 5000.5, today: -12.25, since_start: 40, last_problem: "Job progress stopped",
  last_trade: { at: "2030-01-08T09:45:00-05:00", symbol: "TQQQ", side: "buy", quantity: 50, price: 100.01 } };
const withSleeve = intraday => {
  const body = structuredClone(sample);
  body.services.paper.intraday = intraday;
  return Object.fromEntries(helpers.pilotStatusRecords(body) ?? []).paper?.status.intraday;
};
assert.deepEqual(withSleeve(sleeve), sleeve);
assert.equal(withSleeve(null), null);
for (const bad of [{ mode: "demo" }, { state: "ID 123" }, { paused: 1 }, { stop_request_id: "x" }, { generated_at: null },
  { sampled_at: "2030-01-08" }, { position_value: "5" }, { last_problem: "account 123" }, { account: "PRIVATE" },
  { last_trade: { ...sleeve.last_trade, order_id: "1" } }, { last_trade: { ...sleeve.last_trade, side: "short" } }]) {
  assert.equal(withSleeve({ ...sleeve, ...bad }), null, JSON.stringify(bad));
}
const wrongService = structuredClone(sample);
wrongService.services.live.intraday = sleeve;
assert.equal(helpers.pilotStatusRecords(wrongService), null);
const noBook = structuredClone(sample);
noBook.services.paper.portfolio = { date: "2030-01-08", drawdown: 0, dd_eff_current: 0.15, stage: "full", book: null, manual_trades: null };
assert.ok(helpers.pilotStatusRecords(noBook));
liveOnly.services.live.decisions.reverse();
assert.equal(helpers.pilotStatusRecords(liveOnly), null);

const phone = phoneSummary(sample);
assert.ok(helpers.pilotStatusRecords(phone));
for (const key of ["controls", "current", "stops", "calls", "counter_state", "delivery", "heartbeat"]) {
  const body = structuredClone(sample);
  if (key === "heartbeat") body.heartbeat = phone.heartbeat;
  else if (key in phone.services.paper) body.services.paper[key] = phone.services.paper[key];
  else body.services.paper.monitor[key] = phone.services.paper.monitor[key];
  assert.ok(helpers.pilotStatusRecords(body), key);
}
for (const path of ["heartbeat", "heartbeat.delivery", "services.paper.controls", "services.paper.current", "services.paper.stops.0",
  "services.paper.stops.0.check", "services.paper.stops.0.check.samples.0", "services.paper.stops.0.check.samples.1.reasons",
  "services.paper.calls.0", "services.paper.monitor.delivery"]) {
  const body = structuredClone(phone);
  const item = path.split(".").reduce((row, key) => row[key], body);
  item.account = "private";
  assert.equal((await post(body)).status, 400, path);
  delete item.account;
  delete item[Object.keys(item)[0]];
  assert.equal((await post(body)).status, 400, path);
}
for (const mutate of [
  p => p.controls = null, p => p.controls.as_of = "2026-01-11", p => p.controls.jobs = "stopped",
  p => p.controls.permit = true, p => p.controls.awaiting = "unknown",
  ...["resume_allowed", "reset_allowed", "reconcile_reset_allowed", "cancel_all_required", "open_emergency",
    "zero_check_pending"].map(key => p => p.controls[key] = 1),
  p => p.stops = Array(4).fill(p.stops[0]), p => p.stops.push(p.stops[0]),
  p => p.stops[0].request_id = "invalid", p => p.stops[0].permit_disabled = false,
  p => p.stops[0].permit_disabled = null, p => p.stops[0].permit_generation = "01",
  p => p.stops[0].permit_generation = "1".repeat(21), p => p.stops[0].jobs_paused = 0,
  p => p.stops[0].check.check_id = "invalid", p => p.stops[0].check.samples.pop(),
  p => p.stops[0].check.samples[0].reasons.working_orders = "UNKNOWN",
  p => p.stops[0].check.samples[0].working_orders = -1, p => p.current.source = "approve",
  p => p.current.permit = true, p => p.current.jobs_at = "yesterday", p => p.current.snapshot_historical = null,
  p => p.monitor.delivery.pending = Number.MAX_SAFE_INTEGER + 1, p => p.monitor.delivery.overdue = -1,
  p => p.monitor.counter_state = "unknown", p => p.monitor.delivery.oldest_pending_seconds = 1.2,
  p => p.calls = Array(6).fill(p.calls[0]), p => p.calls[0].orders = [], p => p.calls[0].orders = ["settled"],
  p => p.calls[0].orders = ["terminal", "terminal"], p => p.calls[0].reasons.push("PILOT_SMOKE_REVIEW"),
  p => p.calls[0].reasons = ["PRIVATE"], p => p.calls[0].outcome = "invalid",
  p => p.calls.push({ ...p.calls[0], at: phone.generated_at }),
]) {
  const body = structuredClone(phone);
  mutate(body.services.paper);
  assert.equal((await post(body)).status, 400, String(mutate));
}
const withLiveControls = structuredClone(phone);
withLiveControls.services.live.controls = phone.services.paper.controls;
assert.equal((await post(withLiveControls)).status, 400);
const livePhone = structuredClone(phone);
const liveStatus = livePhone.services.live;
liveStatus.stops = structuredClone(phone.services.paper.stops);
assert.ok(helpers.pilotStatusRecords(livePhone));
Object.assign(liveStatus.stops[0], { permit_generation: null, permit_disabled: null });
assert.ok(helpers.pilotStatusRecords(livePhone));
liveStatus.stops[0].check = null;
liveStatus.current = { ...phone.services.paper.current, permit: null };
assert.ok(helpers.pilotStatusRecords(livePhone));
liveStatus.current.permit = "enabled";
assert.ok(helpers.pilotStatusRecords(livePhone));
delete liveStatus.snapshot.fields.halted;
liveStatus.snapshot.fields.permit_enabled = false;
const joint = liveStatus.stops[0] = structuredClone(phone.services.paper.stops[0]);
Object.assign(joint, { runtime_revision: 8, settle_until: confirmedAt });
for (const result of ["stop_sent", "draining", "stopped", "not_confirmed", "stop_unconfirmed"]) {
  joint.result = liveStatus.stop.last_result = result;
  assert.ok(helpers.pilotStatusRecords(livePhone));
}
for (const invalid of [{ runtime_revision: 0 }, { runtime_revision: "8" }, { settle_until: "bad" }, { kind: "resume" }]) {
  const copy = structuredClone(livePhone);
  Object.assign(copy.services.live.stops[0], invalid);
  assert.equal(helpers.pilotStatusRecords(copy), null);
}
const evidence = phone.services.paper.stops[0].check;
assert.equal(pilotZeroConfirmed(evidence, checkId, confirmedAt), true);
assert.equal(pilotZeroConfirmed(evidence, stopId, confirmedAt), false);
assert.equal(pilotZeroConfirmed(evidence, checkId, evidence.samples[0].sampled_at), false);
for (const mutate of [
  check => check.check_id = null, check => check.samples[1].sampled_at = "2030-01-08T14:56:00Z",
  check => check.samples[0].working_orders = 1, check => check.samples[1].pending_reservations = null,
  check => check.samples[0].reasons.pilot_working_orders = "READ_FAILED",
]) {
  const copy = structuredClone(evidence);
  mutate(copy);
  assert.equal(pilotZeroConfirmed(copy, checkId, confirmedAt), false);
}
assert.deepEqual(writes, []);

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
phone.generated_at = "2030-01-08T15:01:00Z";
assert.equal((await post(phone)).status, 200);
const synced = await get(kv);
assert.deepEqual(synced.services.paper.status, phone.services.paper);
assert.deepEqual(synced.services.paper.heartbeat, phone.heartbeat);
let reads = 0;
// One merged dual-directory failure must not block the LIVE observation.
const merged = structuredClone(phone);
merged.generated_at = merged.services.paper.controls.as_of = "2030-01-08T15:02:00Z";
merged.services.paper.stops[0].result = "stop_unconfirmed";
merged.services.paper.controls.zero_check_pending = true;
assert.deepEqual(await (await post(merged)).json(), { ok: true, updated: 2 });
assert.equal((await get(kv)).services.paper.status.stops[0].result, "stop_unconfirmed");

// A rolling upgrade can leave an older LIVE record beside a new PAPER record.
const unavailable = { missing_calls: null, failed_calls: null, alerts_today: null };
const partial = structuredClone(phone.services.paper);
Object.assign(partial.monitor, unavailable, { counter_state: "read_failed" });
const update = { ...phone, generated_at: "2030-01-08T15:03:00Z", services: { paper: partial } };
assert.equal((await post(update)).status, 200);
assert.deepEqual(await (await post(update)).json(), { ok: true, updated: 0 });
const mixed = await get(kv);
assert.equal(mixed.complete, true);
assert.deepEqual(mixed.services.paper.status.monitor, partial.monitor);
assert.deepEqual(mixed.services.live.status, merged.services.live);
assert.equal((await post(merged)).status, 409);
assert.deepEqual((await get(kv)).services.paper.status.monitor, partial.monitor);

partial.decisions_complete = false;
partial.run.awaiting = partial.controls.awaiting = null;
partial.monitor.counter_state = "not_checked";
update.generated_at = "2030-01-08T15:04:00Z";
assert.equal((await post(update)).status, 200);
assert.deepEqual((await get(kv)).services.paper.status, partial);
for (const mutate of [
  p => p.monitor.counter_state = "checked", p => delete p.monitor.counter_state,
  p => p.monitor.failed_calls = 0, p => delete p.monitor.missing_calls,
  p => p.decisions_complete = null, p => p.run.awaiting = "resume",
  p => p.controls.awaiting = "resume", p => p.controls.resume_allowed = true,
]) {
  const copy = structuredClone(update);
  mutate(copy.services.paper);
  assert.equal((await post(copy)).status, 400, String(mutate));
}
// A producer rollback still updates the record with the old integer placeholders.
const legacy = structuredClone(sample);
legacy.generated_at = "2030-01-08T15:05:00Z";
Object.assign(legacy.services.paper.monitor, { counter_state: "read_failed", missing_calls: 0, failed_calls: 0, alerts_today: 0 });
assert.equal((await post(legacy)).status, 200);
assert.deepEqual((await get(kv)).services.paper.status, legacy.services.paper);
// Only a record that was never stored counts as never reported.
const readStatus = async read => (await (await pilotStatusResponseImpl({ async authorize() {}, read, async readOps() { return { ok: false }; } })).json()).unreported;
assert.deepEqual(await readStatus(async () => null), ["paper", "live"]);
assert.deepEqual(await readStatus(async () => "broken"), []);
assert.deepEqual(await readStatus(async () => { throw Error("down"); }), []);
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

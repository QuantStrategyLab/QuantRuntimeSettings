import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker, { __test } from "../web/strategy-switch-console/worker.js";
import * as support from "../web/strategy-switch-console/application/worker/runtime_support.js";
import * as constants from "../web/strategy-switch-console/application/pilot_ops/constants.js";
import * as helpers from "../web/strategy-switch-console/application/pilot_ops/helpers.js";
import { pilotOpsResponse } from "../web/strategy-switch-console/application/pilot_ops/http.js";
import { createStore } from "./helpers/account_management_harness.mjs";
import { loadWorkerSurface, surfaceImportsModule } from "./helpers/worker_surface.mjs";

const modules = ["constants", "helpers", "http"].map(name => `pilot_ops/${name}.js`);
const surface = await loadWorkerSurface({ applicationModules: modules.map(path => "application/" + path) });
for (const name of modules) assert.ok(surfaceImportsModule(surface, name));
for (const source of surface.moduleSources) assert.doesNotMatch(source, /(?:runtime_support|worker\.js)/);
for (const [key, value] of Object.entries({ ...constants, ...helpers })) assert.equal(support[key], value);
assert.doesNotMatch(surface.supportSource + surface.extraSource, /PILOT_OPS_QIO/);

const origin = "https://desk.invalid";
const stop = "/api/desk/pilot/stop";
const resume = "/api/desk/pilot/resume-paper";
const reset = "/api/desk/pilot/reset-paper";
const confirm = "/api/desk/pilot/cancel-all";
const check = "/api/desk/pilot/zero-check";
const reconcile = "/api/desk/pilot/reconcile-reset";
const sample = JSON.parse(await readFile(new URL("./fixtures/pilot-status.json", import.meta.url)));
const summary = sample.services.paper;
function observe(stop, emergency = false, extra = {}) {
  const at = sample.generated_at = new Date().toISOString();
  summary.controls = { as_of: at, permit: "disabled", jobs: "paused", resume_allowed: !emergency,
    reset_allowed: true, cancel_all_required: emergency, open_emergency: emergency, zero_check_pending: emergency,
    reconcile_reset_allowed: false, awaiting: emergency ? "reset" : "resume", ...extra };
  summary.stops = [{ request_id: stop.request_id, kind: stop.kind, at, result: "stopped", permit_disabled: true,
    permit_generation: "1", jobs_paused: true, check: null }];
}
const capture = "/api/desk/pilot/register-capture";
const store = createStore({ seed: false, init: false });
let commands = 0;
const env = {
  SESSION_SECRET: "synthetic", ALLOWED_GITHUB_LOGINS: "owner,reader", STRATEGY_SWITCH_ADMIN_LOGINS: "owner",
  STRATEGY_SWITCH_CONFIG: { get: async key => key === "pilot_status:v1:paper"
    ? JSON.stringify({ generated_at: sample.generated_at, status: summary }) : null },
  PILOT_STOP_REPOSITORY: "demo/operations",
  RUNTIME_SETTINGS_REPO: "demo/console", RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic",
  STRATEGY_SWITCH_RUNTIME_INSTANCES: {
    idFromName: name => name,
    get: () => ({ fetch(url, init) { commands++; return store.object.fetch(new Request(url, init)); } }),
  },
};
const uuid = () => crypto.randomUUID();
const pause = (service = "paper", kind = "pause") => ({ service, kind, request_id: uuid() });
const decision = stop_request_id => ({ stop_request_id, decision_id: uuid() });
const resetBody = (id, cancel_all = false) => ({ ...decision(id), cancel_all });
async function post(path, body, login = "owner", from = origin) {
  const headers = { "Content-Type": "application/json" };
  if (from) headers.Origin = from;
  if (login) headers.Cookie = `qsl_switch_session=${await __test.makeSession(login, [], env)}`;
  const response = await worker.fetch(new Request(origin + path, {
    method: "POST", body: JSON.stringify(body), headers,
  }), env);
  return { status: response.status, ...await response.json() };
}

async function readOps() {
  const headers = { Cookie: `qsl_switch_session=${await __test.makeSession("owner", [], env)}` };
  const before = store.faults.writes.length;
  const response = await worker.fetch(new Request(origin + "/api/desk/pilot/status", { headers }), env);
  const result = await response.json();
  assert.equal(store.faults.writes.length, before);
  assert.equal(result.stop_repository, "demo/operations");
  return result.ops;
}
const checkBody = request_id => ({ request_id, check_id: uuid() });
const reconcileBody = reset_decision_id => ({ reset_decision_id, decision_id: uuid(), cancel_all: true });
for (const [path, body] of [[confirm, { request_id: uuid() }], [check, checkBody(uuid())],
  [reconcile, reconcileBody(uuid())], [stop, pause()], [resume, decision(uuid())], [reset, resetBody(uuid())], [capture, { decision_id: uuid() }]]) {
  assert.equal((await worker.fetch(new Request(origin + path), env)).status, 404);
  assert.equal((await post(path, body, null)).status, 401);
  assert.equal((await post(path, body, "reader")).status, 403);
  assert.equal((await post(path, body, "owner", null)).status, 403);
  assert.equal((await post(path, body, "owner", "https://other.invalid")).status, 403);
  for (const value of [null, [], false, { ...body, ref: "other" }, { ...body, service: "other" }]) {
    assert.equal((await post(path, value)).status, 400);
  }
  if (path !== capture) assert.equal((await post(path, {})).status, 400);
}
for (const bad of ["", "invalid", null, 1, [uuid()]]) {
  assert.equal((await post(stop, { ...pause(), request_id: bad })).status, 400);
  assert.equal((await post(resume, { ...decision(uuid()), decision_id: bad })).status, 400);
  assert.equal((await post(resume, decision(bad))).status, 400);
  assert.equal((await post(reset, { ...resetBody(uuid()), decision_id: bad })).status, 400);
  assert.equal((await post(reset, resetBody(bad))).status, 400);
  assert.equal((await post(capture, { decision_id: bad })).status, 400);
}
for (const value of [undefined, null, "true", "false", 0, 1, []]) {
  assert.equal((await post(reset, { ...decision(uuid()), cancel_all: value })).status, 400);
}
const same = uuid();
for (const body of [{ stop_request_id: same, decision_id: same, cancel_all: true }, { cancel_all: true },
  { ...resetBody(uuid()), kind: "pause" }, { ...resetBody(uuid()), service: "live" }]) {
  assert.equal((await post(reset, body)).status, 400);
}
for (const body of [decision(uuid()), { cancel_all: false }, { service: "paper" }, { request_id: uuid() }]) {
  assert.equal((await post(capture, body)).status, 400);
}
for (const body of [pause("PAPER"), pause("paper", "stop"), { ...pause(), stop_request_id: uuid() }]) {
  assert.equal((await post(stop, body)).status, 400);
}
assert.equal((await post(resume, { ...decision(uuid()), service: "live" })).status, 400);
assert.equal((await post(stop, pause("intraday", "emergency"))).status, 400);
assert.equal((await post(reset, { ...resetBody(uuid()), service: "intraday" })).status, 400);
assert.equal((await post(stop, { ...pause(), service: "x".repeat(1024) })).status, 413);
for (const bad of [{ request_id: same, check_id: same }, { request_id: uuid() }, { check_id: uuid() },
  { ...checkBody(uuid()), service: "paper" }, { ...checkBody(uuid()), kind: "emergency" }]) {
  assert.equal((await post(check, bad)).status, 400);
}
assert.equal((await post(confirm, { request_id: same, confirmed_at: sample.generated_at })).status, 400);
assert.equal((await post(reconcile, { ...reconcileBody(same), decision_id: same })).status, 400);
assert.equal(commands, 0);
assert.deepEqual((await readOps()).paper.stops, []);
assert.equal(store.db.prepare("SELECT name FROM sqlite_schema WHERE name = 'pilot_ops_receipt'").get(), undefined);
assert.equal(store.object.storageInitialized, false);
// Simulate the receipt table created by the previous Worker.
store.db.exec(`CREATE TABLE pilot_ops_receipt (
  request_id TEXT PRIMARY KEY, operation TEXT NOT NULL, service TEXT NOT NULL, kind TEXT NOT NULL,
  stop_request_id TEXT, phase TEXT NOT NULL, workflow_run_id TEXT,
  requested_at TEXT NOT NULL, updated_at TEXT NOT NULL
)`);
assert.equal((await post(resume, decision(uuid()))).status, 409);
assert.equal((await post(reset, resetBody(uuid(), true))).status, 409);

const calls = [];
const accepted = () => Response.json({ workflow_run_id: 123 });
let reply = accepted;
globalThis.fetch = async (url, init) => {
  assert.equal(url, "https://api.github.com/repos/demo/console/actions/workflows/pilot-ops-relay.yml/dispatches");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.equal(init.headers.Authorization, "Bearer synthetic");
  const { inputs, ...options } = JSON.parse(init.body);
  assert.deepEqual(options, { ref: "main", return_run_details: true });
  calls.push(inputs);
  return reply();
};

const paper = pause();
const first = await post(stop, paper);
assert.equal(first.phase, "accepted");
assert.equal(first.workflow_run_id, "123");
assert.deepEqual(calls, [{ action: "stop", ...paper }]);
assert.deepEqual(await post(stop, paper), { ...first, replayed: true });
assert.equal((await post(stop, { ...paper, service: "live" })).status, 409);
assert.equal((await post(stop, { ...paper, kind: "emergency" })).status, 409);
assert.equal((await readOps()).paper.controls, undefined);
assert.ok((await readOps()).paper.latest_request_at);
assert.equal((await post(resume, decision(paper.request_id))).status, 409, "legacy summary cannot enable actions");
assert.equal((await post(confirm, { request_id: paper.request_id })).status, 409);
summary.run.awaiting = "reset";
observe(paper, true);
assert.equal((await post(resume, decision(paper.request_id))).status, 409);
assert.equal((await post(reset, resetBody(paper.request_id))).error, "pilot_cancel_all_required");
observe(paper);
summary.controls.as_of = new Date(Date.now() - 1000).toISOString();
assert.equal((await post(resume, decision(paper.request_id))).error, "pilot_controls_unavailable");
observe(paper);
sample.generated_at = new Date(Date.now() - 901000).toISOString();
assert.equal((await post(resume, decision(paper.request_id))).error, "pilot_controls_unavailable");
observe(paper);
summary.run.awaiting = "resume";
const open = decision(paper.request_id);
const opened = await post(resume, open);
assert.equal(opened.phase, "accepted");
assert.deepEqual(calls[1], { action: "open-resume", kind: "pause", service: "paper",
  request_id: open.decision_id, stop_request_id: paper.request_id });
assert.deepEqual(await post(resume, open), { ...opened, replayed: true });
assert.equal((await post(resume, { ...open, stop_request_id: uuid() })).status, 409);
assert.equal((await post(stop, { ...paper, request_id: open.decision_id })).status, 409);
assert.equal((await post(resume, decision(open.decision_id))).status, 409);
assert.equal(calls.length, 2);
const rollback = await store.call({ action: "pilot_ops_record", operation: "stop", body: paper, phase: "unknown", run_id: null });
assert.equal(rollback.status, 409);

const emergency = pause("paper", "emergency");
for (const body of [pause("live"), pause("live", "emergency"), emergency]) {
  assert.equal((await post(stop, body)).phase, "accepted");
  assert.equal((await post(resume, decision(body.request_id))).status, 409);
  if (body.service === "live") assert.equal((await post(reset, resetBody(body.request_id, true))).status, 409);
}
assert.equal((await post(resume, decision(paper.request_id))).status, 409, "a newer PAPER stop supersedes the pause");
assert.equal((await post(reset, resetBody(paper.request_id, true))).status, 409);
observe(emergency, true);
assert.equal((await post(reset, resetBody(emergency.request_id))).error, "pilot_cancel_all_required");
assert.equal(calls.length, 5);

const confirmed = resetBody(emergency.request_id, true);
const resetReceipt = await post(reset, confirmed);
assert.equal(resetReceipt.phase, "accepted");
assert.equal(resetReceipt.cancel_all, true);
assert.deepEqual(calls[5], { action: "reset-paper", service: "paper", kind: "emergency",
  request_id: confirmed.decision_id, stop_request_id: emergency.request_id, cancel_all: true });
assert.equal((await post(reset, { ...confirmed, cancel_all: false })).status, 409);
assert.equal((await post(reset, { ...confirmed, stop_request_id: paper.request_id })).status, 409);
assert.equal((await post(capture, { decision_id: confirmed.decision_id })).status, 409);
const registered = await post(capture, {});
assert.equal(registered.phase, "accepted");
assert.deepEqual(calls[6], { action: "register-capture", service: "paper", kind: "pause", request_id: registered.request_id });
assert.deepEqual(await post(capture, { decision_id: registered.request_id }), { ...registered, replayed: true });
assert.equal(calls.length, 7);

for (const [path, body] of [[reset, resetBody(emergency.request_id, true)], [capture, { decision_id: uuid() }]]) {
  const before = calls.length;
  reply = () => { throw Error("timeout"); };
  observe(emergency, true);
  const lost = await post(path, body);
  assert.equal(lost.phase, "unknown");
  reply = accepted;
  assert.deepEqual(await post(path, body), { ...lost, replayed: true });
  assert.equal(calls.length, before + 1);
}

for (const [response, phase] of [
  [() => { throw Error("timeout"); }, "unknown"],
  [() => new Response(null, { status: 429 }), "unknown"],
  [() => new Response(null, { status: 503 }), "unknown"],
  [() => new Response(null, { status: 422 }), "rejected"],
  [() => Response.json({ workflow_run_id: -1 }), "unknown"],
]) {
  reply = response;
  const body = pause();
  const before = calls.length;
  const result = await post(stop, body);
  assert.equal(result.phase, phase);
  assert.equal(result.workflow_run_id, null);
  assert.deepEqual(await post(stop, body), { ...result, replayed: true });
  assert.equal((await post(resume, decision(body.request_id))).status, 409);
  assert.equal((await post(reset, resetBody(body.request_id, true))).status, 409);
  assert.equal((await post(reset, resetBody(emergency.request_id, true))).status, 409);
  assert.equal(calls.length, before + 1);
}

// A concurrent replay observes the reservation. A fresh emergency stop still dispatches.
const waiting = Promise.withResolvers();
const started = Promise.withResolvers();
reply = () => { started.resolve(); return waiting.promise; };
const pending = pause();
const active = post(stop, pending);
await Promise.race([started.promise, active.then(() => assert.fail("dispatch expected"))]);
const count = calls.length;
assert.equal((await post(stop, pending)).phase, "reserved");
assert.equal((await post(resume, decision(pending.request_id))).status, 409);
assert.equal((await post(reset, resetBody(pending.request_id))).status, 409);
assert.equal(calls.length, count);
reply = accepted;
assert.equal((await post(stop, pause("paper", "emergency"))).phase, "accepted");
waiting.resolve(accepted());
assert.equal((await active).phase, "accepted");
assert.equal((await post(resume, decision(pending.request_id))).status, 409);
assert.equal((await post(reset, resetBody(pending.request_id))).status, 409);
assert.deepEqual(await post(reset, confirmed), { ...resetReceipt, replayed: true });

const generated = await post(stop, { service: "paper", kind: "pause" });
assert.equal(generated.phase, "accepted");
// A later pause never clears the emergency latch. Only verified reset evidence can retire it.
assert.equal((await post(resume, { stop_request_id: generated.request_id })).status, 409);
observe(generated, true);
assert.equal((await post(reset, resetBody(generated.request_id))).error, "pilot_cancel_all_required");
// A retired emergency cannot return when the reset drops out of the display window.
summary.decisions = Array(5).fill(summary.decisions[0]);
observe(generated);
const generatedDecision = await post(resume, { stop_request_id: generated.request_id });
assert.equal(generatedDecision.phase, "accepted");
assert.notEqual(generatedDecision.request_id, generated.request_id);
assert.equal((await post(stop, pause("live", "emergency"))).phase, "accepted");
observe(generated);
const afterPause = await post(reset, { stop_request_id: generated.request_id, cancel_all: false });
assert.equal(afterPause.phase, "accepted");
assert.deepEqual(calls.at(-1), { action: "reset-paper", service: "paper", kind: "pause",
  request_id: afterPause.request_id, stop_request_id: generated.request_id, cancel_all: false });
assert.equal((await post(reset, { ...resetBody(generated.request_id, true), decision_id: afterPause.request_id })).status, 409);
// A pause may follow an emergency in the same run. Preserve an explicit attestation.
observe(generated, true);
assert.equal((await post(reset, resetBody(generated.request_id, true))).phase, "accepted");
assert.equal(calls.at(-1).kind, "pause");
assert.equal(calls.at(-1).cancel_all, true);
store.db.prepare("UPDATE pilot_ops_receipt SET workflow_run_id = NULL WHERE request_id = ?").run(generated.request_id);
observe(generated, false, { resume_allowed: false, reset_allowed: false });
assert.equal((await post(resume, decision(generated.request_id))).status, 409);
assert.equal((await post(reset, resetBody(generated.request_id))).status, 409);
const corrupt = await post(stop, { ...paper, request_id: generated.request_id });
assert.equal(corrupt.phase, "unknown");
assert.equal(corrupt.replayed, true);

const lost = pause();
store.faults.exec = sql => sql.startsWith("UPDATE pilot_ops_receipt");
assert.equal((await post(stop, lost)).phase, "unknown");
store.faults.exec = null;
const afterLoss = calls.length;
assert.equal((await post(stop, lost)).phase, "reserved");
assert.equal((await post(resume, decision(lost.request_id))).status, 409);
assert.equal(calls.length, afterLoss);
const incident = pause("paper", "emergency");
const liveIncident = pause("live", "emergency");
await post(stop, incident);
await post(stop, liveIncident);
const beforeChecks = calls.length;
const zero = checkBody(incident.request_id);
observe(incident, true);
assert.equal((await post(check, zero)).status, 409);
assert.equal((await post(confirm, { request_id: uuid() })).status, 409);
assert.equal((await post(confirm, { request_id: liveIncident.request_id })).status, 200);
assert.equal((await post(check, checkBody(liveIncident.request_id))).status, 409);
const confirmation = await post(confirm, { request_id: incident.request_id });
assert.equal(confirmation.status, 200);
assert.equal((await readOps()).paper.latest_request_at, confirmation.confirmed_at);
assert.ok(Number.isFinite(Date.parse(confirmation.confirmed_at)));
assert.deepEqual(await post(confirm, { request_id: incident.request_id }), confirmation);
assert.equal(calls.length, beforeChecks);
observe(incident, true, { zero_check_pending: false });
assert.equal((await post(check, zero)).status, 409);
observe(incident, true);
const checked = await post(check, zero);
assert.equal(checked.phase, "accepted");
assert.equal(checked.request_id, incident.request_id);
assert.equal(checked.check_id, zero.check_id);
assert.deepEqual(calls.at(-1), { action: "zero-check", service: "paper", kind: "emergency", ...zero });
assert.deepEqual(await post(check, zero), { ...checked, replayed: true });
assert.equal((await post(check, { ...zero, request_id: liveIncident.request_id })).status, 409);
assert.equal(calls.length, beforeChecks + 1);
const history = (await readOps()).paper;
assert.equal(history.stops[0].confirmed_at, confirmation.confirmed_at);
assert.equal(history.stops[0].check.request_id, zero.check_id);
assert.equal(history.latest_request_at, history.stops[0].check.requested_at);
assert.equal(history.complete, false);
const following = pause();
assert.equal((await post(stop, following)).phase, "accepted");
observe(following, true);
summary.stops[0].request_id = uuid();
assert.equal((await post(reset, resetBody(following.request_id, true))).status, 409);
observe(following, true);
assert.equal((await post(resume, decision(following.request_id))).status, 409);
assert.equal((await post(reset, resetBody(following.request_id))).error, "pilot_cancel_all_required");
const approvedReset = resetBody(following.request_id, true);
assert.equal((await post(reset, approvedReset)).phase, "accepted");
const beforeReconcile = calls.length;
const recon = reconcileBody(approvedReset.decision_id);
assert.equal((await post(reconcile, recon)).status, 409);
observe(following, true, { reconcile_reset_allowed: true, reset_allowed: false, awaiting: "reconcile" });
assert.equal((await post(reconcile, { ...recon, cancel_all: false })).status, 409);
assert.equal((await post(reconcile, reconcileBody(paper.request_id))).status, 409);
const reconciled = await post(reconcile, recon);
assert.equal(reconciled.phase, "accepted");
assert.deepEqual(calls.at(-1), { action: "reconcile-reset", service: "paper", kind: "pause",
  request_id: recon.decision_id, reset_decision_id: approvedReset.decision_id, cancel_all: true });
assert.deepEqual(await post(reconcile, recon), { ...reconciled, replayed: true });
assert.equal((await post(reconcile, { ...recon, reset_decision_id: uuid() })).status, 409);
assert.equal(calls.length, beforeReconcile + 1);
// A claimed reset can outlive the five most recent console decisions.
for (let i = 0; i < 5; i++) await post(capture, {});
const retained = (await readOps()).paper.decisions;
assert.equal(retained.length, 5);
assert.equal(retained.at(-1).request_id, approvedReset.decision_id);
// The intraday sleeve pauses and resumes apart from the core and never moves its state.
const coreOps = (await readOps()).paper;
assert.equal((await post(resume, { ...decision(paper.request_id), service: "intraday" })).status, 409, "a core pause cannot resume the sleeve");
const sleeve = pause("intraday");
assert.equal((await post(stop, sleeve)).phase, "accepted");
assert.deepEqual(calls.at(-1), { action: "stop", ...sleeve });
assert.equal((await post(resume, decision(sleeve.request_id))).status, 409);
assert.equal((await post(confirm, { request_id: sleeve.request_id })).status, 409);
const wake = decision(sleeve.request_id);
assert.equal((await post(resume, { ...wake, service: "intraday" })).phase, "accepted", "an overnight pause has no fresh status");
assert.deepEqual(calls.at(-1), { action: "open-resume", service: "intraday", kind: "pause",
  request_id: wake.decision_id, stop_request_id: sleeve.request_id });
summary.intraday = { paused: true, stop_request_id: uuid(), mode: "paper", state: "stopped", sampled_at: null,
  generated_at: "2030-01-08T09:59:00.123456-05:00", position_value: 0, today: null, since_start: null, last_problem: null, last_trade: null };
assert.equal((await post(resume, { ...decision(summary.intraday.stop_request_id), service: "intraday" })).phase, "accepted", "a backup pause has no receipt");
summary.intraday.paused = false;
assert.equal((await post(resume, { ...decision(summary.intraday.stop_request_id), service: "intraday" })).status, 409);
delete summary.intraday;
const after = await readOps();
assert.deepEqual(after.paper, coreOps);
assert.deepEqual([after.intraday.stops.length, after.intraday.decisions.length], [1, 2]);
store.db.close();

const deps = {
  requireSameOrigin: (_, options) => assert.equal(options.requireOrigin, true),
  readSession: async () => ({ admin: true, readonlyVerify: true }),
  readBoundedJson: async () => pause(),
  command: async () => ({ state: "unexpected" }),
};
const request = new Request(origin + stop, { method: "POST" });
await assert.rejects(pilotOpsResponse(request, env, "stop", deps), { status: 403 });
await assert.rejects(pilotOpsResponse(request, env, "stop", { ...deps, readSession: async () => ({ admin: true }) }), { status: 503 });

// Execute the relay script with synthetic inputs and a captured transport.
const workflow = await readFile(new URL("../.github/workflows/pilot-ops-relay.yml", import.meta.url), "utf8");
assert.match(workflow, /github.ref == 'refs\/heads\/main' && github.run_attempt == 1/);
assert.match(workflow, /environment: pilot-ops-relay/);
assert.match(workflow, /vars\.PILOT_OPS_QIO_REPOSITORY/);
assert.match(workflow, /secrets\.PILOT_OPS_QIO_DISPATCH_TOKEN/);
assert.match(workflow, /options: \[stop, open-resume, reset-paper, register-capture, zero-check, reconcile-reset\]/);
assert.match(workflow, /cancel_all:\s+description: [^\n]+\s+type: boolean\s+default: false/);
assert.match(workflow, /CANCEL_ALL: \$\{\{ inputs\.cancel_all \}\}/);
const script = workflow.split("<<'NODE'\n")[1].split("\n          NODE")[0];
const runRelay = new Function("process", "fetch", `return (async () => { ${script}\n })()`);
const params = { TARGET_REPO: "demo/operations", DISPATCH_TOKEN: "synthetic", ACTION: "stop",
  SERVICE: "paper", KIND: "pause", REQUEST_ID: uuid(), STOP_ID: "", RESET_ID: "", CHECK_ID: "", CANCEL_ALL: "false" };
const deliveries = [];
const relay = overrides => runRelay({ env: { ...params, ...overrides } }, async (url, init) => {
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  deliveries.push([url, JSON.parse(init.body)]);
  return { ok: true };
});
await relay({ SERVICE: "live", KIND: "emergency" });
const openParams = { ACTION: "open-resume", STOP_ID: uuid() };
await relay(openParams);
await relay({ SERVICE: "intraday" });
await relay({ ...openParams, SERVICE: "intraday" });
const resetParams = { ACTION: "reset-paper", STOP_ID: uuid() };
const captureParams = { ACTION: "register-capture" };
await relay(resetParams);
await relay({ ...resetParams, KIND: "emergency", CANCEL_ALL: "true" });
await relay(captureParams);
const zeroParams = { ACTION: "zero-check", KIND: "emergency", CHECK_ID: uuid() };
const reconcileParams = { ACTION: "reconcile-reset", RESET_ID: uuid(), KIND: "emergency", CANCEL_ALL: "true" };
await relay(zeroParams);
await relay(reconcileParams);
for (const input of [zeroParams, reconcileParams]) {
  for (const bad of [{ SERVICE: "live" }, { STOP_ID: uuid() }, { RESET_ID: "invalid" }, { CHECK_ID: "invalid" },
    { RESET_ID: params.REQUEST_ID }, { CHECK_ID: params.REQUEST_ID }, { CHECK_ID: "", RESET_ID: "" }]) {
    await assert.rejects(relay({ ...input, ...bad }));
  }
}
await assert.rejects(relay({ ...zeroParams, CANCEL_ALL: "true" }));
await assert.rejects(relay({ ...reconcileParams, CANCEL_ALL: "false" }));
await assert.rejects(relay({ CHECK_ID: uuid() }));
for (const bad of [{ ACTION: "other" }, { SERVICE: "other" }, { KIND: "other" }, { REQUEST_ID: "123" },
  { ...resetParams, SERVICE: "live" }, { ...resetParams, STOP_ID: "" }, { ...resetParams, STOP_ID: "bad" },
  { ...resetParams, STOP_ID: params.REQUEST_ID }, { ...resetParams, KIND: "emergency" }, { ...resetParams, CANCEL_ALL: "1" },
  { ...captureParams, SERVICE: "live" }, { ...captureParams, STOP_ID: uuid() }, { ...captureParams, CANCEL_ALL: "true" },
  { ...captureParams, KIND: "emergency" }, { ...openParams, CANCEL_ALL: "true" }, { CANCEL_ALL: "true" },
  { TARGET_REPO: "demo/../other" }, { STOP_ID: uuid() }, { ...openParams, SERVICE: "live" },
  { ...openParams, KIND: "emergency" }, { ...openParams, STOP_ID: "" }, { ...openParams, STOP_ID: "bad" },
  { SERVICE: "intraday", KIND: "emergency" }, { ...resetParams, SERVICE: "intraday" }, { ...captureParams, SERVICE: "intraday" }]) {
  await assert.rejects(relay(bad));
}
const base = "https://api.github.com/repos/demo/operations/actions/workflows/";
assert.deepEqual(deliveries, [
  [base + "pilot-stop.yml/dispatches", { ref: "main", inputs: { service: "live", kind: "emergency", request_id: params.REQUEST_ID } }],
  [base + "pilot-decision-open.yml/dispatches", { ref: "main", inputs: { decision_id: params.REQUEST_ID, stop_request_id: openParams.STOP_ID } }],
  [base + "pilot-stop.yml/dispatches", { ref: "main", inputs: { service: "intraday", kind: "pause", request_id: params.REQUEST_ID } }],
  [base + "pilot-decision-open.yml/dispatches", { ref: "main",
    inputs: { sleeve: "intraday", decision_id: params.REQUEST_ID, stop_request_id: openParams.STOP_ID } }],
  ...[false, true].map(cancel_all => [base + "pilot-redeploy-open.yml/dispatches", { ref: "main",
    inputs: { action: "reset-paper", decision_id: params.REQUEST_ID, stop_request_id: resetParams.STOP_ID, cancel_all } }]),
  [base + "pilot-redeploy-open.yml/dispatches", { ref: "main",
    inputs: { action: "register-capture", decision_id: params.REQUEST_ID, cancel_all: false } }],
  [base + "pilot-zero-check.yml/dispatches", { ref: "main",
    inputs: { service: "paper", request_id: params.REQUEST_ID, check_id: zeroParams.CHECK_ID } }],
  [base + "pilot-redeploy-open.yml/dispatches", { ref: "main",
    inputs: { action: "reconcile-reset", decision_id: params.REQUEST_ID, reset_decision_id: reconcileParams.RESET_ID, cancel_all: true } }],
]);
console.log("pilot_ops_extract_validation: PASS");

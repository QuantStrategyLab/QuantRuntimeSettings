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
const capture = "/api/desk/pilot/register-capture";
const store = createStore({ seed: false, init: false });
let commands = 0;
const env = {
  SESSION_SECRET: "synthetic", ALLOWED_GITHUB_LOGINS: "owner,reader", STRATEGY_SWITCH_ADMIN_LOGINS: "owner",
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

for (const [path, body] of [[stop, pause()], [resume, decision(uuid())], [reset, resetBody(uuid())], [capture, { decision_id: uuid() }]]) {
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
assert.equal((await post(stop, { ...pause(), service: "x".repeat(1024) })).status, 413);
assert.equal(commands, 0);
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
const generatedDecision = await post(resume, { stop_request_id: generated.request_id });
assert.equal(generatedDecision.phase, "accepted");
assert.notEqual(generatedDecision.request_id, generated.request_id);
assert.equal((await post(stop, pause("live", "emergency"))).phase, "accepted");
const afterPause = await post(reset, { stop_request_id: generated.request_id, cancel_all: false });
assert.equal(afterPause.phase, "accepted");
assert.deepEqual(calls.at(-1), { action: "reset-paper", service: "paper", kind: "pause",
  request_id: afterPause.request_id, stop_request_id: generated.request_id, cancel_all: false });
assert.equal((await post(reset, { ...resetBody(generated.request_id, true), decision_id: afterPause.request_id })).status, 409);
// A pause may follow an emergency in the same run. Preserve an explicit attestation.
assert.equal((await post(reset, resetBody(generated.request_id, true))).phase, "accepted");
assert.equal(calls.at(-1).kind, "pause");
assert.equal(calls.at(-1).cancel_all, true);
store.db.prepare("UPDATE pilot_ops_receipt SET workflow_run_id = NULL WHERE request_id = ?").run(generated.request_id);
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
assert.match(workflow, /options: \[stop, open-resume, reset-paper, register-capture\]/);
assert.match(workflow, /cancel_all:\s+description: [^\n]+\s+type: boolean\s+default: false/);
assert.match(workflow, /CANCEL_ALL: \$\{\{ inputs\.cancel_all \}\}/);
const script = workflow.split("<<'NODE'\n")[1].split("\n          NODE")[0];
const runRelay = new Function("process", "fetch", `return (async () => { ${script}\n })()`);
const params = { TARGET_REPO: "demo/operations", DISPATCH_TOKEN: "synthetic", ACTION: "stop",
  SERVICE: "paper", KIND: "pause", REQUEST_ID: uuid(), STOP_ID: "", CANCEL_ALL: "false" };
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
const resetParams = { ACTION: "reset-paper", STOP_ID: uuid() };
const captureParams = { ACTION: "register-capture" };
await relay(resetParams);
await relay({ ...resetParams, KIND: "emergency", CANCEL_ALL: "true" });
await relay(captureParams);
for (const bad of [{ ACTION: "other" }, { SERVICE: "other" }, { KIND: "other" }, { REQUEST_ID: "123" },
  { ...resetParams, SERVICE: "live" }, { ...resetParams, STOP_ID: "" }, { ...resetParams, STOP_ID: "bad" },
  { ...resetParams, STOP_ID: params.REQUEST_ID }, { ...resetParams, KIND: "emergency" }, { ...resetParams, CANCEL_ALL: "1" },
  { ...captureParams, SERVICE: "live" }, { ...captureParams, STOP_ID: uuid() }, { ...captureParams, CANCEL_ALL: "true" },
  { ...captureParams, KIND: "emergency" }, { ...openParams, CANCEL_ALL: "true" }, { CANCEL_ALL: "true" },
  { TARGET_REPO: "demo/../other" }, { STOP_ID: uuid() }, { ...openParams, SERVICE: "live" },
  { ...openParams, KIND: "emergency" }, { ...openParams, STOP_ID: "" }, { ...openParams, STOP_ID: "bad" }]) {
  await assert.rejects(relay(bad));
}
const base = "https://api.github.com/repos/demo/operations/actions/workflows/";
assert.deepEqual(deliveries, [
  [base + "pilot-stop.yml/dispatches", { ref: "main", inputs: { service: "live", kind: "emergency", request_id: params.REQUEST_ID } }],
  [base + "pilot-decision-open.yml/dispatches", { ref: "main", inputs: { decision_id: params.REQUEST_ID, stop_request_id: openParams.STOP_ID } }],
  ...[false, true].map(cancel_all => [base + "pilot-redeploy-open.yml/dispatches", { ref: "main",
    inputs: { action: "reset-paper", decision_id: params.REQUEST_ID, stop_request_id: resetParams.STOP_ID, cancel_all } }]),
  [base + "pilot-redeploy-open.yml/dispatches", { ref: "main",
    inputs: { action: "register-capture", decision_id: params.REQUEST_ID, cancel_all: false } }],
]);
console.log("pilot_ops_extract_validation: PASS");

// Desk pilot cards wiring through the real HomePage: producer controls, stop tracking, zero checks and remounts.
import { pilotCard, seen } from "./helpers/pilot-card.mjs";
import { phoneSummary, stopId, checkId, confirmedAt } from "./helpers/pilot-phone.mjs";
import { h, renderToStaticMarkup, HomePage, fixture, NOW, live, settle, session, plain, readFileSync, assert, mod, feRequire, homeDir } from "./helpers/desk-home-harness.mjs";

import { publicReasons } from "../web/strategy-switch-console/contracts/pilot-status.js";
import { describedReasons, explainReason } from "../web/strategy-switch-console/frontend/src/desk/home/pilot-reasons.ts";

// Every reason the Desk accepts must tell the Owner what happened and whether to act.
assert.deepEqual([...describedReasons].sort(), [...publicReasons].sort());
assert.equal(explainReason("PILOT_SMOKE_REVIEW").owner, true);
assert.equal(explainReason("PILOT_QUOTE_TIME").owner, false);
assert.equal(explainReason("SOMETHING_NEW").owner, true);

// One shared observation feeds both cards without creating a relay receipt.
{
  const sample = JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url)));
  const { paper, live } = sample.services;
  const services = {
    paper: { generated_at: sample.generated_at, status: paper },
    live: { generated_at: "2030-01-08T14:45:00Z", status: live },
  };
  const calls = [];
  let ops;
  let freshness;
  globalThis.__api = { async getJson(path) {
    calls.push(path);
    return { ok: true, schema_version: "qsl.desk.pilot_status.v1", services, ops, stop_repository: "demo/ops" };
  } };
  const previousWindow = globalThis.window;
  let poll;
  globalThis.window = { setTimeout(fn, ms) { assert.equal(ms, 60_000); poll = fn; }, clearTimeout() {} };
  const hooks = globalThis.__hooks = { i: 0, vals: [], effects: [] };
  const cards = (session = "open") => {
    hooks.i = 0;
    return mod.exports.PilotCards({ nowIso: NOW, session, refreshToken: 0, onFreshness: value => { freshness = value; } }).props.children;
  };
  const render = session => cards(session).map(card => {
    const state = globalThis.__hooks;
    globalThis.__hooks = { i: 0, vals: [], effects: [] };
    try { return renderToStaticMarkup(card); } finally { globalThis.__hooks = state; }
  });
  assert.match(render()[0], /Reading the trading status/);
  const cleanup = hooks.effects[0].fn();
  await settle();
  assert.deepEqual(calls, ["/api/desk/pilot/status"]);
  const [paperHtml, liveHtml] = render();
  assert.match(plain(paperHtml), /Stop not confirmed\. Act now.*Last known data is from.*The data is old \(15 min\)\. Refresh the status/);
  assert.match(plain(paperHtml), /unknown \(READ_FAILED\)/);
  assert.match(plain(paperHtml), /Permit unknown/);
  assert.doesNotMatch(plain(paperHtml), /Permit enabledno/);
  assert.match(seen(paperHtml), /The trading approval ends in 14 days\. Renew it/);
  assert.doesNotMatch(plain(paperHtml), /Stopped\.|Running/);
  assert.match(plain(paperHtml), /Unknown\. The monitor did not report whether it checked calls/);
  assert.match(plain(paperHtml), /resume, refused, REVIEW_REQUIRED.*register, completed, OK/);
  assert.doesNotMatch(plain(paperHtml), /Request resume|Reset PAPER|Halted|Relay/);
  assert.match(plain(liveHtml), /State unknown.*Sampled unknown.*Haltedunknown/);
  assert.doesNotMatch(liveHtml, /data is old|Permit enabled|Capture registration/);
  assert.doesNotMatch(render("closed")[0], /data is old/);
  paper.snapshot.sampled_at = "2030-01-08T14:45:00Z";
  paper.approval.days_left = 15;
  services.live.generated_at = "2030-01-08T14:44:59Z";
  await poll();
  assert.doesNotMatch(render()[0], /data is old|approval ends/);
  assert.match(render()[1], /data is old/);
  hooks.effects.at(-1).fn();
  assert.equal(freshness[1].data_status, "stale");
  assert.match(render("unknown")[1], /data is old/);
  const full = phoneSummary(sample).services.paper;
  services.paper.status = full;
  full.controls.zero_check_pending = true;
  const phase = { requested_at: "2030-01-08T14:54:00Z", phase: "accepted", workflow_run_id: "123" };
  const stop = { ...phase, request_id: stopId, kind: "emergency", operation: "stop", confirmed_at: null, check: null };
  ops = { paper: { complete: true, stops: [stop], decisions: [], latest_request_at: phase.requested_at },
    live: { complete: true, stops: [], latest_request_at: null } };
  await poll();
  const incident = plain(render()[0]);
  assert.match(incident, /Stopping, not finished yet\. An order that was already sent can still go through.*Relay accepted/);
  assert.doesNotMatch(incident, /Run 123|Generation|00000000-0000/);
  assert.doesNotMatch(plain(render()[1]), /scheduler only/);
  assert.match(incident, /Permit disabled yes, Jobs paused yes/);
  assert.match(incident, /Run Cancel All in the broker app.*I ran Cancel All/);
  assert.match(seen(render()[0]), /not proven yet that no order is open\. Check open orders in the broker app/);
  assert.match(incident, /Missing calls 1, Failed calls 2, Alerts today 3/);
  assert.match(incident, /2 pending, 1 failed, 1 overdue.*12 min/);
  assert.match(seen(render()[0]), /Alerts are overdue, so a warning may not reach you/);
  assert.match(seen(render()[0]), /1 planned run did not happen today.*2 runs failed today.*3 alerts were raised today/);
  assert.match(incident, /blocked.*submitted, cancel_requested, terminal, unknown.*PILOT_SMOKE_REVIEW/);
  assert.doesNotMatch(incident, /Request resume|Check zero now/);
  stop.confirmed_at = confirmedAt;
  stop.check = { ...phase, operation: "zero-check", kind: "emergency", request_id: checkId };
  await poll();
  full.controls.zero_check_pending = false;
  assert.match(plain(render()[0]), /Two checks after Cancel All found no open orders.*Sample 1.*working orders0.*Sample 2.*pending reservations0/);
  assert.doesNotMatch(plain(render()[0]), /Check zero now|00000000-0000/);
  full.controls.zero_check_pending = true;
  full.stops[0].check.samples[1].pending_reservations = null;
  full.stops[0].check.samples[1].reasons.pending_reservations = "LEASE_UNAVAILABLE";
  assert.match(plain(render()[0]), /no order is open.*Sample 2.*unknown, LEASE_UNAVAILABLE/);
  full.stops[0].request_id = crypto.randomUUID();
  full.monitor.counter_state = "read_failed";
  full.current = { ...full.current, source: "resume", permit: "may_be_enabled", jobs_paused: null };
  full.controls.permit = "may_be_enabled";
  const timeout = render()[0];
  assert.match(timeout, /role="alert"><strong>Stop not confirmed\. Act now: check the broker app, send a new stop here, or use the backup stop on GitHub/);
  assert.match(timeout, /https:\/\/github.com\/demo\/ops\/actions\/workflows\/pilot-stop.yml/);
  assert.match(plain(timeout), /Permit may be enabled.*Source resume.*Unknown\. The monitor could not read the call counts.*Historical snapshot/);
  assert.doesNotMatch(plain(timeout), /QIO stopped|Missing calls|LEASE_UNAVAILABLE/);
  stop.requested_at = "2030-01-08T14:57:01Z";
  assert.doesNotMatch(render()[0], /Stop not confirmed/);
  stop.requested_at = "2030-01-08T14:57:00Z";
  assert.match(render()[0], /Stop not confirmed/);
  stop.phase = "rejected";
  stop.workflow_run_id = null;
  assert.match(plain(render()[0]), /Stop not confirmed\. Act now.*Relay refused/);
  full.decisions[0] = { ...full.decisions[0], action: "reset-paper", result: "completed" };
  full.controls.awaiting = "registration";
  assert.match(plain(render()[0]), /Reset the broker PAPER account.*flat positions, cash/);
  // A lost receipt read, a lost summary and a full offline poll keep stop access.
  const assertFallback = html => {
    assert.match(html, />Pause<.*>Emergency stop<.*github.com\/demo\/ops\/actions\/workflows\/pilot-stop.yml/);
    assert.match(html, /Cannot confirm stop state\. If this is an emergency, run Cancel All in the broker app now/);
    assert.doesNotMatch(html, /Request resume|Reset PAPER|Check zero now|Reconcile reset/);
  };
  ops = null;
  await poll();
  assertFallback(render()[0]);
  services.paper.status = paper;
  paper.decisions[0].reason = "U" + "1".repeat(7);
  await poll();
  assert.match(render()[0], /State unknown\. It may still be trading/);
  assertFallback(render()[0]);
  assert.doesNotMatch(render()[0], /U[0-9]{7}/);
  globalThis.__api.getJson = async () => { throw Error("offline"); };
  await poll();
  assert.match(render()[1], /State unknown\. It may still be trading/);
  assertFallback(render()[1]);
  // A lost read, an undeployed service and an invalid record all reach the top bar as unknown, never as healthy.
  hooks.effects.at(-1).fn();
  assert.deepEqual(freshness, [{ kind: "failed", source: "pilot" }, { kind: "failed", source: "pilot" }]);
  globalThis.__api.getJson = async () => ({ ok: true, schema_version: "qsl.desk.pilot_status.v1", services: { paper: null, live: null },
    ops: { paper: { complete: true, stops: [{ ...stop, phase: "accepted", workflow_run_id: "123" }], decisions: [], latest_request_at: phase.requested_at },
      live: { complete: true, stops: [], latest_request_at: null } } });
  await poll();
  render();
  hooks.effects.at(-1).fn();
  assert.equal(freshness[0].data_status, "unavailable", "a stop on file without evidence blocks");
  assert.deepEqual(freshness[1], { kind: "failed", source: "pilot" });
  // Trading that never began is said plainly. The stop buttons stay, and any trace of a request ends the calm wording.
  const empty = { complete: true, stops: [], decisions: [], latest_request_at: null };
  const fresh = { ok: true, schema_version: "qsl.desk.pilot_status.v1", services: { paper: null, live: null }, unreported: ["live"], ops: { paper: empty, live: { ...empty } } };
  globalThis.__api.getJson = async () => fresh;
  await poll();
  const waiting = render()[1];
  assert.match(waiting, /Not started yet\. No trading program has ever reported here/);
  assert.match(waiting, />Pause<.*>Emergency stop</);
  assert.doesNotMatch(waiting, /Cannot confirm stop state|may still be trading/);
  hooks.effects.at(-1).fn();
  assert.deepEqual(freshness, [{ kind: "failed", source: "pilot" }, { kind: "read", data_status: "ready", age_seconds: null }]);
  for (const runtime of [null, { enabled: true }]) {
    fresh.ops.live.runtime = runtime;
    await poll();
    assert.match(render()[1], /State unknown\. It may still be trading/, "a stop switch on the server means that it began");
  }
  delete fresh.ops.live.runtime;
  fresh.ops.live.latest_request_at = phase.requested_at;
  await poll();
  assert.match(render()[1], /State unknown\. It may still be trading/);
  // An old report without an approved practice run is calm for PAPER, never for real money.
  const early = { generated_at: null, status: JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url))).services.paper };
  Object.assign(early.status, { stops: [], decisions: [], calls: [], stop: { last_kind: null, last_result: null, at: null } });
  Object.assign(early.status.run, { registered: false });
  early.generated_at = "2030-01-01T09:00:00Z";
  early.status.controls = { ...early.status.controls, as_of: early.generated_at, permit: "unknown", jobs: "unknown", resume_allowed: false,
    reset_allowed: false, reconcile_reset_allowed: false, cancel_all_required: false, open_emergency: false, zero_check_pending: false, awaiting: "registration" };
  fresh.services = { paper: early, live: { ...early } };
  fresh.unreported = [];
  await poll();
  assert.match(render()[0], /Not started yet\./);
  assert.match(render()[1], /State unknown\. It may still be trading/);
  fresh.ops.paper = { ...empty, latest_request_at: phase.requested_at };
  await poll();
  assert.match(render()[0], /State unknown\. It may still be trading/, "a newer request ends the calm wording");
  cleanup();
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
}

{
  const calls = [];
  const accepted = body => ({
    request_id: body.request_id ?? body.decision_id, service: body.service ?? "paper", kind: body.kind ?? "pause",
    stop_request_id: body.stop_request_id, operation: body.decision_id ? "open-resume" : "stop", phase: "accepted", workflow_run_id: "321",
  });
  const post = async (path, body) => {
    calls.push({ path, body });
    if (path.endsWith("/cancel-all")) return { ...body, confirmed_at: confirmedAt };
    if (path.endsWith("/zero-check")) return { ...accepted(body), request_id: body.request_id, check_id: body.check_id, operation: "zero-check" };
    const result = accepted(body);
    if (path.endsWith("/reconcile-reset")) return { ...result, operation: "reconcile-reset", kind: "emergency",
      reset_decision_id: body.reset_decision_id, cancel_all: body.cancel_all };
    if (path.endsWith("/register-capture")) return { ...result, operation: "register-capture" };
    if (path.endsWith("/reset-paper")) {
      const stop = calls.find(call => call.body.request_id === body.stop_request_id);
      return { ...result, operation: "reset-paper", kind: stop.body.kind, stop_request_id: body.stop_request_id, cancel_all: body.cancel_all };
    }
    return result;
  };
  const ops = { stops: [], decisions: [], complete: true, latest_request_at: null };
  const sample = phoneSummary(JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url))));
  const record = { generated_at: NOW, status: sample.services.paper };
  record.status.stops = [];
  function observeStop({ body }, latched) {
    ops.stops = [{ ...accepted(body), requested_at: NOW, confirmed_at: null, check: null }];
    ops.latest_request_at = NOW;
    record.status.stops = [{ request_id: body.request_id, kind: body.kind, result: "stopped", at: NOW, check: null }];
    Object.assign(record.status.controls, { as_of: NOW, resume_allowed: !latched, cancel_all_required: latched,
      open_emergency: latched, zero_check_pending: latched, awaiting: latched ? "reset" : "resume" });
  }
  const paper = pilotCard("paper", post, ops, record);
  assert.equal(paper.find("Request resume"), undefined);
  assert.equal(paper.find("Reset PAPER"), undefined);
  const emergency = paper.prompt("Emergency stop");
  assert.match(emergency.body, /Cancel All in the broker app now/);
  emergency.onCancel();
  assert.equal(calls.length, 0);
  await paper.prompt("Pause").onConfirm();
  assert.equal(calls[0].path, "/api/desk/pilot/stop");
  assert.equal(calls[0].body.service, "paper");
  assert.match(paper.text(), /Pause: Request sent\. Waiting for confirmation/);
  assert.doesNotMatch(paper.text(), /Run 321|[0-9a-f]{8}-[0-9a-f]{4}-/);
  assert.equal(paper.find("Request resume"), undefined, "POST response alone cannot enable resume");
  observeStop(calls[0], false);
  const resume = paper.prompt("Request resume");
  assert.match(resume.body, /decision PR.*Telegram.*GitHub app/);
  await resume.onConfirm();
  assert.equal(calls[1].path, "/api/desk/pilot/resume-paper");
  assert.equal(calls[1].body.stop_request_id, calls[0].body.request_id);
  assert.ok(calls[1].body.decision_id);
  assert.ok(pilotCard("paper", post, ops, record).find("Request resume"), "server records survive remount");

  const capture = paper.prompt("Capture registration");
  assert.match(capture.body, /Telegram card.*candidate summary.*decision PR.*GitHub app.*same market session/);
  await capture.onConfirm();
  assert.equal(calls[2].path, "/api/desk/pilot/register-capture");
  assert.deepEqual(Object.keys(calls[2].body), ["decision_id"]);
  assert.match(paper.text(), /Capture registration: Request sent\. The approval card/);
  await paper.prompt("Pause").onConfirm();
  observeStop(calls[3], false);
  const reset = paper.prompt("Reset PAPER");
  assert.match(reset.body, /Acceptance restarts\. Old run data stays\..*Cancel All in the broker app/);
  assert.equal(reset.confirmDisabled, false);
  await reset.onConfirm();
  assert.equal(calls[4].path, "/api/desk/pilot/reset-paper");
  assert.deepEqual(calls[4].body, { stop_request_id: calls[3].body.request_id, cancel_all: false, decision_id: calls[4].body.decision_id });
  assert.ok(calls[4].body.decision_id);
  assert.match(paper.text(), /Reset PAPER: Request sent\. The approval card/);
  await paper.prompt("Emergency stop").onConfirm();
  observeStop(calls[5], true);
  assert.equal(paper.find("Request resume"), undefined);
  const blocked = paper.prompt("Reset PAPER");
  assert.equal(blocked.confirmDisabled, true);
  assert.equal(paper.checkbox().required, true);
  assert.match(paper.html(), /<label><input type="checkbox"[^>]*required=""[^>]*\/> I ran Cancel All/);
  assert.match(paper.html(), /<button[^>]*disabled=""[^>]*>Reset PAPER<\/button>/);
  await blocked.onConfirm();
  assert.equal(calls.length, 6);
  paper.checkbox().onChange({ target: { checked: true } });
  paper.dialog().onCancel();
  assert.equal(paper.prompt("Reset PAPER").confirmDisabled, true);
  paper.checkbox().onChange({ target: { checked: true } });
  assert.equal(paper.dialog().confirmDisabled, false);
  assert.doesNotMatch(paper.html(), /<button[^>]*disabled=""[^>]*>Reset PAPER<\/button>/);
  await paper.dialog().onConfirm();
  assert.equal(calls[6].path, "/api/desk/pilot/reset-paper");
  assert.equal(calls[6].body.cancel_all, true);
  assert.equal(calls[6].body.stop_request_id, calls[5].body.request_id);
  assert.match(paper.text(), /Reset PAPER: Request sent\. The approval card/);

  await paper.find("I ran Cancel All").props.onClick();
  assert.deepEqual(calls[7], { path: "/api/desk/pilot/cancel-all", body: { request_id: calls[5].body.request_id } });
  assert.equal(paper.find("Check zero now"), undefined);
  ops.stops[0].confirmed_at = confirmedAt;
  const reloaded = pilotCard("paper", post, ops, record);
  await reloaded.find("Check zero now").props.onClick();
  assert.match(reloaded.text(), /Check zero now: Request sent/);
  assert.equal(calls[8].path, "/api/desk/pilot/zero-check");
  assert.equal(calls[8].body.request_id, calls[5].body.request_id);
  assert.notEqual(calls[8].body.check_id, calls[8].body.request_id);
  observeStop(calls[3], true);
  assert.equal(reloaded.find("Request resume"), undefined);
  assert.equal(reloaded.prompt("Reset PAPER").confirmDisabled, true);
  reloaded.dialog().onCancel();
  const original = crypto.randomUUID();
  ops.decisions = [{ operation: "reset-paper", request_id: original, phase: "unknown", requested_at: NOW, kind: "emergency" }];
  assert.equal(reloaded.find("Reconcile reset"), undefined);
  Object.assign(record.status.controls, { reconcile_reset_allowed: true, reset_allowed: false, awaiting: "reconcile" });
  const reconcile = reloaded.prompt("Reconcile reset");
  assert.ok(!reloaded.html().includes(original));
  assert.match(reconcile.body, /owner-approved once.*squash merge.*24 hours/);
  assert.equal(reconcile.confirmDisabled, true);
  reloaded.checkbox().onChange({ target: { checked: true } });
  await reloaded.dialog().onConfirm();
  assert.match(reloaded.text(), /Reconcile reset: Request sent/);
  assert.equal(calls[9].path, "/api/desk/pilot/reconcile-reset");
  assert.deepEqual(calls[9].body, { reset_decision_id: original, decision_id: calls[9].body.decision_id, cancel_all: true });
  assert.notEqual(calls[9].body.decision_id, original);
  const refused = pilotCard("paper", async () => { throw new mod.exports.HttpError(409, { error: "pilot_paper_stop_required" }); });
  await refused.prompt("Pause").onConfirm();
  assert.match(refused.text(), /Refused.*newer PAPER stop.*Refresh/);
  const live = pilotCard("live", post);
  const start = calls.length;
  await live.find("Pause").props.onClick();
  await live.find("Emergency stop").props.onClick();
  assert.deepEqual(calls.slice(start).map(({ body }) => [body.service, body.kind]), [["live", "pause"], ["live", "emergency"]]);
  assert.notEqual(calls[start].body.request_id, calls[start + 1].body.request_id);
  assert.match(live.text(), /Stop not confirmed\. Act now/);
  assert.equal(live.find("Request resume"), undefined);
  assert.equal(live.find("Reset PAPER"), undefined);
  assert.equal(live.find("Capture registration"), undefined);
  const waiting = Promise.withResolvers();
  const racing = pilotCard("paper", async (_, body) => {
    if (body.kind === "pause") await waiting.promise;
    return accepted(body);
  });
  const paused = racing.prompt("Pause").onConfirm();
  await racing.prompt("Emergency stop").onConfirm();
  waiting.resolve();
  await paused;
  assert.match(racing.text(), /Emergency stop: Request sent\. Waiting for confirmation/);
  assert.equal(racing.find("Request resume"), undefined);
  assert.equal(racing.find("Reset PAPER"), undefined, "wait for the server read");
  const uncertain = pilotCard("paper", async (_, body) => ({ ...accepted(body), phase: "unknown" }));
  await uncertain.prompt("Pause").onConfirm();
  assert.equal(uncertain.find("Request resume"), undefined);
  assert.equal(uncertain.find("Reset PAPER"), undefined);
}

// A legacy success cannot prove joint drain. Only fresh QIO evidence can finish a stop.
for (const service of ["paper", "live"]) {
  const sample = phoneSummary(JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url))));
  const status = sample.services.paper;
  const row = status.stops[0];
  const receipt = { request_id: stopId, operation: "stop", kind: "emergency", phase: "accepted",
    workflow_run_id: "123", requested_at: "2030-01-08T14:58:00Z", confirmed_at: null, check: null };
  const ops = { stops: [receipt], complete: true, latest_request_at: receipt.requested_at, decisions: [] };
  if (service === "live") {
    delete status.controls;
    ops.runtime = { service, enabled: false, request_id: stopId, kind: "emergency", stop_revision: 8 };
  }
  const record = { generated_at: sample.generated_at, status };
  const render = () => pilotCard(service, async () => assert.fail("unexpected command"), ops, record).text();
  const expect = label => {
    const text = render();
    assert.deepEqual(text.match(/Treat trading as possibly on until it is confirmed\.|An order that was already sent can still go through\.|Stopped\.|Stop not confirmed\. Act now/g), [label], text);
  };
  status.stops = [];
  expect("Treat trading as possibly on until it is confirmed.");
  receipt.phase = "unknown";
  expect("Stop not confirmed. Act now");
  receipt.phase = "accepted";
  status.stops = [row];
  expect("An order that was already sent can still go through.");
  for (const result of ["stop_unconfirmed", "not_confirmed"]) {
    status.stop.last_result = row.result = result;
    expect("Stop not confirmed. Act now");
  }
  status.stop.last_result = row.result = "draining";
  row.jobs_paused = null;
  row.settle_until = "2030-01-08T21:00:00Z";
  expect("An order that was already sent can still go through.");
  delete row.settle_until;
  status.stop.last_result = row.result = "stopped";
  row.runtime_revision = service === "live" ? 8 : null;
  expect("Stop not confirmed. Act now");
  row.jobs_paused = true;
  expect("Stopped.");
  if (service === "live") {
    ops.runtime.stop_revision++;
    expect("Stop not confirmed. Act now");
    ops.runtime.stop_revision--;
    ops.runtime.enabled = true;
    expect("Stop not confirmed. Act now");
    ops.runtime.enabled = false;
  }
  row.check.samples[1].working_orders = 1;
  expect("Stop not confirmed. Act now");
  row.check.samples[1].working_orders = 0;
  record.generated_at = "2030-01-08T14:30:00Z";
  assert.doesNotMatch(render(), /Stopped\./);
}

// Remount against producer controls. Receipt windows supply correlation only.
{
  const base = JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url)));
  const sample = phoneSummary(base);
  const { paper } = sample.services;
  const record = { generated_at: sample.generated_at, status: paper };
  const relay = { phase: "accepted", workflow_run_id: "987654321", requested_at: "2030-01-08T14:54:00Z" };
  const incident = { ...relay, request_id: stopId, operation: "stop", kind: "emergency", confirmed_at: confirmedAt,
    check: { ...relay, request_id: checkId, operation: "zero-check", kind: "emergency" } };
  const original = crypto.randomUUID();
  const reset = { ...relay, operation: "reset-paper", kind: "emergency", request_id: original };
  const ops = { latest_request_at: relay.requested_at, stops: [incident], complete: false, decisions: [reset] };
  const render = () => pilotCard("paper", async () => assert.fail("render cannot dispatch"), ops, record);
  const controls = paper.controls;
  // 2 and 7. The producer folded both copies of the stop before syncing.
  Object.assign(paper.stops[0], { result: "stop_unconfirmed", permit_generation: "765432109" });
  assert.match(render().text(), /Stop not confirmed\. Act now/);
  for (const token of [original, stopId, checkId, "987654321", "765432109"]) assert.ok(!render().html().includes(token));

  // 4. A manual check can finish after the stop drops out of the three rows.
  paper.stops = [1, 2, 3].map(() => ({ ...paper.stops[0], request_id: crypto.randomUUID(),
    at: "2030-01-08T14:58:00Z", kind: "pause", result: "stopped", check: null }));
  controls.zero_check_pending = true;
  assert.ok(render().find("Check zero now"));
  controls.zero_check_pending = false;
  assert.doesNotMatch(render().text(), /Stop not confirmed|not proven yet|Check zero now|Two checks after/);
  assert.match(render().text(), /No pending zero check/);
  // 5. Neither the old emergency receipt nor the five latest decisions can relatch a retired run.
  paper.decisions = Array(5).fill(paper.decisions[0]);
  Object.assign(controls, { open_emergency: false, cancel_all_required: false, resume_allowed: true, awaiting: "resume" });
  assert.ok(render().find("Request resume"));
  assert.equal(render().prompt("Reset PAPER").confirmDisabled, false);
  incident.check = null;
  paper.stops = paper.stops.slice(0, 1);
  assert.doesNotMatch(render().text(), /emergency stop is still open|Run Cancel All|Stop not confirmed/);

  // 1. A newer request remains pending after remount, even outside the displayed receipt windows.
  ops.latest_request_at = "2030-01-08T14:59:00.000000001Z";
  const pending = render();
  assert.match(pending.text(), /Stop not confirmed.*Last known data is from.*A newer request is still being processed\. Treat trading as possibly on.*Jobs unknown/);
  assert.doesNotMatch(pending.text(), /Permit disabled|Jobs paused|Request resume|Reset PAPER/);
  assert.ok(pending.find("Pause") && pending.find("Emergency stop"));
  ops.latest_request_at = "2030-01-08T14:40:00Z";
  record.generated_at = "2030-01-08T14:44:59Z";
  assert.match(render().text(), /Stop not confirmed.*Last known data is from.*The data is old/);
  assert.doesNotMatch(render().text(), /Request resume|Reset PAPER|Permit disabled/);
  record.generated_at = NOW;
  controls.as_of = "2030-01-08T14:44:59Z";
  assert.equal(render().find("Request resume"), undefined);
  controls.as_of = NOW;
  Object.assign(controls, { resume_allowed: false, reset_allowed: false, reconcile_reset_allowed: true,
    open_emergency: true, cancel_all_required: true, zero_check_pending: true, awaiting: "reconcile" });
  // 6. A missing final result must still be reviewable for either relay phase.
  for (const phase of ["accepted", "reserved"]) {
    reset.phase = phase;
    reset.workflow_run_id = phase === "accepted" ? relay.workflow_run_id : null;
    const card = render();
    assert.equal(card.prompt("Reconcile reset").confirmDisabled, true);
    assert.ok(!card.html().includes(original));
  }
  ops.latest_request_at = "2030-01-08T15:00:01Z";
  assert.doesNotMatch(render().text(), /Reconcile reset|Check zero now/);
  assert.match(render().text(), /A newer request is still being processed/);
  delete paper.controls;
  assert.doesNotMatch(render().text(), /Request resume|Reset PAPER|Reconcile reset|Check zero now/);
}

// Folding: healthy evidence is one click away. A problem, an unknown or a next step never is.
{
  const base = phoneSummary(JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url))));
  const quietDelivery = { pending: 0, failed: 0, oldest_pending_seconds: null, overdue: 0 };
  const healthy = () => {
    const status = structuredClone(base.services.paper);
    Object.assign(status.controls, { permit: "enabled", jobs: "enabled", cancel_all_required: false, open_emergency: false, awaiting: null });
    Object.assign(status.current, { source: "snapshot", permit: "enabled", jobs_paused: false, snapshot_historical: false });
    Object.assign(status.snapshot, { sampled_at: base.generated_at, reasons: {} });
    Object.assign(status.snapshot.fields, { unknown_attempts: 0, unresolved_attempts: 0, daily_locked: false, cumulative_locked: false, review_required: false });
    Object.assign(status.monitor, { missing_calls: 0, failed_calls: 0, alerts_today: 0, delivery: quietDelivery });
    status.calls = [{ at: "2030-01-08T14:55:00Z", outcome: "completed", reasons: [], orders: ["terminal"] },
      { at: "2030-01-08T14:50:00Z", outcome: "blocked", reasons: ["PILOT_QUOTE_TIME"], orders: ["terminal"] }];
    return Object.assign(status, { stops: [] });
  };
  const view = (change = () => {}, stops = []) => {
    const status = healthy();
    change(status);
    const html = pilotCard("paper", async () => assert.fail("render cannot dispatch"),
      { latest_request_at: null, stops, complete: true, decisions: [] }, { generated_at: base.generated_at, status }).html();
    assert.doesNotMatch(html, /<details[^>]* open/);
    return { seen: seen(html), all: plain(html) };
  };
  const calm = view();
  assert.match(calm.seen, /Running, but something needs a look\.Last checked 1 min ago\..*The trading approval ends in 14 days/);
  const quiet = view(status => { status.approval.days_left = 60; });
  assert.match(quiet.seen, /Running normally\.Last checked 1 min ago\./);
  assert.doesNotMatch(quiet.seen, /Permit|Jobs|Relay|Alert delivery|Monitor|Registration|Could not be checked|Working orders|PILOT_|\d{4}-\d\d-\d\dT/);
  assert.match(quiet.all, /Permit enabled, Jobs enabled/);
  assert.match(calm.all, /Monitor.*Recent calls \(2\).*PILOT_QUOTE_TIME.*Recent decisions \(2\).*Working orders3/);
  assert.match(calm.all, /Missing calls 0, Failed calls 0, Alerts today 0/);
  const partial = view(status => {
    Object.assign(status.monitor, { counter_state: "read_failed", missing_calls: null, failed_calls: null, alerts_today: null });
    status.decisions_complete = false;
    status.run.awaiting = null;
    Object.assign(status.controls, { permit: "may_be_enabled", jobs: "unknown" });
  });
  assert.match(partial.seen, /State unknown.*Could not be checked: today.*s runs\. Check the broker app/);
  assert.match(partial.all, /Unknown\. The monitor could not read the call counts/);
  assert.doesNotMatch(partial.all, /Missing calls|Failed calls|Alerts today/);
  assert.match(partial.seen, /The list of requests is incomplete, so the next step is not known/);
  assert.match(partial.all, /register, completed/);
  assert.doesNotMatch(partial.all, /Awaiting resume|Request resume/);
  const call = (outcome, reasons, orders = ["terminal"], at = "2030-01-08T14:50:00Z") => status => { status.calls[1] = { at, outcome, reasons, orders }; };
  const cases = [
    [call("blocked", ["PILOT_SMOKE_REVIEW"]), /The one-share test order.*Check the broker app.*\(10 min ago\)/],
    [call("completed", [], ["submitted", "unknown"]), /could not confirm what happened to an order\. Check open orders/],
    [call("error", []), /A run ended with a problem\. Check today.*s orders/], [call("unknown", []), /A run ended with a problem/], [call("blocked", []), /A run ended with a problem/],
    [status => { status.calls = []; }, /Could not be checked: recent runs/],
    [status => { status.snapshot.fields.daily_locked = true; }, /The daily loss limit was reached/],
    [status => { status.snapshot.fields.cumulative_locked = true; }, /The total loss limit was reached/],
    [status => { status.snapshot.fields.review_required = true; }, /The records need a review/],
    [status => { status.snapshot.fields.unresolved_attempts = 2; }, /2 orders have no confirmed result\. Check open orders/],
    [status => { status.snapshot.fields.working_orders = null; status.snapshot.reasons.working_orders = "READ_FAILED"; }, /Could not be checked: parts of the account records/],
    [status => { status.monitor.failed_calls = 1; }, /1 run failed today/],
    [status => { delete status.monitor.delivery; }, /Could not be checked: whether alerts reach you/],
    [status => { status.monitor.delivery = { ...quietDelivery, pending: 1 }; }, /Could not be checked: how long alerts have been waiting/],
    [status => { status.monitor.delivery = { ...quietDelivery, pending: 1, oldest_pending_seconds: 600 }; }, /Alerts are overdue/],
    [status => { status.monitor.delivery = { ...quietDelivery, failed: 1 }; }, /1 alert could not be delivered/],
    [status => { status.approval.days_left = 0; }, /The trading approval ends today/],
    [status => { status.approval.days_left = -1; }, /The trading approval has expired/],
    [status => { status.approval.days_left = null; }, /Could not be checked: how long the trading approval lasts/],
    [status => { status.run.registered = null; }, /Could not be checked: the registration/],
    [status => { status.stop.last_result = "stop_unconfirmed"; }, /The last emergency stop is not confirmed/],
    [status => { status.decisions[1].result = "unknown"; }, /The result of the registration request is not known\. Check it on GitHub before you ask again/],
    [status => { status.decisions[0].result = "opened"; }, /The resume request waits for your approval\. Open the card in the GitHub Telegram bot/],
  ];
  for (const [change] of cases) {
    const text = view(status => { status.approval.days_left = 60; change(status); }).seen;
    assert.doesNotMatch(text, /Running normally/, "a problem or an unknown never reads as healthy");
  }
  for (const permit of ["unknown", "may_be_enabled"]) assert.match(view(status => { status.controls.permit = permit; }).seen, /State unknown\. It may still be trading/);
  assert.match(view(status => { status.controls.jobs = "mixed"; }).seen, /State unknown/);
  assert.match(view(status => { status.monitor.counter_state = "not_checked"; }).seen, /No run was due today, so none was checked/);
  for (const [change, expected] of cases) assert.match(view(change).seen, expected);
  const same = view(status => { status.calls = [55, 50, 45].map(minute => ({ at: `2030-01-08T14:${minute}:00Z`, outcome: "blocked", reasons: ["PILOT_SMOKE_REVIEW"], orders: ["terminal"] })); });
  assert.match(same.seen, /\(5 min ago, 3 times\)/);
  assert.equal(same.seen.match(/The one-share test order/g).length, 1);
  const stop = { request_id: stopId, operation: "stop", kind: "emergency", phase: "accepted", workflow_run_id: "123",
    requested_at: "2030-01-08T14:50:00Z", confirmed_at: null, check: null };
  assert.match(view(undefined, [stop]).seen, /Stop not confirmed.*Run Cancel All in the broker app.*I ran Cancel All/);
  const unread = view(status => { status.stops = [{ ...base.services.paper.stops[0], jobs_paused: null }]; }, [stop]);
  assert.match(unread.seen, /The emergency stop is not complete: planned runs may still start\. Check the broker app/);
  assert.match(unread.all, /Permit disabled yes, Jobs paused unknown/);
  // Stale evidence keeps the unconfirmed Cancel All on screen. Only a current closed emergency retires it.
  const readBack = status => { status.stops = [base.services.paper.stops[0]]; };
  const stale = view(status => { readBack(status); status.controls.as_of = "2030-01-08T14:40:00Z"; }, [stop]);
  assert.match(stale.seen, /Stop not confirmed.*Run Cancel All in the broker app.*I ran Cancel All/);
  assert.doesNotMatch(view(status => { readBack(status); status.controls.as_of = "2030-01-08T14:40:00Z"; }, [{ ...stop, confirmed_at: confirmedAt }]).seen, /Run Cancel All/);
  const newer = [56, 57, 58].map(minute => ({ ...base.services.paper.stops[0], request_id: crypto.randomUUID(), kind: "pause", check: null, at: `2030-01-08T14:${minute}:00Z` }));
  const outside = open => view(status => { status.stops = newer; status.controls.open_emergency = open; }, [stop]).seen;
  assert.match(outside(true), /Run Cancel All in the broker app/);
  assert.doesNotMatch(outside(false), /Run Cancel All/);
}

// The verification session sees the same card. Every command is disabled and cannot dispatch.
{
  const base = phoneSummary(JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url))));
  const status = base.services.paper;
  Object.assign(status.controls, { resume_allowed: true, reset_allowed: true, zero_check_pending: true });
  const stop = { request_id: stopId, operation: "stop", kind: "emergency", phase: "accepted", workflow_run_id: "123",
    requested_at: "2030-01-08T14:54:00Z", confirmed_at: null, check: null };
  const ops = { latest_request_at: null, stops: [stop], complete: true, decisions: [] };
  const card = readOnly => pilotCard("paper", async () => assert.fail("read-only cannot dispatch"), ops, { generated_at: base.generated_at, status }, readOnly);
  const viewer = card(true);
  for (const label of ["Pause", "Emergency stop", "Request resume", "Reset PAPER", "Capture registration", "I ran Cancel All"]) {
    assert.equal(viewer.find(label).props.disabled, true, label);
    assert.ok(!card(false).find(label).props.disabled, label);
  }
  await viewer.find("I ran Cancel All").props.onClick();
  await viewer.prompt("Emergency stop").onConfirm();
  assert.match(viewer.text(), /Read-only verification, commands disabled.*Permit disabled, Jobs paused/);
  assert.doesNotMatch(card(false).text(), /Read-only verification/);
}

console.log("console_desk_pilot_wiring_validation: PASS");

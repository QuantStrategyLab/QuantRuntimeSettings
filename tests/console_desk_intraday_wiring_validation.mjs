// The intraday part of the PAPER card: its state, its pause and its resume request.
import { phoneSummary } from "./helpers/pilot-phone.mjs";
import { pilotCard, seen } from "./helpers/pilot-card.mjs";
import { readFileSync, assert } from "./helpers/desk-home-harness.mjs";

// The intraday part reports with PAPER and has its own pause. What is missing, old or unproven never reads as running.
{
  const base = phoneSummary(JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url))));
  const pauseId = "00000000-0000-4000-8000-00000000000a";
  const SAMPLED = "2030-01-08T14:59:00Z";
  const report = own => ({ mode: "paper", state: "held", paused: false, stop_request_id: null, sampled_at: SAMPLED, generated_at: SAMPLED,
    position_value: 812.4, today: 6.35, since_start: -14.2, last_problem: null,
    last_trade: { at: "2030-01-08T14:50:00Z", symbol: "DEMO", side: "buy", quantity: 10, price: 81.24 }, ...own });
  const paused = own => report({ state: "stopped", paused: true, stop_request_id: pauseId, ...own });
  const receipt = own => ({ request_id: pauseId, operation: "stop", kind: "pause", phase: "accepted", workflow_run_id: "123",
    requested_at: "2030-01-08T14:50:00Z", confirmed_at: null, check: null, ...own });
  const requests = own => ({ stops: [], decisions: [], complete: true, latest_request_at: null, ...own });
  const none = async () => assert.fail("unexpected command");
  const card = (intraday, { ops = requests(), post = none, readOnly, ...extra } = {}) => {
    const status = structuredClone(base.services.paper);
    if (intraday !== undefined) status.intraday = intraday;
    return pilotCard("paper", post, requests(), { generated_at: base.generated_at, status }, readOnly, { intradayOps: ops, ...extra });
  };
  const part = ui => { const html = ui.html(); return html.slice(html.indexOf("mrd-pilot-part")); };
  const text = (...args) => seen(part(card(...args)));

  const running = text(report());
  assert.match(running, /Running normally\.Last checked 1 min ago\..*Today\+6\.35Since start−14\.20Last tradeBought 10 DEMO at 81\.24/);
  assert.doesNotMatch(running, /Test mode|Request resume|Emergency/);
  assert.match(text(report({ state: "closing" })), /Closing its position/);
  assert.match(text(report({ mode: "shadow" })), /Records only.*Test mode: it only records and places no orders/);
  assert.match(text(report({ last_problem: "Order attempt unresolved" })), /Running, but something needs a look.*An order has no confirmed result\. Check open orders/);
  assert.match(text(report({ last_problem: "Job progress stopped" })), /State unknown\. It may still be trading.*It stopped reporting/);
  assert.match(text(report({ state: "stopped" })), /Stopped by itself/);
  for (const own of [{ state: "review" }, { state: "something_new" }, { paused: null }, { sampled_at: null }]) assert.match(text(report(own)), /State unknown/, JSON.stringify(own));

  // Missing values stay missing.
  assert.match(text(undefined), /Not reported yet/);
  assert.match(text(null), /Cannot be read right now\. It may still be trading/);
  assert.match(text(report({ today: null, since_start: null, last_trade: null })), /TodayNot reportedSince startNot reportedLast tradeNone reported/);
  for (const intraday of [undefined, null]) assert.doesNotMatch(text(intraday), /Running|0\.00|Today/);
  // An older Worker without intraday requests: the state cannot be proven, PAPER itself is untouched.
  const older = card(report(), { ops: undefined });
  assert.match(seen(part(card(report(), { intradayOps: undefined }))), /State unknown/);
  assert.ok(older.find("Emergency stop"));
  assert.match(text(report(), { masked: true }), /Today••••Since start••••Last tradeBought DEMO at/);
  assert.doesNotMatch(card(report(), { masked: true }).html(), /812\.4|6\.35|14\.2/);

  // An old sample is stale inside the session and normal outside it.
  const old = report({ sampled_at: "2030-01-08T14:44:00Z", generated_at: "2030-01-08T14:44:00Z" });
  assert.match(text(old), /State unknown/);
  const friday = report({ sampled_at: "2030-01-04T21:09:00Z", generated_at: "2030-01-04T21:09:00Z" });
  const evening = own => {
    const status = { ...structuredClone(base.services.paper), intraday: friday };
    return seen(part(pilotCard("paper", none, requests(), { generated_at: own, status }, false, { intradayOps: requests(), nowIso: own, session: "closed" })));
  };
  for (const at of ["2030-01-05T15:00:00Z", "2030-01-07T14:18:00Z"]) assert.match(evening(at), /Running normally.*On 4 Jan/, at);
  assert.match(text(friday), /State unknown/, "nothing since the last session although this one is open");

  // The pause: asked first, told that it closes the position, confirmed only by a later report.
  const calls = [];
  const post = async (path, body) => {
    calls.push({ path, body });
    return { ...body, request_id: body.request_id ?? body.decision_id, operation: body.kind ? "stop" : "open-resume", phase: "accepted", workflow_run_id: "321" };
  };
  const ui = card(report(), { post });
  assert.equal(ui.findAll("Emergency stop").length, 1, "the intraday part has no emergency stop");
  ui.findAll("Pause")[1].props.onClick();
  assert.match(ui.dialog().body, /closes its own position/);
  assert.equal(calls.length, 0);
  await ui.dialog().onConfirm();
  assert.equal(calls[0].path, "/api/desk/pilot/stop");
  assert.deepEqual(calls[0].body, { service: "intraday", kind: "pause", request_id: calls[0].body.request_id });
  assert.match(seen(part(ui)), /Pausing, not finished yet.*Pause: Request sent\. Waiting for confirmation/);
  const failing = card(report(), { post: async () => { throw new Error("network"); } });
  failing.findAll("Pause")[1].props.onClick();
  await failing.dialog().onConfirm();
  assert.match(part(failing), /role="alert"><strong>Pause not confirmed\. Act now[\s\S]*pilot-stop\.yml/);

  const stops = own => requests({ stops: [receipt(own)] });
  assert.match(text(paused({ state: "closing" }), { ops: stops() }), /Pausing, not finished yet\. It is closing its position/);
  assert.match(text(report({ sampled_at: "2030-01-08T14:49:00Z", generated_at: "2030-01-08T14:49:00Z" }), { ops: stops() }), /Pause not confirmed\. Act now/);
  assert.match(text(report(), { ops: stops() }), /Pause not confirmed\. Act now/, "still on after the pause");
  assert.match(text(report(), { ops: stops({ phase: "rejected", workflow_run_id: null }) }), /Running normally/, "a refused pause changes nothing");

  // Resume: offered only for a proven pause, for the newest pause, and never twice.
  const answer = own => ({ request_id: "00000000-0000-4000-8000-00000000000b", operation: "open-resume", kind: "pause", phase: "accepted",
    workflow_run_id: "123", requested_at: "2030-01-08T14:55:00Z", ...own });
  for (const ops of [stops(), requests()]) {
    const off = card(paused(), { ops, post });
    assert.match(seen(part(off)), /Paused\. It holds no position.*Request resume/);
    off.findAll("Request resume").at(-1).props.onClick();
    assert.match(off.dialog().body, /approval card in the GitHub Telegram bot/);
    await off.dialog().onConfirm();
    const { path, body } = calls.at(-1);
    assert.equal(path, "/api/desk/pilot/resume-paper");
    assert.deepEqual(body, { service: "intraday", decision_id: body.decision_id, stop_request_id: pauseId });
    assert.match(seen(part(off)), /The approval card arrives in the GitHub Telegram bot/);
  }
  for (const ui of [card(report()), card(paused({ state: "closing" }), { ops: stops() }), card(null, { ops: stops() }), card(paused(), { ops: undefined, intradayOps: undefined })]) {
    assert.doesNotMatch(part(ui), />Request resume</);
  }
  const waiting = requests({ stops: [receipt()], decisions: [answer()] });
  assert.match(text(paused(), { ops: waiting }), /Resume requested 5 min ago\. The approval card waits in the GitHub Telegram bot/);
  assert.doesNotMatch(text(paused(), { ops: waiting }), /Request resume/);
  assert.match(text(paused(), { ops: requests({ stops: [receipt()], decisions: [answer({ phase: "rejected", workflow_run_id: null })] }) }), /Request resume/);
  assert.match(text(report(), { ops: waiting }), /Running normally/, "an approved resume after the pause");
  assert.ok(!part(card(paused(), { ops: waiting })).includes(pauseId), "no request id on the page");
  // The read-only session can see everything and send nothing.
  const viewer = card(paused(), { ops: stops(), readOnly: true });
  for (const label of ["Pause", "Request resume"]) assert.equal(viewer.findAll(label).at(-1).props.disabled, true);
}

console.log("console_desk_intraday_wiring_validation: PASS");

import assert from "node:assert/strict";
import { __test } from "../web/strategy-switch-console/worker.js";
import { utcInstant } from "../web/strategy-switch-console/application/desk/n1.js";
import { deskOverviewResponse } from "../web/strategy-switch-console/application/desk/overview.js";
import { deskRibbonResponse, nextScheduledRun, ribbonBusinessDates, ribbonDate } from "../web/strategy-switch-console/application/desk/ribbon.js";
import { NOW, world, get, body, conforms } from "./desk-n1-fixtures.mjs";

// ---------------------------------------------------------------- S2 #6: next scheduled observation (option 1/1a)
{
  const today = "2030-01-08";
  const accts = [{ platform: "firstrade", key: "fake-0", target_id: "firstrade/target0" }, { platform: "firstrade", key: "fake-1", target_id: "firstrade/target1" }];
  const schedule = (next_due_at, extra = {}) => ({ state: "not_due", business_date: today, timezone: "America/New_York", next_due_at, ...extra });
  const row = (key, next, extra = {}) => ({ platform: "firstrade", account_alias: key, status: "ok", completeness: "complete", unavailable_reason: null,
    as_of: "2030-01-08T14:30:00Z", read_error_codes: [], runs: [], schedule: typeof next === "object" && next !== null ? next : schedule(next), ...extra });
  const next = (rows) => nextScheduledRun({ summary: { accounts: rows }, accounts: accts, businessDate: today, now: NOW });
  // Every account has a future candidate: known earliest, with the oldest stored observation.
  const both = next([row("fake-0", "2030-01-08T20:55:00Z"), row("fake-1", "2030-01-08T19:30:00Z", { as_of: "2030-01-08T14:00:00Z" })]);
  assert.deepEqual([both.status, both.value, both.observed_at, both.coverage.state], ["known",
    { target_id: "firstrade/target1", kind: "scheduled_run", due_at: "2030-01-08T19:30:00Z" }, "2030-01-08T14:00:00Z", "complete"]);
  // An offset is honoured: 14:20-05:00 is 19:20Z, earlier than 19:30Z.
  const offset = next([row("fake-0", "2030-01-08T14:20:00-05:00"), row("fake-1", "2030-01-08T19:30:00Z")]);
  assert.deepEqual([offset.value.target_id, offset.value.due_at], ["firstrade/target0", "2030-01-08T19:20:00Z"]);
  // A time already past at request time is not an upcoming run (valid for its observation, expired now).
  const expired = next([row("fake-0", "2030-01-08T14:45:00Z"), row("fake-1", "2030-01-08T19:30:00Z")]);
  assert.equal(expired.status, "partial", "an expired candidate leaves coverage incomplete");
  assert.deepEqual([expired.value.target_id, expired.coverage.included, expired.coverage.total], ["firstrade/target1", 1, 2]);
  const exactlyNow = next([row("fake-0", utcInstant(NOW)), row("fake-1", utcInstant(NOW))]);
  assert.deepEqual([exactlyNow.status, exactlyNow.reason], ["unknown", "source_unavailable"], "due exactly now is not upcoming");
  // Partial account coverage: earliest observed candidate, partial, never known.
  const half = next([row("fake-0", "2030-01-08T20:55:00Z")]);
  assert.deepEqual([half.status, half.coverage.state, half.coverage.reasons], ["partial", "partial", ["coverage_incomplete"]]);
  // Stale complete records: stale with their age.
  const staleBoth = next([row("fake-0", "2030-01-08T20:55:00Z", { status: "stale", as_of: "2030-01-07T00:00:00Z" }), row("fake-1", "2030-01-08T19:30:00Z")]);
  assert.deepEqual([staleBoth.status, staleBoth.age_seconds, staleBoth.observed_at], ["stale", 54000 + 86400, "2030-01-07T00:00:00Z"]);
  // Missing, null, conflicting, disabled, unevaluable, schedule-unverified, wrong day: unknown, never "no run".
  const cases = {
    "null next due": [row("fake-0", null), row("fake-1", null)],
    "no schedule field (legacy summary)": [row("fake-0", null, { schedule: undefined }), row("fake-1", null, { schedule: null })],
    "unevaluable": [row("fake-0", schedule("2030-01-08T20:55:00Z", { state: "unevaluable" })), row("fake-1", schedule("2030-01-08T20:55:00Z", { state: "unevaluable" }))],
    "schedule unverified": [row("fake-0", "2030-01-08T20:55:00Z", { read_error_codes: ["schedule_unverified"] }), row("fake-1", "2030-01-08T20:55:00Z", { read_error_codes: ["target_disabled"] })],
    "binding conflict": [row("fake-0", "2030-01-08T20:55:00Z", { status: "partial", completeness: null, unavailable_reason: "runtime_daily_binding_conflict", as_of: null }),
      row("fake-1", "2030-01-08T20:55:00Z", { status: "not_connected", completeness: null, as_of: null })],
    "duplicate rows": [row("fake-0", "2030-01-08T20:55:00Z"), row("fake-0", "2030-01-08T21:55:00Z"), row("fake-1", "2030-01-08T20:55:00Z", { status: "no_data", completeness: null, as_of: null })],
    "previous NY business day": [row("fake-0", schedule("2030-01-08T20:55:00Z", { business_date: "2030-01-07" })), row("fake-1", schedule("2030-01-08T20:55:00Z", { timezone: "UTC" }))],
    "unparseable instant": [row("fake-0", "2030-01-08T20:55:00"), row("fake-1", "tomorrow")],
  };
  // Review B1: instants keep nonzero milliseconds, so ordering is chronological, never lexical.
  // "19:30:00.500Z" sorts before "19:30:00Z" as a string but is the later instant.
  for (const rows of [[row("fake-0", "2030-01-08T19:30:00Z"), row("fake-1", "2030-01-08T19:30:00.500Z")],
    [row("fake-1", "2030-01-08T19:30:00.500Z"), row("fake-0", "2030-01-08T19:30:00Z")]]) {
    const whole = next(rows);
    assert.deepEqual([whole.status, whole.value], ["known", { target_id: "firstrade/target0", kind: "scheduled_run", due_at: "2030-01-08T19:30:00Z" }],
      "known: the whole second beats the later fractional instant regardless of row order");
  }
  const fractionalFirst = next([row("fake-0", "2030-01-08T19:30:00.500Z"), row("fake-1", "2030-01-08T19:30:00.250Z")]);
  assert.deepEqual([fractionalFirst.value.target_id, fractionalFirst.value.due_at], ["firstrade/target1", "2030-01-08T19:30:00.250Z"]);
  const accts3 = [...accts, { platform: "firstrade", key: "fake-2", target_id: "firstrade/target2" }];
  const partialFraction = nextScheduledRun({ summary: { accounts: [row("fake-0", "2030-01-08T19:30:00Z"), row("fake-1", "2030-01-08T19:30:00.500Z")] },
    accounts: accts3, businessDate: today, now: NOW });
  assert.deepEqual([partialFraction.status, partialFraction.value.target_id, partialFraction.value.due_at, partialFraction.coverage.included, partialFraction.coverage.total],
    ["partial", "firstrade/target0", "2030-01-08T19:30:00Z", 2, 3], "partial: the same chronological earliest candidate");
  // Equal instants, however written, fall back to the target id only then.
  const tie = next([row("fake-1", "2030-01-08T19:30:00.000Z"), row("fake-0", "2030-01-08T14:30:00-05:00")]);
  assert.deepEqual([tie.status, tie.value.target_id, tie.value.due_at], ["known", "firstrade/target0", "2030-01-08T19:30:00Z"]);
  const fractionTie = next([row("fake-1", "2030-01-08T19:30:00.500Z"), row("fake-0", "2030-01-08T14:30:00.5-05:00")]);
  assert.deepEqual([fractionTie.value.target_id, fractionTie.value.due_at], ["firstrade/target0", "2030-01-08T19:30:00.500Z"]);
  // A fractional offset instant is still normalized to UTC before ordering.
  const fractionOffset = next([row("fake-0", "2030-01-08T14:29:59.750-05:00"), row("fake-1", "2030-01-08T19:30:00Z")]);
  assert.deepEqual([fractionOffset.value.target_id, fractionOffset.value.due_at], ["firstrade/target0", "2030-01-08T19:29:59.750Z"]);
  // Past-time rejection keeps millisecond precision at the request instant.
  const subSecond = next([row("fake-0", "2030-01-08T14:59:59.999Z"), row("fake-1", "2030-01-08T15:00:00.001Z")]);
  assert.deepEqual([subSecond.status, subSecond.value.target_id, subSecond.value.due_at, subSecond.coverage.included], ["partial", "firstrade/target1", "2030-01-08T15:00:00.001Z", 1]);
  // The oldest stored observation is chosen chronologically too.
  const oldest = next([row("fake-0", "2030-01-08T20:55:00Z", { as_of: "2030-01-08T14:00:00.500Z" }), row("fake-1", "2030-01-08T19:30:00Z", { as_of: "2030-01-08T14:00:00Z" })]);
  assert.deepEqual([oldest.status, oldest.observed_at], ["known", "2030-01-08T14:00:00Z"]);
  const oldestFraction = next([row("fake-0", "2030-01-08T20:55:00Z", { as_of: "2030-01-08T14:00:00Z" }), row("fake-1", "2030-01-08T19:30:00Z", { as_of: "2030-01-08T13:59:59.900Z" })]);
  assert.equal(oldestFraction.observed_at, "2030-01-08T13:59:59.900Z");
  for (const [label, rows] of Object.entries(cases)) {
    const read = next(rows);
    assert.equal(read.status, "unknown", `${label}: unknown`);
    assert.equal("value" in read, false, `${label}: an unknown read carries no value, so no "no next run"`);
    assert.notEqual(read.coverage.state, "verified_empty", `${label}: null never proves no future run`);
  }
  const incompleteRows = [row("fake-0", "2030-01-08T20:55:00Z", { status: "partial", completeness: "incomplete" }), row("fake-1", "2030-01-08T20:55:00Z", { status: "partial", completeness: "incomplete" })];
  assert.equal(next(incompleteRows).reason, "coverage_incomplete", "an incomplete record's schedule is not trusted");
  assert.equal(next([{ ...row("fake-0", null), status: "read_failed" }, row("fake-1", null)]).reason, "read_failed");
  assert.equal(nextScheduledRun({ summary: null, accounts: accts, businessDate: today, now: NOW }).reason, "read_failed");

  // Route: only today's NY business-day read opts in; the same number of reads is made.
  const scheduled = { date: today, accounts: [row("fake-0", "2030-01-08T20:55:00Z"), row("fake-1", "2030-01-08T19:30:00Z")] };
  const scheduledWorld = world({ summaries: { [today]: scheduled } });
  const ribbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), scheduledWorld.env, scheduledWorld.deps));
  conforms("ribbon", ribbon);
  assert.deepEqual([ribbon.next_run.status, ribbon.next_run.value.due_at, ribbon.next_run.value.target_id], ["known", "2030-01-08T19:30:00Z", "firstrade/target1"]);
  assert.deepEqual(scheduledWorld.calls.filter(call => /^(runtime|options):/.test(call)),
    ["runtime:2030-01-07", "runtime:2030-01-08", 'options:2030-01-08:{"schedule":true}'], "one read per business day; only today opts in");
  const partialWorld = world({ summaries: { [today]: { date: today, accounts: [row("fake-0", "2030-01-08T20:55:00Z")] } } });
  const partialRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), partialWorld.env, partialWorld.deps));
  conforms("ribbon", partialRibbon);
  assert.equal(partialRibbon.next_run.status, "partial");
  // Route, B1: the fractional-second case keeps one read per business day and the chronological earliest.
  const fractionalWorld = world({ summaries: { [today]: { date: today, accounts: [row("fake-0", "2030-01-08T19:30:00Z"), row("fake-1", "2030-01-08T19:30:00.500Z")] } } });
  const fractionalRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), fractionalWorld.env, fractionalWorld.deps));
  conforms("ribbon", fractionalRibbon);
  assert.deepEqual([fractionalRibbon.next_run.status, fractionalRibbon.next_run.value.due_at, fractionalRibbon.next_run.value.target_id], ["known", "2030-01-08T19:30:00Z", "firstrade/target0"]);
  assert.deepEqual(fractionalWorld.calls.filter(call => /^(runtime|options):/.test(call)),
    ["runtime:2030-01-07", "runtime:2030-01-08", 'options:2030-01-08:{"schedule":true}'], "fractional instants add no read");
  const pastWorld = world({ summaries: { [today]: scheduled } });
  const pastDay = await body(await deskRibbonResponse(get("/api/desk/ribbon?date=2030-01-06"), pastWorld.env, pastWorld.deps));
  conforms("ribbon", pastDay);
  assert.equal(pastDay.next_run.status, "unknown", "a past UTC day does not read today's schedule");
  assert.equal(pastWorld.calls.some(call => call.startsWith("options:")), false, "and makes no opt-in read");
  // Item 5 boundary: before NY midnight, yesterday's UTC slice overlaps the current NY business
  // day, so it reads today's record (with the opt-in) and may carry a next run. Same read count.
  const lateSchedule = { date: today, accounts: [row("fake-0", "2030-01-09T14:35:00Z"), row("fake-1", "2030-01-09T14:30:00Z")] };
  for (const [label, lateNow, date, expected] of [
    ["NY 22:00, yesterday's UTC slice", "2030-01-09T03:00:00Z", "2030-01-08", ["runtime:2030-01-07", "runtime:2030-01-08", 'options:2030-01-08:{"schedule":true}']],
    ["NY 22:00, today's UTC slice", "2030-01-09T03:00:00Z", "2030-01-09", ["runtime:2030-01-08", 'options:2030-01-08:{"schedule":true}']],
    ["one second before NY midnight", "2030-01-09T04:59:59Z", "2030-01-08", ["runtime:2030-01-07", "runtime:2030-01-08", 'options:2030-01-08:{"schedule":true}']],
  ]) {
    const lateWorld = world({ summaries: { [today]: lateSchedule } });
    lateWorld.deps.now = () => Date.parse(lateNow);
    const late = await body(await deskRibbonResponse(get(`/api/desk/ribbon?date=${date}`), lateWorld.env, lateWorld.deps));
    conforms("ribbon", late);
    assert.deepEqual([late.next_run.status, late.next_run.value?.due_at, late.next_run.value?.target_id], ["known", "2030-01-09T14:30:00Z", "firstrade/target1"],
      `${label}: the UTC slice overlaps NY today, so today's schedule is read`);
    assert.deepEqual(lateWorld.calls.filter(call => /^(runtime|options):/.test(call)), expected, `${label}: one read per overlapping business day`);
  }
  // At NY midnight the NY business day advances: yesterday's UTC slice no longer reaches NY today.
  const midnightWorld = world({ summaries: { [today]: lateSchedule } });
  midnightWorld.deps.now = () => Date.parse("2030-01-09T05:00:00Z");
  const midnight = await body(await deskRibbonResponse(get("/api/desk/ribbon?date=2030-01-08"), midnightWorld.env, midnightWorld.deps));
  assert.deepEqual([midnight.next_run.status, midnight.next_run.reason], ["unknown", "source_unavailable"], "NY midnight: no overlap with NY today");
  assert.equal(midnightWorld.calls.some(call => call.startsWith("options:")), false, "and no opt-in read");
  // DST: the NY/UTC offset changes, never the overlap rule (EDT 2030-03-11: NY 20:00 is 00:00Z next day).
  const edtLate = Date.parse("2030-03-12T03:59:59Z");
  const edtMidnight = Date.parse("2030-03-12T04:00:00Z");
  assert.deepEqual([ribbonBusinessDates("2030-03-11", edtLate), ribbonDate(new URL("https://x/?date=2030-03-11"), edtLate)],
    [["2030-03-10", "2030-03-11"], "2030-03-11"], "EDT: one second before NY midnight, yesterday's UTC slice still holds NY today (2030-03-11)");
  assert.equal(ribbonBusinessDates("2030-03-11", edtMidnight).includes("2030-03-12"), false, "EDT: NY midnight is 04:00Z, after which NY today is 2030-03-12");
  const edtWorld = world({ summaries: { "2030-03-11": { date: "2030-03-11", accounts: [] } } });
  edtWorld.deps.now = () => edtLate;
  await body(await deskRibbonResponse(get("/api/desk/ribbon?date=2030-03-11"), edtWorld.env, edtWorld.deps));
  assert.ok(edtWorld.calls.includes('options:2030-03-11:{"schedule":true}'), "EDT overlap reads NY today with the opt-in");
  edtWorld.calls.length = 0;
  edtWorld.deps.now = () => edtMidnight;
  await body(await deskRibbonResponse(get("/api/desk/ribbon?date=2030-03-11"), edtWorld.env, edtWorld.deps));
  assert.equal(edtWorld.calls.some(call => call.startsWith("options:")), false, "EDT: from NY midnight the slice is past");
  assert.deepEqual(ribbonBusinessDates("2030-03-10", Date.parse("2030-03-10T12:00:00Z")), ["2030-03-09", "2030-03-10"], "the DST switch day spans two NY days");
  // Overview counts stay unknown: neighbouring schedule instants are not a full-day count.
  const overviewWorld = world({ summaries: { [today]: scheduled } });
  const overview = await body(await deskOverviewResponse(get("/api/desk/overview"), overviewWorld.env, overviewWorld.deps));
  assert.deepEqual([overview.totals.runs_today.value.expected, overview.totals.runs_today.value.pending], [null, null]);
  assert.equal(overviewWorld.calls.some(call => call.startsWith("options:")), false, "overview does not opt in");
  // Worker deps pass the opt-in through to the existing reader; the default output is unchanged.
  const workerDeps = __test.deskN1Deps();
  const req = get("/api/desk/ribbon");
  const optedIn = await workerDeps.runtimeDay(req, {}, [{ platform: "firstrade", key: "fake-0" }], today, { schedule: true });
  const legacy = await workerDeps.runtimeDay(req, {}, [{ platform: "firstrade", key: "fake-0" }], today);
  assert.equal(optedIn.accounts[0].schedule, null, "no record read: schedule is null, not invented");
  assert.equal("schedule" in legacy.accounts[0], false, "legacy summary unchanged without the opt-in");
}

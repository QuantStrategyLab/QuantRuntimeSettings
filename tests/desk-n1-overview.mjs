import { validateDormantCoverage } from "./dormant-coverage.mjs";
import assert from "node:assert/strict";
import { coverage, freshness, unknown, utcInstant } from "../web/strategy-switch-console/application/desk/n1.js";
import { bookSparkline, deskOverviewResponse, lastRun, overviewProjection, overviewTotals, runsToday } from "../web/strategy-switch-console/application/desk/overview.js";
import { ribbonTape } from "../web/strategy-switch-console/application/desk/ribbon.js";
import { NOW, account, summaryFor, world, get, body, assertNoPrivate, conforms, golden } from "./desk-n1-fixtures.mjs";

await validateDormantCoverage({ account, world, conforms, golden });
{
  const { deps, env } = world();
  const ok = await body(await deskOverviewResponse(get("/api/desk/overview"), env, deps));
  conforms("overview", ok);
  assert.equal(ok.totals.status, "complete");
  assert.equal(ok.totals.nav, "2000", "single currency, verified identities: combined NAV");
  assert.equal(ok.reporting_currency, "USD");
  assert.equal(ok.totals.runs_today.status, "partial", "no schedule source: runs are never complete");
  assert.equal(ok.totals.runs_today.value.expected, null);
  assert.equal(ok.totals.runs_today.value.source_timezone, "America/New_York");
  assert.equal(ok.totals.config_drift.status, "unknown");
  assert.equal(ok.needs_you.status, "partial", "pending decisions are not read: never a complete to-do list");
  assert.equal(ok.needs_you.value[0].kind, "credential_expiring");
  assert.equal(ok.book.value[0].config.drift_count.status, "unknown");
  assert.equal(ok.book.value[0].nav.status, "known");
  assertNoPrivate(ok);
  golden("overview", "ok", ok);

  const mixedWorld = world({ accounts: [account(0), account(1, { currency: "HKD", amount: "8000" })], credential: null });
  const degraded = await body(await deskOverviewResponse(get("/api/desk/overview"), mixedWorld.env, mixedWorld.deps));
  conforms("overview", degraded);
  assert.equal(degraded.totals.nav, null, "no server FX");
  assert.deepEqual(degraded.totals.excluded_reasons, ["fx_unavailable"]);
  assert.ok(degraded.totals.coverage.reasons.includes("mixed_currency"));
  assert.equal(degraded.reporting_currency, "USD");
  assert.equal(degraded.book.value.find(row => row.target_id === "firstrade/target1").nav.currency, "HKD", "native NAV per account");
  assert.equal(degraded.needs_you.status, "unknown");
  golden("overview", "degraded", degraded);

  const missing = account(1); delete missing.current;
  const partWorld = world({ accounts: [account(0), missing] });
  const partialBody = await body(await deskOverviewResponse(get("/api/desk/overview"), partWorld.env, partWorld.deps));
  conforms("overview", partialBody);
  assert.equal(partialBody.totals.status, "partial");
  assert.equal(partialBody.totals.nav, null, "partially known NAV is not a total");
  golden("overview", "partial", partialBody);

  const none = world({ accounts: [], credential: "not_due" });
  const emptyBody = await body(await deskOverviewResponse(get("/api/desk/overview"), none.env, none.deps));
  conforms("overview", emptyBody);
  assert.equal(emptyBody.book.coverage.state, "verified_empty");
  assert.equal(emptyBody.needs_you.status, "partial", "an empty partial list is not 'nothing to do'");
  golden("overview", "empty", emptyBody);

  const t = overviewTotals({ targets: [{ id: "firstrade/target0", platform: "firstrade", key: "fake-0", config: {} }], facts: { ok: false }, now: NOW });
  assert.equal(t.totals.status, "unavailable");
  assert.equal(runsToday({ targets: [{ platform: "firstrade", key: "fake-0" }], summary: null, businessDate: "2030-01-08", now: NOW }).status, "unknown");

  // Wave 2 backfill: runsToday separates scheduled control targets from observation-plane targets.
  const activeTarget = { id: "firstrade/target0", platform: "firstrade", key: "fake-0", config: {} };
  const pausedTarget = { id: "longbridge/hk", platform: "longbridge", key: "hk", config: { observation_role: "paused" } };
  const binanceTarget = { id: "binance/spot", platform: "binance", key: "spot", config: {} };
  const activeSummaryRow = summaryFor([account(0)], "2030-01-08").accounts[0];
  const obsExcludedRuns = runsToday({
    targets: [activeTarget, pausedTarget, binanceTarget],
    summary: { accounts: [activeSummaryRow] },
    businessDate: "2030-01-08",
    now: NOW,
  });
  assert.equal(obsExcludedRuns.status, "partial");
  assert.deepEqual([obsExcludedRuns.value.done, obsExcludedRuns.coverage.included, obsExcludedRuns.coverage.total], [1, 1, 1]);
  assert.deepEqual(obsExcludedRuns.coverage.reasons, ["not_supported"], "absent observation rows do not add coverage_incomplete");
  const obsFailedRuns = runsToday({
    targets: [activeTarget, pausedTarget],
    summary: { accounts: [activeSummaryRow, { platform: "longbridge", account_alias: "hk", status: "read_failed", as_of: null, runs: [] }] },
    businessDate: "2030-01-08",
    now: NOW,
  });
  assert.ok(obsFailedRuns.coverage.reasons.includes("read_failed"), "present failed observation row still surfaces read_failed");
  const obsOnlyRuns = runsToday({
    targets: [pausedTarget, binanceTarget],
    summary: { accounts: [] },
    businessDate: "2030-01-08",
    now: NOW,
  });
  assert.deepEqual([obsOnlyRuns.status, obsOnlyRuns.reason, obsOnlyRuns.coverage.total], ["unknown", "source_unavailable", 0]);
}

// ---------------------------------------------------------------- E2. overview: stored data already read is projected
{
  // Per-account 30-day sparkline (frozen contract §3.3 book[].sparkline_30d) from the same
  // stored daily history the curve reads: net-asset strings oldest→newest, the history
  // series' own calendar gap dates, never interpolated, fewer than 2 points → no history.
  const series = { "fake-0": ["1000", "1010", "1005.5", "1020"], "fake-1": ["2000"] };
  const { deps, env, calls } = world({ history: series });
  const withHistory = await body(await deskOverviewResponse(get("/api/desk/overview"), env, deps));
  conforms("overview", withHistory);
  const [first, second] = withHistory.book.value;
  assert.deepEqual(first.sparkline_30d, {
    points: ["1000", "1010", "1005.5", "1020"], dates_from: "2030-01-02", dates_to: "2030-01-07", gap_dates: ["2030-01-05", "2030-01-06"],
  }, "stored net assets drawn on their own dates");
  assert.deepEqual(second.sparkline_30d, { points: [], dates_from: null, dates_to: null, gap_dates: [] }, "one stored day is not a curve");
  assert.equal(calls.filter(call => call === "account_facts_history_read").length, 2, "one stored history read per account, shared with the curve");
  assert.equal(withHistory.equity_curve.status, "unknown", "a sparkline never turns asset change into a return curve");
  assert.deepEqual(withHistory.book.value[0].day_change, { amount: "14.5", ratio: "0.014421", currency: "USD" }, "per-row observed day_change projected when currency matches nav");
  assert.equal(withHistory.book.value[0].return_basis, "nav_change_unadjusted");
  assert.equal(withHistory.book.value[1].day_change, null, "single-point account has no day_change");
  assert.deepEqual(withHistory.totals.day_change, { amount: "14.5", ratio: "0.014421" }, "portfolio observed day_change projected");
  assertNoPrivate(withHistory);

  // Freshness stays populated when bound fresh rows are shown even under management_status_unknown.
  const uninitOverview = overviewProjection({
    runtimeTargets: {},
    config: { ok: true, value: { options: { firstrade: [account(0).option] } } },
    facts: {
      ok: true,
      model: {
        asset_coverage: { management_scope: "managed_non_paper" },
        totals: { status: "unavailable", reason: "management_status_unknown", by_currency: [] },
        accounts: [{
          platform: "firstrade", account_key: "fake-0", binding_status: "bound", identity_mismatch: false,
          data_status: "fresh", observed_finished_at: "2030-01-08T14:58:00Z", management_status: "unknown",
          evidence_state: "unknown", balances: [{ currency: "USD", net_assets: "1000" }],
        }],
      },
    },
    credential: { ok: false },
    summary: null,
    businessDate: "2030-01-08",
    performance: {
      range: "6M", history: { first_date: null }, return_basis: { kind: "unavailable", per_target: {} },
      equity: unknown("source_unavailable", coverage("unavailable", 0, 1, ["source_unavailable"])),
      observed_curves: {
        portfolio: null,
        by_target: { "firstrade/target0": { basis: "nav_change_unadjusted", currency: "HKD", dates: ["2030-01-07", "2030-01-08"], indexed: ["100", "101"], history_starts: "2030-01-07", day_change: { amount: "10", ratio: "0.01", currency: "HKD" } } },
      },
    },
    now: NOW,
  });
  assert.equal(uninitOverview.freshness.data_status, "ready", "bound fresh rows keep freshness even when management policy is uninitialized");
  assert.equal(uninitOverview.freshness.age_seconds, 120);
  assert.equal(uninitOverview.book.value[0].day_change, null, "currency-mismatched day_change fails closed to null");

  const empty = { points: [], dates_from: null, dates_to: null, gap_dates: [] };
  const usd = { status: "known", currency: "USD", amount: "1020" };
  const member = (points, extra = {}) => ({ target_id: "firstrade/target0", failure: null, truncated: false,
    series: [{ currency: "USD", gapDates: [], points: points.map(([date, text]) => ({ date, text, value: Number(text) })) }], ...extra });
  const two = [["2030-01-06", "1000"], ["2030-01-07", "1001"]];
  assert.deepEqual(bookSparkline(member(two), usd, "2030-01-08").points, ["1000", "1001"]);
  assert.deepEqual(bookSparkline(member(two, { failure: "read_failed" }), usd, "2030-01-08"), empty, "an unread history draws nothing");
  assert.deepEqual(bookSparkline(member(two, { failure: "identity_unverified" }), usd, "2030-01-08"), empty, "an unverified identity draws nothing");
  assert.deepEqual(bookSparkline(null, usd, "2030-01-08"), empty, "no history read for this account");
  assert.deepEqual(bookSparkline(member(two), { status: "unknown", reason: "not_supported" }, "2030-01-08"), empty, "no NAV currency to match");
  assert.deepEqual(bookSparkline(member(two), { ...usd, currency: "HKD" }, "2030-01-08"), empty, "a different currency is never mixed in");
  const windowed = bookSparkline(member([["2029-12-01", "900"], ["2029-12-09", "950"], ["2029-12-10", "960"], ["2030-01-08", "1000"]]), usd, "2030-01-08");
  assert.deepEqual([windowed.points, windowed.dates_from, windowed.dates_to], [["960", "1000"], "2029-12-10", "2030-01-08"], "only the last 30 stored days");
  assert.deepEqual(bookSparkline(member([["2030-01-06", "1e3"], ["2030-01-07", "1001"]]), usd, "2030-01-08"), empty, "an unexpected amount text fails closed");
  const gapped = bookSparkline({ ...member(two), series: [{ currency: "USD", gapDates: ["2029-11-01", "2030-01-06"], points: [
    { date: "2030-01-05", text: "1", value: 1 }, { date: "2030-01-07", text: "2", value: 2 }] }] }, usd, "2030-01-08");
  assert.deepEqual(gapped.gap_dates, ["2030-01-06"], "gap dates are clipped to the drawn window");
  const failedHistory = world({ history: { "fake-0": "fail", "fake-1": ["2000", "2001"] } });
  const failedBody = await body(await deskOverviewResponse(get("/api/desk/overview"), failedHistory.env, failedHistory.deps));
  conforms("overview", failedBody);
  assert.deepEqual(failedBody.book.value[0].sparkline_30d, empty, "a failed history read is never drawn");
  assert.deepEqual(failedBody.book.value[1].sparkline_30d.points, ["2000", "2001"]);

  // A stored runtime-daily record that was read but is incomplete: its finished runs are
  // a verified subset (partial), and the reason is coverage, never "source unavailable".
  const incomplete = { platform: "firstrade", account_alias: "fake-0", status: "partial", completeness: "incomplete",
    unavailable_reason: "runtime_daily_incomplete", as_of: "2030-01-08T14:40:00Z",
    runs: [{ id: "r1", started_at: "2030-01-08T14:31:00Z", finished_at: "2030-01-08T14:32:00Z", activity: "no_signal", errors_present: false },
      { id: "r2", started_at: "2030-01-08T14:35:00Z", finished_at: null, activity: null, errors_present: false }] };
  const partRun = lastRun({ accounts: [incomplete] }, incomplete, NOW);
  assert.equal(partRun.status, "partial", "finished runs in an incomplete record are a verified subset");
  assert.deepEqual(partRun.value, { at: "2030-01-08T14:32:00Z", outcome: "no_op" });
  assert.deepEqual(partRun.coverage, { state: "partial", included: 0, total: 1, reasons: ["coverage_incomplete"] });
  assert.equal(partRun.observed_at, "2030-01-08T14:40:00Z", "the stored observation, never the response time");
  const staleIncompleteRun = { ...incomplete, status: "stale", unavailable_reason: "runtime_daily_stale" };
  const staleIncompleteRead = lastRun({ accounts: [staleIncompleteRun] }, staleIncompleteRun, NOW);
  assert.deepEqual([staleIncompleteRead.status, staleIncompleteRead.reason], ["unknown", "coverage_incomplete"],
    "a partial read has no age: a stale incomplete record never hides its staleness behind a run time");
  const noFinished = { ...incomplete, runs: [incomplete.runs[1]] };
  const noFinishedRun = lastRun({ accounts: [noFinished] }, noFinished, NOW);
  assert.deepEqual([noFinishedRun.status, noFinishedRun.reason], ["unknown", "coverage_incomplete"], "an incomplete record without a finished run is not 'no run'");
  const notConnected = { platform: "firstrade", account_alias: "fake-0", status: "not_connected", completeness: null, as_of: null, runs: [] };
  assert.equal(lastRun({ accounts: [notConnected] }, notConnected, NOW).reason, "source_unavailable", "no record stays source unavailable");
  const conflict = { ...notConnected, status: "partial", unavailable_reason: "runtime_daily_binding_conflict" };
  assert.equal(lastRun({ accounts: [conflict] }, conflict, NOW).reason, "source_unavailable", "an unread conflicting binding is not a coverage read");
  const target = [{ platform: "firstrade", key: "fake-0" }];
  const runsIncomplete = runsToday({ targets: target, summary: { accounts: [incomplete] }, businessDate: "2030-01-08", now: NOW });
  assert.deepEqual([runsIncomplete.status, runsIncomplete.reason], ["unknown", "coverage_incomplete"], "runs today: an incomplete record is a coverage gap");
  assert.equal(runsToday({ targets: target, summary: { accounts: [notConnected] }, businessDate: "2030-01-08", now: NOW }).reason, "source_unavailable");
  const tapeAccounts = [{ platform: "firstrade", key: "fake-0", target_id: "firstrade/target0" }];
  const incompleteTape = ribbonTape({ days: [{ date: "2030-01-07", summary: { accounts: [{ ...incomplete, runs: [] }] } }], accounts: tapeAccounts, date: "2030-01-08", readAt: NOW });
  assert.deepEqual([incompleteTape.tape.status, incompleteTape.tape.reason], ["unknown", "coverage_incomplete"], "tape: read but incomplete is a coverage gap");
  const missingTape = ribbonTape({ days: [{ date: "2030-01-07", summary: { accounts: [notConnected] } }], accounts: tapeAccounts, date: "2030-01-08", readAt: NOW });
  assert.equal(missingTape.tape.reason, "source_unavailable");

  // Overview end-to-end with an incomplete record for one account.
  const mixedRuns = world({ summaries: { "2030-01-08": { date: "2030-01-08", accounts: [incomplete,
    { ...summaryFor([account(1)], "2030-01-08").accounts[0] }] } } });
  const mixedBody = await body(await deskOverviewResponse(get("/api/desk/overview"), mixedRuns.env, mixedRuns.deps));
  conforms("overview", mixedBody);
  assert.equal(mixedBody.book.value[0].last_run.status, "partial");
  assert.equal(mixedBody.book.value[1].last_run.status, "known");
  assert.deepEqual([mixedBody.totals.runs_today.value.done, mixedBody.totals.runs_today.coverage.included], [1, 1], "runs today still counts complete records only");
}

// ---------------------------------------------------------------- S2 corrections: coverage, failures, observation time
{
  const tapeAccounts = [{ platform: "firstrade", key: "fake-0", target_id: "firstrade/target0" }];
  const day = (accounts, date = "2030-01-07") => [{ date, summary: { accounts } }];
  // F1: a missing record on a weekend is not a verified-empty tape.
  const weekendMissing = { platform: "firstrade", account_alias: "fake-0", status: "no_data", unavailable_reason: "non_trading_weekend",
    completeness: null, as_of: null, runs: [] };
  const weekendTape = ribbonTape({ days: day([weekendMissing], "2030-01-05"), accounts: tapeAccounts, date: "2030-01-05", readAt: NOW });
  assert.notEqual(weekendTape.tape.status, "known", "a weekend without a record is not a known tape");
  assert.notEqual(weekendTape.tape.coverage.state, "verified_empty", "a weekend does not prove that nothing ran");
  assert.deepEqual([weekendTape.tape.status, weekendTape.tape.reason, weekendTape.tape.coverage.included], ["unknown", "source_unavailable", 0]);
  const weekendRuns = runsToday({ targets: [{ platform: "firstrade", key: "fake-0" }], summary: { accounts: [weekendMissing] }, businessDate: "2030-01-05", now: NOW });
  assert.equal(weekendRuns.status, "unknown", "no weekend zero runs");

  // #3: a summary of only failed rows stays read_failed, never source_unavailable or empty.
  const failedRow = (key) => ({ platform: "firstrade", account_alias: key, status: "read_failed", unavailable_reason: "stored_records_unreadable",
    completeness: null, as_of: null, runs: [] });
  const targets2 = [{ platform: "firstrade", key: "fake-0" }, { platform: "firstrade", key: "fake-1" }];
  const failedOnly = runsToday({ targets: targets2, summary: { accounts: [failedRow("fake-0"), failedRow("fake-1")] }, businessDate: "2030-01-08", now: NOW });
  assert.deepEqual([failedOnly.status, failedOnly.reason, failedOnly.coverage.reasons], ["unknown", "read_failed", ["read_failed"]]);
  assert.notEqual(failedOnly.coverage.state, "verified_empty");
  const covered = summaryFor([account(1)], "2030-01-08").accounts[0];
  const mixedFail = runsToday({ targets: targets2, summary: { accounts: [failedRow("fake-0"), covered] }, businessDate: "2030-01-08", now: NOW });
  assert.equal(mixedFail.status, "partial");
  assert.deepEqual([mixedFail.value.done, mixedFail.value.expected, mixedFail.value.pending], [1, null, null], "no invented totals");
  assert.ok(mixedFail.coverage.reasons.includes("read_failed") && mixedFail.coverage.reasons.includes("coverage_incomplete"));
  const failedTape = ribbonTape({ days: day([failedRow("fake-0")]), accounts: tapeAccounts, date: "2030-01-08", readAt: NOW });
  assert.deepEqual([failedTape.tape.status, failedTape.tape.reason], ["unknown", "read_failed"]);

  // #23: a stale incomplete record keeps its stored observation; the request time is never substituted.
  const staleIncomplete = { platform: "firstrade", account_alias: "fake-0", status: "stale", completeness: "incomplete",
    unavailable_reason: "runtime_daily_stale", as_of: "2030-01-08T03:00:00Z",
    runs: [{ id: "early", started_at: "2030-01-08T01:00:00Z", finished_at: "2030-01-08T01:05:00Z", activity: "no_signal", errors_present: false }] };
  const historical = ribbonTape({ days: day([staleIncomplete]), accounts: tapeAccounts, date: "2030-01-08", readAt: NOW });
  assert.equal(historical.tape.status, "partial");
  assert.equal(historical.tape.observed_at, "2030-01-08T03:00:00Z", "the stored observation, not the request time");
  assert.notEqual(historical.tape.observed_at, utcInstant(NOW));
  assert.deepEqual(historical.observed, ["2030-01-08T03:00:00Z"], "freshness keeps the stale incomplete record's observation");
  assert.deepEqual(freshness(historical.observed, { now: NOW, ttlSeconds: 36 * 3600, staleKnown: historical.stale }), { data_status: "stale", age_seconds: 43200 });
  // Mixed coverage: one complete, one stale incomplete: oldest stored observation of both.
  const twoAccounts = [...tapeAccounts, { platform: "firstrade", key: "fake-1", target_id: "firstrade/target1" }];
  const mixedTape = ribbonTape({ days: day([staleIncomplete, { ...covered, as_of: "2030-01-08T14:30:00Z" }]), accounts: twoAccounts, date: "2030-01-08", readAt: NOW });
  assert.deepEqual([mixedTape.tape.status, mixedTape.tape.coverage.included, mixedTape.tape.coverage.total], ["partial", 1, 2]);
  assert.equal(mixedTape.tape.observed_at, "2030-01-08T03:00:00Z");
  // A covered record without a usable observation instant has no time basis, never "now".
  const noInstant = ribbonTape({ days: day([{ ...covered, account_alias: "fake-0", as_of: "not-an-instant", runs: [] }]), accounts: tapeAccounts, date: "2030-01-08", readAt: NOW });
  assert.deepEqual([noInstant.tape.status, noInstant.tape.reason], ["unknown", "time_basis_unavailable"]);

  // Tape order is chronological, never lexical: "14:31:00.500Z" sorts before "14:31:00Z" as a
  // string but is the later instant. Within one second, then an exact tie broken by entry id.
  const tapeRun = (id, started_at, extra = {}) => ({ id, started_at, finished_at: "2030-01-08T14:59:00Z", activity: "no_signal", errors_present: false, ...extra });
  const withinSecond = ribbonTape({ days: day([{ ...covered, account_alias: "fake-0", as_of: "2030-01-08T14:59:30Z",
    runs: [tapeRun("c", "2030-01-08T14:31:00.500Z"), tapeRun("b", "2030-01-08T14:31:00Z"), tapeRun("a", "2030-01-08T14:31:00.250Z"),
      tapeRun("tie-2", "2030-01-08T09:31:00.75-05:00"), tapeRun("tie-1", "2030-01-08T14:31:00.750Z")] }]), accounts: tapeAccounts, date: "2030-01-08", readAt: NOW });
  assert.equal(withinSecond.tape.status, "known");
  assert.deepEqual(withinSecond.tape.value.map(entry => [entry.id, entry.at]), [
    ["firstrade/target0#b", "2030-01-08T14:31:00Z"], ["firstrade/target0#a", "2030-01-08T14:31:00.250Z"], ["firstrade/target0#c", "2030-01-08T14:31:00.500Z"],
    ["firstrade/target0#tie-1", "2030-01-08T14:31:00.750Z"], ["firstrade/target0#tie-2", "2030-01-08T14:31:00.750Z"]], "epoch order; the id breaks an exact tie");
  // Truncation keeps the newest TAPE_LIMIT (100) chronologically; the newest five come from the end.
  const minuteRuns = Array.from({ length: 99 }, (_, index) => {
    const minute = 12 * 60 + index;
    return tapeRun(`m${String(index).padStart(2, "0")}`, `2030-01-08T${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}:00Z`);
  });
  const truncatedTape = ribbonTape({ days: day([{ ...covered, account_alias: "fake-0", as_of: "2030-01-08T14:59:30Z",
    runs: [...minuteRuns, tapeRun("first-fraction", "2030-01-08T12:00:00.500Z"), tapeRun("last-fraction", "2030-01-08T13:38:00.500Z")] }]),
    accounts: tapeAccounts, date: "2030-01-08", readAt: NOW });
  assert.deepEqual([truncatedTape.tape.status, truncatedTape.tape.value.length, truncatedTape.tape.coverage.reasons], ["partial", 100, ["coverage_incomplete"]]);
  assert.equal(truncatedTape.tape.value.some(entry => entry.id === "firstrade/target0#m00"), false, "the whole-second oldest entry is the one truncated");
  assert.equal(truncatedTape.tape.value[0].id, "firstrade/target0#first-fraction", "the later fractional instant survives truncation");
  assert.deepEqual(truncatedTape.tape.value.slice(-5).reverse().map(entry => entry.id),
    ["firstrade/target0#last-fraction", "firstrade/target0#m98", "firstrade/target0#m97", "firstrade/target0#m96", "firstrade/target0#m95"],
    "newest five, newest first: the fractional instant after its whole second leads");
  // The oldest stored observation is chosen chronologically, with mixed whole and fractional instants.
  const fractionObserved = ribbonTape({ days: day([{ ...covered, account_alias: "fake-0", as_of: "2030-01-08T14:00:00Z", runs: [] },
    { ...covered, account_alias: "fake-1", as_of: "2030-01-08T13:59:59.900Z", runs: [] }]), accounts: twoAccounts, date: "2030-01-08", readAt: NOW });
  assert.equal(fractionObserved.tape.observed_at, "2030-01-08T13:59:59.900Z", "a fractional instant earlier than a whole second is the oldest");
  const wholeObserved = ribbonTape({ days: day([{ ...covered, account_alias: "fake-0", as_of: "2030-01-08T14:00:00.500Z", runs: [] },
    { ...covered, account_alias: "fake-1", as_of: "2030-01-08T14:00:00Z", runs: [] }]), accounts: twoAccounts, date: "2030-01-08", readAt: NOW });
  assert.equal(wholeObserved.tape.observed_at, "2030-01-08T14:00:00Z", "the whole second precedes its own fractional instants");

  // Overview instants are chronological too: "14:32:00.500Z" is after "14:32:00Z" though it sorts first as a string.
  const run = (id, finished_at, activity = "no_signal") => ({ id, started_at: "2030-01-08T14:31:00Z", finished_at, activity, errors_present: false });
  const lastOf = (runs, extra = {}) => { const row = { ...covered, account_alias: "fake-0", runs, ...extra }; return lastRun({ accounts: [row] }, row, NOW); };
  const fractionLast = lastOf([run("later", "2030-01-08T14:32:00.500Z", "filled"), run("whole", "2030-01-08T14:32:00Z")]);
  assert.deepEqual([fractionLast.status, fractionLast.value], ["known", { at: "2030-01-08T14:32:00.500Z", outcome: "filled" }],
    "the last run is the later fractional finish, not the whole second");
  const partialLast = lastOf([run("later", "2030-01-08T14:32:00.500Z", "filled"), run("whole", "2030-01-08T14:32:00Z")],
    { status: "partial", completeness: "incomplete", unavailable_reason: "runtime_daily_incomplete" });
  assert.deepEqual([partialLast.status, partialLast.value], ["partial", { at: "2030-01-08T14:32:00.500Z", outcome: "filled" }], "partial reads pick chronologically too");
  const tieLast = lastOf([run("z-first", "2030-01-08T14:32:00.500Z", "filled"), run("tie", "2030-01-08T09:32:00.5-05:00")]);
  assert.deepEqual(tieLast.value, { at: "2030-01-08T14:32:00.500Z", outcome: "no_op" }, "an exact tie keeps record order: the later record wins");
  const runsObserved = runsToday({ targets: targets2, businessDate: "2030-01-08", now: NOW, summary: { accounts: [
    { ...covered, account_alias: "fake-0", as_of: "2030-01-08T14:30:00.500Z" }, { ...covered, account_alias: "fake-1", as_of: "2030-01-08T14:30:00Z" }] } });
  assert.equal(runsObserved.observed_at, "2030-01-08T14:30:00Z", "runs today: the oldest observation, the whole second before its fraction");
  const fractionFacts = [account(0), account(1)];
  fractionFacts[0].current = { ...fractionFacts[0].current, observed_finished_at: "2030-01-08T14:58:00.500Z" };
  assert.equal(fractionFacts[1].current.observed_finished_at, "2030-01-08T14:58:00.000Z");
  const fractionWorld = world({ accounts: fractionFacts });
  const fractionBody = await body(await deskOverviewResponse(get("/api/desk/overview"), fractionWorld.env, fractionWorld.deps));
  conforms("overview", fractionBody);
  assert.equal(fractionBody.snapshot_at, "2030-01-08T14:58:00Z", "snapshot: the oldest fact observation, the whole second before its fraction");

  // F3: when every displayed fact is stale, Overview freshness keeps their age; totals are not upgraded.
  const allStale = world({ accounts: [account(0, { staleHours: 40 }), account(1, { staleHours: 50 })] });
  const allStaleBody = await body(await deskOverviewResponse(get("/api/desk/overview"), allStale.env, allStale.deps));
  conforms("overview", allStaleBody);
  assert.equal(allStaleBody.freshness.data_status, "stale");
  assert.equal(allStaleBody.freshness.age_seconds, 50 * 3600 + 120, "the oldest stored observation's age");
  assert.equal(allStaleBody.totals.data_age_seconds, allStaleBody.freshness.age_seconds);
  assert.deepEqual([allStaleBody.totals.status, allStaleBody.totals.nav], ["unavailable", null], "stale facts never make a total");
  assert.ok(allStaleBody.book.value.every(row => row.nav.status === "stale" && Number.isInteger(row.nav.age_seconds)), "stale NAV keeps its age");
  const mixedAge = world({ accounts: [account(0, { staleHours: 40 }), account(1)] });
  const mixedAgeBody = await body(await deskOverviewResponse(get("/api/desk/overview"), mixedAge.env, mixedAge.deps));
  conforms("overview", mixedAgeBody);
  assert.deepEqual([mixedAgeBody.freshness.data_status, mixedAgeBody.freshness.age_seconds], ["stale", 40 * 3600 + 120]);
  assert.deepEqual([mixedAgeBody.totals.status, mixedAgeBody.totals.nav], ["partial", null], "partial facts are never a total");

  // S2 completion #4: displayed-observation freshness is not aggregatability. Mixed currencies
  // keep unavailable totals (no FX) but no longer suppress the displayed facts' age.
  const mixedTotals = (overview) => {
    assert.deepEqual([overview.totals.status, overview.totals.nav, overview.totals.excluded_reasons, overview.reporting_currency],
      ["unavailable", null, ["fx_unavailable"], "USD"], "mixed currencies never invent an FX total");
    assert.deepEqual(overview.totals.coverage, { state: "unavailable", included: 0, total: 2, reasons: ["mixed_currency"] });
    assert.equal(overview.totals.data_age_seconds, overview.freshness.age_seconds, "the totals age is the displayed age");
  };
  const overviewOf = async (accounts) => {
    const mixed = world({ accounts });
    const read = await body(await deskOverviewResponse(get("/api/desk/overview"), mixed.env, mixed.deps));
    conforms("overview", read);
    return read;
  };
  const allFreshMixed = await overviewOf([account(0), account(1, { currency: "HKD", amount: "8000" })]);
  mixedTotals(allFreshMixed);
  assert.deepEqual(allFreshMixed.freshness, { data_status: "ready", age_seconds: 120 }, "all fresh, mixed currencies: ready with its age");
  assert.equal(allFreshMixed.snapshot_at, "2030-01-08T14:58:00Z");
  const mixedAgesMixed = await overviewOf([account(0, { staleHours: 40 }), account(1, { currency: "HKD", amount: "8000" })]);
  const noTotal = (overview) => {
    assert.deepEqual([overview.totals.nav, overview.totals.fx], [null, { status: "unknown", reason: "not_supported" }], "no total, no FX");
    assert.notEqual(overview.totals.status, "complete");
    assert.equal(overview.totals.data_age_seconds, overview.freshness.age_seconds);
  };
  noTotal(mixedAgesMixed);
  assert.deepEqual(mixedAgesMixed.freshness, { data_status: "stale", age_seconds: 40 * 3600 + 120 }, "mixed ages: stale, oldest displayed age");
  const allStaleMixed = await overviewOf([account(0, { staleHours: 40 }), account(1, { currency: "HKD", amount: "8000", staleHours: 50 })]);
  noTotal(allStaleMixed);
  assert.deepEqual(allStaleMixed.freshness, { data_status: "stale", age_seconds: 50 * 3600 + 120 }, "all stale, mixed currencies: stale with its age");
  // Unavailable identities stay unavailable: no displayed bound observation, no age.
  const unbound = (index, extra) => { const acct = account(index, extra); acct.current = { ...acct.current, broker_account_id: `fake-other-${index}` }; return acct; };
  const unverified = await overviewOf([unbound(0), unbound(1, { currency: "HKD", amount: "8000" })]);
  assert.deepEqual([unverified.freshness, unverified.snapshot_at], [{ data_status: "unavailable", age_seconds: null }, null],
    "no identity-verified displayed fact: freshness stays unavailable");
  assert.equal(unverified.totals.nav, null);
  assert.ok(unverified.book.value.every(row => row.nav.status === "unknown"), "unverified NAVs are not displayed");
  // One verified fresh fact beside an unverified one in another currency: its age is shown, no total.
  const oneVerified = await overviewOf([account(0), unbound(1, { currency: "HKD", amount: "8000" })]);
  assert.deepEqual([oneVerified.freshness, oneVerified.totals.nav], [{ data_status: "ready", age_seconds: 120 }, null]);
  assert.notEqual(oneVerified.totals.status, "complete", "an unverified member never completes the totals");
}

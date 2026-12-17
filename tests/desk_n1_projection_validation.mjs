// N1 five-route read projections (docs/desk-n1-read-projection-contract.md).
// Handler-level checks use fake sources and a fixed clock; the worker-level
// checks drive the real routes through worker.fetch with a spy runtime store
// and config store, and assert that only the three allowlisted read-only
// commands are reached, with zero writes and zero outbound fetches.
// DESK_N1_WRITE_FIXTURES=1 rewrites the golden fixtures from these scenarios.
import assert from "node:assert/strict";
import { __test } from "../web/strategy-switch-console/worker.js";
import { coverage, freshness, known, partial, unknown, utcInstant } from "../web/strategy-switch-console/application/desk/n1.js";
import { deskAccountsResponse } from "../web/strategy-switch-console/application/desk/accounts.js";
import { deskOverviewResponse, lastRun, runsToday } from "../web/strategy-switch-console/application/desk/overview.js";
import { deskPerformanceResponse } from "../web/strategy-switch-console/application/desk/performance.js";
import { deskRibbonResponse, ribbonBusinessDates, ribbonDate, ribbonTape, tapeOutcome } from "../web/strategy-switch-console/application/desk/ribbon.js";
import { catalogFingerprint, deskSwitchStrategiesResponse, switchStrategiesTargetId } from "../web/strategy-switch-console/application/desk/switch_strategies.js";
import { NOW, PROFILES, account, summaryFor, world, get, body, conforms, golden } from "./desk-n1-fixtures.mjs";

// ---------------------------------------------------------------- N1 helpers
assert.equal(utcInstant("2030-01-08T23:00:00+08:00"), "2030-01-08T15:00:00Z", "an offset is honoured, not dropped");
assert.equal(utcInstant("2030-01-08T15:00:00"), null, "no zone is rejected");
assert.equal(utcInstant("2030-02-30T00:00:00Z"), null);
assert.deepEqual(known([], NOW, coverage("verified_empty", 0, 0)).coverage.state, "verified_empty");
assert.throws(() => known([1], NOW, coverage("partial", 1, 2)), /complete coverage/);
assert.throws(() => partial([1], NOW, coverage("complete", 1, 1)), /partial coverage/);
assert.ok(!("value" in unknown("read_failed")), "unknown never carries a value");
assert.deepEqual(freshness([], { now: NOW, ttlSeconds: 60 }), { data_status: "unavailable", age_seconds: null });
assert.deepEqual(freshness(["2030-01-08T14:00:00Z"], { now: NOW, ttlSeconds: 60 }), { data_status: "stale", age_seconds: 3600 });
assert.deepEqual(freshness(["2030-01-08T14:59:00Z"], { now: NOW, ttlSeconds: 3600 }), { data_status: "ready", age_seconds: 60 });

// ---------------------------------------------------------------- routes: method/auth/query/target
for (const handler of [deskRibbonResponse, deskOverviewResponse, deskAccountsResponse, deskPerformanceResponse]) {
  const { deps } = world();
  assert.equal((await handler(get("/api/desk/x", { method: "POST" }), {}, deps)).status, 404, "GET only");
  const denied = { ...deps, auth: async () => { throw new (await import("../web/strategy-switch-console/application/desk/http.js")).DeskError("login_required", 401); } };
  assert.equal((await handler(get("/api/desk/x"), {}, denied)).status, 401);
}
for (const path of ["/api/desk/overview?x=1", "/api/desk/accounts?x=1"]) {
  const { deps } = world();
  const handler = path.includes("overview") ? deskOverviewResponse : deskAccountsResponse;
  assert.equal((await handler(get(path), {}, deps)).status, 400);
}
assert.equal(switchStrategiesTargetId("/api/desk/switch/targets/firstrade%2Ftarget0/strategies"), "firstrade/target0");
assert.equal(switchStrategiesTargetId("/api/desk/switch/targets/firstrade%252Ftarget0/strategies"), null, "decoded once only");
assert.equal(switchStrategiesTargetId("/api/desk/switch/targets/firstrade/target0/strategies"), null);
assert.equal(switchStrategiesTargetId("/api/desk/switch/targets"), null);

// ---------------------------------------------------------------- A. switch strategies
{
  const { deps, env } = world();
  const ok = await body(await deskSwitchStrategiesResponse(get("/api/desk/switch/targets/firstrade%2Ftarget0/strategies"), env, deps));
  conforms("switch-strategies", ok);
  assert.equal(ok.schema_version, "qsl.desk.switch_strategies.v2");
  assert.deepEqual(ok.switchable, { allowed: false, reason_code: "switch_not_connected" });
  assert.equal(ok.domain.status, "known");
  const byProfile = Object.fromEntries(ok.strategies.value.map(row => [row.profile, row]));
  assert.deepEqual([byProfile.fake_crypto.eligibility.value, byProfile.fake_crypto.reason], ["blocked", "domain_not_supported"],
    "a provably blocked row is kept, not filtered away");
  assert.equal(ok.catalog_revision.value.kind, "projection_fingerprint");
  assert.match(ok.catalog_revision.value.value, /^[0-9a-f]{64}$/);
  golden("switch-strategies", "ok", ok);
  // Same semantics in a different order: same fingerprint; a relevant change: a new one.
  const rows = ok.strategies.value;
  const base = { targetId: "firstrade/target0", platform: "firstrade", supportedDomains: ["us_equity"], domain: "us_equity" };
  const a = await catalogFingerprint({ ...base, rows });
  assert.equal(a.value, (await catalogFingerprint({ ...base, rows: [...rows].reverse() })).value);
  assert.notEqual(a.value, (await catalogFingerprint({ ...base, rows: rows.map(row => ({ ...row, lifecycle_stage: "frozen" })) })).value);
  assert.equal((await deskSwitchStrategiesResponse(get("/api/desk/switch/targets/firstrade%2Fnope/strategies"), env, deps)).status, 404);
  assert.equal((await deskSwitchStrategiesResponse(get("/api/desk/switch/targets/firstrade%2Ftarget0/strategies?x=1"), env, deps)).status, 400);

  // Several domains: never pick the first one; eligibility cannot be proven.
  const multi = world({ accounts: [account(0)] });
  multi.deps.domains = () => ["us_equity", "crypto"];
  const degraded = await body(await deskSwitchStrategiesResponse(get("/api/desk/switch/targets/firstrade%2Ftarget0/strategies"), multi.env, multi.deps));
  conforms("switch-strategies", degraded);
  assert.equal(degraded.domain.status, "unknown");
  assert.equal(degraded.catalog_revision.status, "unknown", "no fingerprint for an incomplete projection");
  golden("switch-strategies", "degraded", degraded);

  // A row the existing checks cannot classify stays, as unknown, and the list is partial.
  const part = world({ accounts: [account(0)], profiles: [...PROFILES, { profile: "fake_dca", label: "Fake DCA", domain: "us_equity", allowed_execution_modes: ["live"], lifecycle_stage: "live_enabled" }] });
  part.deps.eligibility = (platform, option, profile, ...rest) => profile.profile === "fake_dca" ? null : __test.deskStrategyEligibility(platform, option, profile, ...rest);
  const partialBody = await body(await deskSwitchStrategiesResponse(get("/api/desk/switch/targets/firstrade%2Ftarget0/strategies"), part.env, part.deps));
  conforms("switch-strategies", partialBody);
  assert.equal(partialBody.strategies.status, "partial");
  assert.deepEqual(partialBody.strategies.coverage, { state: "partial", included: 3, total: 4, reasons: ["coverage_incomplete"] });
  assert.equal(partialBody.strategies.value.find(row => row.profile === "fake_dca").eligibility.status, "unknown");
  golden("switch-strategies", "partial", partialBody);

  const empty = world({ accounts: [account(0)], profiles: [] });
  const emptyBody = await body(await deskSwitchStrategiesResponse(get("/api/desk/switch/targets/firstrade%2Ftarget0/strategies"), empty.env, empty.deps));
  conforms("switch-strategies", emptyBody);
  assert.equal(emptyBody.strategies.coverage.state, "verified_empty");
  golden("switch-strategies", "empty", emptyBody);

  const unreadable = world({ accounts: [account(0)], profiles: null });
  const failed = await body(await deskSwitchStrategiesResponse(get("/api/desk/switch/targets/firstrade%2Ftarget0/strategies"), unreadable.env, unreadable.deps));
  assert.equal(failed.strategies.status, "unknown", "an unreadable catalog is not an empty catalog");
  conforms("switch-strategies", failed);
}

// ---------------------------------------------------------------- B. ribbon
{
  assert.deepEqual(ribbonBusinessDates("2030-01-08", NOW), ["2030-01-07", "2030-01-08"], "a UTC day spans two NY business days");
  assert.deepEqual(ribbonBusinessDates("2030-01-08", Date.parse("2030-01-08T03:00:00Z")), ["2030-01-07"], "never beyond NY today");
  assert.equal(ribbonDate(new URL("https://x/api/desk/ribbon"), NOW), "2030-01-08", "default is the UTC day");
  for (const bad of ["?date=2030-02-30", "?date=2030-1-1", "?date=2030-01-09", "?other=1", "?date=2030-01-01&date=2030-01-02"]) {
    assert.throws(() => ribbonDate(new URL(`https://x/api/desk/ribbon${bad}`), NOW), /invalid/);
  }
  assert.equal(tapeOutcome({ activity: "filled", errors_present: false }), "filled");
  assert.equal(tapeOutcome({ activity: "submitted", errors_present: false }), null, "transport acceptance is not a fill");
  assert.equal(tapeOutcome({ activity: "no_signal", errors_present: true }), "error");
  assert.equal(tapeOutcome({ activity: "no_rebalance", errors_present: false }), "no_op");

  const { deps, env, calls } = world();
  const ok = await body(await deskRibbonResponse(get("/api/desk/ribbon"), env, deps));
  conforms("ribbon", ok);
  assert.deepEqual(ok.alert_badge, unknown("not_supported", coverage("unavailable", 0, null, ["not_supported"])), "no alerts store: unknown, never 0");
  assert.equal(ok.console_state.mode.status, "unknown");
  assert.equal(ok.console_state.mode.reason, "not_supported");
  assert.equal(ok.date_basis, "utc_day");
  assert.equal(ok.tape.status, "known");
  assert.ok(ok.tape.value.every(entry => entry.source_timezone === "America/New_York"));
  assert.ok(ok.tape.value.every(entry => entry.at.slice(0, 10) === "2030-01-08"), "only instants inside the UTC day");
  assert.ok(ok.sessions.every(session => session.state === "unknown" && session.holiday === null));
  assert.equal(ok.next_run.status, "unknown");
  assert.notEqual(ok.freshness.age_seconds, 0, "freshness is the stored observation age, not generated_at");
  assert.deepEqual(calls.filter(call => call.startsWith("runtime:")), ["runtime:2030-01-07", "runtime:2030-01-08"]);
  golden("ribbon", "ok", ok);

  const stale = world({ summaries: { "2030-01-07": "fail" } });
  const degraded = await body(await deskRibbonResponse(get("/api/desk/ribbon"), stale.env, stale.deps));
  conforms("ribbon", degraded);
  assert.equal(degraded.tape.status, "partial");
  assert.ok(degraded.tape.coverage.reasons.includes("read_failed"));
  golden("ribbon", "degraded", degraded);

  const accounts = [account(0), account(1)];
  const half = world({ accounts, summaries: { "2030-01-07": summaryFor(accounts.slice(0, 1), "2030-01-07"), "2030-01-08": summaryFor(accounts.slice(0, 1), "2030-01-08") } });
  const partialBody = await body(await deskRibbonResponse(get("/api/desk/ribbon"), half.env, half.deps));
  conforms("ribbon", partialBody);
  assert.equal(partialBody.tape.status, "partial");
  assert.deepEqual([partialBody.tape.coverage.included, partialBody.tape.coverage.total], [1, 2]);
  golden("ribbon", "partial", partialBody);

  const none = world({ accounts: [] });
  const emptyBody = await body(await deskRibbonResponse(get("/api/desk/ribbon?date=2030-01-07"), none.env, none.deps));
  conforms("ribbon", emptyBody);
  assert.equal(emptyBody.tape.coverage.state, "verified_empty");
  golden("ribbon", "empty", emptyBody);

  // A newer response time cannot refresh an old stored observation.
  const old = ribbonTape({ days: [{ date: "2030-01-07", summary: { accounts: [{ platform: "firstrade", account_alias: "fake-0", status: "stale", completeness: "complete", as_of: "2030-01-05T00:00:00Z", runs: [] }] } }],
    accounts: [{ platform: "firstrade", key: "fake-0", target_id: "firstrade/target0" }], date: "2030-01-08", readAt: NOW });
  assert.equal(old.tape.status, "stale");
  // Stale and incomplete: freshness never stands in for complete source coverage.
  const staleIncomplete = { platform: "firstrade", account_alias: "fake-0", status: "stale", completeness: "incomplete", as_of: "2030-01-05T00:00:00Z", runs: [] };
  const gap = ribbonTape({ days: [{ date: "2030-01-07", summary: { accounts: [staleIncomplete] } }],
    accounts: [{ platform: "firstrade", key: "fake-0", target_id: "firstrade/target0" }], date: "2030-01-08", readAt: NOW });
  assert.notEqual(gap.tape.coverage.state, "verified_empty", "an incomplete stale record is not a verified empty tape");
  assert.notEqual(gap.tape.status, "known");
  assert.notEqual(gap.tape.status, "stale");
  const gapRuns = runsToday({ targets: [{ platform: "firstrade", key: "fake-0" }], summary: { accounts: [{ ...staleIncomplete, runs: [{ id: "r", started_at: "2030-01-08T14:31:00Z", finished_at: "2030-01-08T14:32:00Z" }] }] },
    businessDate: "2030-01-08", now: NOW });
  assert.equal(gapRuns.status, "unknown", "an incomplete record does not count toward runs today");
  // Last run: only a fully read record may report "no run"; anything else stays unknown.
  const fullNoRun = { ...staleIncomplete, status: "ok", completeness: "complete", as_of: "2030-01-08T14:30:00Z" };
  assert.equal(lastRun(null, null, NOW).status, "unknown", "a failed daily read is not 'no run'");
  assert.equal(lastRun({ accounts: [] }, null, NOW).status, "unknown", "a missing record is not 'no run'");
  assert.equal(lastRun({ accounts: [staleIncomplete] }, staleIncomplete, NOW).status, "unknown", "an incomplete record is not 'no run'");
  assert.equal(lastRun({ accounts: [{ status: "read_failed" }] }, { status: "read_failed" }, NOW).reason, "read_failed");
  const verifiedNone = lastRun({ accounts: [fullNoRun] }, fullNoRun, NOW);
  assert.deepEqual([verifiedNone.status, verifiedNone.value], ["known", null], "a complete record with no finished run is a known null");
  assert.equal(freshness(old.observed, { now: NOW, ttlSeconds: 36 * 3600, staleKnown: old.stale }).data_status, "stale");
  const failedConfig = world({ config: false });
  const unreadable = await body(await deskRibbonResponse(get("/api/desk/ribbon"), failedConfig.env, failedConfig.deps));
  conforms("ribbon", unreadable);
  assert.equal(unreadable.tape.status, "unknown");
}

await import("./desk-n1-roles.mjs");
await import("./desk-n1-accounts-performance.mjs");
await import("./desk-n1-overview.mjs");
await import("./desk-n1-schedule.mjs");
await import("./desk-n1-worker.mjs");

console.log("Desk N1 projection validation passed: five read routes, golden payloads, read allowlist and zero writes");

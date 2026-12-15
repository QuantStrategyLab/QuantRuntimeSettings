// N1 five-route read projections (docs/desk-n1-read-projection-contract.md).
//
// Handler-level checks use fake sources and a fixed clock; the worker-level
// checks drive the real routes through worker.fetch with a spy runtime store
// and config store, and assert that only the three allowlisted read-only
// commands are reached, with zero writes and zero outbound fetches.
// DESK_N1_WRITE_FIXTURES=1 rewrites the golden fixtures from these scenarios.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import worker, { __test } from "../web/strategy-switch-console/worker.js";
import { coverage, freshness, known, partial, unknown, utcInstant } from "../web/strategy-switch-console/application/desk/n1.js";
import { IBKR_ACCOUNT_ID_UNAVAILABLE, accountsProjection, deskAccountsResponse } from "../web/strategy-switch-console/application/desk/accounts.js";
import { bookSparkline, deskOverviewResponse, lastRun, overviewProjection, overviewTotals, runsToday } from "../web/strategy-switch-console/application/desk/overview.js";
import {
  buildObservedCurves, deskPerformanceResponse, performanceProjection, performanceQuery, performanceWindow, decimal,
} from "../web/strategy-switch-console/application/desk/performance.js";
import {
  getPlatformDescriptor, isPlatformPaperAccountId, platformDailyProjectionPolicy, platformDefaultObservationRole,
  platformExternalFlowSource, platformHasStoredCredentialMaintenance, platformLabel, platformShortCode,
  platformSupportsHistory, platformUsesBrokerAccountId, validatePlatformAccountId,
} from "../web/strategy-switch-console/platform_adapters.js";
import {
  deskRibbonResponse, nextScheduledRun, projectFleetExecutionMode, ribbonBusinessDates, ribbonDate, ribbonTape, tapeOutcome,
} from "../web/strategy-switch-console/application/desk/ribbon.js";
import { isScheduledControlTarget, readbackTargets, targetObservationRole } from "../web/strategy-switch-console/application/desk/readback.js";
import {
  cleanAccountOption, normalizeAccountOptionsPayload, validateAccountOptionsSchemaOrThrow,
} from "../web/strategy-switch-console/application/strategy_and_account_normalizers/helpers.js";
import {
  catalogFingerprint, deskSwitchStrategiesResponse, switchStrategiesTargetId,
} from "../web/strategy-switch-console/application/desk/switch_strategies.js";
import { rangeStart } from "../web/strategy-switch-console/performance_math.js";
import { classifySql, createReadOnlyKv, createReadOnlyStorage } from "./helpers/read_only_storage.mjs";

const require = createRequire(new URL("../web/strategy-switch-console/package.json", import.meta.url));
const ajv = new (require("ajv/dist/2020").default)({ strict: false, allErrors: true });
require("ajv-formats")(ajv);
const schemaDir = new URL("../schemas/desk/", import.meta.url);
for (const file of readdirSync(schemaDir).filter(file => file.endsWith(".json") && file !== "manifest.json")) {
  ajv.addSchema(JSON.parse(readFileSync(new URL(file, schemaDir), "utf8")));
}
const conforms = (name, data) => {
  const check = ajv.getSchema(`https://schemas.example.invalid/qsl/desk/n1-${name}.json`);
  assert.ok(check(data), `${name}: ${ajv.errorsText(check.errors)}`);
};
const fixtureDir = new URL("./fixtures/desk/", import.meta.url);
const WRITE = process.env.DESK_N1_WRITE_FIXTURES === "1";
const golden = (name, scenario, body) => {
  const url = new URL(`n1-${name}.${scenario}.json`, fixtureDir);
  if (WRITE) writeFileSync(url, `${JSON.stringify(body, null, 2)}\n`);
  assert.deepEqual(body, JSON.parse(readFileSync(url, "utf8")), `n1-${name}.${scenario} golden payload drifted`);
};

// ---------------------------------------------------------------- fake world
const NOW = Date.parse("2030-01-08T15:00:00Z"); // Tue; NY 10:00, Shanghai 23:00.
const ID = (n) => String(n).repeat(64);
const READS = new Set(["account_facts_list", "account_facts_history_read", "credential_maintenance_read"]);

function account(index, { currency = "USD", amount = "1000", paper = false, staleHours = 0, identity = `fake-native-${index}` } = {}) {
  const key = `fake-${index}`;
  const option = { key, target_name: `target${index}`, service_name: `${key}-service`, deployment_selector: key,
    account_selector: "default", account_scope: "live", broker_environment: paper ? "paper" : "live", supported_domains: ["us_equity"] };
  const binding = { ...option, platform: "firstrade", account_key: key, broker_account_id: identity, target_id: key,
    source_binding: { kind: "deployment_runtime_account", id: ID(index + 1) } };
  delete binding.key; delete binding.broker_environment; delete binding.supported_domains;
  const snapshot = (date, value, finishedAt) => ({ schema_version: "firstrade_account_snapshot_history.v1",
    snapshot_schema_version: "firstrade_account_snapshot.v1", account_scope: "live", target_id: key,
    source_binding: { ...binding.source_binding, status: "bound" }, broker_account_id: identity,
    observed_started_at: new Date(Date.parse(finishedAt) - 60000).toISOString(), observed_finished_at: finishedAt,
    observation_date: date, snapshot_atomic: false, broker_reported_balances: [{ currency, net_assets: value }], cash: [] });
  const currentAt = new Date(NOW - staleHours * 3600000 - 120000).toISOString();
  return { key, option, binding, current: snapshot(currentAt.slice(0, 10), amount, currentAt), snapshot };
}

function historyDays(acct, values) {
  // One stored day per value, ending yesterday (Shanghai business dates, weekdays only).
  const days = [];
  let cursor = Date.parse("2030-01-07T00:00:00Z");
  for (let index = values.length - 1; index >= 0; index -= 1) {
    while ([0, 6].includes(new Date(cursor).getUTCDay())) cursor -= 86400000;
    const date = new Date(cursor).toISOString().slice(0, 10);
    days.unshift({ observation_date: date, target_id: acct.key, account_scope: "live", source_binding_id: acct.binding.source_binding.id,
      payload: acct.snapshot(date, values[index], `${date}T21:00:00.000Z`) });
    cursor -= 86400000;
  }
  return days;
}

const PROFILES = [
  { profile: "fake_growth", label: "Fake Growth", domain: "us_equity", allowed_execution_modes: ["live", "paper", "dry_run"],
    lifecycle_stage: "live_enabled", runtime_enabled: true, can_switch_live: true },
  { profile: "fake_research", label: "Fake Research", domain: "us_equity", allowed_execution_modes: ["paper", "dry_run"], lifecycle_stage: "research_active" },
  { profile: "fake_crypto", label: "Fake Crypto", domain: "crypto", allowed_execution_modes: ["live"], lifecycle_stage: "live_enabled" },
];

function summaryFor(accounts, date, { runs = true, status = "ok", completeness = "complete" } = {}) {
  return { date, accounts: accounts.map(acct => ({ platform: "firstrade", account_alias: acct.key, status, unavailable_reason: null, completeness,
    as_of: `${date}T14:30:00Z`,
    runs: runs ? [{ id: `run-${acct.key}`, started_at: `${date}T14:31:00Z`, finished_at: `${date}T14:32:00Z`, activity: "no_signal", errors_present: false }] : [] })) };
}

function world({ accounts = [account(0), account(1)], config = true, facts = true, credential = "7", history = null, summaries = {},
  profiles = PROFILES } = {}) {
  const calls = [];
  const options = { firstrade: accounts.map(acct => acct.option) };
  const bindings = { schema_version: "qsl_account_facts_bindings.v1", bindings: accounts.map(acct => acct.binding) };
  const stored = new Map(accounts.filter(acct => acct.current).map(acct => [`firstrade:${acct.key}`, acct.current]));
  const deps = {
    auth: async () => ({ allowed: true, login: "fake-reader" }),
    now: () => NOW,
    options: async () => { calls.push("options"); if (!config) throw Error("down"); return { options: accounts.length ? options : {}, revision: 3 }; },
    profiles: async () => { calls.push("profiles"); if (!profiles) throw Error("down"); return profiles; },
    domains: (platform, option) => option.supported_domains,
    eligibility: __test.deskStrategyEligibility,
    factsBindings: async () => { if (!facts) throw Error("down"); return bindings; },
    factsStored: async () => { calls.push("account_facts_list"); if (!facts) throw Error("down"); return stored; },
    command: async (env, command) => {
      calls.push(command.action);
      assert.ok(READS.has(command.action), `non-read command ${command.action}`);
      if (command.action === "credential_maintenance_read") {
        if (!credential) throw Error("down");
        return { id: "ibkr_flex", expires_at: "2030-01-15T00:00:00.000Z", phase: credential };
      }
      if (command.action === "account_facts_history_read") {
        const acct = accounts.find(item => item.key === command.account_key);
        const values = history?.[command.account_key];
        if (values === "fail") throw Error("down");
        return { ok: true, days: values ? historyDays(acct, values) : [] };
      }
      throw Error("unexpected");
    },
    runtimeDay: async (request, env, list, date, options) => { calls.push(`runtime:${date}`); if (options !== undefined) calls.push(`options:${date}:${JSON.stringify(options)}`); if (summaries[date] === "fail") throw Error("down"); return summaries[date] ?? summaryFor(accounts, date); },
  };
  return { deps, calls, env: { ACCOUNT_FACTS_READ_MODEL_ENABLED: "true" } };
}

const get = (path, init = {}) => new Request(`https://console.example${path}`, init);
async function body(response, status = 200) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  return response.json();
}
const assertNoPrivate = (payload) => {
  const text = JSON.stringify(payload);
  for (const secret of ["fake-native-", ID(1), ID(2), "default\""]) assert.ok(!text.includes(secret), `private value leaked: ${secret.slice(0, 12)}`);
};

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

// ---------------------------------------------------------------- B2. control plane vs observation plane
{
  // Explicit roles win; only the recognized vocabulary is accepted. Binance and
  // snapshot_only targets default out of the scheduled control plane.
  for (const role of ["active", "paused", "snapshot_only", "archived"]) {
    assert.equal(targetObservationRole({ platform: "ibkr", config: { observation_role: role } }), role);
    assert.equal(targetObservationRole({ platform: "ibkr", config: { observation_role: ` ${role.toUpperCase()} ` } }), role);
  }
  assert.equal(targetObservationRole({ platform: "binance", config: {} }), "snapshot_only", "V2 Option A Binance is observation-only");
  assert.equal(targetObservationRole({ platform: "firstrade", config: { snapshot_only: true } }), "snapshot_only");
  assert.equal(targetObservationRole({ platform: "firstrade", config: { snapshot_only: false } }), "active");
  assert.equal(targetObservationRole({ platform: "firstrade", config: {} }), "active");
  assert.equal(targetObservationRole({ platform: "firstrade", config: { observation_role: "unknown" } }), "active",
    "an unrecognized role never silently leaves the control plane");
  assert.equal(targetObservationRole({ platform: "binance", config: { observation_role: "unknown" } }), "active",
    "an unrecognized role fails safe into the control plane for Binance too");
  assert.equal(isScheduledControlTarget({ platform: "binance", config: { observation_role: "active" } }), true,
    "an explicit active role wins over the platform default");
  assert.equal(isScheduledControlTarget({ platform: "firstrade", config: { observation_role: "paused" } }), false);

  // Explicit roles survive the env/KV normalizer round-trip.
  const loadedPaused = cleanAccountOption({ key: "paused-ft", target_name: "paused-ft",
    observation_role: " Paused ", snapshot_only: false }, "firstrade", 0);
  assert.deepEqual([loadedPaused.observation_role, loadedPaused.snapshot_only], ["paused", false],
    "an explicit paused role and strict boolean survive cleanAccountOption");
  const loadedSnapshot = cleanAccountOption({ key: "snap-ft", target_name: "snap-ft", snapshot_only: true }, "firstrade", 0);
  const loadedActiveBinance = cleanAccountOption({ key: "spot", target_name: "spot", observation_role: "active" }, "binance", 0);
  const loadedTargets = readbackTargets({ options: normalizeAccountOptionsPayload({
    firstrade: [loadedPaused, loadedSnapshot], binance: [loadedActiveBinance],
  }), revision: 3 });
  const loadedByTarget = new Map(loadedTargets.map(target => [target.id, target]));
  assert.equal(targetObservationRole(loadedByTarget.get("firstrade/paused-ft")), "paused",
    "a paused Firstrade stays paused after the env/KV round-trip");
  assert.equal(targetObservationRole(loadedByTarget.get("firstrade/snap-ft")), "snapshot_only");
  assert.equal(isScheduledControlTarget(loadedByTarget.get("binance/spot")), true,
    "an explicit active Binance stays in the control cohort");
  assert.throws(() => cleanAccountOption({ key: "bad", observation_role: "unknown" }, "firstrade", 0),
    /observation_role is invalid/, "an unknown role fails closed");
  assert.throws(() => cleanAccountOption({ key: "bad", snapshot_only: "true" }, "firstrade", 0),
    /snapshot_only must be boolean/, "a non-boolean snapshot_only is rejected");

  // Tape and next-run denominators: observation-only targets are outside the control
  // cohort, absent observation rows do not degrade control coverage, and stored runs render.
  const controlRows = summaryFor([account(0)], "2030-01-08").accounts;
  const controlAccount = { platform: "firstrade", key: "fake-0", target_id: "firstrade/target0" };
  const observationAccount = { platform: "binance", key: "spot", target_id: "binance/spot" };
  const observationRun = { id: "bn-run", started_at: "2030-01-08T14:31:00Z", finished_at: "2030-01-08T14:32:00Z",
    activity: "no_signal", errors_present: false };
  const absentObsTape = ribbonTape({
    days: [{ date: "2030-01-08", summary: { accounts: controlRows } }],
    accounts: [controlAccount, observationAccount], date: "2030-01-08", readAt: NOW,
  });
  assert.deepEqual([absentObsTape.tape.status, absentObsTape.tape.coverage.state, absentObsTape.tape.coverage.total],
    ["known", "complete", 1], "an absent observation-only row does not degrade scheduled control coverage");
  const mixedTape = ribbonTape({
    days: [{ date: "2030-01-08", summary: { accounts: [...controlRows,
      { platform: "binance", account_alias: "spot", status: "ok", completeness: "complete", as_of: "2030-01-08T14:30:00Z", runs: [observationRun] }] } }],
    accounts: [controlAccount, observationAccount], date: "2030-01-08", readAt: NOW,
  });
  assert.deepEqual([mixedTape.tape.status, mixedTape.tape.coverage.state, mixedTape.tape.coverage.total], ["known", "complete", 1]);
  assert.ok(mixedTape.tape.value.some(entry => entry.target_id === "binance/spot" && entry.id === "binance/spot#bn-run"),
    "an observation-only target's stored run is still rendered");
  const observationOnlyTape = ribbonTape({
    days: [{ date: "2030-01-08", summary: { accounts: [{ platform: "binance", account_alias: "spot", status: "ok",
      completeness: "complete", as_of: "2030-01-08T14:30:00Z", runs: [observationRun] }] } }],
    accounts: [observationAccount], date: "2030-01-08", readAt: NOW,
  });
  assert.deepEqual([observationOnlyTape.tape.status, observationOnlyTape.tape.coverage.state, observationOnlyTape.tape.coverage.total],
    ["known", "complete", 0], "an observation-only-only console keeps a zero control denominator");
  assert.deepEqual(observationOnlyTape.tape.value.map(entry => entry.id), ["binance/spot#bn-run"],
    "its stored run survives the zero-denominator tape");
  const scheduledRow = { platform: "firstrade", account_alias: "fake-0", status: "ok", completeness: "complete",
    as_of: "2030-01-08T14:30:00Z", read_error_codes: [], runs: [],
    schedule: { state: "not_due", business_date: "2030-01-08", timezone: "America/New_York", next_due_at: "2030-01-08T20:55:00Z" } };
  const nextRun = nextScheduledRun({ summary: { accounts: [scheduledRow] }, accounts: [controlAccount, observationAccount],
    businessDate: "2030-01-08", now: NOW });
  assert.deepEqual([nextRun.status, nextRun.value.target_id, nextRun.coverage.included, nextRun.coverage.total],
    ["known", "firstrade/target0", 1, 1], "the observation-only target is not a missing schedule");

  // Zero control accounts plus a failed full-day read is unknown, not verified empty.
  const readFailedTape = ribbonTape({ days: [{ date: "2030-01-08", summary: null }],
    accounts: [observationAccount], date: "2030-01-08", readAt: NOW });
  assert.deepEqual([readFailedTape.tape.status, readFailedTape.tape.reason, readFailedTape.tape.observed_at],
    ["unknown", "read_failed", null], "a failed read never fabricates an observation instant");

  // The zero-control branch honours run truncation.
  const truncatedAccounts = Array.from({ length: 6 }, (_, index) => ({ platform: "binance", key: `spot-${index}`,
    target_id: `binance/spot-${index}` }));
  const truncatedRows = truncatedAccounts.map((acct, accountIndex) => ({ platform: "binance", account_alias: acct.key,
    status: "ok", completeness: "complete", as_of: "2030-01-08T14:30:00Z",
    runs: Array.from({ length: 20 }, (_, runIndex) => ({ id: `run-${accountIndex}-${runIndex}`,
      started_at: `2030-01-08T14:${String(runIndex).padStart(2, "0")}:00Z`,
      finished_at: `2030-01-08T14:${String(runIndex).padStart(2, "0")}:30Z`, activity: "no_signal", errors_present: false })) }));
  const truncatedTape = ribbonTape({ days: [{ date: "2030-01-08", summary: { accounts: truncatedRows } }],
    accounts: truncatedAccounts, date: "2030-01-08", readAt: NOW });
  assert.deepEqual([truncatedTape.tape.status, truncatedTape.tape.coverage.state, truncatedTape.tape.value.length,
    truncatedTape.tape.coverage.total], ["partial", "partial", 100, 0], "120 runs capped at 100 stay partial");
  assert.ok(truncatedTape.tape.coverage.reasons.includes("coverage_incomplete"));

  // A stale observation source still marks the displayed tape stale.
  const staleObservationRow = { platform: "binance", account_alias: "spot", status: "stale", completeness: "complete",
    as_of: "2030-01-08T14:30:00Z", runs: [observationRun] };
  const mixedStaleTape = ribbonTape({ days: [{ date: "2030-01-08", summary: { accounts: [...controlRows, staleObservationRow] } }],
    accounts: [controlAccount, observationAccount], date: "2030-01-08", readAt: NOW });
  assert.deepEqual([mixedStaleTape.tape.status, mixedStaleTape.stale], ["stale", true]);
  assert.ok(mixedStaleTape.tape.value.some(entry => entry.id === "binance/spot#bn-run"));
  const staleObservationOnlyTape = ribbonTape({ days: [{ date: "2030-01-08", summary: { accounts: [staleObservationRow] } }],
    accounts: [observationAccount], date: "2030-01-08", readAt: NOW });
  assert.deepEqual([staleObservationOnlyTape.tape.status, staleObservationOnlyTape.stale], ["stale", true]);

  // An observation run without started_at keeps time_basis_unavailable and retains stored as_of.
  const undatedObservationRow = { platform: "binance", account_alias: "spot", status: "ok", completeness: "complete",
    as_of: "2030-01-08T14:30:00Z", runs: [{ ...observationRun, id: "undated-run", started_at: null }] };
  const undatedObservationTape = ribbonTape({ days: [{ date: "2030-01-08", summary: { accounts: [undatedObservationRow] } }],
    accounts: [observationAccount], date: "2030-01-08", readAt: NOW });
  assert.deepEqual([undatedObservationTape.tape.status, undatedObservationTape.tape.reason],
    ["unknown", "time_basis_unavailable"], "an undated observation run is never a verified empty tape");
  assert.deepEqual(undatedObservationTape.observed, ["2030-01-08T14:30:00Z"]);
  const emptyControlRow = { platform: "firstrade", account_alias: "fake-0", status: "ok", completeness: "complete",
    as_of: "2030-01-08T14:30:00Z", runs: [] };
  const undatedMixedTape = ribbonTape({ days: [{ date: "2030-01-08", summary: { accounts: [emptyControlRow, undatedObservationRow] } }],
    accounts: [controlAccount, observationAccount], date: "2030-01-08", readAt: NOW });
  assert.deepEqual([undatedMixedTape.tape.status, undatedMixedTape.tape.coverage.state, undatedMixedTape.tape.coverage.reasons],
    ["partial", "partial", ["time_basis_unavailable"]],
    "an empty active day plus an undated observation run is partial, never verified empty");

  // Fleet mode votes over the control cohort only.
  const fleetAccounts = [
    { platform: "firstrade", key: "fake-0", target_id: "firstrade/target0", runtime_status_target_id: "rt.fake-0" },
    { platform: "binance", key: "spot", target_id: "binance/spot", runtime_status_target_id: "rt.spot" },
  ];
  const lifecycleEntry = (targetId, platform, mode, observedAt) => ({
    observed_at: "2030-01-08T14:59:00Z", evidence_valid_for_seconds: 3600,
    freshness: { data_status: "ready" }, deployment_freshness: { data_status: "ready" },
    target: { target_id: targetId, target: { platform, configured_state: "enabled", execution_mode: mode },
      deployment: { observed_at: observedAt, runtime_enabled: true, scheduler_state: "enabled",
        strategy_profile: "fake_growth", execution_mode: mode } },
  });
  const singleFleet = projectFleetExecutionMode({ accounts: fleetAccounts, now: NOW,
    snapshot: { errors: [], targets: [lifecycleEntry("rt.fake-0", "firstrade", "paper", "2030-01-08T14:50:00Z")] } });
  assert.deepEqual([singleFleet.status, singleFleet.mode, singleFleet.cohort_count, singleFleet.observed_count, singleFleet.observed_at],
    ["single_mode", "paper", 1, 1, "2030-01-08T14:50:00Z"]);
  assert.equal(singleFleet.cohort_basis, "scheduled_control_targets", "cohort_basis excludes the observation target");

  // Binding uniqueness spans active and observation targets; only the vote is control-only.
  const collisionActive = { platform: "firstrade", key: "fake-0", target_id: "firstrade/target0", runtime_status_target_id: "rt.shared" };
  const collisionObservation = { platform: "binance", key: "spot", target_id: "binance/spot", runtime_status_target_id: "rt.shared" };
  const collisionFleet = projectFleetExecutionMode({ accounts: [collisionActive, collisionObservation], now: NOW,
    snapshot: { errors: [], targets: [lifecycleEntry("rt.shared", "firstrade", "live", "2030-01-08T14:50:00Z")] } });
  assert.ok(collisionFleet.conflict_count > 0, "an active+observation target-id collision is a conflict");
  assert.equal(collisionFleet.status, "incomplete");
  assert.equal(collisionFleet.cohort_count, 1, "the observation target does not vote");
  assert.equal(collisionFleet.cohort_basis, "scheduled_control_targets");

  const collisionFirst = account(0);
  collisionFirst.option.runtime_status_target_id = "rt.shared";
  const collisionWorld = world({ accounts: [collisionFirst] });
  collisionWorld.deps.options = async () => ({ options: {
    firstrade: [collisionFirst.option],
    binance: [{ key: "spot", target_name: "spot", account_scope: "spot", account_selector: "spot",
      runtime_status_target_id: "rt.shared" }],
  }, revision: 3 });
  collisionWorld.deps.runtimeLifecycle = async () => ({ errors: [], targets: [
    lifecycleEntry("rt.shared", "firstrade", "live", "2030-01-08T14:50:00Z"),
  ] });
  const collisionRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), collisionWorld.env, collisionWorld.deps));
  conforms("ribbon", collisionRibbon);
  assert.ok(collisionRibbon.fleet_mode_summary.conflict_count > 0);
  assert.equal(collisionRibbon.console_state.mode.status, "unknown", "a binding conflict never publishes known(live)");
  assert.equal(collisionRibbon.console_state.mode.reason, "not_supported");

  // A complete fresh single-mode fleet reports single_mode in fleet_mode_summary while
  // console_state.mode stays not_supported until UI + contract docs adopt promotion together.
  const fleetFirst = account(0);
  fleetFirst.option.runtime_status_target_id = "rt.fake-0";
  const fleetSecond = account(1);
  fleetSecond.option.runtime_status_target_id = "rt.fake-1";
  const fleetWorld = world({ accounts: [fleetFirst, fleetSecond] });
  fleetWorld.deps.runtimeLifecycle = async () => ({ errors: [], targets: [
    lifecycleEntry("rt.fake-0", "firstrade", "live", "2030-01-08T14:50:00Z"),
    lifecycleEntry("rt.fake-1", "firstrade", "live", "2030-01-08T14:52:00Z"),
  ] });
  const fleetRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), fleetWorld.env, fleetWorld.deps));
  conforms("ribbon", fleetRibbon);
  assert.equal(fleetRibbon.fleet_mode_summary.status, "single_mode");
  assert.equal(fleetRibbon.fleet_mode_summary.mode, "live");
  assert.equal(fleetRibbon.fleet_mode_summary.observed_at, "2030-01-08T14:50:00Z");
  assert.equal(fleetRibbon.console_state.mode.status, "unknown");
  assert.equal(fleetRibbon.console_state.mode.reason, "not_supported");
  assert.equal(fleetRibbon.fleet_mode_summary.cohort_basis, "all_configured_targets",
    "an all-active fleet keeps the all-configured basis");
  const mixedWorldForMode = world({ accounts: [fleetFirst, fleetSecond] });
  mixedWorldForMode.deps.runtimeLifecycle = async () => ({ errors: [], targets: [
    lifecycleEntry("rt.fake-0", "firstrade", "paper", "2030-01-08T14:50:00Z"),
    lifecycleEntry("rt.fake-1", "firstrade", "live", "2030-01-08T14:52:00Z"),
  ] });
  const mixedRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), mixedWorldForMode.env, mixedWorldForMode.deps));
  conforms("ribbon", mixedRibbon);
  assert.equal(mixedRibbon.fleet_mode_summary.status, "mixed", "mixed fleet evidence reports mixed status");
  assert.equal(mixedRibbon.fleet_mode_summary.mode, null);
  assert.equal(mixedRibbon.fleet_mode_summary.observed_count, 2);
  assert.equal(mixedRibbon.fleet_mode_summary.cohort_count, 2);
  assert.equal(mixedRibbon.console_state.mode.reason, "not_supported", "mixed fleet evidence is not a global mode");

  const staleLifecycleWorld = world({ accounts: [fleetFirst] });
  staleLifecycleWorld.deps.runtimeLifecycle = async () => ({
    errors: [],
    targets: [{
      ...lifecycleEntry("rt.fake-0", "firstrade", "live", "2030-01-08T10:00:00Z"),
      freshness: { data_status: "stale" },
      deployment_freshness: { data_status: "stale" },
    }],
  });
  const staleLifecycleRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), staleLifecycleWorld.env, staleLifecycleWorld.deps));
  conforms("ribbon", staleLifecycleRibbon);
  assert.equal(staleLifecycleRibbon.fleet_mode_summary.status, "incomplete", "stale lifecycle evidence degrades fleet_mode_summary");
  assert.equal(staleLifecycleRibbon.fleet_mode_summary.mode, null);
  assert.equal(staleLifecycleRibbon.fleet_mode_summary.stale_count, 1);
  assert.equal(staleLifecycleRibbon.fleet_mode_summary.observed_count, 0);
  assert.equal(staleLifecycleRibbon.console_state.mode.status, "unknown", "stale lifecycle evidence never promotes console_state.mode");
  assert.equal(staleLifecycleRibbon.console_state.mode.reason, "not_supported");

  // Non-string observation_role and contradictory active + snapshot_only:true are rejected fail-closed.
  assert.throws(
    () => cleanAccountOption({ key: "bin", label: "Binance", target_name: "bin", observation_role: ["active"] }, "binance", 0),
    /must be a string/,
    "array observation_role must be rejected instead of coerced via String()",
  );
  assert.throws(
    () => cleanAccountOption({ key: "bin", label: "Binance", target_name: "bin", observation_role: "active", snapshot_only: true }, "binance", 0),
    /cannot combine observation_role active with snapshot_only true/,
  );
  assert.throws(
    () => validateAccountOptionsSchemaOrThrow({ binance: [{ key: "bin", label: "Binance", target_name: "bin", observation_role: "active", snapshot_only: true }] }),
    /cannot combine observation_role active with snapshot_only true/,
  );

  // Binding conflicts across observation-only targets and missing snapshots fail closed.
  const obsA = { platform: "longbridge", key: "hk", target_id: "longbridge/hk", runtime_status_target_id: "shared-obs", observation_role: "paused" };
  const obsB = { platform: "longbridge", key: "sg", target_id: "longbridge/sg", runtime_status_target_id: "shared-obs", observation_role: "paused" };
  const actA = { platform: "ibkr", key: "main", target_id: "ibkr/main", runtime_status_target_id: "ibkr-main" };
  const obsCollideFleet = projectFleetExecutionMode({
    accounts: [actA, obsA, obsB],
    snapshot: { errors: [], targets: [lifecycleEntry("ibkr-main", "ibkr", "live", "2030-01-08T14:55:00Z")] },
    now: NOW,
  });
  assert.equal(obsCollideFleet.status, "incomplete");
  assert.equal(obsCollideFleet.mode, null);
  assert.equal(obsCollideFleet.observed_count, 1, "the active control target is fresh/observed; only the observation collision blocks single_mode");
  assert.ok(obsCollideFleet.conflict_count >= 2);
  assert.ok(obsCollideFleet.reasons.includes("runtime_binding_conflict"));

  // End-to-end deskRibbonResponse: a clean fresh single-mode control target with two colliding
  // observation-only targets never promotes console_state.mode to known(live).
  const obsCollideWorld = world({ accounts: [fleetFirst] });
  obsCollideWorld.deps.options = async () => ({
    options: {
      firstrade: [fleetFirst.option],
      longbridge: [
        { key: "hk", target_name: "hk", account_scope: "hk", account_selector: "hk", observation_role: "paused", runtime_status_target_id: "shared-obs" },
        { key: "sg", target_name: "sg", account_scope: "sg", account_selector: "sg", observation_role: "paused", runtime_status_target_id: "shared-obs" },
      ],
    },
    revision: 3,
  });
  obsCollideWorld.deps.runtimeLifecycle = async () => ({
    errors: [],
    targets: [lifecycleEntry("rt.fake-0", "firstrade", "live", "2030-01-08T14:50:00Z")],
  });
  const obsCollideRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), obsCollideWorld.env, obsCollideWorld.deps));
  conforms("ribbon", obsCollideRibbon);
  assert.equal(obsCollideRibbon.fleet_mode_summary.observed_count, 1);
  assert.ok(obsCollideRibbon.fleet_mode_summary.conflict_count >= 2);
  assert.equal(obsCollideRibbon.console_state.mode.status, "unknown");
  assert.equal(obsCollideRibbon.console_state.mode.reason, "not_supported");

  // All-observation fleet (zero control targets) with colliding runtime bindings stays incomplete.
  const obsOnlyCollideFleet = projectFleetExecutionMode({
    accounts: [obsA, obsB],
    snapshot: { errors: [], targets: [] },
    now: Date.parse("2026-08-18T15:00:00.000Z"),
  });
  assert.equal(obsOnlyCollideFleet.status, "incomplete");
  assert.equal(obsOnlyCollideFleet.cohort_count, 0);
  assert.equal(obsOnlyCollideFleet.conflict_count, 2);
  assert.ok(obsOnlyCollideFleet.reasons.includes("runtime_binding_conflict"));

  const noSnapCollide = projectFleetExecutionMode({
    accounts: [actA, { ...obsA, runtime_status_target_id: "ibkr-main" }],
    snapshot: null,
    now: Date.parse("2026-08-18T15:00:00.000Z"),
  });
  assert.ok(noSnapCollide.conflict_count >= 2);
  assert.ok(noSnapCollide.reasons.includes("runtime_binding_conflict"));

  // Partial, read_failed, stale, and null-as_of observation rows degrade honestly.
  const partialObsTape = ribbonTape({
    accounts: [obsA],
    days: [{ date: "2026-08-18", summary: { accounts: [{ platform: "longbridge", account_alias: "hk", status: "partial", completeness: "incomplete", as_of: "2026-08-18T14:30:00.000Z", runs: [] }] } }],
    date: "2026-08-18",
    readAt: "2026-08-18T15:00:00.000Z",
  });
  assert.equal(partialObsTape.tape.status, "unknown");
  assert.equal(partialObsTape.tape.reason, "coverage_incomplete");

  const mixedFailedObsTape = ribbonTape({
    accounts: [actA, obsA],
    days: [{
      date: "2026-08-18",
      summary: {
        accounts: [
          { platform: "ibkr", account_alias: "main", status: "ok", completeness: "complete", as_of: "2026-08-18T14:55:00.000Z", runs: [] },
          { platform: "longbridge", account_alias: "hk", status: "read_failed", as_of: null, runs: [] },
        ],
      },
    }],
    date: "2026-08-18",
    readAt: "2026-08-18T15:00:00.000Z",
  });
  assert.equal(mixedFailedObsTape.tape.status, "partial");
  assert.ok(mixedFailedObsTape.tape.coverage.reasons.includes("read_failed"));

  const staleEmptyObsTape = ribbonTape({
    accounts: [obsA],
    days: [{ date: "2026-08-18", summary: { accounts: [{ platform: "longbridge", account_alias: "hk", status: "stale", completeness: "complete", as_of: "2026-08-18T14:30:00.000Z", runs: [] }] } }],
    date: "2026-08-18",
    readAt: "2026-08-18T15:00:00.000Z",
  });
  assert.equal(staleEmptyObsTape.stale, true);
  assert.equal(staleEmptyObsTape.tape.status, "stale");
  assert.equal(staleEmptyObsTape.tape.observed_at, "2026-08-18T14:30:00Z");

  // Present empty observation row missing as_of never fabricates observed_at from readAt.
  const nullAsOfEmptyObsTape = ribbonTape({
    accounts: [obsA],
    days: [{ date: "2030-01-08", summary: { accounts: [{ platform: "longbridge", account_alias: "hk", status: "ok", completeness: "complete", as_of: null, runs: [] }] } }],
    date: "2030-01-08",
    readAt: NOW,
  });
  assert.equal(nullAsOfEmptyObsTape.tape.status, "unknown");
  assert.equal(nullAsOfEmptyObsTape.tape.reason, "time_basis_unavailable");
  assert.equal(nullAsOfEmptyObsTape.tape.observed_at, null);

  // Round-trip validation directly through validateAccountOptionsSchemaOrThrow (including id-only entries).
  const schemaRoundTrip = validateAccountOptionsSchemaOrThrow({
    firstrade: [
      { key: "paused-ft", label: "Paused FT", target_name: "paused-ft", observation_role: " Paused ", snapshot_only: false },
      { key: "paused-ft", label: "Active FT", target_name: "paused-ft", observation_role: "active", snapshot_only: false },
      { id: "id-only-ft", label: "ID Only FT", observation_role: "archived", snapshot_only: true },
    ],
    binance: [{ key: "spot", label: "Binance", target_name: "spot", snapshot_only: true }],
  });
  assert.equal(schemaRoundTrip.firstrade[0].observation_role, "paused");
  assert.equal(schemaRoundTrip.firstrade[0].snapshot_only, false);
  assert.equal(schemaRoundTrip.firstrade[1].observation_role, "active");
  assert.equal(schemaRoundTrip.firstrade[2].key, "id-only-ft");
  assert.equal(schemaRoundTrip.firstrade[2].observation_role, "archived");
  assert.equal(schemaRoundTrip.firstrade[2].snapshot_only, true);
  assert.equal(schemaRoundTrip.binance[0].snapshot_only, true);
  assert.throws(
    () => validateAccountOptionsSchemaOrThrow({ firstrade: [{ key: "bad", target_name: "bad", observation_role: "invalid" }] }),
    /observation_role is invalid/,
  );

  // Zero-control console with absent rows never fabricates observed_at from readAt.
  const absentObsOnlyTape = ribbonTape({
    accounts: [obsA],
    days: [{ date: "2030-01-08", summary: { accounts: [] } }],
    date: "2030-01-08",
    readAt: NOW,
  });
  assert.deepEqual([absentObsOnlyTape.tape.status, absentObsOnlyTape.tape.reason, absentObsOnlyTape.tape.observed_at],
    ["unknown", "time_basis_unavailable", null]);
  const obsOnlyNextRun = nextScheduledRun({
    summary: { accounts: [] }, accounts: [obsA], businessDate: "2030-01-08", now: NOW,
  });
  assert.deepEqual([obsOnlyNextRun.status, obsOnlyNextRun.reason], ["unknown", "source_unavailable"]);

  // Zero-control runs-present row missing as_of degrades explicitly to unknown(time_basis_unavailable).
  const nullObservedObsTape = ribbonTape({
    accounts: [obsA],
    days: [{ date: "2030-01-08", summary: { accounts: [{ platform: "longbridge", account_alias: "hk", status: "ok", completeness: "complete", as_of: null, runs: [observationRun] }] } }],
    date: "2030-01-08",
    readAt: NOW,
  });
  assert.equal(nullObservedObsTape.tape.status, "unknown");
  assert.equal(nullObservedObsTape.tape.reason, "time_basis_unavailable");
  assert.equal(nullObservedObsTape.tape.observed_at, null);

  // End-to-end deskRibbonResponse with a non-Binance paused Firstrade target alongside an active target.
  const activeFt = account(0);
  activeFt.option.runtime_status_target_id = "rt.active-ft";
  const pausedFt = account(1);
  pausedFt.option.observation_role = "paused";
  pausedFt.option.runtime_status_target_id = "rt.paused-ft";
  const mixedRoleWorld = world({
    accounts: [activeFt, pausedFt],
    summaries: {
      "2030-01-07": summaryFor([activeFt], "2030-01-07"),
      "2030-01-08": {
        date: "2030-01-08",
        accounts: [{
          platform: "firstrade", account_alias: activeFt.key, status: "ok", completeness: "complete",
          as_of: "2030-01-08T14:30:00Z", read_error_codes: [], runs: summaryFor([activeFt], "2030-01-08").accounts[0].runs,
          schedule: { state: "not_due", business_date: "2030-01-08", timezone: "America/New_York", next_due_at: "2030-01-08T20:55:00Z" },
        }],
      },
    },
  });
  mixedRoleWorld.deps.runtimeLifecycle = async () => ({
    errors: [],
    targets: [lifecycleEntry("rt.active-ft", "firstrade", "live", "2030-01-08T14:50:00Z")],
  });
  const mixedRoleRibbon = await body(await deskRibbonResponse(get("/api/desk/ribbon"), mixedRoleWorld.env, mixedRoleWorld.deps));
  conforms("ribbon", mixedRoleRibbon);
  assert.deepEqual([mixedRoleRibbon.tape.status, mixedRoleRibbon.tape.coverage.included, mixedRoleRibbon.tape.coverage.total], ["known", 1, 1]);
  assert.deepEqual([mixedRoleRibbon.next_run.status, mixedRoleRibbon.next_run.coverage.included, mixedRoleRibbon.next_run.coverage.total], ["known", 1, 1]);
  assert.equal(mixedRoleRibbon.fleet_mode_summary.cohort_count, 1);
  assert.equal(mixedRoleRibbon.fleet_mode_summary.cohort_basis, "scheduled_control_targets");
  assert.equal(mixedRoleRibbon.fleet_mode_summary.status, "single_mode");
  assert.equal(mixedRoleRibbon.fleet_mode_summary.mode, "live");
  assert.equal(mixedRoleRibbon.console_state.mode.status, "unknown");
  assert.equal(mixedRoleRibbon.console_state.mode.reason, "not_supported");
}

// ---------------------------------------------------------------- C. accounts
{
  const { deps, env } = world();
  const ok = await body(await deskAccountsResponse(get("/api/desk/accounts"), env, deps));
  conforms("accounts", ok);
  const [broker] = ok.brokers.value;
  assert.equal(broker.connectivity.reason, "not_supported");
  assert.equal(broker.heartbeat.reason, "not_supported");
  assert.equal(broker.last_order.reason, "not_supported");
  assert.equal(broker.config.state, "unknown");
  assert.equal(broker.config.drift_count.status, "unknown", "no readback: drift is unknown, never synced/0");
  assert.equal(broker.data_freshness.data_status, "ready");
  assert.deepEqual(broker.credential.expiry, { status: "unknown", reason: "not_supported" }, "no expiry source for this platform");
  assertNoPrivate(ok);
  golden("accounts", "ok", ok);

  const staleWorld = world({ accounts: [account(0, { staleHours: 40 }), account(1)], credential: null });
  const degraded = await body(await deskAccountsResponse(get("/api/desk/accounts"), staleWorld.env, staleWorld.deps));
  conforms("accounts", degraded);
  assert.equal(degraded.brokers.value[0].data_freshness.data_status, "stale");
  golden("accounts", "degraded", degraded);

  const missing = account(1); delete missing.current;
  const partWorld = world({ accounts: [account(0), missing] });
  const partialBody = await body(await deskAccountsResponse(get("/api/desk/accounts"), partWorld.env, partWorld.deps));
  conforms("accounts", partialBody);
  assert.deepEqual(partialBody.brokers.value[0].data_freshness, { data_status: "unavailable", age_seconds: null },
    "one target without a stored snapshot: no ready freshness for the broker");
  golden("accounts", "partial", partialBody);

  const none = world({ accounts: [] });
  const emptyBody = await body(await deskAccountsResponse(get("/api/desk/accounts"), none.env, none.deps));
  conforms("accounts", emptyBody);
  assert.equal(emptyBody.brokers.coverage.state, "verified_empty");
  golden("accounts", "empty", emptyBody);

  const down = world({ config: false });
  const failed = await body(await deskAccountsResponse(get("/api/desk/accounts"), down.env, down.deps));
  conforms("accounts", failed);
  assert.equal(failed.brokers.status, "unknown", "an unreadable configuration is not zero brokers");
  const disabled = world();
  const off = await body(await deskAccountsResponse(get("/api/desk/accounts"), {}, disabled.deps));
  assert.equal(off.brokers.value[0].data_freshness.data_status, "unavailable", "a disabled facts model is not fresh");

  // Authenticated IBKR account refs are the validated native ID (U live, DU
  // paper), or an explicit bilingual unavailable text when the selector is
  // missing or invalid; target IDs stay platform/target_name and other
  // selectors stay masked.
  const ibkrOptions = {
    ibkr: [
      { key: "tqqq", label: "tqqq", target_name: "tqqq", account_scope: "live", account_selector: "U00000001" },
      { key: "soxl", label: "soxl", target_name: "soxl", broker_environment: "paper", account_scope: "paper", account_selector: "DU0000002" },
      { key: "invalid", label: "tqqq", target_name: "invalid", account_selector: "EXAMPLE0003" },
      { key: "unbound", label: "soxl", target_name: "unbound" },
    ],
    firstrade: [
      { key: "fake-9", target_name: "target9", account_selector: "U00000009" },
      { key: "default", target_name: "live_scope", account_scope: "live", account_selector: "default" },
    ],
    binance: [
      { key: "spot", target_name: "spot_main", account_scope: "spot", account_selector: "spot" },
      { key: "acct-bn", target_name: "raw_bn", account_selector: "88776655" },
      { key: "bad-scope", target_name: "bad_scope", account_scope: "99887766", account_selector: "99887766" },
    ],
    longbridge: [
      { key: "hk_slot", target_name: "hk_slot", account_scope: "hk", account_selector: "LB123456" },
      { key: "acct-lb", target_name: "raw_lb", account_selector: "LB123456" },
    ],
    schwab: [
      { key: "paper_slot", target_name: "paper_slot", broker_environment: "paper", account_selector: "99887766" },
      { key: "acct-sw", target_name: "raw_sw", account_selector: "44556677" },
    ],
  };
  const optionsBefore = JSON.stringify(ibkrOptions);
  const ibkrWorld = world();
  const ibkrDeps = { ...ibkrWorld.deps, options: async () => ({ options: ibkrOptions, revision: 3 }) };
  const ibkrBody = await body(await deskAccountsResponse(get("/api/desk/accounts"), {}, ibkrDeps));
  conforms("accounts", ibkrBody);
  const refs = Object.fromEntries(ibkrBody.brokers.value.flatMap(broker => broker.targets.map(row => [row.target_id, row.account_ref])));
  assert.deepEqual(refs, {
    "binance/bad_scope": "Binance ••••7766",
    "binance/raw_bn": "Binance ••••6655",
    "binance/spot_main": "spot",
    "firstrade/live_scope": "live",
    "firstrade/target9": "Firstrade ••••0009",
    "ibkr/tqqq": "U00000001",
    "ibkr/soxl": "DU0000002",
    "ibkr/invalid": "账户号不可用 / Account ID unavailable",
    "ibkr/unbound": "账户号不可用 / Account ID unavailable",
    "longbridge/hk_slot": "hk",
    "longbridge/raw_lb": "LongBridge ••••3456",
    "schwab/paper_slot": "paper",
    "schwab/raw_sw": "Schwab ••••6677",
  }, "IBKR refs are native IDs or explicitly unavailable even with safe scope; non-IBKR safe scopes match overviewAccountRef while raw or unrecognized scopes stay masked");
  assert.equal(IBKR_ACCOUNT_ID_UNAVAILABLE, refs["ibkr/unbound"]);
  assert.equal(JSON.stringify(ibkrOptions), optionsBefore, "the configured options are not rewritten");

  // Wave 2 backfill: verified current-revision readback_9a populates accounts[].config
  // (synced / drift / partial drift) while absent, stale-revision, or incomplete snapshots stay unknown.
  const rbTarget0 = { key: "fake-0", target_name: "target0", broker_environment: "live", account_selector: "U00001001" };
  const rbTarget1 = { key: "fake-1", target_name: "target1", broker_environment: "live", account_selector: "U00001002" };
  const rbConfig = { ok: true, value: { revision: 3, options: { ibkr: [rbTarget0, rbTarget1] } } };
  const makeRb = (targetId, suffix, { status = "match", observedAt = "2030-01-08T14:55:00Z", revision = 3, depStatus = "ready", ttl = 3600 } = {}) => ({
    target_id: targetId,
    read_at: observedAt,
    saved_revision: revision,
    overall: status,
    identity: { broker_environment: "live", account_suffix: suffix },
    fields: [{ key: "strategy_profile", saved: { status: "known" }, platform: { status: "known" }, state: status }],
    observed_deployment: { data_status: depStatus, observed_at: observedAt, ttl_seconds: ttl },
    comparisons: {
      saved_vs_platform: { status, compared_fields: ["strategy_profile"], mismatched_fields: status === "drift" ? ["strategy_profile"] : [], skipped_non_mutual_fields: [] },
      platform_vs_observed: { status, compared_fields: ["strategy_profile"], mismatched_fields: status === "drift" ? ["strategy_profile"] : [], skipped_non_mutual_fields: [] },
      saved_vs_observed: { status, compared_fields: ["strategy_profile"], mismatched_fields: status === "drift" ? ["strategy_profile"] : [], skipped_non_mutual_fields: [] },
    },
  });
  const syncedAccts = accountsProjection({
    config: rbConfig, facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "match", observedAt: "2030-01-08T14:50:00Z" }),
      "ibkr/target1": makeRb("ibkr/target1", "1002", { status: "match", observedAt: "2030-01-08T14:55:00Z" }),
    },
  });
  assert.deepEqual(syncedAccts.brokers.value[0].config, {
    state: "synced",
    drift_count: known(0, "2030-01-08T14:50:00Z", coverage("complete", 2, 2)),
    checked_at: "2030-01-08T14:50:00Z",
  });
  const fullDriftAccts = accountsProjection({
    config: rbConfig, facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "drift", observedAt: "2030-01-08T14:52:00Z" }),
      "ibkr/target1": makeRb("ibkr/target1", "1002", { status: "match", observedAt: "2030-01-08T14:55:00Z" }),
    },
  });
  assert.deepEqual(fullDriftAccts.brokers.value[0].config, {
    state: "drift",
    drift_count: known(1, "2030-01-08T14:52:00Z", coverage("complete", 2, 2)),
    checked_at: "2030-01-08T14:52:00Z",
  });
  const partialDriftAccts = accountsProjection({
    config: rbConfig, facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "drift", observedAt: "2030-01-08T14:52:00Z" }),
    },
  });
  assert.deepEqual(partialDriftAccts.brokers.value[0].config, {
    state: "drift",
    drift_count: partial(1, "2030-01-08T14:52:00Z", coverage("partial", 1, 2, ["coverage_incomplete"])),
    checked_at: "2030-01-08T14:52:00Z",
  });
  const incompleteMatchAccts = accountsProjection({
    config: rbConfig, facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "match", observedAt: "2030-01-08T14:52:00Z" }),
    },
  });
  assert.deepEqual(incompleteMatchAccts.brokers.value[0].config, {
    state: "unknown",
    drift_count: unknown("coverage_incomplete", coverage("unavailable", 0, 2, ["coverage_incomplete"])),
    checked_at: null,
  });
  const staleRevAccts = accountsProjection({
    config: rbConfig, facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "match", revision: 2 }),
    },
  });
  assert.deepEqual(staleRevAccts.brokers.value[0].config, {
    state: "unknown",
    drift_count: unknown("source_unavailable", coverage("unavailable", 0, 2, ["source_unavailable"])),
    checked_at: null,
  });
  const expiredTimeAccts = accountsProjection({
    config: { ok: true, value: { revision: 3, options: { ibkr: [rbTarget0] } } },
    facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "match", observedAt: null }),
    },
  });
  assert.equal(expiredTimeAccts.brokers.value[0].config.state, "unknown");
  assert.equal(expiredTimeAccts.brokers.value[0].config.drift_count.reason, "coverage_incomplete");
  const missingTimeDriftAccts = accountsProjection({
    config: { ok: true, value: { revision: 3, options: { ibkr: [rbTarget0] } } },
    facts: { ok: false }, credential: { ok: false }, now: NOW,
    readbacks9a: {
      "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "drift", observedAt: null, depStatus: "unavailable" }),
    },
  });
  assert.equal(missingTimeDriftAccts.brokers.value[0].config.state, "unknown");
  assert.equal(missingTimeDriftAccts.brokers.value[0].config.drift_count.reason, "time_basis_unavailable");
  // End-to-end schema check via deskAccountsResponse with readbacks9a.
  const rbWorld = world({ accounts: [account(0)] });
  rbWorld.deps.options = async () => rbConfig.value;
  rbWorld.deps.readbacks9a = async () => ({
    "ibkr/target0": makeRb("ibkr/target0", "1001", { status: "drift", observedAt: "2030-01-08T14:52:00Z" }),
    "ibkr/target1": makeRb("ibkr/target1", "1002", { status: "match", observedAt: "2030-01-08T14:55:00Z" }),
  });
  const rbResponse = await body(await deskAccountsResponse(get("/api/desk/accounts"), rbWorld.env, rbWorld.deps));
  conforms("accounts", rbResponse);
  assert.equal(rbResponse.brokers.value[0].config.state, "drift");
  assert.equal(rbResponse.brokers.value[0].config.drift_count.status, "known");
  assert.equal(rbResponse.brokers.value[0].config.drift_count.value, 1);
  assert.equal(rbResponse.brokers.value[0].config.checked_at, "2030-01-08T14:52:00Z");
}

// ---------------------------------------------------------------- D. performance
{
  // Closed-window date table (Asia/Shanghai business dates).
  for (const [range, end, start] of [["6M", "2024-08-31", "2024-02-29"], ["6M", "2025-08-31", "2025-02-28"], ["1M", "2025-03-31", "2025-02-28"],
    ["6M", "2025-01-15", "2024-07-15"], ["3M", "2026-05-31", "2026-02-28"], ["1Y", "2024-02-29", "2023-02-28"], ["YTD", "2030-01-08", "2030-01-01"]]) {
    assert.equal(performanceWindow(range, end, null).start, start, `${range} from ${end}`);
  }
  assert.deepEqual(performanceWindow("ALL", "2030-01-08", "2029-06-01"), { start: "2029-06-01", end: "2030-01-08" });
  assert.deepEqual(performanceWindow("ALL", "2030-01-08", null), { start: null, end: "2030-01-08" });
  for (const [range, end, start] of [["1m", "2026-03-31", "2026-02-28"], ["3m", "2026-05-31", "2026-02-28"], ["1y", "2024-02-29", "2023-02-28"],
    ["ytd", "2026-05-31", "2026-01-01"], ["all", "2026-05-31", "0000-01-01"]]) assert.equal(rangeStart(range, end), start, "legacy ranges unchanged");
  assert.deepEqual(performanceQuery(new URL("https://x/api/desk/performance")), { range: "6M", scope: "all" }, "Desk default is 6M");
  for (const [query, status] of [["?scope=strategy", 422], ["?scope=strategy&target_id=firstrade%2Ftarget0", 422], ["?scope=account", 400],
    ["?range=2M", 400], ["?range=6m", 400], ["?range=6M&range=1M", 400], ["?x=1", 400], ["?target_id=firstrade%2Ftarget0", 400]]) {
    const { deps } = world();
    assert.equal((await deskPerformanceResponse(get(`/api/desk/performance${query}`), {}, deps)).status, status, query);
  }
  assert.equal(decimal(-0.0000001), "0");
  assert.equal(decimal(0.1 + 0.2), "0.3");

  // Stored history without qualified cash flows: never a return curve.
  const series = { "fake-0": ["1000", "1010", "1005", "1020"], "fake-1": ["2000", "2010", "2020", "2030"] };
  const { deps, env, calls } = world({ history: series });
  const ok = await body(await deskPerformanceResponse(get("/api/desk/performance"), env, deps));
  conforms("performance", ok);
  assert.equal(ok.range, "6M");
  assert.equal(ok.equity.status, "unknown");
  assert.equal(ok.equity.reason, "source_unavailable", "asset change is not presented as TWR");
  assert.deepEqual(ok.return_basis, { kind: "nav_change_unadjusted", per_target: { "firstrade/target0": "nav_change_unadjusted", "firstrade/target1": "nav_change_unadjusted" } });
  for (const key of ["sharpe", "sortino", "volatility_ann_ratio", "time_under_water_days", "vs_benchmark_pts"]) assert.equal(ok.risk[key].reason, "not_supported");
  for (const key of ["scorecard", "contribution", "monthly"]) assert.equal(ok[key].status, "unknown", `${key} is unknown, not []`);
  assert.equal(ok.history.retention_days, 366);
  assert.equal(ok.history.truncated_by, "inception", "4 stored days cannot claim a complete 6M window");
  assert.ok(calls.filter(call => call === "account_facts_history_read").length === 2);
  golden("performance", "ok", ok);

  // Mixed currency: no combined curve, no FX.
  const mixed = world({ accounts: [account(0), account(1, { currency: "HKD" })], history: series });
  const degraded = await body(await deskPerformanceResponse(get("/api/desk/performance?range=1M"), mixed.env, mixed.deps));
  conforms("performance", degraded);
  assert.equal(degraded.equity.reason, "mixed_currency");
  golden("performance", "degraded", degraded);

  // One cohort member unreadable: incomplete cohort, never a shrunken total.
  const half = world({ history: { "fake-0": series["fake-0"], "fake-1": "fail" } });
  const partialBody = await body(await deskPerformanceResponse(get("/api/desk/performance?range=3M"), half.env, half.deps));
  conforms("performance", partialBody);
  assert.equal(partialBody.equity.status, "unknown");
  assert.deepEqual([partialBody.equity.coverage.included, partialBody.equity.coverage.total], [1, 2]);
  assert.equal(partialBody.return_basis.kind, "mixed");
  golden("performance", "partial", partialBody);

  const none = world({ accounts: [] });
  const emptyBody = await body(await deskPerformanceResponse(get("/api/desk/performance?range=ALL"), none.env, none.deps));
  conforms("performance", emptyBody);
  assert.equal(emptyBody.history.requested_from, null);
  golden("performance", "empty", emptyBody);

  // The qualified builder: known flows, single currency, complete cohort.
  const points = (values, flows) => values.map((value, index) => ({ date: `2030-01-0${index + 1}`, value, externalFlow: flows[index], observed_at: `2030-01-0${index + 1}T21:00:00Z` }));
  const member = { target_id: "firstrade/target0", failure: null, truncated: false,
    series: [{ currency: "USD", points: points([100, 110, 99, 120], [0, 0, 0, 10]) }] };
  const q = performanceProjection({ members: [member], range: "ALL", end: "2030-01-05", now: NOW });
  assert.equal(q.equity.status, "known");
  assert.deepEqual(q.equity.value.portfolio_indexed, ["100", "110", "99", "110"], "rebased to 100, flow-adjusted");
  assert.deepEqual(q.equity.value.drawdown_ratio, ["0", "0", "-0.1", "0"]);
  assert.equal(q.risk.return_ratio.value, "0.1");
  assert.equal(q.risk.max_drawdown_ratio.value, "-0.1", "loss is non-positive");
  assert.equal(q.risk.worst_day_ratio.value, "-0.1");
  assert.equal(q.equity.observed_at, "2030-01-04T21:00:00Z", "stored observation, not generated_at");
  const gapMember = { ...member, series: [{ currency: "USD", points: points([100, 110, 99, 120], [0, 0, 0, 10]).map((p, i) => i === 2 ? { ...p, date: "2030-01-10" } : i === 3 ? { ...p, date: "2030-01-11" } : p) }] };
  const gapped = performanceProjection({ members: [gapMember], range: "ALL", end: "2030-01-12", now: NOW });
  assert.deepEqual(gapped.equity.value.gap_dates, ["2030-01-10"], "break before the observation after a gap");
  assert.equal(gapped.equity.value.gap_semantics, "break_before_observation");
  const truncated = performanceProjection({ members: [member], range: "6M", end: "2030-01-05", now: NOW });
  assert.equal(truncated.equity.status, "partial", "a window before inception is partial, never a full 6M");
  const staleQ = performanceProjection({ members: [member], range: "ALL", end: "2030-01-20", now: NOW });
  assert.equal(staleQ.equity.status, "stale");
  const unknownFlow = performanceProjection({ members: [{ ...member, series: [{ currency: "USD", points: points([100, 110, 99, 120], [0, null, 0, 0]) }] }], range: "ALL", end: "2030-01-05", now: NOW });
  assert.equal(unknownFlow.equity.status, "unknown");
  assert.equal(unknownFlow.risk.return_ratio.status, "unknown", "no UI-side fallback source exists");

  // Platform adapter registry & matched-pair observed curve chaining (late-joining account never spikes index).
  assert.equal(platformLabel("ibkr"), "IBKR");
  assert.equal(platformLabel("longbridge"), "LongBridge");
  assert.equal(platformShortCode("firstrade"), "FT");
  assert.equal(platformExternalFlowSource("schwab"), "schwab_transactions");
  assert.equal(platformExternalFlowSource("firstrade"), "firstrade_history");
  assert.equal(platformSupportsHistory("binance"), false);
  assert.equal(platformDefaultObservationRole("binance"), "snapshot_only");
  assert.equal(getPlatformDescriptor("ibkr")?.identityStyle, "account_id");
  const lateJoin = buildObservedCurves([
    { target_id: "ibkr/a", platform: "ibkr", failure: null, series: [{ currency: "USD", points: [
      { date: "2030-01-02", value: 100 }, { date: "2030-01-03", value: 110 }, { date: "2030-01-04", value: 110 },
    ] }] },
    { target_id: "firstrade/b", platform: "firstrade", failure: null, series: [{ currency: "USD", points: [
      { date: "2030-01-03", value: 500 }, { date: "2030-01-04", value: 550 },
    ] }] },
  ]);
  assert.ok(lateJoin?.portfolio, "matched-pair observed portfolio curve built");
  assert.deepEqual(lateJoin.portfolio.dates, ["2030-01-02", "2030-01-03", "2030-01-04"]);
  // Day 2->3 matches A only (100->110 = +10%, index 110); Day 3->4 matches A+B (610->660, +8.1967%, index 119.0164).
  assert.equal(lateJoin.portfolio.indexed[0], "100");
  assert.equal(lateJoin.portfolio.indexed[1], "110");
  assert.equal(lateJoin.portfolio.indexed[2], "119.0164");
  assert.equal(lateJoin.by_target["firstrade/b"].day_change.amount, "50");
  assert.equal(lateJoin.by_target["firstrade/b"].day_change.ratio, "0.1");

  // The last qualified day's observation is the chronologically newest instant
  // across members, never the lexically last string. Two identity-distinct
  // synthetic members with known zero flows enter the qualified branch.
  const WRAPPED = ["return_ratio", "max_drawdown_ratio", "best_day_ratio", "worst_day_ratio"];
  const lastDayMember = (index, lastAt, flow = 0) => ({ target_id: `firstrade/target${index}`, failure: null, truncated: false,
    series: [{ currency: "USD", points: [100, 105, 110, 120].map((value, day) => ({ date: `2030-01-0${day + 1}`, value, externalFlow: flow,
      observed_at: day === 3 ? lastAt : `2030-01-0${day + 1}T21:00:00Z` })) }] });
  const observedOf = (projection) => [projection.equity, ...WRAPPED.map(key => projection.risk[key])]
    .map(read => [read.status, read.observed_at, read.age_seconds ?? null]);
  const allAt = (status, at, age = null) => Array(5).fill([status, at, age]);
  const lastDay = (times, options = {}) => performanceProjection({ members: times.map((at, index) => lastDayMember(index, at, options.flow)),
    range: options.range ?? "ALL", end: options.end ?? "2030-01-05", now: options.now ?? NOW });

  // Whole second vs a later fractional instant, in both member orders.
  for (const times of [["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.500Z"], ["2030-01-04T14:00:00.500Z", "2030-01-04T14:00:00Z"]]) {
    assert.deepEqual(observedOf(lastDay(times)), allAt("known", "2030-01-04T14:00:00.500Z"),
      "known: the later fractional instant is the newest, not the lexically last whole second");
  }
  // An offset instant later in UTC than a lexically larger Z string.
  assert.deepEqual(observedOf(lastDay(["2030-01-04T14:00:00Z", "2030-01-04T09:30:00-05:00"])), allAt("known", "2030-01-04T14:30:00Z"),
    "an offset is honoured: 09:30-05:00 is 14:30Z, newer than 14:00Z");
  assert.deepEqual(observedOf(lastDay(["2030-01-04T22:30:00+08:00", "2030-01-04T14:15:00Z"])), allAt("known", "2030-01-04T14:30:00Z"),
    "an offset is honoured: 22:30+08:00 is 14:30Z, newer than 14:15Z");
  // Equal instants in different spellings yield one normalized instant.
  assert.deepEqual(observedOf(lastDay(["2030-01-04T14:00:00.5Z", "2030-01-04T09:00:00.500-05:00"])), allAt("known", "2030-01-04T14:00:00.500Z"),
    "equal instants normalize to the same observation");
  assert.deepEqual(observedOf(lastDay(["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.000Z"])), allAt("known", "2030-01-04T14:00:00Z"));

  // Stale-age boundary: a fractional request instant 0.1 s short of four whole days after the newest observation.
  const staleNow = Date.parse("2030-01-08T14:00:00.400Z");
  assert.deepEqual(observedOf(lastDay(["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.500Z"], { end: "2030-01-08", now: staleNow })),
    allAt("stale", "2030-01-04T14:00:00.500Z", 345599), "stale age counts from the newest instant: 345599, not 345600");
  assert.deepEqual(observedOf(lastDay(["2030-01-04T14:00:00.500Z"], { end: "2030-01-08", now: Date.parse("2030-01-08T14:00:00.500Z") })),
    allAt("stale", "2030-01-04T14:00:00.500Z", 345600), "an exact four-day age is whole");

  // Partial (window before inception / truncated history) keeps the same newest instant.
  const partialLast = lastDay(["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.500Z"], { range: "6M" });
  assert.equal(partialLast.history.truncated_by, "inception");
  assert.deepEqual(observedOf(partialLast), allAt("partial", "2030-01-04T14:00:00.500Z"));
  const retained = performanceProjection({ members: [lastDayMember(0, "2030-01-04T14:00:00Z"), { ...lastDayMember(1, "2030-01-04T14:00:00.500Z"), truncated: true }],
    range: "6M", end: "2030-01-05", now: NOW });
  assert.equal(retained.history.truncated_by, "retention");
  assert.deepEqual(observedOf(retained), allAt("partial", "2030-01-04T14:00:00.500Z"));

  // A missing or unusable observation on the last day leaves no time basis, in either order.
  for (const times of [["2030-01-04T14:00:00.500Z", null], [null, "2030-01-04T14:00:00.500Z"], ["2030-01-04T14:00:00.500Z", undefined],
    ["2030-01-04T14:00:00.500Z", "2030-01-04 14:00"]]) {
    assert.deepEqual(observedOf(lastDay(times)).map(([status, at]) => [status, at]), Array(5).fill(["unknown", null]),
      "no observation instant is invented for the last day");
    assert.equal(lastDay(times).equity.reason, "time_basis_unavailable");
  }

  // Current null-flow control (the live reader's path): unknown, no instant, and the
  // minimum-set metadata (history, return basis) is identical to the qualified case.
  const qualifiedLast = lastDay(["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.500Z"]);
  const nullFlow = lastDay(["2030-01-04T14:00:00Z", "2030-01-04T14:00:00.500Z"], { flow: null });
  assert.deepEqual([nullFlow.equity.status, nullFlow.equity.reason, nullFlow.equity.observed_at], ["unknown", "source_unavailable", null]);
  for (const key of WRAPPED) assert.deepEqual([nullFlow.risk[key].status, nullFlow.risk[key].observed_at], ["unknown", null]);
  assert.deepEqual(nullFlow.history, qualifiedLast.history, "history metadata does not depend on the observation pick");
  assert.deepEqual(nullFlow.return_basis, qualifiedLast.return_basis, "return basis does not depend on the observation pick");
  assert.deepEqual(nullFlow.history, { first_date: "2030-01-01", requested_from: "2030-01-01", truncated_by: null, retention_days: qualifiedLast.history.retention_days });
  assert.deepEqual(nullFlow.return_basis, { kind: "nav_change_unadjusted", per_target: { "firstrade/target0": "nav_change_unadjusted", "firstrade/target1": "nav_change_unadjusted" } });

  // Wave 2 backfill: default observation-plane Binance (snapshot_only / not_supported) stays
  // visible in return_basis.per_target as unavailable without poisoning the active cohort curve.
  const obsBinance = { target_id: "binance/spot", platform: "binance", observation_role: "snapshot_only", failure: "not_supported", truncated: false, series: [] };
  const withObsBinance = performanceProjection({ members: [member, obsBinance], range: "ALL", end: "2030-01-05", now: NOW });
  assert.equal(withObsBinance.equity.status, "known", "snapshot-only Binance does not poison qualified equity curve");
  assert.deepEqual([withObsBinance.equity.coverage.included, withObsBinance.equity.coverage.total], [1, 1]);
  assert.deepEqual(withObsBinance.return_basis, {
    kind: "mixed",
    per_target: { "firstrade/target0": "nav_change_unadjusted", "binance/spot": "unavailable" },
  });
  // An explicitly active Binance target still fails closed on unsupported history.
  const activeBinance = { ...obsBinance, observation_role: "active" };
  const withActiveBinance = performanceProjection({ members: [member, activeBinance], range: "ALL", end: "2030-01-05", now: NOW });
  assert.equal(withActiveBinance.equity.status, "unknown");
  assert.equal(withActiveBinance.equity.reason, "coverage_incomplete");
  assert.deepEqual([withActiveBinance.equity.coverage.included, withActiveBinance.equity.coverage.total], [1, 2]);
  // Only unsupported observation-plane targets: unknown(not_supported), never insufficient_history.
  const onlyObsBinance = performanceProjection({ members: [obsBinance], range: "ALL", end: "2030-01-05", now: NOW });
  assert.deepEqual([onlyObsBinance.equity.status, onlyObsBinance.equity.reason, onlyObsBinance.equity.coverage.total],
    ["unknown", "not_supported", 0]);
  // End-to-end deskPerformanceResponse with active Firstrade + default Binance snapshot-only target.
  const bnPerfWorld = world({ accounts: [account(0)], history: { "fake-0": ["1000", "1010", "1005", "1020"] } });
  const baseOpt = account(0).option;
  bnPerfWorld.deps.options = async () => ({
    options: {
      firstrade: [baseOpt],
      binance: [{ key: "spot", target_name: "spot", account_scope: "spot", account_selector: "spot", broker_environment: "live" }],
    },
    revision: 3,
  });
  const bnPerf = await body(await deskPerformanceResponse(get("/api/desk/performance"), bnPerfWorld.env, bnPerfWorld.deps));
  conforms("performance", bnPerf);
  assert.equal(bnPerf.equity.reason, "source_unavailable", "null cash flow reason surfaces instead of Binance coverage_incomplete");
  assert.deepEqual([bnPerf.equity.coverage.included, bnPerf.equity.coverage.total], [0, 1]);
  assert.deepEqual(bnPerf.return_basis.per_target, { "firstrade/target0": "nav_change_unadjusted", "binance/spot": "unavailable" });
}

// ---------------------------------------------------------------- E. overview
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

// ---------------------------------------------------------------- worker-level: exact routes, read allowlist, zero writes
{
  const accts = [account(0), account(1)];
  const actions = [];
  let kvPuts = 0;
  const kv = {
    async get(key) { return key === "account_facts_bindings" ? JSON.stringify({ schema_version: "qsl_account_facts_bindings.v1", bindings: accts.map(a => a.binding) }) : null; },
    async put() { kvPuts += 1; throw Error("no writes"); }, async delete() { kvPuts += 1; throw Error("no writes"); }, async list() { return { keys: [] }; },
  };
  const runtime = {
    idFromName: name => name,
    get: name => ({ async fetch(url, init = {}) {
      if (name === "console-kv-directory-v1") return Response.json({ ok: true, keys: [], list_complete: true });
      if (!init.body) return Response.json({ initialized: true, account_options: { firstrade: accts.map(a => a.option) }, revision: 3 });
      const command = JSON.parse(init.body);
      actions.push(command.action);
      if (command.action === "account_facts_list") return Response.json({ observations: accts.map(a => ({ platform: "firstrade", account_key: a.key, payload: a.current })) });
      if (command.action === "account_facts_history_read") return Response.json({ ok: true, days: historyDays(accts.find(a => a.key === command.account_key), ["1000", "1001"]) });
      if (command.action === "credential_maintenance_read") return Response.json({ id: "ibkr_flex", expires_at: null, phase: "unknown" });
      if (command.action === "desk_readback_latest") return Response.json({ readbacks: {} });
      return Response.json({ error: "not_allowed_in_test" }, { status: 500 });
    } }),
  };
  const env = { SESSION_SECRET: "fake-desk-session", ALLOWED_GITHUB_LOGINS: "fake-reader", ACCOUNT_FACTS_READ_MODEL_ENABLED: "true",
    STRATEGY_SWITCH_CONFIG: kv, STRATEGY_SWITCH_RUNTIME_INSTANCES: runtime };
  const cookie = await __test.makeSession("fake-reader", [], env);
  const headers = { Cookie: `qsl_switch_session=${cookie}` };
  const realFetch = globalThis.fetch;
  let outbound = 0;
  globalThis.fetch = async () => { outbound += 1; throw Error("no provider or network call"); };
  try {
    const paths = { ribbon: "/api/desk/ribbon", overview: "/api/desk/overview", accounts: "/api/desk/accounts",
      performance: "/api/desk/performance", "switch-strategies": "/api/desk/switch/targets/firstrade%2Ftarget0/strategies" };
    for (const [name, path] of Object.entries(paths)) {
      const response = await worker.fetch(get(path, { headers }), env, { waitUntil() {} });
      const payload = await body(response);
      assert.equal(payload.schema_version, `qsl.desk.${name.replace("-", "_")}.v2`, `${path} routes to the N1 handler`);
      conforms(name, payload);
      assertNoPrivate(payload);
      assert.equal((await worker.fetch(get(path), env, { waitUntil() {} })).status, 401, `${path} requires a session`);
      assert.equal((await worker.fetch(get(path, { method: "POST", headers }), env, { waitUntil() {} })).status, 404, `${path} is GET only`);
    }
    // Exact matching: neighbouring desk routes keep their own handlers and versions.
    const targets = await (await worker.fetch(get("/api/desk/switch/targets", { headers }), env, { waitUntil() {} })).json();
    assert.equal(targets.schema_version, "qsl.desk.switch_targets.v1");
    const trailing = await worker.fetch(get("/api/desk/ribbon/", { headers }), env, { waitUntil() {} });
    assert.notEqual(trailing.headers.get("Content-Type")?.includes("json") && (await trailing.clone().json().catch(() => ({}))).schema_version, "qsl.desk.ribbon.v2");
    // The read wrapper refuses everything outside the named allowlist before any transport.
    const before = actions.length;
    for (const action of ["account_facts_put", "account_facts_history_put", "desk_readback_start", "credential_maintenance_save", "account_period_return_read"]) {
      await assert.rejects(__test.deskN1ReadCommand(env, { action }), /desk_read_command_not_allowed/);
    }
    assert.equal(actions.length, before, "a refused command never reaches the store");
  } finally {
    globalThis.fetch = realFetch;
  }
  // The Desk totals follow the shared management cohort, read through the object's fixed read-only path.
  assert.deepEqual([...new Set(actions)].sort(), ["account_facts_history_read", "account_facts_list", "account_management_read", "credential_maintenance_read", "desk_readback_latest"]);
  assert.equal(kvPuts, 0, "zero config-store writes");
  assert.equal(outbound, 0, "zero outbound provider/collector fetches");
  assert.deepEqual([...__test.DESK_N1_READ_COMMANDS], ["account_facts_list", "account_facts_history_read", "credential_maintenance_read", "desk_readback_latest", "runtime_control_pilot_read"]);
}

// ------------------------------- worker-level E2E: cold real RuntimeInstances, zero writes on both named objects
{
  const { RuntimeInstances } = await import("../web/strategy-switch-console/application/runtime_instances/durable_object.js");
  const accts = [account(0), account(1)];
  const config = createReadOnlyKv({
    account_facts_bindings: JSON.stringify({ schema_version: "qsl_account_facts_bindings.v1", bindings: accts.map(acct => acct.binding) }),
  });
  const env = {
    SESSION_SECRET: "fake-desk-session",
    ALLOWED_GITHUB_LOGINS: "fake-reader",
    ACCOUNT_FACTS_READ_MODEL_ENABLED: "true",
    STRATEGY_SWITCH_ACCOUNT_OPTIONS_JSON: JSON.stringify({ firstrade: accts.map(acct => acct.option) }),
    STRATEGY_SWITCH_CONFIG: config.namespace,
  };
  const missingTable = query => {
    const table = /FROM\s+([a-z_]+)/i.exec(query)?.[1];
    throw new Error(`no such table: ${table || "unknown"}: SQLITE_ERROR`);
  };
  // Both named objects are real RuntimeInstances behind read-only traps: every
  // table is missing, every KV/SQL write and DDL throws and is recorded.
  const traps = new Map();
  const instances = new Map();
  const calls = new Map();
  const preambles = new Map();
  for (const name of ["runtime-instances", "console-kv-directory-v1"]) {
    const trap = createReadOnlyStorage({ sqlRows: missingTable });
    traps.set(name, trap);
    instances.set(name, new RuntimeInstances({ storage: trap.storage }, env));
    calls.set(name, 0);
    preambles.set(name, new Set());
  }
  env.STRATEGY_SWITCH_RUNTIME_INSTANCES = {
    idFromName: name => name,
    // A Durable Object stub accepts fetch(url, init); normalize it to the
    // Request the real RuntimeInstances class receives before dispatch.
    get: name => {
      const instance = instances.get(name);
      assert.ok(instance, `unknown named object ${name}`);
      return {
        fetch: (url, init) => {
          const request = url instanceof Request ? url : new Request(url, init);
          calls.set(name, calls.get(name) + 1);
          preambles.get(name).add(new URL(request.url).pathname);
          return instance.fetch(request);
        },
      };
    },
  };
  const cookie = await __test.makeSession("fake-reader", [], env);
  const headers = { Cookie: `qsl_switch_session=${cookie}` };
  const paths = {
    ribbon: "/api/desk/ribbon",
    overview: "/api/desk/overview",
    accounts: "/api/desk/accounts",
    performance: "/api/desk/performance",
    "switch-strategies": `/api/desk/switch/targets/firstrade%2F${accts[0].option.target_name}/strategies`,
  };
  for (const [name, path] of Object.entries(paths)) {
    const payload = await body(await worker.fetch(get(path, { headers }), env, { waitUntil() {} }));
    assert.equal(payload.schema_version, `qsl.desk.${name.replace("-", "_")}.v2`, `${path} answers from the cold objects`);
    conforms(name, payload);
  }
  // Both real objects serve the five routes, and every call stays on a
  // pre-initialization preamble: no N1 read reaches the ordinary `/` dispatch.
  assert.ok(calls.get("runtime-instances") > 0, "the runtime-instances object serves the routes");
  assert.ok(calls.get("console-kv-directory-v1") > 0, "the console-kv-directory-v1 object serves the routes");
  assert.deepEqual([...preambles.get("runtime-instances")].sort(), ["/internal/account-management-read", "/internal/desk-read"],
    "runtime-instances only sees the two read-only preambles");
  assert.deepEqual([...preambles.get("console-kv-directory-v1")], ["/internal/desk-read"],
    "console-kv-directory-v1 only sees the desk-read preamble");
  for (const [name, trap] of traps) {
    assert.deepEqual(trap.violations, [], `${name}: cold N1 GET performs no storage write or DDL`);
    assert.equal(trap.statements.some(statement => classifySql(statement) !== null), false, `${name}: only reads reach SQL`);
    assert.equal(instances.get(name).storageInitialized, false, `${name}: storage stays uninitialized`);
  }
  assert.deepEqual(config.violations, [], "cold N1 GET performs no config-store write");
}

// The frozen v1 contract stays byte-for-byte recoverable from its indented copy.
{
  const frozen = readFileSync(new URL("../docs/desk-api-contract-v1-frozen.md", import.meta.url), "utf8");
  const start = frozen.indexOf("checks.\n\n") + "checks.\n\n".length;
  const recovered = frozen.slice(start).split(/(?<=\n)/).map(line => (line.trim() ? line.slice(4) : line)).join("");
  assert.equal(createHash("sha256").update(recovered, "utf8").digest("hex"),
    "45e5b9f79ad623425becc6b506b6b082086f2e98a905a6c7e7193cab948a91fe", "frozen v1 contract bytes changed");
}

// Observation-role KV overlay via loadAccountOptionsConfig: whitelist, archived guard, explicit DO precedence, malformed KV fail-closed.
{
  const { loadAccountOptionsConfig } = await import("../web/strategy-switch-console/application/worker/runtime_support.js");
  const { resolveRuntimeControlConfig } = await import("../web/strategy-switch-console/application/runtime_control_config/http.js");
  const baseOptions = {
    longbridge: [
      { key: "sg", label: "LongBridge SG", target_name: "sg", supported_domains: ["us_equity"] },
      { key: "hk", label: "LongBridge HK", target_name: "hk", supported_domains: ["hk_equity"], observation_role: "active" },
      { key: "snap", label: "LongBridge Snap", target_name: "snap", supported_domains: ["us_equity"],
        snapshot_only: true, default_execution_mode: "live", default_strategy_profile: "core_portfolio" },
      { key: "old", label: "LongBridge Old", target_name: "old", supported_domains: ["us_equity"], observation_role: "archived" },
    ],
    ibkr: [
      { key: "live", label: "IBKR", target_name: "live", supported_domains: ["us_equity"] },
    ],
  };
  const envWithKv = (rolesPayload, extra = {}, perTarget = {}) => ({
    STRATEGY_SWITCH_CONFIG: {
      async get(key) {
        if (key === "account_options") return JSON.stringify(baseOptions);
        if (key === "account_observation_roles") return rolesPayload;
        if (typeof key === "string" && key.startsWith("account_observation_role:")) {
          return perTarget[key] ?? null;
        }
        return null;
      },
      async put() { throw new Error("read-only"); },
    },
    ...extra,
  });
  const rolesJson = JSON.stringify({
    "longbridge/sg": "PAUSED",
    "longbridge/hk": "paused",
    "longbridge/snap": "active",
    "longbridge/old": "active",
    "ibkr/live": "not_a_role",
  });
  const overlaid = (await loadAccountOptionsConfig(envWithKv(rolesJson))).options;
  assert.equal(overlaid.longbridge[0].observation_role, "paused", "valid KV role applies when target omits observation_role");
  assert.equal(overlaid.longbridge[1].observation_role, "active", "explicit observation_role takes precedence over KV");
  assert.equal(overlaid.longbridge[2].observation_role, undefined,
    "the legacy whole-table map cannot override a snapshot_only target");
  assert.equal(overlaid.longbridge[2].snapshot_only, true,
    "the legacy whole-table map cannot clear the snapshot_only marker");
  const legacySnapshotControl = resolveRuntimeControlConfig({
    platform: "longbridge", account: "snap", accountOptions: overlaid,
  });
  assert.equal(legacySnapshotControl.observation_role, "snapshot_only",
    "a legacy active entry never promotes a snapshot-only target");
  assert.equal(legacySnapshotControl.trading_enabled, false,
    "reading a legacy active entry never enables trading on a snapshot-only target");
  assert.equal(overlaid.longbridge[3].observation_role, "archived", "archived target ignores the KV override");
  assert.equal(overlaid.ibkr[0].observation_role, undefined, "invalid role is ignored");

  // The per-account override can change the stored role while the dormant gate stays paused.
  const perAccount = (await loadAccountOptionsConfig(envWithKv(rolesJson, {}, {
    "account_observation_role:longbridge/snap": JSON.stringify({ observation_role: "active" }),
  }))).options;
  assert.equal(perAccount.longbridge[2].observation_role, "active",
    "a per-account override promotes a snapshot_only target to active");
  assert.equal(perAccount.longbridge[2].snapshot_only, false,
    "a per-account override clears the dormant snapshot_only marker");
  const promotedControl = resolveRuntimeControlConfig({
    platform: "longbridge", account: "snap", accountOptions: perAccount,
  });
  assert.equal(promotedControl.observation_role, "active");
  assert.equal(promotedControl.execution_mode, "paused");
  assert.equal(promotedControl.trading_enabled, false, "the active override cannot enable dormant trading");

  // Durable Object path also applies the read-only KV overlay without mutating DO state.
  const doEnv = envWithKv(rolesJson, {
    STRATEGY_SWITCH_RUNTIME_INSTANCES: {
      idFromName: () => "id",
      get: () => ({
        async fetch() {
          return new Response(JSON.stringify({ ok: true, initialized: true, revision: 3, account_options: baseOptions }), { status: 200 });
        },
      }),
    },
  });
  const doLoaded = await loadAccountOptionsConfig(doEnv);
  assert.equal(doLoaded.source, "durable_object");
  assert.equal(doLoaded.options.longbridge[0].observation_role, "paused", "DO path applies valid KV role when target omits observation_role");
  assert.equal(doLoaded.options.longbridge[1].observation_role, "active", "DO path preserves explicit observation_role");
  assert.equal(baseOptions.longbridge[0].observation_role, undefined, "overlay does not mutate input options");

  const malformed = (await loadAccountOptionsConfig(envWithKv("{bad json"))).options;
  assert.equal(malformed.longbridge[0].observation_role, undefined, "malformed KV payload fails closed without breaking config read");
  const missingRoles = (await loadAccountOptionsConfig(envWithKv(null))).options;
  assert.equal(missingRoles.longbridge[0].observation_role, undefined, "absent KV key leaves options unchanged");
}

// Platform adapter capability helpers: single source of truth for broker ID rules,
// stored credential maintenance, and runtime-daily projection policy.
{
  assert.equal(platformUsesBrokerAccountId("ibkr"), true);
  assert.equal(platformUsesBrokerAccountId("longbridge"), false);
  assert.equal(platformUsesBrokerAccountId("unknown"), false);
  assert.equal(validatePlatformAccountId("ibkr", "U00000000"), "U00000000");
  assert.equal(validatePlatformAccountId("ibkr", "DU123456"), "DU123456");
  assert.equal(validatePlatformAccountId("ibkr", "bad-id"), null);
  assert.equal(validatePlatformAccountId("schwab", "U00000000"), null);
  assert.equal(isPlatformPaperAccountId("ibkr", "DU123456"), true);
  assert.equal(isPlatformPaperAccountId("ibkr", "U00000000"), false);
  assert.equal(isPlatformPaperAccountId("longbridge", "DU123456"), false);
  assert.equal(platformHasStoredCredentialMaintenance("ibkr"), true);
  assert.equal(platformHasStoredCredentialMaintenance("schwab"), false);
  assert.deepEqual(platformDailyProjectionPolicy("schwab"), { strictReceiptValidation: true, allowUnboundLegacyRecord: false });
  assert.deepEqual(platformDailyProjectionPolicy("longbridge"), { strictReceiptValidation: false, allowUnboundLegacyRecord: true });
  assert.deepEqual(platformDailyProjectionPolicy("unknown"), { strictReceiptValidation: false, allowUnboundLegacyRecord: false });
}

// overviewProjection propagates verified broker_account_type ("cash" | "margin") from account_facts
// and omits it on absent/null/malformed inputs.
{
  const projected = overviewProjection({
    config: {
      ok: true,
      value: {
        options: {
          schwab: [
            { key: "cash_acct", label: "Schwab Cash", target_name: "cash_acct", supported_domains: ["us_equity"] },
            { key: "margin_acct", label: "Schwab Margin", target_name: "margin_acct", supported_domains: ["us_equity"] },
            { key: "malformed_acct", label: "Schwab Bad", target_name: "malformed_acct", supported_domains: ["us_equity"] },
            { key: "absent_acct", label: "Schwab Absent", target_name: "absent_acct", supported_domains: ["us_equity"] },
          ],
        },
      },
    },
    facts: {
      ok: true,
      model: {
        totals: { status: "unavailable", reason: "coverage_incomplete", by_currency: [] },
        accounts: [
          {
            platform: "schwab", account_key: "cash_acct", binding_status: "bound", identity_mismatch: false,
            data_status: "fresh", observed_finished_at: "2030-01-08T14:58:00Z",
            broker_account_type: { value: "CASH", source_tag: "schwab_trader_api_account_type" },
            balances: [{ currency: "USD", net_assets: "100" }],
          },
          {
            platform: "schwab", account_key: "margin_acct", binding_status: "bound", identity_mismatch: false,
            data_status: "fresh", observed_finished_at: "2030-01-08T14:58:00Z",
            broker_account_type: { value: "MARGIN", source_tag: "schwab_trader_api_account_type" },
            balances: [{ currency: "USD", net_assets: "200" }],
          },
          {
            platform: "schwab", account_key: "malformed_acct", binding_status: "bound", identity_mismatch: false,
            data_status: "fresh", observed_finished_at: "2030-01-08T14:58:00Z",
            broker_account_type: { value: "PORTFOLIO_UNKNOWN", source_tag: "schwab_trader_api_account_type" },
            balances: [{ currency: "USD", net_assets: "300" }],
          },
          {
            platform: "schwab", account_key: "absent_acct", binding_status: "bound", identity_mismatch: false,
            data_status: "fresh", observed_finished_at: "2030-01-08T14:58:00Z",
            balances: [{ currency: "USD", net_assets: "400" }],
          },
        ],
      },
    },
    credential: { ok: false },
    summary: null,
    businessDate: "2030-01-08",
    performance: {
      range: "6M", history: { first_date: null }, return_basis: { kind: "unavailable", per_target: {} },
      equity: unknown("source_unavailable", coverage("unavailable", 0, 4, ["source_unavailable"])),
    },
    now: NOW,
  });
  const byTarget = new Map(projected.book.value.map(item => [item.target_id, item]));
  assert.equal(byTarget.get("schwab/cash_acct").broker_account_type, "cash", "CASH account_facts normalizes to cash");
  assert.equal(byTarget.get("schwab/margin_acct").broker_account_type, "margin", "MARGIN account_facts normalizes to margin");
  assert.equal("broker_account_type" in byTarget.get("schwab/malformed_acct"), false, "unrecognized broker_account_type is omitted");
  assert.equal("broker_account_type" in byTarget.get("schwab/absent_acct"), false, "absent broker_account_type is omitted");

  // Overview config_drift projection from stored readbacks9a: empty -> source_unavailable; all match -> known(0); partial drift -> partial(1).
  const cfgTwo = {
    ok: true,
    value: {
      revision: 7,
      options: {
        schwab: [
          { key: "a", label: "A", target_name: "a", broker_environment: "live", account_selector: "1111" },
          { key: "b", label: "B", target_name: "b", broker_environment: "live", account_selector: "2222" },
        ],
      },
    },
  };
  const emptyPerf = {
    range: "6M", history: { first_date: null }, return_basis: { kind: "unavailable", per_target: {} },
    equity: unknown("source_unavailable", coverage("unavailable", 0, 2, ["source_unavailable"])),
  };
  const baseOv = { config: cfgTwo, facts: { ok: false }, credential: { ok: false }, summary: null, businessDate: "2030-01-08", performance: emptyPerf, now: NOW };
  const uncheckedOv = overviewProjection({ ...baseOv, readbacks9a: {} });
  assert.equal(uncheckedOv.totals.config_drift.status, "unknown");
  assert.equal(uncheckedOv.totals.config_drift.reason, "source_unavailable");

  const makeRb = (suffix, status) => ({
    saved_revision: 7,
    identity: { broker_environment: "live", account_suffix: suffix },
    read_at: "2030-01-08T14:55:00Z",
    overall: status,
    observed_deployment: { data_status: "ready", observed_at: "2030-01-08T14:55:00Z", ttl_seconds: 3600 },
    comparisons: {
      saved_vs_platform: { status, compared_fields: ["enabled"], mismatched_fields: status === "drift" ? ["enabled"] : [] },
      platform_vs_observed: { status: "match", compared_fields: ["execution_mode"], mismatched_fields: [] },
      saved_vs_observed: { status: "match", compared_fields: ["execution_mode"], mismatched_fields: [] },
    },
  });
  const syncedOv = overviewProjection({ ...baseOv, readbacks9a: { "schwab/a": makeRb("1111", "match"), "schwab/b": makeRb("2222", "match") } });
  assert.equal(syncedOv.totals.config_drift.status, "known");
  assert.deepEqual(syncedOv.totals.config_drift.value, { count: 0, target_ids: [] });
  assert.equal(syncedOv.book.value[0].config.state, "synced");

  const partialDriftOv = overviewProjection({ ...baseOv, readbacks9a: { "schwab/a": makeRb("1111", "drift") } });
  assert.equal(partialDriftOv.totals.config_drift.status, "partial");
  assert.deepEqual(partialDriftOv.totals.config_drift.value, { count: 1, target_ids: ["schwab/a"] });
  assert.equal(partialDriftOv.book.value.find(r => r.target_id === "schwab/a").config.state, "drift");
}

console.log("Desk N1 projection validation passed: five read routes, golden payloads, read allowlist and zero writes");

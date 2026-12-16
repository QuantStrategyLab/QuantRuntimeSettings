// Desk N1 frontend boundary (docs/desk-n1-read-projection-contract.md): one golden payload
// per area/scenario passes Ajv (schemas/desk/n1-*.json), the TS guard and the page render.
// Strict v2 only for live; v1 fixtures are normalised for source=mock only; unknown and
// partial never render as zero, "none" or "nothing to do". Fake data only.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  accountsFromMock, coverageText, isN1Accounts, isN1Overview, isN1Performance, isN1Read, isN1Ribbon,
  isN1SwitchStrategies, n1ReasonKey, overviewFromMock, performanceFromMock, readValue, ribbonFromMock,
  switchStrategiesFromMock,
} from "../web/strategy-switch-console/frontend/src/desk/api/n1.ts";
import { DESK_SOURCES, DeskContractError, createDeskApi } from "../web/strategy-switch-console/frontend/src/desk/api/endpoints.ts";
import * as v1Ribbon from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/ribbon.ts";
import * as v1Overview from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/overview.ts";
import * as v1Accounts from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/accounts.ts";
import * as v1Performance from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/performance.ts";
import { forTarget } from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/switchStrategies.ts";
import { en as DESK_EN } from "../web/strategy-switch-console/frontend/src/desk/i18n/en.ts";
import { deskTranslate } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";
import { ribbonTape } from "../web/strategy-switch-console/application/desk/ribbon.js";
import { formatAge, formatUtcDayLabel } from "../web/strategy-switch-console/frontend/src/desk/format.ts";

const workerRequire = createRequire(new URL("../web/strategy-switch-console/package.json", import.meta.url));
const ajv = new (workerRequire("ajv/dist/2020").default)({ strict: false, allErrors: true });
workerRequire("ajv-formats")(ajv);
const schemaDir = new URL("../schemas/desk/", import.meta.url);
for (const file of readdirSync(schemaDir).filter(file => file.endsWith(".json") && file !== "manifest.json")) {
  ajv.addSchema(JSON.parse(readFileSync(new URL(file, schemaDir), "utf8")));
}
const schemaOk = (name, value) => ajv.getSchema(`https://schemas.example.invalid/qsl/desk/n1-${name}.json`)(value);
const golden = (name, scenario) => JSON.parse(readFileSync(new URL(`./fixtures/desk/n1-${name}.${scenario}.json`, import.meta.url), "utf8"));
const clone = value => structuredClone(value);
const GUARDS = { ribbon: isN1Ribbon, overview: isN1Overview, accounts: isN1Accounts, "switch-strategies": isN1SwitchStrategies, performance: isN1Performance };
const SCENARIOS = ["ok", "degraded", "partial", "empty"];

// 1. Same golden payload: Ajv and the TS guard agree, including on rejection.
for (const [name, guard] of Object.entries(GUARDS)) {
  for (const scenario of SCENARIOS) {
    const payload = golden(name, scenario);
    assert.ok(schemaOk(name, payload), `${name}.${scenario}: schema`);
    assert.ok(guard(payload), `${name}.${scenario}: TS guard`);
    const mutations = [
      ["extra top-level field", value => { value.unexpected = true; }],
      ["wrong version", value => { value.schema_version = value.schema_version.replace(".v2", ".v1"); }],
      ["generated_at without a zone", value => { value.generated_at = value.generated_at.replace("Z", ""); }],
      ["open time basis", value => { value.time_basis.extra = 1; }],
    ];
    for (const [label, mutate] of mutations) {
      const bad = clone(payload); mutate(bad);
      assert.equal(guard(bad), false, `${name}.${scenario}: guard accepts ${label}`);
      assert.equal(schemaOk(name, bad), false, `${name}.${scenario}: schema accepts ${label}`);
    }
  }
}

// 2. The N1 Read itself.
const at = "2030-01-08T15:00:00Z";
const cover = (state, included = 1, total = 1, reasons = []) => ({ state, included, total, reasons });
assert.ok(isN1Read({ status: "known", value: 1, observed_at: at, coverage: cover("complete") }));
assert.ok(isN1Read({ status: "partial", value: { done: 2, expected: null }, observed_at: at, coverage: cover("partial", 2, null, ["not_supported"]) }));
assert.ok(isN1Read({ status: "unknown", reason: "mixed_currency", coverage: cover("unavailable", 0, null, ["mixed_currency"]) }));
for (const [value, message] of [
  [{ status: "unknown", reason: "read_failed", value: 0, coverage: cover("unavailable", 0, null) }, "unknown carries no value"],
  [{ status: "known", value: 3, observed_at: at, coverage: cover("partial", 1, 2) }, "known needs evidenced coverage"],
  [{ status: "partial", value: [], observed_at: at, coverage: cover("complete") }, "partial needs partial coverage"],
  [{ status: "known", value: 1, observed_at: "2030-01-08T15:00:00", coverage: cover("complete") }, "instant needs a zone"],
  [{ status: "known", value: 1, observed_at: at }, "coverage required"],
  [{ status: "unknown", reason: "read_failed", coverage: cover("verified_empty", 0, 0) }, "a failure is never verified empty"],
  [{ status: "known", value: 1, observed_at: at, coverage: cover("complete", 2, 1) }, "included cannot exceed total"],
]) assert.equal(isN1Read(value), false, message);

// Money stays a decimal string; a known count cannot hide an unknown member.
for (const [stop, valid] of [
  [null, true],
  [{ halted: true, stop_revision: 1, reason: "snapshot_only" }, true],
  [{ halted: false, stop_revision: 2, reason: "resume" }, true],
  [{ halted: true, stop_revision: 0, reason: "paused" }, false],
  [{ halted: false, stop_revision: 2, reason: "paused" }, false],
  [{ halted: true, stop_revision: 1, reason: "paused", actor: "operator" }, false],
]) {
  const overview = golden("overview", "ok");
  overview.book.value[0].pilot_stop = stop;
  assert.equal(schemaOk("overview", overview), valid);
  assert.equal(isN1Overview(overview), valid);
}
for (const [fields, valid] of [
  [{ desired_state: "dormant", observed_state: "drift", observed_reason: "execution_job_enabled" }, true],
  [{ desired_state: null, observed_state: "unknown", observed_reason: "runtime_binding_missing" }, true],
  [{ desired_state: "dormant", observed_state: "no_runtime" }, true],
  [{ desired_state: "live" }, false], [{ observed_state: "confirmed" }, false], [{ observed_reason: 1 }, false],
]) {
  const overview = golden("overview", "ok");
  Object.assign(overview.book.value[0], fields);
  assert.equal(schemaOk("overview", overview), valid);
  assert.equal(isN1Overview(overview), valid);
}
const grouped = golden("overview", "dormant");
assert.ok(isN1Overview(grouped) && schemaOk("overview", grouped));
grouped.dormant[0].last_nav[0].amount = 7;
assert.ok(!isN1Overview(grouped) && !schemaOk("overview", grouped));
const money = golden("overview", "ok"); money.totals.nav = 2000;
assert.equal(isN1Overview(money), false, "numeric money rejected");
assert.equal(schemaOk("overview", money), false);
const runs = golden("overview", "ok");
runs.totals.runs_today = { ...runs.totals.runs_today, status: "known", coverage: cover("complete", 2, 2) };
assert.equal(isN1Overview(runs), false, "known runs_today with expected=null rejected");
assert.equal(schemaOk("overview", runs), false);
const fingerprint = golden("switch-strategies", "ok"); fingerprint.catalog_revision.value.value = "main";
assert.equal(isN1SwitchStrategies(fingerprint), false, "catalog_revision is a sha256 fingerprint, not a ref");
const nested = golden("accounts", "ok"); nested.brokers.value[0].config.drift_count.value = 0;
assert.equal(isN1Accounts(nested), false, "an unknown drift count cannot carry a zero");
const switchable = golden("switch-strategies", "ok"); switchable.switchable.allowed = true;
assert.equal(isN1SwitchStrategies(switchable), false, "config compatibility never makes a target switchable");

// 3. Live: strict v2 only. A v1 live body is a contract mismatch; v1 fixtures pass only as mocks.
const liveSources = { ...DESK_SOURCES, ribbon: "live", overview: "live", accounts: "live", switchStrategies: "live", performance: "live" };
let reply = null;
const live = createDeskApi({ forcedScenario: null, delayMs: 0, sources: liveSources, fetchJson: async () => clone(reply) });
for (const [method, v1, v2] of [
  ["ribbon", v1Ribbon.ok, golden("ribbon", "ok")], ["overview", v1Overview.ok, golden("overview", "ok")],
  ["accounts", v1Accounts.ok, golden("accounts", "ok")], ["performance", v1Performance.ok, golden("performance", "ok")],
]) {
  reply = v1;
  await assert.rejects(live[method](), error => error instanceof DeskContractError, `${method}: live v1 rejected`);
  reply = v2;
  const result = await live[method]();
  assert.deepEqual([result.source, result.scenario], ["live", null]);
  assert.deepEqual(result.data, v2, `${method}: live v2 passes through unchanged`);
}
// Switch strategies is an N1 read too: a live v1 catalog is a contract mismatch.
for (const scenario of SCENARIOS) {
  reply = golden("switch-strategies", scenario);
  const result = await live.switchStrategies(reply.target_id);
  assert.deepEqual([result.source, result.scenario], ["live", null]);
  assert.deepEqual(result.data, reply, `switchStrategies.${scenario}: live v2 passes through unchanged`);
}
reply = forTarget("schwab/core", "ok");
await assert.rejects(live.switchStrategies("schwab/core"), DeskContractError, "a live v1 catalog is never read as N1");
const defaultLive = createDeskApi({ forcedScenario: null, delayMs: 0, fetchJson: async () => clone(reply) });
reply = golden("switch-strategies", "ok");
assert.equal((await defaultLive.switchStrategies(reply.target_id)).source, "live", "the default sources read the projection");

// Mock: v1 fixtures normalise into valid N1 and keep their mock source label.
const forced = createDeskApi({ forcedScenario: "degraded", delayMs: 0, fetchJson: async () => { throw Error("mock must not fetch"); } });
for (const method of ["ribbon", "overview", "accounts", "performance"]) {
  const result = await forced[method]();
  assert.deepEqual([result.source, result.scenario], ["mock", "degraded"]);
}
for (const scenario of ["ok", "degraded"]) {
  for (const [name, normalise, fixture] of [
    ["ribbon", ribbonFromMock, v1Ribbon[scenario]], ["overview", overviewFromMock, v1Overview[scenario]],
    ["accounts", accountsFromMock, v1Accounts[scenario]], ["performance", performanceFromMock, v1Performance[scenario]],
    ["switch-strategies", switchStrategiesFromMock, forTarget("schwab/core", scenario)],
  ]) {
    const normalised = normalise(clone(fixture));
    assert.ok(GUARDS[name](normalised), `${name}.${scenario}: mock normalises to N1`);
    assert.ok(schemaOk(name, normalised), `${name}.${scenario}: normalised mock matches the schema`);
    assert.deepEqual(normalised.time_basis.source_domains, [{ source_key: "fixture", timezone: "UTC" }], "the fixture names itself");
  }
}

// The five N1 areas read their projections by default; alerts and logs stay fixtures.
for (const endpoint of ["ribbon", "overview", "accounts", "switchStrategies", "performance"]) assert.equal(DESK_SOURCES[endpoint], "live");
for (const endpoint of ["alerts", "logs"]) assert.equal(DESK_SOURCES[endpoint], "not_connected");

// 4. Reading helpers: unknown is null, partial is a subset, an unknown total is "?".
assert.equal(readValue(golden("ribbon", "ok").alert_badge), null, "unknown badge has no value, not 0");
assert.equal(coverageText({ state: "partial", included: 1, total: null, reasons: [] }), "1/?");
assert.equal(n1ReasonKey("mixed_currency"), "read.reason.mixed_currency");
assert.equal(n1ReasonKey("brand_new_reason"), "read.reason.other");
for (const key of ["read.reason.coverage_incomplete", "read.reason.mixed_currency", "read.reason.time_basis_unavailable", "n1.partial",
  "nav.alert_badge_unknown", "mode.unknown_chip", "overview.runs.partial", "overview.runs.source_day", "overview.needs.partial",
  "overview.needs.unavailable", "overview.book.unknown", "overview.book.run_unknown", "overview.curve.unknown", "overview.headline.unread", "accounts.brokers.unknown",
  "strategies.catalog.partial", "strategies.catalog.unknown", "strategies.card.eligibility_unknown", "perf.portfolio_unknown",
  "perf.history.truncated", "logs.runs.unknown", "logs.runs.partial", "logs.runs.utc_day"]) {
  assert.ok(DESK_EN[key], `missing ${key}`);
}

// SA-4: the live ribbon, overview and accounts projections add optional 8A/9A/12A fields.
// The TS guards must accept exactly what the schemas accept, built from the real producers.
{
  const { projectFleetExecutionMode } = await import("../web/strategy-switch-console/application/desk/overview.js");
  const { accountsProjection } = await import("../web/strategy-switch-console/application/desk/accounts.js");
  const { buildReadback } = await import("../web/strategy-switch-console/application/desk/readback.js");
  const { projectUnifiedOwnerQueue12A } = await import("../web/strategy-switch-console/application/console_api/inbox.js");
  const sa4 = name => JSON.parse(readFileSync(new URL(`./fixtures/sa4/${name}`, import.meta.url), "utf8"));
  const fleetMatrix = sa4("sa4_8a_fleet_matrix.json");
  const fleetNow = Date.parse(fleetMatrix.now);
  const fleets = fleetMatrix.cases.map(c => projectFleetExecutionMode({ accounts: c.accounts, snapshot: c.snapshot, now: fleetNow }));
  const queueMatrix = sa4("sa4_12a_queue_matrix.json");
  const queues = queueMatrix.cases.map(c => projectUnifiedOwnerQueue12A({
    sources: c.sources, expectedFamilies: queueMatrix.expected_families, now: Date.parse(queueMatrix.now),
  }));
  const rbMatrix = sa4("sa4_9a_three_layer_matrix.json");
  const rbCase = rbMatrix.cases[0];
  const rbTarget = { ...rbMatrix.target, config: rbCase.observed_saved.config, revision: rbCase.observed_saved.instance_revision };
  const rb = buildReadback({ target: rbTarget, observed: rbCase.observed_saved, platform: rbCase.platform.effective,
    now: Date.parse(rbMatrix.now), platformMeta: rbCase.platform, deployment: rbCase.deployment });
  const projected = accountsProjection({
    config: { ok: true, value: { revision: 7, options: { ibkr: [{ key: "syn_tqqq", target_name: "syn_tqqq", account_selector: "DU0000001", broker_environment: "paper" }] } } },
    facts: { ok: false }, credential: { ok: false }, now: Date.parse(rbMatrix.now), readbacks9a: { "ibkr/syn_tqqq": rb },
  });
  const readback9a = projected.brokers.value[0].readback_9a;
  assert.ok(readback9a, "producer emits readback_9a");

  const agree = (name, payload, label) => {
    assert.equal(GUARDS[name](payload), schemaOk(name, payload), `${label}: guard and schema disagree`);
    return GUARDS[name](payload);
  };
  for (const scenario of SCENARIOS) {
    for (const [i, fleet] of fleets.entries()) {
      const ribbon = clone(golden("ribbon", scenario)); ribbon.fleet_mode_summary = fleet;
      assert.ok(agree("ribbon", ribbon, `ribbon.${scenario}+fleet[${i}]`), `ribbon.${scenario} accepts fleet_mode_summary[${i}]`);
    }
    for (const [i, queue] of queues.entries()) {
      const overview = clone(golden("overview", scenario));
      overview.fleet_mode_summary = fleets[i % fleets.length];
      overview.owner_queue_12a = queue;
      if (overview.book.status !== "unknown") {
        for (const row of overview.book.value) {
          Object.assign(row, { execution_mode: "paper", runtime_enabled: true, scheduler_state: "enabled",
            deployment_observed_at: "2030-01-08T14:50:00Z", ttl_seconds: 3600 });
        }
      }
      assert.ok(agree("overview", overview, `overview.${scenario}+12a[${i}]`), `overview.${scenario} accepts SA-4 fields [${i}]`);
    }
    const accounts = clone(golden("accounts", scenario));
    if (accounts.brokers.status !== "unknown" && accounts.brokers.value.length) {
      accounts.brokers.value[0].readback_9a = readback9a;
      assert.ok(agree("accounts", accounts, `accounts.${scenario}+9a`), `accounts.${scenario} accepts readback_9a`);
    }
  }

  // The new objects stay closed and typed: the guard rejects what the schema rejects.
  const withRibbon = fleet => { const v = clone(golden("ribbon", "ok")); v.fleet_mode_summary = fleet; return v; };
  const withOverview = patch => { const v = clone(golden("overview", "ok")); patch(v); return v; };
  const withAccounts = patch => { const v = clone(golden("accounts", "ok")); patch(v.brokers.value[0]); return v; };
  const rejected = [
    ["ribbon", withRibbon({ ...fleets[0], extra: 1 }), "extra fleet key"],
    ["ribbon", withRibbon({ ...fleets[0], mode: "margin" }), "unknown fleet mode"],
    ["ribbon", withRibbon({ ...fleets[0], semantics: { monitoring_only: false, not_trading_or_books: true } }), "fleet semantics not monitoring-only"],
    ["ribbon", withRibbon({ ...fleets[0], modes: { dry_run: 0, paper: -1, live: 0 } }), "negative mode count"],
    ["overview", withOverview(v => { v.owner_queue_12a = { ...queues[0], queue_state: "empty" }; }), "unknown queue state"],
    ["overview", withOverview(v => { v.owner_queue_12a = { ...queues[0], sources: [{ ...queues[0].sources[0], extra: true }] }; }), "extra queue source key"],
    ["overview", withOverview(v => { v.book.value[0].execution_mode = "margin"; }), "unknown book execution mode"],
    ["overview", withOverview(v => { v.book.value[0].ttl_seconds = -1; }), "negative ttl"],
    ["overview", withOverview(v => { v.book.value[0].runtime_flag = true; }), "unknown book field"],
    ["accounts", withAccounts(b => { b.readback_9a = { ...readback9a, actions: { ...readback9a.actions, reapply_saved: { allowed: true, reason_code: "not_enabled" } } }; }), "enabled readback action"],
    ["accounts", withAccounts(b => { b.readback_9a = { ...readback9a, status: "ok" }; }), "unknown readback status"],
    ["accounts", withAccounts(b => { b.readback_9a = { ...readback9a, extra: 1 }; }), "extra readback key"],
  ];
  for (const [name, payload, label] of rejected) {
    assert.equal(GUARDS[name](payload), false, `guard accepts ${label}`);
    assert.equal(schemaOk(name, payload), false, `schema accepts ${label}`);
  }
}

// Source checks for wiring that has no pure export.
const src = path => readFileSync(new URL(`../web/strategy-switch-console/frontend/src/desk/${path}`, import.meta.url), "utf8");
const app = src("DeskApp.tsx");
assert.match(app, /\{ kind: "read", \.\.\.ribbon\.result\.data\.freshness \}/, "freshness comes from the stored observations");
assert.doesNotMatch(app, /generated_at/, "generated_at never drives data freshness");
assert.doesNotMatch(src("home/HomePage.tsx"), /computeStats/, "no UI-side metric fallback");
assert.doesNotMatch(src("api/endpoints.ts"), /\/api\/desk\/logs"\s*,\s*isN1/, "logs are not an N1 read");

console.log("console_desk_n1_validation: PASS (N1 reads, SA-4 guard=schema agreement, next-run chip, strict live v2, mock-only v1 normalisation, unknown/partial never zero; fake data only)");

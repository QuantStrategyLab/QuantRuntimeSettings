// Overview amounts: conversion into the base currency (fail-closed), the server's account names and
// observed totals, and the FX read. Synthetic fixtures only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { convertToBase } from "../web/strategy-switch-console/frontend/src/desk/fx.ts";
import { overviewAccountRef } from "../web/strategy-switch-console/application/desk/accounts.js";
import { overviewTotals } from "../web/strategy-switch-console/application/desk/overview.js";
import { isN1Overview } from "../web/strategy-switch-console/frontend/src/desk/api/n1.ts";

const golden = (name, scenario) =>
  JSON.parse(readFileSync(new URL(`./fixtures/desk/n1-${name}.${scenario}.json`, import.meta.url), "utf8"));
const overview = golden("overview", "ok");
const frontend = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
const require = createRequire(join(frontend, "package.json"));

// 1. Conversion into the base currency, fail-closed on missing or malformed rates.
const rates = { HKD: "0.128205", SGD: "0.746268", CNY: "0.137931" }; // foreign -> USD multipliers
const near = (value, expected) => assert.ok(value !== null && Math.abs(value / expected - 1) < 1e-3, `expected about ${expected}, got ${value}`);
assert.equal(convertToBase("100000.00", "USD", "USD", {}), 100000, "the base currency needs no rate");
assert.equal(convertToBase("7800.00", "HKD", "HKD", {}), 7800, "any base currency needs no rate for itself");
assert.equal(convertToBase("500.00", "USDT", "USD", {}), 500, "USDT counts 1:1 as the reference");
near(convertToBase("1000.00", "USD", "HKD", rates), 7800);
near(convertToBase("1000.00", "USD", "SGD", rates), 1340);
near(convertToBase("1000.00", "USD", "CNY", rates), 7250);
near(convertToBase("7800.00", "HKD", "SGD", rates), 1340);
near(convertToBase("-7800.00", "HKD", "USD", rates), -1000);
assert.equal(convertToBase("1000.00", "USD", "HKD", {}), null, "a missing target rate stays unknown");
assert.equal(convertToBase("1000.00", "HKD", "USD", {}), null, "a missing source rate stays unknown");
assert.equal(convertToBase("1000.00", "JPY", "USD", rates), null, "a currency without a rate stays unknown");
for (const bad of ["0", "-0.128", "abc", "NaN", "Infinity", "", 0, -0.128, Number.NaN, Number.POSITIVE_INFINITY]) {
  assert.equal(convertToBase("1000.00", "USD", "HKD", { HKD: bad }), null, `target rate ${String(bad)} must fail closed`);
  assert.equal(convertToBase("1000.00", "HKD", "USD", { HKD: bad }), null, `source rate ${String(bad)} must fail closed`);
}
for (const bad of ["NaN", "1e5", "1,000", "", null]) assert.equal(convertToBase(bad, "USD", "USD", rates), null, `amount ${String(bad)} must fail closed`);

// createDeskApi().overviewFx() integration test: mock mode, fail-closed on non-2xx / HTML / wrong base / network error, and valid payload.
const endpointsCompiled = require("esbuild").buildSync({
  entryPoints: [join(frontend, "src/desk/api/endpoints.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  logLevel: "silent",
  write: false,
}).outputFiles[0].text;
const endpointsMod = { exports: {} };
new Function("require", "module", "exports", endpointsCompiled)(require, endpointsMod, endpointsMod.exports);
const { createDeskApi } = endpointsMod.exports;

const failApi = createDeskApi({ forcedScenario: "fail" });
assert.deepEqual(await failApi.overviewFx(), {}, "forcedScenario=fail returns empty FX map");

const mockApi = createDeskApi({ forcedScenario: "ok" });
const mockRates = await mockApi.overviewFx();
assert.ok(Number(mockRates.HKD) > 0 && Number(mockRates.SGD) > 0, "mock mode serves synthetic FX rates without live fetch");

const prevFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => { throw new Error("network_down"); };
  assert.deepEqual(await createDeskApi({ forcedScenario: null }).overviewFx(), {}, "rejected /api/overview-fx fetch fails closed");

  globalThis.fetch = async () => new Response("Internal Error", { status: 500, headers: { "content-type": "text/plain" } });
  assert.deepEqual(await createDeskApi({ forcedScenario: null }).overviewFx(), {}, "HTTP 500 fails closed");

  globalThis.fetch = async () => new Response("<html>error</html>", { status: 200, headers: { "content-type": "text/html" } });
  assert.deepEqual(await createDeskApi({ forcedScenario: null }).overviewFx(), {}, "non-JSON HTML body fails closed");

  globalThis.fetch = async url => {
    assert.equal(String(url), "/api/overview-fx");
    return new Response(JSON.stringify({ base: "USD", rates: { HKD: 7.8, SGD: 1.34 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const loadedRates = await createDeskApi({ forcedScenario: null }).overviewFx();
  assert.ok(Math.abs(Number(loadedRates.HKD) - 1 / 7.8) < 1e-6, `expected 1/7.8 HKD multiplier, got ${loadedRates.HKD}`);
  assert.ok(Math.abs(Number(loadedRates.SGD) - 1 / 1.34) < 1e-6, `expected 1/1.34 SGD multiplier, got ${loadedRates.SGD}`);

  // Fresh module instance to verify non-USD base payload fails closed without hitting cache.
  const endpointsMod2 = { exports: {} };
  new Function("require", "module", "exports", endpointsCompiled)(require, endpointsMod2, endpointsMod2.exports);
  globalThis.fetch = async () => new Response(JSON.stringify({ base: "EUR", rates: { HKD: 8.5 } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
  assert.deepEqual(await endpointsMod2.exports.createDeskApi({ forcedScenario: null }).overviewFx(), {}, "non-USD base payload fails closed");
} finally {
  globalThis.fetch = prevFetch;
}


// Unmasked clear account refs on authenticated Overview (no •••• masking or free-form/numeric leaks).
assert.equal(overviewAccountRef("ibkr", { account_selector: "U00001234" }, "tqqq", "IBKR").account_ref, "U00001234");
assert.equal(overviewAccountRef("longbridge", { account_scope: "SG" }, "sg", "LongBridge").account_ref, "SG");
assert.equal(overviewAccountRef("longbridge", { label: "LB 88776655", account_scope: "HK" }, "hk", "LongBridge").account_ref, "HK", "free-form label with numbers is never leaked");
assert.equal(overviewAccountRef("longbridge", { label: "Custom Sim", account_scope: "paper" }, "sim", "LongBridge").account_ref, "paper", "paper scope is never shadowed by free-form label");
assert.equal(overviewAccountRef("schwab", { account_scope: "live" }, "live", "Schwab").account_ref, "live");
assert.equal(overviewAccountRef("schwab", { broker_environment: "paper", account_scope: "live" }, "sim", "Schwab").account_ref, "paper", "broker_environment=paper overrides non-paper scope");
assert.equal(overviewAccountRef("ibkr", { broker_environment: "paper", account_selector: "U00001234" }, "sim", "IBKR").account_ref, "paper", "IBKR broker_environment=paper with non-DU selector maps to paper");
assert.equal(overviewAccountRef("schwab", { account_selector: "99887766" }, "main", "Schwab").account_ref, "main", "arbitrary non-IBKR numeric selector is not leaked unmasked");
assert.equal(overviewAccountRef("firstrade", { label: "Private 99887766", account_selector: "99887766" }, "custom-slot", "Firstrade").account_ref, "Firstrade ••••7766", "unlisted scope/key with selector falls back to maskedAccount");
assert.ok(!overviewAccountRef("firstrade", { account_selector: "firstrade" }, "live", "Firstrade").account_ref.includes("••••"));

// End-to-end: application-layer overviewTotals projects observed_live from authoritative
// non-paper bound rows and suppresses it on unverified identity or duplicate mappings.
const nowInstant = new Date("2030-07-01T12:05:00Z");
const cohortTargets = [
  { id: "longbridge/paper", platform: "longbridge", key: "paper", config: { broker_environment: "paper", account_scope: "paper" } },
  { id: "ibkr/a1", platform: "ibkr", key: "a1", config: { account_selector: "U00000001" } },
  { id: "schwab/live", platform: "schwab", key: "live", config: { account_scope: "live" } },
  { id: "ibkr/a2", platform: "ibkr", key: "a2", config: { account_selector: "U00000002" } },
];
const makeFacts = (aggregateReason) => ({
  ok: true,
  model: {
    totals: { status: "unavailable", reason: aggregateReason, by_currency: [] },
    accounts: [
      {
        platform: "longbridge", account_key: "paper", account_scope: "paper", broker_environment: "paper",
        binding_status: "bound", data_status: "fresh", observed_finished_at: "2030-07-01T12:00:00Z",
        balances: [{ currency: "USD", net_assets: "99999.00" }],
      },
      {
        platform: "ibkr", account_key: "a1", account_scope: "live",
        binding_status: "bound", data_status: "fresh", observed_finished_at: "2030-07-01T12:00:00Z",
        balances: [{ currency: "USD", net_assets: "30.00" }],
      },
      {
        platform: "schwab", account_key: "live", account_scope: "live",
        binding_status: "bound", data_status: "stale", observed_finished_at: "2030-07-01T10:00:00Z",
        balances: [{ currency: "USD", net_assets: "50.00" }],
      },
      {
        platform: "ibkr", account_key: "a2", account_scope: "live",
        binding_status: "unbound", data_status: "unavailable",
        balances: [],
      },
    ],
  },
});

const projectedPartial = overviewTotals({ targets: cohortTargets, facts: makeFacts("coverage_incomplete"), now: nowInstant });
assert.deepEqual(projectedPartial.totals.observed_live, {
  by_currency: [{ currency: "USD", amount: "80.00" }],
  included: 2,
  eligible: 3,
  has_stale: true,
});

for (const unsafeReason of ["physical_identity_unverified", "duplicate_account_mapping"]) {
  const blocked = overviewTotals({ targets: cohortTargets, facts: makeFacts(unsafeReason), now: nowInstant });
  assert.equal(blocked.totals.observed_live, undefined, `${unsafeReason} must suppress totals.observed_live`);
}

// management_status_unknown keeps strict totals.nav null while surfacing observed_live
// for bound live rows (excluding disabled/not_under_management/paper rows and failing closed on conflict/unverified).
const mgmtUnknownFacts = makeFacts("management_status_unknown");
mgmtUnknownFacts.model.asset_coverage = { management_scope: "known_managed" };
mgmtUnknownFacts.model.accounts[1].management_disposition = "unknown";
mgmtUnknownFacts.model.accounts[1].aggregation_status = "included";
mgmtUnknownFacts.model.accounts[2].management_disposition = "managed";
mgmtUnknownFacts.model.accounts[2].aggregation_status = "included";
const mgmtTargets = [
  ...cohortTargets,
  { id: "ibkr/disabled", platform: "ibkr", key: "disabled", config: { account_selector: "U00000008" } },
  { id: "ibkr/not-managed", platform: "ibkr", key: "not-managed", config: { account_selector: "U00000009" } },
  { id: "ibkr/dup-row", platform: "ibkr", key: "dup-row", config: { account_selector: "U00000010" } },
];
mgmtUnknownFacts.model.accounts.push(
  {
    platform: "ibkr", account_key: "disabled", account_scope: "live",
    management_disposition: "disabled", management_status: "management_disabled", aggregation_status: "included",
    binding_status: "bound", data_status: "fresh", observed_finished_at: "2030-07-01T12:00:00Z",
    balances: [{ currency: "USD", net_assets: "400.00" }],
  },
  {
    platform: "ibkr", account_key: "not-managed", account_scope: "live",
    management_disposition: "not_under_management", management_status: "not_under_management", aggregation_status: "included",
    binding_status: "bound", data_status: "fresh", observed_finished_at: "2030-07-01T12:00:00Z",
    balances: [{ currency: "USD", net_assets: "500.00" }],
  },
  {
    platform: "ibkr", account_key: "dup-row", account_scope: "live",
    management_disposition: "managed", aggregation_status: "duplicate",
    binding_status: "bound", data_status: "fresh", observed_finished_at: "2030-07-01T11:00:00Z",
    balances: [{ currency: "USD", net_assets: "30.00" }],
  },
);
const mgmtProjected = overviewTotals({ targets: mgmtTargets, facts: mgmtUnknownFacts, now: nowInstant });
assert.equal(mgmtProjected.totals.nav, null, "management_status_unknown keeps strict totals.nav null");
assert.deepEqual(mgmtProjected.totals.observed_live, {
  by_currency: [{ currency: "USD", amount: "80.00" }],
  included: 2,
  eligible: 3,
  has_stale: true,
}, "management_status_unknown surfaces observed_live while excluding disabled/not_under_management/duplicate rows");

// Row-level conflict or unverified identity fails closed even under management_status_unknown.
const conflictFacts = structuredClone(mgmtUnknownFacts);
conflictFacts.model.accounts[1].aggregation_status = "conflict";
assert.equal(
  overviewTotals({ targets: mgmtTargets, facts: conflictFacts, now: nowInstant }).totals.observed_live,
  undefined,
  "row aggregation_status=conflict suppresses totals.observed_live",
);
const unverifiedRowFacts = structuredClone(mgmtUnknownFacts);
unverifiedRowFacts.model.accounts[1].aggregation_status = "unverified";
assert.equal(
  overviewTotals({ targets: mgmtTargets, facts: unverifiedRowFacts, now: nowInstant }).totals.observed_live,
  undefined,
  "row aggregation_status=unverified suppresses totals.observed_live",
);

// Physical-ID dedup: two targets bound to the same physical IBKR ID count once (known > stale),
// and an IBKR DU\d+ paper selector is excluded even without broker_environment="paper".
const dupTargets = [
  ...cohortTargets,
  { id: "ibkr/a1-dup", platform: "ibkr", key: "a1-dup", config: { account_selector: "U00000001" } },
  { id: "ibkr/du-demo", platform: "ibkr", key: "du-demo", config: { account_selector: "DU1234567" } },
];
const dupFacts = makeFacts("coverage_incomplete");
dupFacts.model.accounts[1].account_ids = ["U00000001"];
dupFacts.model.accounts.push({
  platform: "ibkr", account_key: "a1-dup", account_scope: "live", account_ids: ["U00000001"],
  binding_status: "bound", data_status: "stale", observed_finished_at: "2030-07-01T08:00:00Z",
  balances: [{ currency: "USD", net_assets: "99.00" }],
});
dupFacts.model.accounts.push({
  platform: "ibkr", account_key: "du-demo", account_scope: "live", account_ids: ["DU1234567"],
  binding_status: "bound", data_status: "fresh", observed_finished_at: "2030-07-01T12:00:00Z",
  balances: [{ currency: "USD", net_assets: "88888.00" }],
});
const dedupedProjected = overviewTotals({ targets: dupTargets, facts: dupFacts, now: nowInstant });
assert.deepEqual(dedupedProjected.totals.observed_live, {
  by_currency: [{ currency: "USD", amount: "80.00" }],
  included: 2,
  eligible: 3,
  has_stale: true,
}, "duplicate physical account prefers fresh over stale and IBKR DU paper selector is excluded");

// Mixed-currency aggregate with an unsafe reason stays fail-closed (no bypass).
const mixedUnsafe = makeFacts("physical_identity_unverified");
mixedUnsafe.model.totals = {
  status: "by_currency",
  reason: "physical_identity_unverified",
  by_currency: [{ currency: "USD", net_assets: "30.00" }, { currency: "HKD", net_assets: "100.00" }],
};
assert.equal(
  overviewTotals({ targets: cohortTargets, facts: mixedUnsafe, now: nowInstant }).totals.observed_live,
  undefined,
  "by_currency never bypasses an unsafe aggregate reason",
);

// Malformed NAV amount fails closed (never silently dropped); negative margin NAV is summed accurately;
// identical physical_account_key across different platforms stays distinct.
const malformedFacts = makeFacts("coverage_incomplete");
malformedFacts.model.accounts[1].balances[0].net_assets = "NaN";
assert.equal(
  overviewTotals({ targets: cohortTargets, facts: malformedFacts, now: nowInstant }).totals.observed_live,
  undefined,
  "malformed NAV amount fails closed instead of understating total",
);

const negFacts = makeFacts("coverage_incomplete");
negFacts.model.accounts[1].balances[0].net_assets = "-10.50";
negFacts.model.accounts[1].physical_account_key = "shared-key";
negFacts.model.accounts[2].physical_account_key = "shared-key";
const negProjected = overviewTotals({ targets: cohortTargets, facts: negFacts, now: nowInstant });
assert.deepEqual(negProjected.totals.observed_live, {
  by_currency: [{ currency: "USD", amount: "39.50" }],
  included: 2,
  eligible: 3,
  has_stale: true,
}, "negative margin NAV sums accurately and cross-platform keys do not collide");

// The read guard accepts the server-projected observed totals, and a read without them.
const partialOverview = structuredClone(overview);
partialOverview.totals.status = projectedPartial.totals.status;
partialOverview.totals.nav = null;
partialOverview.totals.excluded_reasons = projectedPartial.totals.excluded_reasons;
partialOverview.totals.coverage = projectedPartial.totals.coverage;
partialOverview.totals.observed_live = projectedPartial.totals.observed_live;
assert.ok(isN1Overview(partialOverview), "isN1Overview accepts totals.observed_live");
const unverifiedOverview = structuredClone(partialOverview);
delete unverifiedOverview.totals.observed_live;
unverifiedOverview.totals.excluded_reasons = ["physical_identity_unverified"];
assert.ok(isN1Overview(unverifiedOverview), "isN1Overview accepts omitted totals.observed_live");

console.log("console_v2_overview_fx_and_ui_validation: PASS (base currency conversion, account names, fail-closed observed totals and overviewFx)");

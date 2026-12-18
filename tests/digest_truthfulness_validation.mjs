// Digest truthfulness: FX fallback, staleness, non-trading days, short history, drawdown honesty and
// the cash-flow currency guard. All data is synthetic.
import assert from "node:assert/strict";
import { buildPortfolioContext } from "../web/strategy-switch-console/application/digest_portfolio_context/http.js";
import { buildObservedCurves } from "../web/strategy-switch-console/application/desk/performance.js";
import {
  computePortfolioDigestMetrics as projectMetrics,
  convertCashFlows,
} from "../web/strategy-switch-console/application/digest_portfolio_context/live_snapshot.js";
import { digestFxToBase, resetDigestFxFallback } from "../web/strategy-switch-console/worker_deps.js";
import { __test } from "../web/strategy-switch-console/worker.js";

const FX_OK = JSON.stringify({ base: "USD", rates: { HKD: 8, SGD: 1.25 } });
const ENV = { STRATEGY_SWITCH_CONFIG: {} };

const targets = [
  { id: "firstrade/a", platform: "firstrade", key: "a", config: { broker_environment: "live", account_selector: "a" } },
  { id: "longbridge/hk", platform: "longbridge", key: "hk", config: { broker_environment: "live", account_selector: "hk" } },
  { id: "longbridge/sg", platform: "longbridge", key: "sg", config: { broker_environment: "live", account_selector: "sg" } },
];
const row = (platform, key, currency, amount, dataStatus = "fresh") => ({
  platform, account_key: key, binding_status: "bound", identity_mismatch: false, data_status: dataStatus,
  balances: [{ currency, net_assets: amount }],
});
const factsFor = (rows) => ({ accounts: rows });
const FX = { HKD: 0.125, SGD: 0.8 };
const quiet = async (fn) => {
  const warn = console.warn;
  console.warn = () => {};
  try { return await fn(); } finally { console.warn = warn; }
};

// Explicit dormant intent and console-paused roles exclude both exact keys and aliases from digest coverage.
{
  const active = { id: "ibkr/demo", platform: "ibkr", key: "demo", config: {} };
  const factsModel = factsFor([row("ibkr", "demo", "USD", "75"), row("firstrade", "a", "USD", "500", "stale"),
    row("longbridge", "hk", "HKD", "200")]);
  const dormantTargets = {
    "firstrade.primary": { desired_state: "dormant" },
    "longbridge.hk": { desired_state: "dormant" },
    "longbridge.sg": { desired_state: "dormant" },
  };
  const { equity } = projectMetrics({ targets: [active, ...targets], factsModel, members: [], runtimeTargets: dormantTargets });
  assert.deepEqual(equity, { total_equity: 75, currency: "USD", covered_accounts: 1, total_accounts: 1 });
  const staleFacts = factsFor([row("ibkr", "demo", "USD", "75"), row("firstrade", "a", "USD", "500", "stale"),
    row("longbridge", "hk", "HKD", "200", "stale")]);
  const pausedTargets = targets.map(t => ({ ...t, config: { ...(t.config || {}), observation_role: "paused" } }));
  const { equity: pausedEquity } = projectMetrics({ targets: [active, ...pausedTargets], factsModel: staleFacts, members: [] });
  assert.deepEqual(pausedEquity, { total_equity: 75, currency: "USD", covered_accounts: 1, total_accounts: 1 });
}

// The remaining FX and return cases use synthetic active targets.
const computePortfolioDigestMetrics = args => projectMetrics({ runtimeTargets: {}, ...args });

// 1. FX: retry once, then fall back to the last good rate (memory only), never silently drop accounts.
{
  await quiet(async () => {
    __test.resetOverviewFxCache();
    resetDigestFxFallback();
    let calls = 0;
    const flaky = async () => {
      calls += 1;
      if (calls === 1) throw new Error("upstream_down");
      return new Response(FX_OK, { status: 200 });
    };
    assert.deepEqual(await digestFxToBase(ENV, flaky), { base_currency: "USD", fx_to_base: FX }, "second attempt succeeds");
    assert.equal(calls, 2);

    __test.resetOverviewFxCache();
    let down = 0;
    const dead = async () => { down += 1; throw new Error("upstream_down"); };
    assert.deepEqual(await digestFxToBase(ENV, dead), { base_currency: "USD", fx_to_base: FX }, "falls back to last good rate");
    assert.equal(down, 2, "exactly one retry");

    resetDigestFxFallback();
    __test.resetOverviewFxCache();
    assert.equal(await digestFxToBase(ENV, dead), undefined, "no fallback on a cold isolate");
  });
  __test.resetOverviewFxCache();
  resetDigestFxFallback();
}

// 1b/2. Missing FX is its own count; stale accounts stay covered but are counted.
{
  const facts = factsFor([
    row("firstrade", "a", "USD", "500.00", "stale"),
    row("longbridge", "hk", "HKD", "8000.00"),
    row("longbridge", "sg", "SGD", "100.00", "stale"),
  ]);
  const noSgd = computePortfolioDigestMetrics({ targets, factsModel: facts, members: [], fxToBase: { HKD: 0.125 } });
  assert.deepEqual(noSgd.equity, {
    total_equity: 1500, currency: "USD", covered_accounts: 2, total_accounts: 3, stale_accounts: 1, fx_missing_accounts: 1,
  });
  const ctx = buildPortfolioContext({ equity: noSgd.equity });
  assert.equal(ctx.stale_accounts, 1);
  assert.equal(ctx.fx_missing_accounts, 1);
  const all = computePortfolioDigestMetrics({ targets, factsModel: facts, members: [], fxToBase: FX });
  assert.equal(all.equity.stale_accounts, 2);
  assert.equal("fx_missing_accounts" in all.equity, false);
  // Counts that do not fit the coverage are dropped rather than shown wrongly.
  const bad = buildPortfolioContext({ equity: { ...all.equity, stale_accounts: 9, fx_missing_accounts: 9 } });
  assert.equal(bad.stale_accounts, undefined);
  assert.equal(bad.fx_missing_accounts, undefined);
}

const usd = (date, value) => ({ date, value });
const curveMembers = (dates, usdValues) => [{
  target_id: "firstrade/a", platform: "firstrade", failure: null,
  series: [{ currency: "USD", points: dates.map((date, i) => usd(date, usdValues[i])) }],
}];
const fresh = factsFor([row("firstrade", "a", "USD", "500.00")]);
const oneTarget = [targets[0]];

// 3. Non-trading days: a Monday value is measured against Friday and says so; Tue-vs-Mon does not.
{
  const monday = computePortfolioDigestMetrics({
    targets: oneTarget, factsModel: fresh, fxToBase: FX, nowMs: Date.parse("2026-12-08T00:00:00Z"),
    members: curveMembers(["2026-12-03", "2026-12-04", "2026-12-07"], [500, 505, 495]),
  }).performance;
  assert.equal(monday.return_1d_as_of, "2026-12-07");
  assert.equal(monday.return_1d_from, "2026-12-04");
  const tuesday = computePortfolioDigestMetrics({
    targets: oneTarget, factsModel: fresh, fxToBase: FX, nowMs: Date.parse("2026-12-09T00:00:00Z"),
    members: curveMembers(["2026-12-04", "2026-12-07", "2026-12-08"], [505, 495, 500]),
  }).performance;
  assert.equal("return_1d_from" in tuesday, false);
  const ctx = buildPortfolioContext({ performance: monday });
  assert.equal(ctx.return_1d_from, "2026-12-04");
  assert.equal(buildPortfolioContext({ performance: { ...monday, return_1d_from: "bad" } }).return_1d_from, undefined);
  assert.equal(buildPortfolioContext({ performance: { ...monday, return_1d_from: "2026-12-09" } }).return_1d_from, undefined);
}

// 4. Short history names where it starts; a full 30 days does not.
{
  const short = computePortfolioDigestMetrics({
    targets: oneTarget, factsModel: fresh, fxToBase: FX, nowMs: Date.parse("2026-12-11T00:00:00Z"),
    members: curveMembers(["2026-12-08", "2026-12-09", "2026-12-10"], [500, 505, 495]),
  }).performance;
  assert.equal(short.history_start, "2026-12-08");
  assert.equal(short.return_30d_pct, undefined);
  assert.equal(buildPortfolioContext({ performance: short }).history_start, "2026-12-08");
  const long = computePortfolioDigestMetrics({
    targets: oneTarget, factsModel: fresh, fxToBase: FX, nowMs: Date.parse("2026-12-11T00:00:00Z"),
    members: curveMembers(["2026-11-05", "2026-12-09", "2026-12-10"], [500, 505, 495]),
  }).performance;
  assert.equal("history_start" in long, false);
  assert.equal(typeof long.return_30d_pct, "number");
  assert.equal(buildPortfolioContext({ performance: { ...short, return_30d_pct: 1 } }).history_start, undefined);
}

// 5. Drawdown honesty: flagged only when flow adjustment may be incomplete.
{
  const perf = { drawdown_pct: -5, return_1d_pct: 1, return_1d_as_of: "2026-12-10" };
  const equity = { total_equity: 10, currency: "USD", covered_accounts: 2, total_accounts: 2 };
  assert.equal(buildPortfolioContext({ performance: perf, equity }).drawdown_flow_incomplete, undefined);
  assert.equal(buildPortfolioContext({ performance: perf, equity, missingFlowFx: 1 }).drawdown_flow_incomplete, true);
  assert.equal(buildPortfolioContext({ performance: perf, equity, mismatchedFlows: 1 }).drawdown_flow_incomplete, true);
  assert.equal(buildPortfolioContext({
    performance: perf, equity: { ...equity, covered_accounts: 1 },
  }).drawdown_flow_incomplete, true, "an account missing from the total");
  assert.equal(buildPortfolioContext({ equity, missingFlowFx: 1 }).drawdown_flow_incomplete, undefined, "no drawdown, no caveat");
}

// 6. Cash-flow attribution guard.
{
  const hkd = { id: "f1", type: "deposit", amount: 2000, currency: "HKD", date: "2026-12-08" };
  const usdFlow = { id: "f2", type: "withdrawal", amount: 40, currency: "USD", date: "2026-12-08" };
  const documented = { ...hkd, id: "f3", fx_conversion: { to: "USD", rate: 0.128 } };
  const wrongTarget = { ...hkd, id: "f4", fx_conversion: { to: "SGD", rate: 0.17 } };
  const badRate = { ...hkd, id: "f5", fx_conversion: { to: "USD", rate: -1 } };
  const result = convertCashFlows([hkd, usdFlow, documented, wrongTarget, badRate], "USD", FX, "USD");
  assert.deepEqual(result.converted.map(f => f.id), ["f2", "f3"]);
  assert.equal(result.converted[1].amount, 2000 * 0.128);
  assert.deepEqual(result.mismatched.map(f => f.id), ["f1", "f4", "f5"]);
  assert.deepEqual(result.unconverted, []);
  // Without an account currency the legacy conversion is unchanged.
  assert.equal(convertCashFlows([hkd], "USD", FX).converted.length, 1);

  // Auto-synced broker flows (`origin: "auto"`) fall back to live FX when unpinned, while manual
  // flows without `fx_conversion` remain guarded and explicit overrides always take precedence.
  const autoHkd = { ...hkd, id: "f6", origin: "auto" };
  const autoPinned = { ...hkd, id: "f7", origin: "auto", fx_conversion: { to: "USD", rate: 0.13 } };
  const autoNoRate = { id: "f8", type: "deposit", amount: 100, currency: "CHF", date: "2026-12-08", origin: "auto" };
  const autoRes = convertCashFlows([autoHkd, autoPinned, autoNoRate], "USD", FX, "USD");
  assert.deepEqual(autoRes.converted.map(f => f.id), ["f6", "f7"]);
  assert.ok(Math.abs(autoRes.converted[0].amount - 2000 * FX.HKD) < 1e-9);
  assert.equal(autoRes.converted[1].amount, 2000 * 0.13);
  assert.deepEqual(autoRes.unconverted.map(f => f.id), ["f8"]);
  assert.deepEqual(autoRes.mismatched, []);

  // Desk observed curves apply both pinned fx_conversion and auto-synced live FX consistently.
  const deskMember = {
    target_id: "ibkr/soxl",
    platform: "ibkr",
    failure: null,
    series: [{ currency: "USD", points: [usd("2026-12-07", 1000), usd("2026-12-08", 1100)] }],
  };
  const hkdDeposit = { id: "d1", type: "deposit", amount: 780, currency: "HKD", date: "2026-12-08", origin: "auto" };
  const autoCurve = buildObservedCurves([deskMember], { "ibkr/soxl": [hkdDeposit] }, { HKD: 1 / 7.8 });
  assert.equal(autoCurve.by_target["ibkr/soxl"].basis, "cash_flow_adjusted");
  assert.equal(Number(autoCurve.by_target["ibkr/soxl"].indexed[1]), 100, "780 HKD deposit at 7.8 HKD/USD nets out $100 gain");

  const pinnedCurve = buildObservedCurves(
    [deskMember],
    { "ibkr/soxl": [{ id: "d2", type: "deposit", amount: 780, currency: "HKD", date: "2026-12-08", origin: "manual", fx_conversion: { to: "USD", rate: 1 / 7.8 } }] },
  );
  assert.equal(pinnedCurve.by_target["ibkr/soxl"].basis, "cash_flow_adjusted");
  assert.equal(Number(pinnedCurve.by_target["ibkr/soxl"].indexed[1]), 100, "pinned manual fx_conversion nets out gain in Desk curves");

  const manualUnpinned = buildObservedCurves(
    [deskMember],
    { "ibkr/soxl": [{ id: "d3", type: "deposit", amount: 780, currency: "HKD", date: "2026-12-08", origin: "manual" }] },
    { HKD: 1 / 7.8 },
  );
  assert.equal(manualUnpinned.by_target["ibkr/soxl"].basis, "nav_change_unadjusted", "unpinned manual mismatch is never silently applied");
}

// Replay: synthetic fixture shaped like the 12-09 withdrawal (a third of the portfolio leaves a HKD account)
// and a HKD deposit wrongly attributed to a USD account.
{
  const dates = ["2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"];
  const members = [
    ...curveMembers(dates, [500, 505, 500, 495, 500]),
    { target_id: "longbridge/hk", platform: "longbridge", failure: null,
      series: [{ currency: "HKD", points: dates.map((date, i) => usd(date, [8000, 8000, 8000, 4000, 4000][i])) }] },
  ];
  const facts = factsFor([row("firstrade", "a", "USD", "500.00"), row("longbridge", "hk", "HKD", "4000.00")]);
  const base = { targets: targets.slice(0, 2), factsModel: facts, members, fxToBase: FX, nowMs: Date.parse("2026-12-11T00:00:00Z") };
  const withdrawal = { id: "w", type: "withdrawal", amount: 4000, currency: "HKD", date: "2026-12-09" };
  const misfiled = { id: "m", type: "deposit", amount: 2000, currency: "HKD", date: "2026-12-08" };

  const raw = computePortfolioDigestMetrics(base);
  assert.ok(raw.performance.drawdown_pct < -30, "unadjusted NAV reads the withdrawal as a loss");

  const adjusted = computePortfolioDigestMetrics({ ...base, cashFlowsByTarget: { "longbridge/hk": [withdrawal] } });
  assert.ok(adjusted.performance.drawdown_pct > -2, "flow-adjusted drawdown is market movement only");
  assert.equal(adjusted.mismatchedFlows, undefined);

  const withMisfiled = computePortfolioDigestMetrics({
    ...base, cashFlowsByTarget: { "longbridge/hk": [withdrawal], "firstrade/a": [misfiled] },
  });
  assert.deepEqual(withMisfiled.performance, adjusted.performance, "the misattributed deposit is not applied");
  assert.equal(withMisfiled.mismatchedFlows, 1);
  const ctx = buildPortfolioContext({ ...withMisfiled, equity: withMisfiled.equity });
  assert.equal(ctx.drawdown_flow_incomplete, true);
  assert.match(ctx.attention_items[0].en, /currency differs from the account currency/);
}

// Business day session flag comes from the XNYS calendar (weekend, holiday, ordinary weekday).
{
  const perf = { return_1d_pct: -1, return_1d_as_of: "2026-12-11" };
  for (const [day, expected] of [["2026-12-13", false], ["2026-12-25", false], ["2026-12-14", true]]) {
    assert.equal(buildPortfolioContext({ performance: perf, businessDay: day }).business_day_is_session, expected, day);
  }
  assert.equal("business_day_is_session" in buildPortfolioContext({ performance: perf, businessDay: "2099-01-05" }), false,
    "a day outside calendar coverage makes no claim");
  assert.equal("business_day_is_session" in buildPortfolioContext({ performance: perf }), false);
  assert.equal("business_day_is_session" in buildPortfolioContext({ businessDay: "2026-12-14" }), false, "no return, no flag");
}

console.log("digest_truthfulness_validation: PASS");

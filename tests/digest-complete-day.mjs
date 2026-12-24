import assert from "node:assert/strict";
import test from "node:test";
import { buildPortfolioContext } from "../web/strategy-switch-console/application/digest_portfolio_context/http.js";
import { computePortfolioDigestMetrics } from "../web/strategy-switch-console/application/digest_portfolio_context/live_snapshot.js";

const NOW = Date.parse("2026-12-23T23:00:00Z");
const target = (platform, key) => ({ id: `${platform}/${key}`, platform, key, config: { broker_environment: "live" } });
const targets = [target("firstrade", "a"), target("longbridge", "hk"), target("ibkr", "a"), target("ibkr", "b")];
const row = (platform, account_key, currency, net_assets) => ({ platform, account_key, binding_status: "bound",
  identity_mismatch: false, data_status: "fresh", balances: [{ currency, net_assets }] });
const factsModel = { accounts: [row("firstrade", "a", "USD", "80"), row("longbridge", "hk", "HKD", "3200"),
  row("ibkr", "a", "USD", "10"), row("ibkr", "b", "USD", "12.5")] };
const member = (item, currency, values) => ({ target_id: item.id, platform: item.platform, failure: null,
  series: [{ currency, points: Object.entries(values).map(([date, value]) => ({ date, value, observed_at: `${date}T22:15:00Z` })) }] });
const run = (members, extra = {}) => computePortfolioDigestMetrics({ runtimeTargets: {}, targets, factsModel, members,
  fxToBase: { HKD: 0.125 }, nowMs: NOW, ...extra });
const others = values => [member(targets[1], "HKD", values), member(targets[2], "USD", { "2026-12-21": 10, "2026-12-22": 10 })];

test("one early account does not stand in for the portfolio", () => {
  const early = member(targets[0], "USD", { "2026-12-21": 100, "2026-12-22": 100, "2026-12-23": 50 });
  const { performance } = run([early, ...others({ "2026-12-21": 3200, "2026-12-22": 3600 })]);
  assert.equal(performance.return_1d_as_of, "2026-12-22");
  assert.equal(performance.return_1d_pct, Number(((560 / 510 - 1) * 100).toFixed(4)));
  assert.equal(performance.drawdown_pct, 0, "the 50% fall of the early account waits for a complete day");
});

test("a complete day uses every account", () => {
  const members = [member(targets[0], "USD", { "2026-12-22": 100, "2026-12-23": 90 }),
    member(targets[1], "HKD", { "2026-12-22": 3200, "2026-12-23": 3120 })];
  assert.equal(run(members).performance.return_1d_pct, -4);
  assert.equal(run(members).performance.return_1d_as_of, "2026-12-23");
});

test("weekend points and accounts without them do not lose a change", () => {
  const members = [member(targets[0], "USD", { "2026-12-18": 100, "2026-12-21": 110 }),
    member(targets[2], "USD", { "2026-12-18": 100, "2026-12-19": 100, "2026-12-20": 100, "2026-12-21": 100 })];
  const { performance } = run(members, { nowMs: Date.parse("2026-12-21T23:00:00Z") });
  assert.equal(performance.return_1d_pct, 5);
  assert.equal(performance.return_1d_from, "2026-12-18");
});

test("a dead account stops holding the others back after the gap limit", () => {
  const members = [member(targets[0], "USD", { "2026-12-15": 100, "2026-12-16": 100 }),
    member(targets[2], "USD", { "2026-12-16": 100, "2026-12-22": 100, "2026-12-23": 101 })];
  const { performance } = run(members);
  assert.equal(performance.return_1d_as_of, "2026-12-23");
  assert.equal(performance.return_1d_pct, 1);
});

test("a deposit is not a gain, also when the account skipped a date", () => {
  const members = [member(targets[0], "USD", { "2026-12-21": 100, "2026-12-23": 150 }),
    member(targets[2], "USD", { "2026-12-21": 100, "2026-12-22": 100, "2026-12-23": 100 })];
  const cashFlowsByTarget = { [targets[0].id]: [{ date: "2026-12-22", type: "deposit", currency: "USD", amount: 50 }] };
  const { performance } = run(members, { cashFlowsByTarget });
  assert.equal(performance.return_1d_pct, 0);
  assert.equal(performance.drawdown_pct, 0);
});

test("balances are totalled per platform and currency without identifiers", () => {
  const { balances, equity } = run([]);
  assert.deepEqual(balances, [
    { platform: "firstrade", currency: "USD", amount: 80 },
    { platform: "longbridge", currency: "HKD", amount: 3200 },
    { platform: "ibkr", currency: "USD", amount: 22.5 },
  ]);
  const context = buildPortfolioContext({ equity, balances });
  assert.deepEqual(context.platform_balances, balances);
  assert.equal(buildPortfolioContext({ equity, balances: [{ platform: "x/y", currency: "USD", amount: 1 }] }).platform_balances, undefined);
});

import assert from "node:assert/strict";
import worker, { __test } from "../web/strategy-switch-console/worker.js";
import { isPlatformRetired } from "../web/strategy-switch-console/platform_adapters.js";
import { overviewProjection } from "../web/strategy-switch-console/application/desk/overview.js";
import { readbackTargets } from "../web/strategy-switch-console/application/desk/readback.js";
import { performanceProjection, readCohortHistories } from "../web/strategy-switch-console/application/desk/performance.js";
import { computePortfolioDigestMetrics } from "../web/strategy-switch-console/application/digest_portfolio_context/live_snapshot.js";

const account = { key: "live", target_name: "live", label: "Synthetic", broker_environment: "live",
  runtime_status_target_id: "binance.live", account_scope: "spot+flexible_earn" };
const env = { SESSION_SECRET: "synthetic-only-signing", ALLOWED_GITHUB_LOGINS: "synthetic-operator",
  STRATEGY_SWITCH_ADMIN_LOGINS: "synthetic-operator", RUNTIME_SETTINGS_DISPATCH_TOKEN: "synthetic-only",
  STRATEGY_SWITCH_ACCOUNT_OPTIONS_JSON: JSON.stringify({ binance: [account] }) };
const originalFetch = globalThis.fetch;
let calls = 0;
globalThis.fetch = async () => { calls++; throw new Error("unexpected provider call"); };
try {
  const origin = "https://console.example";
  const cookie = `qsl_switch_session=${await __test.makeSession("synthetic-operator", [], env)}`;
  const result = await worker.fetch(new Request(origin + "/api/runtime-resume", {
    method: "POST", headers: { "Content-Type": "application/json", origin, cookie },
    body: JSON.stringify({ platform: "binance", target_name: account.target_name,
      runtime_target_sha256: "a".repeat(64), confirm: "RESUME_EXISTING" }),
  }), env);
  assert.equal(result.status, 404);
  assert.equal(calls, 0, "even an admin cannot read recovery variables or dispatch a resume");
} finally {
  globalThis.fetch = originalFetch;
}

// Runtime inventory, the raw Desk book and the live portfolio have distinct scopes.
const now = Date.parse("2026-12-03T15:15:00Z");
const config = { ok: true, value: { options: {
  ibkr: [{ key: "primary", target_name: "primary", label: "Broker", broker_environment: "live" }],
  binance: [account],
} } };
const targets = readbackTargets(config.value);
const facts = { ok: true, model: { accounts: targets.map(({ platform, key }) => ({
  platform, account_key: key, data_status: "fresh", binding_status: "bound",
  observed_finished_at: "2026-12-03T15:00:00Z",
  balances: [{ currency: platform === "ibkr" ? "USD" : "USDT", net_assets: platform === "ibkr" ? "110" : "900" }],
})) } };
const members = await readCohortHistories({}, {}, { config, facts });
assert.equal(members[1].failure, "not_supported");
assert.equal(members[1].observation_role, "snapshot_only");
const performance = performanceProjection({ members, range: "6M", end: "2026-12-03", now });
assert.equal(performance.return_basis.per_target["binance/live"], "unavailable");
assert.equal(performance.equity.coverage.total, 1);
const inputs = { config, facts, performance, now, credential: { ok: false } };
const baseline = overviewProjection(inputs);
const observed = overviewProjection({ ...inputs, runtimeLifecycle: { targets: [], errors: [] } });
const book = observed.book.value;
assert.deepEqual(book.map(row => row.target_id), ["ibkr/primary"]);
assert.deepEqual(observed.dormant, baseline.dormant);
assert.deepEqual(observed.dormant.map(group => [group.platform_label, group.count]), [
  ["Schwab", 1], ["Firstrade", 1], ["LongBridge", 3], ["QMT", 1], ["Alpaca", 1], ["Binance", 1],
]);
assert.equal(observed.dormant.find(group => group.platform === "binance").last_nav[0].amount, "900");
const inventory = { ...facts.model, totals: { status: "by_currency", by_currency: [{ currency: "USD", net_assets: "1010" }] } };
const scoped = overviewProjection({ ...inputs, facts: { ok: true, model: inventory } });
assert.equal(scoped.totals.nav, null);
assert.deepEqual(scoped.totals.observed_live.by_currency, [{ currency: "USD", amount: "110.00" }]);
assert.deepEqual(observed.totals, baseline.totals);
assert.equal(observed.totals.observed_live.eligible, 1);
assert.equal(observed.totals.observed_live.included, 1);
assert.equal(isPlatformRetired("binance"), true);

// Even a historical Binance series with usable FX cannot enter digest equity or returns.
const series = targets.map(({ id, platform }, index) => ({
  target_id: id, platform, series: [{ currency: index ? "USDT" : "USD", points: [
    { date: "2026-12-02", value: 100 }, { date: "2026-12-03", value: index ? 900 : 110 },
  ] }],
}));
const digest = computePortfolioDigestMetrics({ targets, factsModel: facts.model, members: series,
  nowMs: now, fxToBase: { USDT: 1 } });
assert.deepEqual(digest.equity, { total_equity: 110, currency: "USD", covered_accounts: 1, total_accounts: 1 });
assert.equal(digest.performance.return_1d_pct, 10);
console.log("Binance dormant inventory, disabled resume and independent financial scopes PASS");

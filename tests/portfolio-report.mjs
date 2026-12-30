import { accountRows, accountRowsContext } from "../web/strategy-switch-console/application/digest_portfolio_context/account_rows.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createReadOnlyStorage } from "./helpers/read_only_storage.mjs";
import { RuntimeInstances } from "../web/strategy-switch-console/application/runtime_instances/durable_object.js";
import worker from "../web/strategy-switch-console/worker.js";
import { addDays } from "../web/strategy-switch-console/application/desk/n1.js";
import { resolveNextTradingDate } from "../web/strategy-switch-console/application/market_sessions/xnys_calendar.js";
import { account, assertNoPrivate, body, get, world } from "./desk-n1-fixtures.mjs";
import { normalizeExternalFlow } from "../web/strategy-switch-console/application/account_facts/external_flow.js";
import { deskPortfolioResponse, drawdownLevel, quarterlyResponse } from "../web/strategy-switch-console/application/desk/portfolio.js";
import { syncPilotStatusResponseImpl } from "../web/strategy-switch-console/application/pilot_status/http.js";
import { accountHoldings, holdingGroups, holdingsOf, sumHoldings } from "../web/strategy-switch-console/application/desk/holdings.js";
import { marketDays, MIX_WEIGHTS, portfolioSeries } from "../web/strategy-switch-console/application/desk/portfolio-series.js";
import { readColdSafePortfolioSnapshot } from "../web/strategy-switch-console/application/digest_portfolio_context/live_snapshot.js";
import { normalizeMarketBenchmarkSyncPayload, publicMarketBenchmarkReadModel } from "../web/strategy-switch-console/infrastructure/market_benchmark/market_benchmark.js";

const dates = ["2026-03-26", "2026-03-27", "2026-03-30", "2026-03-31", "2026-04-01", "2026-04-02"];
const now = Date.parse("2026-04-02T22:00:00Z");
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const price = (ticker, values) => values.flatMap((close, i) => {
  const fields = { raw: close, split: ticker === "QQQ" && i === 1 ? 2 : 1,
    dividend: ticker === "SPY" && i === 1 ? 2 : 0 };
  return Object.entries(fields).map(([key, value]) =>
    ({ series_id: key + "." + ticker, observation_date: dates[i], close: String(value) }));
});
const prices = [...price("QQQ", [100, 55, 55, 110, 55, 55]), ...price("SPY", dates.map(() => 100)),
  ...price("SHY", dates.map(() => 100))];
function statement(values, coverage = "final") {
  const records = values.flatMap((amount, i) => !amount ? [] : [{
    effective_date: dates[i], amount: String(amount), source_ref: String(i).repeat(64),
    type: amount > 0 ? "deposit" : "withdrawal", transfer_ref: null, settlement_date: null,
  }]);
  return normalizeExternalFlow({ schema_version: "external_flow.v2", windows: [{ date: dates[5],
    period_start: dates[0], period_end: dates[5], coverage, source: "firstrade_history",
    records, time_precision: "date", currency: "USD" }] });
}
function member(values, flows = []) {
  return { windows: statement(flows).windows, series: [{ currency: "USD", points: values.flatMap((value, i) =>
    value === null ? [] : [{ date: dates[i], value, observed_at: dates[i] + "T21:00:00Z" }]) }] };
}
const close = (i, value, flow = 0, held = [], start = dates[1]) => ({ date: dates[i], start, value, flow, held });
const run = (members, budget = 0.3, end = dates[5]) => portfolioSeries(members, marketDays(prices), { now, end, budget });

test("manual example: two accounts, split, dividend, cash in and out, month reset and missing close", () => {
  const a = member([60, 90, 67, 67, 67, 68], [0, 20, -10]);
  const b = member([40, 40, 40, 40, 40, null]);
  const { points, days, current, as_of, weekly } = run([a, b]);
  assert.equal(points.length, 5);
  assert.equal(as_of, dates[4]);
  assert.equal(current, false);
  assert.equal(points[1].value, 130);
  near(points[1].index, 1.1);
  near(points[1].qqq.value, 130);
  near(points[1].spy.value, 122);
  near(points[1].mix.value, 123.5);
  near(points[1].mark.pp, 6.5);
  near(points[1].mark.dollars, 6.5);
  assert.equal(weekly.verdict, "ahead");
  near(points[2].peak, 1.1);
  near(points[2].index, 0.99);
  near(points[2].drawdown, 0.10);
  assert.equal(points[2].earned, -3);
  assert.equal(points[2].mark.verdict, "behind");
  // QQQ sleeve: 35 * 1.1 + 7 = 45.5, redeem 10 pro rata, then double.
  const march = 113.5 + 45.5 * 113.5 / 123.5;
  near(points[3].mix.value, march);
  assert.equal(days[3].month_end, true);
  near(points[4].mix.value, march * 0.825);
  near(run([a, b], 0.15).points[1].mix.value, 121.5);
});

test("DIA and IWM include dividends and never restart or hide the report", () => {
  const extra = [...prices, ...price("DIA", dates.map(() => 50)),
    { series_id: "dividend.IWM", observation_date: dates[0], close: "0" }];
  const { points, restarts } = portfolioSeries([member([100, 100, 100, 100, 100, 100])], marketDays(extra), { now, end: dates[5], budget: 0.3 });
  assert.equal(points.length, 6);
  assert.equal(restarts, 0);
  assert.equal(points[5].dia.index, 1);
  assert.equal(points[5].iwm, null);
  assert.ok(points[5].spy.index > 1);
});

test("the money split adds up, follows its configuration and is unknown rather than partial", () => {
  const groups = holdingGroups({});
  const held = (symbol, market_value, currency = "USD") => ({ symbol, quantity: "1", market_value, currency });
  const split = positions => holdingsOf({ positions, total: 100, date: dates[0], currency: "USD" }, groups);
  assert.deepEqual(split([held("QLD", "40"), held("GLD", "20"), held("DBMF", "10"), held("ABC", "5")]).groups.map(g => [g.id, g.value]),
    [["growth", 60], ["trend", 10], ["other", 5], ["cash", 25]]);
  assert.deepEqual(split([]).groups.map(g => [g.id, g.value]), [["cash", 100]]);
  for (const bad of [null, [held("QLD", null)], [held("QLD", "40", "HKD")], [held("QLD", "140")]]) assert.equal(split(bad), null);
  const row = { balances: [{ net_assets: "100", currency: "USD" }], observation_date: dates[0], positions: [], positions_complete: true };
  assert.equal(accountHoldings({ ...row, positions_complete: false }, groups), null);
  const partly = accountHoldings({ ...row, positions: [held("QLD", "40")], cash: [{ currency: "USD", cash_balance: "10" }] }, groups);
  assert.deepEqual(partly.groups.map(g => [g.id, g.value]), [["growth", 40], ["other", 50], ["cash", 10]], "assets outside the inventory are never called cash");
  const one = accountHoldings(row, groups);
  assert.equal(sumHoldings([one, one]).groups[0].value, 200);
  assert.equal(sumHoldings([one, null]), null);
  const own = JSON.stringify([{ id: "x", label: "Mine", tone: "a", symbols: ["ABC"] }]);
  assert.equal(holdingGroups({ PORTFOLIO_HOLDING_GROUPS: own })[0].label, "Mine");
  assert.equal(holdingGroups({ PORTFOLIO_HOLDING_GROUPS: "{" }), groups);
});

test("no pairing, no stale fills, no guessed cash, no rebasing after gaps", () => {
  const a = member([80, 60, 60], [0, -20]);
  a.windows[0].records[0].type = "transfer_out";
  const b = member([20, 40, 40], [0, 20]);
  assert.equal(run([a]).points[1].index, 1);
  const point = run([a, b]).points[1];
  assert.equal(point.flow, 0);
  assert.equal(point.deposit, 20);
  assert.equal(point.withdrawal, 20);
  assert.equal(point.index, 1);
  a.windows = statement([], "reported").windows;
  assert.equal(run([a]).points[1].flow, null);
  assert.equal(run([a]).points[2].index, null);
  b.series[0].points[1].observed_at = dates[1] + "T19:59:00Z";
  const result = run([b]);
  assert.equal(result.gaps, 1);
  assert.equal(result.points[1].date, dates[2]);
  assert.equal(result.points[1].linked_across_gap, true);
  assert.equal(result.points[1].index, 1);
  near(result.points[1].mix.value, 40.7);
});

test("complete exact windows exclude the opening instant and include the closing instant", () => {
  const a = member([100, 130]);
  const before = dates[0] + "T21:00:00Z", after = dates[1] + "T21:00:00Z";
  a.windows = [{ currency: "USD", coverage: "complete", period_start: before, period_end: after,
    records: [{ effective_at: after, amount: "30", source_ref: "synthetic" }] }];
  assert.equal(run([a]).points[1].index, 1);
  a.windows[0].coverage = "incomplete";
  assert.equal(run([a]).points[1].index, null);
  const migrated = member([100, 130, 120], [0, 0, -10]);
  a.windows[0].coverage = "complete";
  migrated.windows.push(a.windows[0]);
  assert.equal(run([migrated]).points[2].index, 1);
});

test("each action must be sourced and report inputs stay off old price curves", () => {
  const normalized = normalizeMarketBenchmarkSyncPayload({ schema_version: "qsl.market_benchmark_points.v1", points: prices });
  assert.deepEqual(publicMarketBenchmarkReadModel(normalized.points).points, []);
  const market = marketDays(prices.filter(p => p.series_id !== "dividend.QQQ"));
  const point = portfolioSeries([member([100, 110])], market, { now, budget: 0.3, end: dates[1] }).points[1];
  assert.equal(point.qqq, null);
  assert.equal(point.mix, null);
  near(point.spy.index, 1.02);
  near(point.index, 1.1);
});

test("every loss limit has a mix that stays within it in a fall of 83%", () => {
  const limits = [15, 20, 25, 30, 35, 40];
  assert.deepEqual([...MIX_WEIGHTS.keys()].map(limit => Math.round(limit * 100)), limits);
  for (const [limit, weight] of MIX_WEIGHTS) {
    assert.ok(weight * 0.83 <= limit && (weight + 0.05) * 0.83 > limit, `${limit}`);
    assert.equal(run([member([100, 110])], limit).weight, weight);
  }
});

test("governed boundaries, including equality and latched stages", () => {
  for (const budget of [0.15, 0.30]) {
    const level = (drawdown, stage = "first") => drawdownLevel({ stage, drawdown, dd_eff_current: budget });
    assert.equal(level(budget / 3 - 1e-8), "normal");
    assert.equal(level(budget / 3), "one third");
    assert.equal(level(2 * budget / 3 - 1e-8), "one third");
    assert.equal(level(2 * budget / 3), "two thirds");
    assert.equal(level(budget - 1e-8), "two thirds");
    assert.equal(level(budget), "full");
    assert.equal(level(0, "full"), "full");
    assert.equal(level(0, "second"), "second stage (15% tier)");
    assert.equal(level(0, "ended"), "ended");
  }
});

function example() {
  const accounts = [account(0), account(1, { paper: true })];
  const summary = JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url)));
  const pilot = { generated_at: new Date(now).toISOString(), status: summary.services.live };
  pilot.status.portfolio = { date: dates[5], drawdown: 0.1, dd_eff_current: 0.3, book: "simplified", stage: "first", manual_trades: 1 };
  for (const a of accounts) a.current = a.snapshot(dates[5], "150", dates[5] + "T21:00:00Z");
  const { env, deps, calls } = world({ accounts });
  deps.now = () => now;
  deps.reportMarket = async () => ({ ok: true, points: prices });
  deps.command = async (_, command) => {
    assert.equal(command.action, "account_facts_history_read");
    calls.push(command.account_key);
    const a = accounts.find(item => item.key === command.account_key);
    const days = dates.map((date, i) => ({ observation_date: date, target_id: a.key, account_scope: "live",
      source_binding_id: a.binding.source_binding.id,
      payload: a.snapshot(date, a === accounts[1] ? "500" : String(i ? 130 : 100), date + "T21:00:00Z") }));
    return { ok: true, days, externalFlow: statement([0, 20]) };
  };
  const closes = [2000, 2100, 2650, 2650, 2385].map((value, i) => close(i, value, i > 1 ? 500 : 0, i > 2 ? ["QQQ"] : []));
  closes[4].shares = { QQQ: 2 };
  const kv = { live: () => pilot, paper: () => null, closes: () => closes };
  Object.assign(env, { STRATEGY_SWITCH_RUNTIME_INSTANCES: {}, PORTFOLIO_LIVE_BUDGET: "0.30", STRATEGY_SWITCH_CONFIG: {
    get: async key => JSON.stringify(kv[key.startsWith("pilot_closes:") ? "closes" : key.split(":").at(-1)]()) } });
  return { env, deps, calls, pilot, kv };
}

test("Desk, daily context and review share verified histories and isolate paper", async () => {
  const { env, deps, calls, pilot } = example();
  const report = await body(await deskPortfolioResponse(get("/api/desk/portfolio"), env, deps));
  assertNoPrivate(report);
  assert.deepEqual(calls, ["options", "account_facts_list", "fake-0"], "practice accounts are no part of the PAPER result");
  const [live, paper] = report.portfolios;
  assert.equal(live.points.at(-1).value, 130);
  assert.equal(paper.accounts, 1);
  assert.deepEqual(paper.points.map(p => p.flow), [0, 0, 500, 0, 0]);
  near(paper.points[2].index, 1.05 * 2150 / 2100);
  near(paper.points.at(-1).earned, -115);
  assert.equal(paper.as_of, dates[4]);
  assert.equal(paper.current, true, "the last close is official only after the next session has opened");
  assert.equal(paper.pilot.level, "unavailable");
  const qqq = 2 * Number(prices.find(p => p.series_id === "raw.QQQ" && p.observation_date === dates[4]).close);
  assert.deepEqual(paper.holdings.groups.map(g => [g.id, g.value]), [["growth", qqq], ["cash", 2385 - qqq]]);
  assert.equal(live.pilot.level, "one third");
  assert.equal(live.pilot.book, "simplified");
  const snapshot = await readColdSafePortfolioSnapshot(env, deps, { day: dates[5] });
  assert.equal(snapshot.report.manual_trades, 1);
  near(snapshot.report.index, 1.1);
  assert.deepEqual(snapshot.accounts.map(row => row.kind), ["live", "paper"]);
  // Accounts of one broker are told apart by the name the console shows. Keys and free labels never leave it.
  const named = (platform, key, config = {}) => accountRows([[[{ id: `${platform}/${key}`, platform, key, config }], null, false]])[0].name;
  assert.equal(named("ibkr", "private-key", { account_selector: "U0000001" }), "U0000001");
  assert.equal(named("ibkr", "private-key"), undefined);
  assert.equal(named("longbridge", "sg"), "SG");
  assert.equal(named("longbridge", "private-key", { account_scope: "HK" }), "HK");
  assert.equal(named("longbridge", "private-key", { account_selector: "PAPER" }), "PAPER");
  assert.equal(named("schwab", "live"), undefined);
  assert.equal(named("schwab", "private-key", { account_selector: "00001234" }), "00001234");
  // The configured base currency applies; an account without a rate keeps its own amount only.
  const own = { platform: "new-broker2", kind: "live", currency: "USD", amount: 10 };
  const converted = accountRowsContext([own, { ...own, currency: "JPY" }], { base_currency: "EUR", fx_to_base: { USD: 0.9 } });
  assert.deepEqual(converted.accounts.map(row => row.base_amount), [9, undefined]);
  pilot.generated_at = new Date(now - 901000).toISOString();
  assert.equal((await readColdSafePortfolioSnapshot(env, deps, { day: dates[5] })).report.level, "unavailable");
  const token = "synthetic_quarterly_read_token_for_tests";
  env.QUARTERLY_REVIEW_READ_TOKEN = token;
  const req = get("/api/internal/quarterly-review?source=LIVE", { headers: { Authorization: "Bearer " + token } });
  const review = await body(await quarterlyResponse(req, env, deps));
  assertNoPrivate(review);
  assert.equal(review.source, "LIVE");
  assert.equal(review.days[0].date, dates[3]);
  assert.equal(review.days[0].month_end, true);
  assert.equal(review.days[0].close.QQQ, 110);
  for (const field of ["held", "fills", "volume", "core", "intraday"]) assert.ok(!(field in review.days[0]));
  assert.ok(!("replay_ok" in review));
});

test("LIVE holds what the system trades, and a pause keeps the live program's account", async () => {
  const { env, deps } = example();
  const { options } = await deps.options();
  const [own] = options.firstrade;
  deps.options = async () => ({ options, revision: 3 });
  const live = async () => (await body(await deskPortfolioResponse(get("/api/desk/portfolio"), env, deps))).portfolios[0];
  assert.equal((await live()).accounts, 1);
  own.observation_role = "paused";
  assert.equal((await live()).accounts, 0, "an account the system leaves alone is no part of the result");
  options.ibkr = [{ ...own, key: "program", target_name: "program" }];
  env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY = "program";
  const config = env.STRATEGY_SWITCH_CONFIG;
  env.STRATEGY_SWITCH_CONFIG = { get: async key => { if (key.endsWith(":live")) throw Error("down"); return config.get(key); } };
  assert.equal((await live()).accounts, null, "an unread program never shrinks the result");
  const both = await body(await deskPortfolioResponse(get("/api/desk/portfolio"), env, deps));
  assert.equal(both.portfolios[1].accounts, 1, "PAPER does not depend on the live program");
  env.STRATEGY_SWITCH_CONFIG = config;
});

test("PAPER is late only once the statement is overdue, and tells empty from unreadable", async () => {
  const { env, deps, kv } = example();
  const paper = async at => {
    deps.now = () => Date.parse(at);
    return (await body(await deskPortfolioResponse(get("/api/desk/portfolio"), env, deps))).portfolios[1];
  };
  // 2026-04-03 is a holiday, so the next session opens on 04-06 at 13:30 UTC.
  assert.equal((await paper("2026-04-06T14:59:00Z")).current, true);
  assert.equal((await paper("2026-04-06T15:01:00Z")).current, false);
  kv.closes = () => undefined;
  assert.deepEqual([(await paper("2026-04-02T22:00:00Z")).accounts, (await paper("2026-04-02T22:00:00Z")).points], [0, []]);
  kv.closes = () => [{ date: "bad" }];
  assert.equal((await paper("2026-04-02T22:00:00Z")).accounts, null);
});

test("loss state follows the last official close until the next one is due", async () => {
  const { env, deps, pilot } = example();
  const live = async at => {
    deps.now = () => Date.parse(at);
    pilot.generated_at = new Date(deps.now()).toISOString();
    return (await body(await deskPortfolioResponse(get("/api/desk/portfolio"), env, deps))).portfolios[0].pilot;
  };
  pilot.status.portfolio.date = dates[4];
  assert.deepEqual(await live("2026-04-02T22:00:00Z"), { level: "one third", book: "simplified", manual_trades: null });
  assert.equal((await live("2026-04-06T15:01:00Z")).level, "unavailable");
});

test("closes arrive with the status, stay out of it, and restart with a new run", async () => {
  const kv = {}, store = { get: async key => kv[key] ?? null, put: async (key, value) => { kv[key] = value; } };
  const env = { PILOT_STATUS_SYNC_TOKEN: "synthetic-pilot" };
  const summary = JSON.parse(readFileSync(new URL("./fixtures/pilot-status.json", import.meta.url)));
  const send = async (minute, row) => {
    const payload = structuredClone(summary);
    payload.generated_at = `2026-04-02T21:${minute}:00Z`;
    payload.services.paper.close = row;
    const response = await syncPilotStatusResponseImpl(new Request("https://desk.invalid", { method: "POST",
      headers: { Authorization: "Bearer synthetic-pilot" }, body: JSON.stringify(payload) }), env, {
      json: (value, status = 200) => ({ ...value, status }), readBoundedJson: request => request.json(), configStore: () => store });
    assert.equal(response.ok, true, JSON.stringify(response));
    return JSON.parse(kv["pilot_closes:v1:paper"] ?? "null");
  };
  assert.equal(await send("01", { ...close(0, 2000), account: "private" }), null, "a bad close never costs the status");
  assert.equal(await send("01", { ...close(0, 2000, 0, ["QQQ"]), shares: { QLD: 1 } }), null, "share counts must match the holdings");
  assert.equal((await send("02", close(0, 2000))).length, 1);
  assert.equal((await send("03", close(0, 2000))).length, 1);
  assert.deepEqual((await send("04", close(1, 2100, 0, ["QQQ"]))).map(day => day.value), [2000, 2100]);
  assert.doesNotMatch(kv["pilot_status:v1:paper"], /"close"|2100/);
  assert.deepEqual(await send("05", close(3, 2000, 0, [], dates[4])), [close(3, 2000, 0, [], dates[4])]);
  assert.equal((await send("06", close(2, 9)))[0].value, 2000, "an older run never returns");
});

test("PAPER export takes held symbols from the program and leaves fills out", async () => {
  const { env, deps } = example();
  env.QUARTERLY_REVIEW_READ_TOKEN = "synthetic_quarterly_read_token_for_tests";
  env.PORTFOLIO_PAPER_BUDGET = "0.15";
  const req = get("/api/internal/quarterly-review?source=PAPER", {
    headers: { Authorization: "Bearer " + env.QUARTERLY_REVIEW_READ_TOKEN },
  });
  const review = await body(await quarterlyResponse(req, env, deps));
  assertNoPrivate(review);
  assert.equal(review.source, "PAPER");
  assert.equal(review.budget, 0.15);
  assert.equal(review.days[0].value, 2650);
  assert.deepEqual(review.days[0].held, ["QQQ"]);
  assert.ok(!("fills" in review.days[0]));
});

test("Worker rejects unauthenticated requests and token reuse before source reads", async () => {
  const path = "/api/internal/quarterly-review?source=PAPER";
  const env = { QUARTERLY_REVIEW_READ_TOKEN: "synthetic_quarterly_read_token_for_tests" };
  assert.equal((await worker.fetch(get(path), env)).status, 401);
  assert.equal((await worker.fetch(get(path), { ...env, SESSION_SECRET: env.QUARTERLY_REVIEW_READ_TOKEN })).status, 503);
  assert.equal((await worker.fetch(get("/api/desk/portfolio"), {})).status, 401);
});

test("cold market and execution reads never initialize SQL, even with absent tables", async () => {
  for (const cold of [true, false]) {
    const trap = createReadOnlyStorage({ sqlRows(query) {
      const table = query.match(/FROM (\w+)/)[1];
      if (cold) throw Error("no such table: " + table);
      return table === "market_benchmark_daily" ? prices : [];
    } });
    const store = new RuntimeInstances({ storage: trap.storage }, {});
    const read = async command => (await store.fetch(get("/internal/desk-read",
      { method: "POST", body: JSON.stringify(command) }))).json();
    const market = await read({ action: "market_benchmark_read", from: dates[0], to: dates[5] });
    assert.equal(market.points.length, cold ? 0 : prices.length);
    const facts = await read({ action: "account_facts_history_read", review: true, platform: "ibkr",
      account_key: "sample", account_selector: "sample", account_scope: "live",
      target_id: "sample", source_binding_id: "a".repeat(64) });
    assert.deepEqual(facts.days, []);
    assert.ok(!("executions" in facts));
    assert.equal(store.storageInitialized, false);
    assert.deepEqual(trap.violations, []);
  }
});

test("a missing member never turns into a smaller live portfolio", async () => {
  const { env, deps } = example();
  const command = deps.command;
  deps.command = async (...args) => {
    const result = await command(...args);
    if (args[1].account_key === "fake-0") result.days.pop();
    return result;
  };
  const report = await body(await deskPortfolioResponse(get("/api/desk/portfolio"), env, deps));
  assert.equal(report.portfolios[0].as_of, dates[4]);
  assert.equal(report.portfolios[0].current, false);
  assert.equal(report.portfolios[1].current, true, "the practice program reports on its own");
  deps.managementReadback = async () => null;
  const missing = await body(await deskPortfolioResponse(get("/api/desk/portfolio"), env, deps));
  assert.equal(missing.portfolios[0].accounts, 1, "the traded account does not depend on an optional grouping record");
});

test("two missed closes keep daily cash timing for the split and the subsequent doubling", () => {
  const a = member([100, null, null, 130], [0, 0, 20]);
  const { points, gaps } = run([a]);
  assert.equal(gaps, 1);
  assert.equal(points.length, 2);
  const last = points.at(-1);
  assert.equal(last.linked_across_gap, true);
  near(last.index, 1.1);
  near(last.earned, 10);
  near(last.qqq.value, (110 + 20) * 2);
  near(last.spy.value, 122);
  near(last.mix.value, 45.5 * 2 + 78);
  a.windows[0].period_start = dates[2];
  assert.equal(run([a]).points.at(-1).index, null);
  a.windows[0].period_start = dates[0];
  assert.equal(run([a]).points.at(-1).index, 1.1);
});

test("a missing exact balance splits the verified interval at the XNYS close", () => {
  const a = member([100, null, 130]);
  const middle = "2026-03-28T21:00:00Z";
  a.windows = [{ currency: "USD", coverage: "complete", period_start: dates[0] + "T21:00:00Z", period_end: middle,
    records: [{ effective_at: dates[1] + "T19:30:00Z", amount: "20", source_ref: "synthetic" }] },
    { currency: "USD", coverage: "complete", period_start: middle, period_end: dates[2] + "T21:00:00Z", records: [] }];
  const last = run([a]).points.at(-1);
  near(last.index, 1.1);
  near(last.qqq.value, 130);
});

function retained(first, end) {
  const points = [], market = new Map();
  for (let date = first; date <= end; date = resolveNextTradingDate(date)) {
    points.push({ date, value: 100 + points.length, observed_at: date + "T21:00:00Z" });
    market.set(date, { close: { QQQ: 100, SPY: 100, SHY: 100 },
      split: { QQQ: 1, SPY: 1, SHY: 1 }, dividend: { QQQ: 0, SPY: 0, SHY: 0 } });
  }
  const windows = [];
  for (let start = first; start <= end; start = addDays(start, 31)) {
    const date = addDays(start, 30) < end ? addDays(start, 30) : end;
    windows.push({ time_precision: "date", currency: "USD", period_start: start, period_end: date,
      date, source: "firstrade_history", coverage: "final", records: [] });
  }
  const flow = normalizeExternalFlow({ schema_version: "external_flow.v2", windows });
  const a = { windows: flow.windows, series: [{ currency: "USD", points }] };
  const read = (through = end, start) => portfolioSeries([a], market, {
    now: Date.parse(end + "T22:00:00Z"), end: through, start, budget: 0.3 });
  return { points, market, window: flow.windows[0], flow, read };
}

test("unknown stays null through nine later sessions, restarts at ten and repairs on read", () => {
  const { points, window, read } = retained("2026-03-26", "2026-04-17");
  window.period_start = "2026-03-28";
  const waiting = read(points[10].date);
  assert.equal(waiting.restarts, 0);
  assert.equal(waiting.points.at(-1).index, null);
  const reset = read(points[11].date);
  assert.equal(reset.restarts, 1);
  assert.equal(reset.start, points[2].date);
  assert.equal(reset.points[0].mix.value, 102);
  near(reset.points.at(-1).index, 111 / 102);
  window.period_start = points[0].date;
  const repaired = read(points[11].date);
  assert.equal(repaired.restarts, 0);
  assert.equal(repaired.start, points[0].date);
  near(repaired.points.at(-1).index, 1.11);
});

test("an unpriced split links with explicit actions, unpriced income forces a common restart", () => {
  const { market, read, points } = retained("2026-03-26", "2026-04-17");
  const missing = market.get(dates[1]);
  delete missing.close.QQQ;
  missing.split.QQQ = 2;
  const linked = read();
  assert.equal(linked.restarts, 0);
  assert.equal(linked.points[1].mix, null);
  near(linked.points[2].qqq.index, 2);
  near(linked.points[2].mix.index, 1.35);
  missing.dividend.QQQ = 1;
  const waiting = read(points[10].date);
  near(waiting.points.at(-1).index, 1.10);
  assert.equal(waiting.points.at(-1).mix, null);
  near(waiting.points.at(-1).spy.value, 100);
  const reset = read(points[11].date);
  assert.equal(reset.restarts, 1);
  assert.equal(reset.start, points[2].date);
  assert.equal(reset.points.at(-1).mix.value, 102);
});

test("an eighteen month source rolls off both pinned and optional inception", () => {
  const { read } = retained("2025-01-02", "2026-07-02");
  for (const start of ["2025-01-02", undefined]) {
    const result = read(undefined, start);
    assert.equal(result.start, "2025-07-02");
    assert.equal(result.restarts, 0);
    near(result.points.at(-1).index, result.points.at(-1).value / result.points[0].value);
  }
});

test("quarterly export selects the latest consecutive completed months after a gap", async () => {
  const { env, deps } = example();
  const { points, flow } = retained("2025-11-28", dates[5]);
  const command = deps.command;
  deps.command = async (...args) => {
    const result = await command(...args);
    const template = result.days[0];
    result.days = points.filter(p => p.date !== "2026-01-12").map(p => ({
      ...template, observation_date: p.date, payload: { ...template.payload,
        observation_date: p.date, observed_finished_at: p.observed_at, observed_started_at: p.observed_at },
    }));
    result.externalFlow = flow;
    return result;
  };
  deps.reportMarket = async () => ({ ok: true, points: points.flatMap(({ date }) =>
    prices.filter(p => p.observation_date === dates[0]).map(p => ({ ...p, observation_date: date }))) });
  env.QUARTERLY_REVIEW_READ_TOKEN = "synthetic_quarterly_read_token_for_tests";
  const req = get("/api/internal/quarterly-review?source=LIVE", {
    headers: { Authorization: "Bearer " + env.QUARTERLY_REVIEW_READ_TOKEN },
  });
  const review = await body(await quarterlyResponse(req, env, deps));
  assert.deepEqual(review.days.filter(d => d.month_end).map(d => d.date), ["2026-01-30", "2026-02-27", "2026-03-31"]);
});

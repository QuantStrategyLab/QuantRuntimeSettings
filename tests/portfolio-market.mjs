import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { reportPoints } from "../scripts/sync_market_benchmark_closes.mjs";
import { syncMarketBenchmarkResponse } from "../web/strategy-switch-console/application/market_benchmark/http.js";
import { market_benchmarkMethods } from "../web/strategy-switch-console/application/runtime_instances/durable_object/market_benchmark.js";
import { MARKET_BENCHMARK_SCHEMA as schema_version, REPORT_FUNDS } from "../web/strategy-switch-console/infrastructure/market_benchmark/market_benchmark.js";

const dates = ["2026-03-26", "2026-03-27", "2026-03-30", "2026-03-31"];
const at = date => Date.parse(date + "T13:30:00Z") / 1000;
const chart = (close, events, days = dates) => ({ chart: { result: [{
  timestamp: days.slice(0, close.length).map(at), indicators: { quote: [{ close }] }, events,
}] } });
const split = i => ({ date: at(dates[i]), numerator: 2, denominator: 1 });
const dividend = (i, amount) => ({ date: at(dates[i]), amount });

function receiver() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE market_benchmark_daily (series_id TEXT, observation_date TEXT, close TEXT,
    source TEXT, updated_at TEXT, PRIMARY KEY (series_id, observation_date))`);
  const sql = { exec(query, ...args) {
    const stmt = db.prepare(query);
    if (query.includes("INSERT")) stmt.run(...args);
    return { toArray: () => stmt.all(...args) };
  } };
  const store = { ...market_benchmarkMethods, sql };
  return { store, post: points => store.putMarketBenchmarkPoints({ payload: { schema_version, points } }),
    get: (id, day) => db.prepare("SELECT close FROM market_benchmark_daily WHERE series_id=? AND observation_date=?")
      .get(id, day)?.close };
}

test("a later split restores prices and ex-date gross dividends even beyond the clipped window", () => {
  const stored = receiver();
  const initial = reportPoints(chart([100], { dividends: [dividend(0, 2)] }), "QQQ");
  stored.post(initial);
  const changed = chart([50, 55], { splits: [split(1)], dividends: [dividend(0, 1)] });
  const next = reportPoints(changed, "QQQ");
  assert.deepEqual(next.slice(0, 3), initial);
  assert.deepEqual(stored.post(next).differences, []);
  assert.equal(stored.get("split.QQQ", dates[1]), "2");
  assert.equal(stored.get("raw.QQQ", dates[1]), "55");
  const clipped = reportPoints(chart([25, 27.5, 30], {
    splits: [split(1), split(2)], dividends: [dividend(0, 0.5)],
  }), "QQQ", { from: dates[0], through: dates[0] });
  assert.deepEqual(clipped, initial);
  assert.equal(stored.post(reportPoints(chart([100.01]), "QQQ")).written, 0);
  assert.throws(() => stored.post(reportPoints(chart([100.02]), "QQQ")), /market_benchmark_point_conflict/);
  assert.equal(stored.get("raw.QQQ", dates[0]), "100");
  assert.deepEqual(stored.store.readMarketBenchmarkPoints({ performance: true }).points, []);
});

test("late dividends and split revisions keep stored actions and still append the next session", async () => {
  const { get, post, store } = receiver();
  post(reportPoints(chart([100]), "SHY"));
  const points = reportPoints(chart([100, 101], { dividends: [dividend(0, 0.2)], splits: [split(0)] }), "SHY");
  const req = new Request("https://console.invalid/api/market-benchmark/sync", {
    method: "POST", headers: { Authorization: "Bearer synthetic" }, body: JSON.stringify({ schema_version, points }),
  });
  const env = { MARKET_BENCHMARK_SYNC_TOKEN: "synthetic", STRATEGY_SWITCH_RUNTIME_INSTANCES: {
    idFromName: name => name,
    get: () => ({ fetch: async (_, init) => Response.json(store.marketBenchmarkCommand(JSON.parse(init.body))) }),
  } };
  const ack = await (await syncMarketBenchmarkResponse(req, env)).json();
  assert.deepEqual(ack.differences.map(p => p.seriesId), ["dividend.SHY", "split.SHY"]);
  assert.equal(get("dividend.SHY", dates[0]), "0");
  assert.equal(get("split.SHY", dates[0]), "1");
  assert.equal(get("raw.SHY", dates[1]), "101");
});

test("never assert no action for holidays, missing quotes, or an unfinished session", () => {
  assert.throws(() => reportPoints(chart([100], { dividends: [dividend(0, null)] }), "SPY"), /upstream_invalid/);
  const payload = chart([1, null, 2, 3], undefined, [dates[0], dates[1], "2026-03-28", dates[2]]);
  assert.deepEqual(reportPoints(payload, "SPY", null, at(dates[2]) * 1000).map(p => p.observationDate),
    Array(3).fill(dates[0]));
});

async function publish(t, fail) {
  const batches = [];
  const stored = receiver();
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const target = new URL(url);
    if (options.method === "POST") {
      const { points } = JSON.parse(options.body);
      batches.push(points);
      if (fail === "batch" && points[0].seriesId.includes(".") && batches.length === 2) return Response.error();
      return Response.json(stored.post(points));
    }
    if (target.pathname === "/api/market-benchmark") return Response.json({ ok: true, schema_version, inception_date: null, points: [] });
    const report = target.searchParams.has("events");
    if (report) seen.push(target.pathname.split("/").at(-1));
    if (fail === "legacy" && !report) return new Response(null, { status: 500 });
    return Response.json(chart([100, 101, 102, 103]));
  });
  const config = { MARKET_BENCHMARK_SYNC_URL: "https://console.invalid/api/market-benchmark/sync",
    MARKET_BENCHMARK_SERIES_SET: "performance", MARKET_BENCHMARK_SYNC_TOKEN: "synthetic",
    MARKET_BENCHMARK_DRY_RUN: "false", MARKET_BENCHMARK_APPLY_REVISION: "false",
    MARKET_BENCHMARK_FROM_DATE: "", MARKET_BENCHMARK_THROUGH_DATE: "" };
  const previous = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]));
  const code = process.exitCode;
  Object.assign(process.env, config);
  try {
    const { main } = await import("../scripts/sync_market_benchmark_closes.mjs?" + fail);
    if (fail === "legacy") await assert.rejects(main, /yahoo_http_500/);
    else await main();
    if (fail === "batch") assert.equal(process.exitCode, 1);
    assert.deepEqual(seen, REPORT_FUNDS);
    return { batches, ...stored };
  } finally {
    process.exitCode = code;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("a missed run catches up the entire range in stable bounded batches", async t => {
  const { batches, get } = await publish(t, "none");
  assert.deepEqual(batches.map(b => b.length), [16, 63, 63, 30]);
  const report = batches.slice(1).flat();
  assert.deepEqual(report.map(p => p.observationDate), dates.flatMap(d => Array(REPORT_FUNDS.length * 3).fill(d)));
  for (const symbol of REPORT_FUNDS) assert.equal(get("raw." + symbol, dates[2]), "102");
});

test("a legacy failure still publishes the report", async t => {
  const { get } = await publish(t, "legacy");
  assert.equal(get("raw.QQQ", dates[3]), "103");
});

test("a failed report batch does not stop later batches or legacy prices", async t => {
  const { batches, get } = await publish(t, "batch");
  assert.equal(batches.length, 4);
  assert.equal(get("SPY", dates[3]), "103");
  assert.equal(get("raw.XLK", dates[3]), "103");
});

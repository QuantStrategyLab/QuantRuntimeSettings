// Desk benchmark gate: live and mock paths load public ETF benchmark closes only through
// loadHomeBenchmarks when an active curve has at least two dates, failing closed cleanly on error.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DESK_SOURCES, createDeskApi } from "../web/strategy-switch-console/frontend/src/desk/api/endpoints.ts";
import { isN1Performance } from "../web/strategy-switch-console/frontend/src/desk/api/n1.ts";
import { benchmarkReadAllowed, loadHomeBenchmarks } from "../web/strategy-switch-console/frontend/src/desk/home/benchmarks.ts";

const liveSources = { ...DESK_SOURCES, ribbon: "live", overview: "live", accounts: "live", switchStrategies: "live", performance: "live" };

{
  const root = new URL("../web/strategy-switch-console/frontend/src/desk/", import.meta.url);
  assert.equal(benchmarkReadAllowed("live"), true, "live curves may overlay stored public benchmark closes");
  assert.equal(benchmarkReadAllowed("mock"), true, "fixture pages keep their synthetic comparison");
  assert.equal(benchmarkReadAllowed(null), false);
  const home = readFileSync(new URL("home/HomePage.tsx", root), "utf8");
  const benchmarkSource = readFileSync(new URL("home/benchmarks.ts", root), "utf8");
  assert.equal(home.match(/api\.benchmarks\(/g), null, "the page never calls the benchmark route itself");
  assert.match(home, /loadHomeBenchmarks\(api, displaySeries, perfSource, perfScenario\)/, "the page loads benchmarks through the gated loader");
  assert.equal(benchmarkSource.match(/api\.benchmarks\(/g)?.length, 1, "the only benchmark call");

  const perfFixture = JSON.parse(readFileSync(new URL("./fixtures/desk/n1-performance.ok.json", import.meta.url), "utf8"));
  const livePerformance = { ...perfFixture, equity: { status: "known", observed_at: perfFixture.generated_at,
    coverage: { state: "complete", included: 2, total: 2, reasons: [] },
    value: { dates: ["2030-01-02", "2030-01-03", "2030-01-04"], portfolio_indexed: ["100.00", "101.00", "102.00"], drawdown_ratio: ["0", "0", "0"], gap_dates: [], gap_semantics: "break_before_observation" } } };
  assert.equal(isN1Performance(livePerformance), true, "the curve is a valid N1 performance read");
  const curve = livePerformance.equity.value;

  const calls = [];
  const spy = { benchmarks: async (...args) => { calls.push(args); throw Error("upstream_unavailable"); } };
  assert.deepEqual(await loadHomeBenchmarks(spy, null, "live", null), { phase: "not_requested" });
  assert.deepEqual(await loadHomeBenchmarks(spy, curve, null, null), { phase: "not_requested" });
  assert.deepEqual(await loadHomeBenchmarks(spy, { dates: ["2030-01-02"] }, "live", null), { phase: "not_requested" }, "a curve without a window requests nothing");
  assert.deepEqual(calls, [], "no request without a >=2-day window");

  const liveResult = await loadHomeBenchmarks(spy, curve, "live", null);
  assert.equal(calls.length, 1, "live curve requests public benchmark window");
  assert.deepEqual(calls[0].slice(0, 2), [{ start: "2030-01-02", end: "2030-01-04" }, "live"]);
  assert.deepEqual(liveResult, { phase: "failed" }, "a failed live benchmark read fails closed");

  const mockResult = await loadHomeBenchmarks(spy, curve, "mock", "ok");
  assert.equal(calls.length, 2, "a mock source also requests the synthetic benchmark");
  assert.deepEqual(mockResult, { phase: "failed" }, "a failed synthetic read is failed");

  // Real live API requests the nearest-aligned public market-benchmark route.
  const outbound = [];
  const liveApi = createDeskApi({ forcedScenario: null, delayMs: 0, sources: liveSources, fetchJson: async url => { outbound.push(url); throw Error("no network"); } });
  assert.deepEqual(await loadHomeBenchmarks(liveApi, curve, "live", null), { phase: "failed" });
  assert.equal(outbound.length, 1);
  assert.equal(outbound[0], "/api/market-benchmark/performance?start=2030-01-02&end=2030-01-04&align=nearest");
}

console.log("console_desk_benchmark_gate_validation: PASS (live & mock benchmark gate)");

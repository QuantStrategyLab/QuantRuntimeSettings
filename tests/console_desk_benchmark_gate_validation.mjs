// Desk F5 benchmark gate: a live N1 read never requests the non-approved benchmark source, even with
// a valid curve; only the synthetic fixture path does. Fake data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DESK_SOURCES, createDeskApi } from "../web/strategy-switch-console/frontend/src/desk/api/endpoints.ts";
import { isN1Performance } from "../web/strategy-switch-console/frontend/src/desk/api/n1.ts";
import { benchmarkReadAllowed } from "../web/strategy-switch-console/frontend/src/desk/home/benchmarks.ts";

const liveSources = { ...DESK_SOURCES, ribbon: "live", overview: "live", accounts: "live", switchStrategies: "live", performance: "live" };

// F5: the live N1 path never reads the non-approved benchmark source, even with a qualified curve.
// The single page gates the read with benchmarkReadAllowed in HomePage (the Performance page is gone).
{
  const root = new URL("../web/strategy-switch-console/frontend/src/desk/", import.meta.url);
  assert.equal(benchmarkReadAllowed("live"), false);
  assert.equal(benchmarkReadAllowed("mock"), true, "fixture pages keep their synthetic comparison");
  assert.equal(benchmarkReadAllowed(null), false);
  const home = readFileSync(new URL("home/HomePage.tsx", root), "utf8");
  const benchmarkSource = readFileSync(new URL("home/benchmarks.ts", root), "utf8");
  assert.equal(home.match(/api\.benchmarks\(/g), null, "the page never calls the benchmark route itself");
  assert.match(home, /loadHomeBenchmarks\(api, equity, source, scenario\)/, "the page loads benchmarks through the gated loader");
  assert.equal(benchmarkSource.match(/api\.benchmarks\(/g)?.length, 1, "the only benchmark call");
  // Exercise the real loading path with a live source and a valid curve: no request, state not_requested.
  const { loadHomeBenchmarks } = await import("../web/strategy-switch-console/frontend/src/desk/home/benchmarks.ts");
  // A curve that passes the live performance guard, derived from the repo fixture.
  const perfFixture = JSON.parse(readFileSync(new URL("./fixtures/desk/n1-performance.ok.json", import.meta.url), "utf8"));
  const livePerformance = { ...perfFixture, equity: { status: "known", observed_at: perfFixture.generated_at,
    coverage: { state: "complete", included: 2, total: 2, reasons: [] },
    value: { dates: ["2030-01-02", "2030-01-03", "2030-01-04"], portfolio_indexed: ["100.00", "101.00", "102.00"], drawdown_ratio: ["0", "0", "0"], gap_dates: [], gap_semantics: "break_before_observation" } } };
  assert.equal(isN1Performance(livePerformance), true, "the curve is a valid N1 performance read");
  const curve = livePerformance.equity.value;
  const calls = [];
  const spy = { benchmarks: async (...args) => { calls.push(args); throw Error("must not be requested"); } };
  assert.deepEqual(await loadHomeBenchmarks(spy, curve, "live", null), { phase: "not_requested" }, "a live read is not_requested, never failed");
  assert.deepEqual(await loadHomeBenchmarks(spy, curve, null, null), { phase: "not_requested" });
  assert.deepEqual(await loadHomeBenchmarks(spy, { dates: ["2030-01-02"] }, "mock", "ok"), { phase: "not_requested" }, "a curve without a window requests nothing");
  assert.deepEqual(calls, [], "the benchmark API is not called on the live path");
  const mockResult = await loadHomeBenchmarks(spy, curve, "mock", "ok");
  assert.equal(calls.length, 1, "a mock source does request the synthetic benchmark");
  assert.deepEqual(calls[0].slice(0, 1), [{ start: "2030-01-02", end: "2030-01-04" }]);
  assert.deepEqual(mockResult, { phase: "failed" }, "a failed synthetic read is failed");
  // Through the real API object nothing reaches the benchmark route on the live path either.
  const outbound = [];
  const liveApi = createDeskApi({ forcedScenario: null, delayMs: 0, sources: liveSources, fetchJson: async url => { outbound.push(url); throw Error("no network"); } });
  assert.deepEqual(await loadHomeBenchmarks(liveApi, curve, "live", null), { phase: "not_requested" });
  await liveApi.overview().catch(() => {});
  assert.equal(outbound.some(url => String(url).includes("market-benchmark")), false, "no request to the benchmark route on the live path");
}

console.log("console_desk_benchmark_gate_validation: PASS (F5 benchmark gate: live reads request nothing; fake data only)");

// Pure validation for Console V2 dynamic FX conversion (USD/USDT/HKD/SGD) and
// fail-closed portfolio/single-account return summary helpers. Synthetic fixtures only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  convertOverviewAmount,
  DISPLAY_CURRENCIES,
  formatDisplayMoney,
  formatDisplaySignedMoney,
} from "../web/strategy-switch-console/frontend/src/desk/overview/fx.ts";
import {
  bookReturnSummary,
  portfolioReturnSummary,
} from "../web/strategy-switch-console/frontend/src/desk/overview/returns.ts";

const golden = (name, scenario) =>
  JSON.parse(readFileSync(new URL(`./fixtures/desk/n1-${name}.${scenario}.json`, import.meta.url), "utf8"));

// 1. Dynamic FX conversion (USD / USDT / HKD / SGD), fail-closed on missing/invalid rates.
assert.deepEqual([...DISPLAY_CURRENCIES], ["USD", "USDT", "HKD", "SGD"]);
const rates = { HKD: "0.128205", SGD: "0.746268" }; // foreign -> USD multipliers

const usd = convertOverviewAmount("100000.00", "USD", "100000.00", "USD", rates);
assert.deepEqual(usd, { value: "100000.00", currency: "USD", status: "native" });
assert.equal(formatDisplayMoney(usd.value, "USD", "en"), "$100,000.00");

const usdt = convertOverviewAmount("100000.00", "USD", "100000.00", "USDT", rates);
assert.deepEqual(usdt, { value: "100000.00", currency: "USDT", status: "reference_1_to_1" });
assert.equal(formatDisplayMoney(usdt.value, "USDT", "zh"), "100,000.00 USDT");

const usdtToUsd = convertOverviewAmount("500.00", "USDT", null, "USD", rates);
assert.deepEqual(usdtToUsd, { value: "500.00", currency: "USD", status: "reference_1_to_1" });

const hkd = convertOverviewAmount("1000.00", "USD", "1000.00", "HKD", rates);
assert.equal(hkd.status, "converted");
assert.equal(hkd.currency, "HKD");
assert.ok(Number(hkd.value) > 7790 && Number(hkd.value) < 7810, `expected ~7800 HKD, got ${hkd.value}`);
assert.match(formatDisplayMoney(hkd.value, "HKD", "zh"), /^HK\$7,800/);

const sgd = convertOverviewAmount("1000.00", "USD", "1000.00", "SGD", rates);
assert.equal(sgd.status, "converted");
assert.ok(Number(sgd.value) > 1335 && Number(sgd.value) < 1345, `expected ~1340 SGD, got ${sgd.value}`);
assert.match(formatDisplayMoney(sgd.value, "SGD", "en"), /^S\$1,340/);

// Cross-currency conversion (foreign book -> USD -> foreign display currency).
const hkdToSgd = convertOverviewAmount("7800.00", "HKD", null, "SGD", rates);
assert.equal(hkdToSgd.status, "converted");
assert.ok(Number(hkdToSgd.value) > 1335 && Number(hkdToSgd.value) < 1345, `expected ~1340 SGD from 7800 HKD, got ${hkdToSgd.value}`);

// Fail closed when live FX map is empty, zero, negative, or non-numeric.
assert.deepEqual(
  convertOverviewAmount("1000.00", "USD", "1000.00", "HKD", {}),
  { value: null, currency: "HKD", status: "unavailable" },
);
assert.deepEqual(
  convertOverviewAmount("1000.00", "HKD", null, "USD", {}),
  { value: null, currency: "USD", status: "unavailable" },
);
for (const badRate of ["0", "-0.128", "abc", "NaN", "Infinity", 0, -0.128, Number.NaN, Number.POSITIVE_INFINITY]) {
  assert.deepEqual(
    convertOverviewAmount("1000.00", "USD", "1000.00", "HKD", { HKD: badRate }),
    { value: null, currency: "HKD", status: "unavailable" },
    `target rate ${String(badRate)} must fail closed`,
  );
  assert.deepEqual(
    convertOverviewAmount("1000.00", "HKD", null, "USD", { HKD: badRate }),
    { value: null, currency: "USD", status: "unavailable" },
    `source rate ${String(badRate)} must fail closed`,
  );
}
assert.equal(formatDisplayMoney(null, "USD", "en"), null);
assert.equal(formatDisplaySignedMoney("1250", "USD", "en"), "+$1,250");
assert.equal(formatDisplaySignedMoney("-420", "HKD", "zh"), "−HK$420");
assert.equal(formatDisplaySignedMoney("-0.001", "USD", "en", 0), "$0", "nonzero value rounding to 0 has no sign");
assert.equal(formatDisplaySignedMoney("0", "USD", "en", 0), "$0");

// 2. Return summary calculation: explicit native_ibkr_twr allowlist & honest null when history lacks boundary.
const overview = golden("overview", "ok");
const unknownReturns = portfolioReturnSummary(overview);
assert.equal(unknownReturns.month30d, null, "unknown curve yields null 30D return");
assert.equal(unknownReturns.ytd, null, "unknown curve yields null YTD return");
assert.equal(unknownReturns.annualized, null, "unknown curve yields null annualized return");

const fullCurveOverview = structuredClone(overview);
fullCurveOverview.totals.day_change = { amount: "1200.00", ratio: "0.012" };
fullCurveOverview.equity_curve = {
  status: "known",
  observed_at: "2030-07-01T15:00:00Z",
  coverage: { state: "complete", included: 2, total: 2, reasons: [] },
  value: {
    range: "YTD",
    history_starts: "2030-01-02",
    return_basis: "native_ibkr_twr",
    portfolio: {
      dates: ["2030-01-02", "2030-06-01", "2030-07-01"],
      indexed: ["100.00", "110.00", "115.50"],
    },
    drawdown: ["0", "-0.02", "-0.01"],
  },
};
const fullReturns = portfolioReturnSummary(fullCurveOverview);
assert.equal(fullReturns.day, "0.012");
assert.ok(Math.abs(Number(fullReturns.month30d) - 0.05) < 1e-6, "30D return matches 110 -> 115.5");
assert.ok(Math.abs(Number(fullReturns.ytd) - 0.155) < 1e-6, "YTD return matches 100 -> 115.5");
assert.ok(Math.abs(Number(fullReturns.period) - 0.155) < 1e-6, "period return matches first -> last");
assert.ok(Number(fullReturns.annualized) > 0.30, "annualized return computed when span >= 90d");

// Stale/partial curve or unsorted dates fail closed.
const staleCurve = structuredClone(fullCurveOverview);
staleCurve.equity_curve.status = "stale";
assert.equal(portfolioReturnSummary(staleCurve).month30d, null, "stale curve fails closed");

const partialCurve = structuredClone(fullCurveOverview);
partialCurve.equity_curve.coverage = { state: "partial", included: 1, total: 2, reasons: [] };
assert.equal(portfolioReturnSummary(partialCurve).ytd, null, "partial coverage curve fails closed");

const unsortedCurve = structuredClone(fullCurveOverview);
unsortedCurve.equity_curve.value.portfolio = {
  dates: ["2030-06-01", "2030-01-02", "2030-07-01"],
  indexed: ["110.00", "100.00", "115.50"],
};
assert.equal(portfolioReturnSummary(unsortedCurve).period, null, "unsorted observation dates fail closed");

const mismatchedLenCurve = structuredClone(fullCurveOverview);
mismatchedLenCurve.equity_curve.value.portfolio = {
  dates: ["2030-01-02", "2030-06-01", "2030-07-01"],
  indexed: ["100.00", "110.00"],
};
assert.equal(portfolioReturnSummary(mismatchedLenCurve).period, null, "dates/indexed length mismatch fails closed");

const zeroTerminalCurve = structuredClone(fullCurveOverview);
zeroTerminalCurve.equity_curve.value.portfolio = {
  dates: ["2030-01-02", "2030-06-01", "2030-07-01"],
  indexed: ["100.00", "110.00", "0"],
};
assert.equal(portfolioReturnSummary(zeroTerminalCurve).period, null, "zero terminal value fails closed rather than moving endpoint backward");
assert.equal(portfolioReturnSummary(zeroTerminalCurve).ytd, null, "zero terminal value fails closed for YTD");

const malformedDateCurve = structuredClone(fullCurveOverview);
malformedDateCurve.equity_curve.value.portfolio = {
  dates: ["2030-01-02", "not-a-date", "2030-07-01"],
  indexed: ["100.00", "110.00", "115.00"],
};
assert.equal(portfolioReturnSummary(malformedDateCurve).period, null, "malformed date fails closed");

// Short 26-day span, stale >5d anchor, and non-allowlisted bases fail closed.
const short26d = structuredClone(fullCurveOverview);
short26d.equity_curve.value.portfolio = { dates: ["2030-06-05", "2030-07-01"], indexed: ["100.00", "105.00"] };
assert.equal(portfolioReturnSummary(short26d).month30d, null, "26-day span cannot publish 30D return");
assert.equal(portfolioReturnSummary(short26d).annualized, null, "26-day span cannot publish annualized return");

const sparseOld = structuredClone(fullCurveOverview);
sparseOld.equity_curve.value.portfolio = { dates: ["2030-04-01", "2030-07-01"], indexed: ["100.00", "120.00"] };
assert.equal(portfolioReturnSummary(sparseOld).month30d, null, "stale anchor >5d before T-30d cannot publish 30D return");

for (const badBasis of ["nav_change_unadjusted", "mixed", "unavailable", "unknown_future_basis"]) {
  const copy = structuredClone(fullCurveOverview);
  copy.equity_curve.value.return_basis = badBasis;
  assert.equal(portfolioReturnSummary(copy).month30d, null, `basis ${badBasis} fails closed`);
}

// Multi-year history where last pre-Jan-1 point is stale (>5d) still anchors on a valid Jan 3 observation.
const multiYearYtd = structuredClone(fullCurveOverview);
multiYearYtd.equity_curve.value.portfolio = {
  dates: ["2029-12-20", "2030-01-03", "2030-07-01"],
  indexed: ["90.00", "100.00", "120.00"],
};
assert.ok(Math.abs(Number(portfolioReturnSummary(multiYearYtd).ytd) - 0.2) < 1e-6, "multi-year YTD anchors on Jan 3 when Dec 20 is >5d stale");

// Single-account raw NAV sparkline never produces 30D/YTD/annualized returns (cash-flow fail-closed).
const rowWithSpark = structuredClone(overview.book.value[0]);
rowWithSpark.day_change = { amount: "50.00", ratio: "0.005", currency: "USD" };
rowWithSpark.sparkline_30d = { points: ["1000", "1040", "2000"], dates_from: "2030-06-01", dates_to: "2030-07-01", gap_dates: [] };
const singleRet = bookReturnSummary(rowWithSpark);
assert.equal(singleRet.day, "0.005");
assert.equal(singleRet.month30d, null, "raw NAV sparkline never invents 30D return");
assert.equal(singleRet.ytd, null, "single-account 30d sparkline never invents YTD");
assert.equal(singleRet.annualized, null, "single-account 30d sparkline never invents CAGR");

console.log("console_v2_overview_fx_and_ui_validation: PASS");

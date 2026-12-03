// Unified Console V2 Overview validation: dynamic USD/USDT/HKD/SGD FX conversion,
// Daily/Monthly/YTD/Annualized return summary (fail-closed), Modern Web Guidance
// InfoTip (popover="hint" + interestfor) & AccountDetailDrawer (<dialog closedby="closerequest"> + backdrop dismissal),
// and 100% bilingual zh-CN/en overview & live risk envelope rendering. Synthetic fixtures only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  convertObservedLiveTotals,
  convertOverviewAmount,
  DISPLAY_CURRENCIES,
  formatDisplayMoney,
  formatDisplaySignedMoney,
} from "../web/strategy-switch-console/frontend/src/desk/overview/fx.ts";
import { overviewAccountRef } from "../web/strategy-switch-console/application/desk/accounts.js";
import { overviewTotals } from "../web/strategy-switch-console/application/desk/overview.js";
import { isN1Overview } from "../web/strategy-switch-console/frontend/src/desk/api/n1.ts";
import {
  bookReturnSummary,
  portfolioReturnSummary,
} from "../web/strategy-switch-console/frontend/src/desk/overview/returns.ts";
import { deskTranslate } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";

const golden = (name, scenario) =>
  JSON.parse(readFileSync(new URL(`./fixtures/desk/n1-${name}.${scenario}.json`, import.meta.url), "utf8"));

// 1. Dynamic FX conversion (USD / USDT / HKD / SGD), fail-closed on missing rates.
assert.deepEqual([...DISPLAY_CURRENCIES], ["USD", "USDT", "HKD", "SGD"]);
const rates = { HKD: "0.128205", SGD: "0.746268" }; // foreign -> USD multipliers

const usd = convertOverviewAmount("100000.00", "USD", "100000.00", "USD", rates);
assert.deepEqual(usd, { value: "100000.00", currency: "USD", status: "native" });
assert.equal(formatDisplayMoney(usd.value, "USD", "en"), "$100,000.00");

const usdt = convertOverviewAmount("100000.00", "USD", "100000.00", "USDT", rates);
assert.deepEqual(usdt, { value: "100000.00", currency: "USDT", status: "reference_1_to_1" });
assert.equal(formatDisplayMoney(usdt.value, "USDT", "zh"), "100,000.00 USDT");

const hkd = convertOverviewAmount("1000.00", "USD", "1000.00", "HKD", rates);
assert.equal(hkd.status, "converted");
assert.equal(hkd.currency, "HKD");
assert.ok(Number(hkd.value) > 7790 && Number(hkd.value) < 7810, `expected ~7800 HKD, got ${hkd.value}`);
assert.match(formatDisplayMoney(hkd.value, "HKD", "zh"), /^HK\$7,800/);

const sgd = convertOverviewAmount("1000.00", "USD", "1000.00", "SGD", rates);
assert.equal(sgd.status, "converted");
assert.ok(Number(sgd.value) > 1335 && Number(sgd.value) < 1345, `expected ~1340 SGD, got ${sgd.value}`);
assert.match(formatDisplayMoney(sgd.value, "SGD", "en"), /^S\$1,340/);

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
// Cross-currency conversion (foreign book -> USD -> foreign display currency).
const hkdToSgd = convertOverviewAmount("7800.00", "HKD", null, "SGD", rates);
assert.equal(hkdToSgd.status, "converted");
assert.ok(Number(hkdToSgd.value) > 1335 && Number(hkdToSgd.value) < 1345, `expected ~1340 SGD from 7800 HKD, got ${hkdToSgd.value}`);
const usdtToUsd = convertOverviewAmount("500.00", "USDT", null, "USD", rates);
assert.deepEqual(usdtToUsd, { value: "500.00", currency: "USD", status: "reference_1_to_1" });
assert.equal(formatDisplayMoney(null, "USD", "en"), null);
assert.equal(formatDisplaySignedMoney("1250", "USD", "en"), "+$1,250");
assert.equal(formatDisplaySignedMoney("-420", "HKD", "zh"), "−HK$420");
assert.equal(formatDisplaySignedMoney("-0.001", "USD", "en", 0), "$0", "nonzero value rounding to 0 has no sign");
assert.equal(formatDisplaySignedMoney("0", "USD", "en", 0), "$0");

// 2. Return summary calculation: honest null when history does not cover a period.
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
assert.ok(Math.abs(Number(fullReturns.period) - 0.155) < 1e-6, "period return matches 100 -> 115.5");
assert.ok(Number(fullReturns.annualized) > 0.30, "annualized return computed when span >= 90d");

// Partial coverage, non-known status, unsorted dates, length mismatch, zero/malformed values fail closed.
const partialCov = structuredClone(fullCurveOverview);
partialCov.equity_curve.coverage.state = "partial";
assert.equal(portfolioReturnSummary(partialCov).period, null, "partial coverage fails closed");

const nonKnown = structuredClone(fullCurveOverview);
nonKnown.equity_curve.status = "degraded";
assert.equal(portfolioReturnSummary(nonKnown).period, null, "non-known status fails closed");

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
assert.equal(portfolioReturnSummary(zeroTerminalCurve).period, null, "zero terminal value fails closed");

const malformedDateCurve = structuredClone(fullCurveOverview);
malformedDateCurve.equity_curve.value.portfolio = {
  dates: ["2030-01-02", "not-a-date", "2030-07-01"],
  indexed: ["100.00", "110.00", "115.00"],
};
assert.equal(portfolioReturnSummary(malformedDateCurve).period, null, "malformed date fails closed");

// Short 26-day span or unadjusted NAV basis never masquerades as 30D return.
const short26d = structuredClone(fullCurveOverview);
short26d.equity_curve.value.portfolio = {
  dates: ["2030-06-05", "2030-07-01"],
  indexed: ["100.00", "105.00"],
};
assert.equal(portfolioReturnSummary(short26d).month30d, null, "26-day span cannot publish 30D return");

const sparseOld = structuredClone(fullCurveOverview);
sparseOld.equity_curve.value.portfolio = {
  dates: ["2030-04-01", "2030-07-01"],
  indexed: ["100.00", "120.00"],
};
assert.equal(portfolioReturnSummary(sparseOld).month30d, null, "stale anchor >5d before T-30d cannot publish 30D return");

const unadjusted = structuredClone(fullCurveOverview);
unadjusted.equity_curve.value.return_basis = "nav_change_unadjusted";
assert.equal(portfolioReturnSummary(unadjusted).month30d, null, "unadjusted NAV basis never publishes period returns");

const mixedBasis = structuredClone(fullCurveOverview);
mixedBasis.equity_curve.value.return_basis = "mixed";
assert.equal(portfolioReturnSummary(mixedBasis).month30d, null, "mixed basis fails closed on allowlist");

const customBasis = structuredClone(fullCurveOverview);
customBasis.equity_curve.value.return_basis = "unknown_future_basis";
assert.equal(portfolioReturnSummary(customBasis).month30d, null, "unrecognized basis fails closed on allowlist");

// Multi-year history where last pre-Jan-1 point is stale (>5d) still anchors on a valid Jan 3 observation.
const multiYearYtd = structuredClone(fullCurveOverview);
multiYearYtd.equity_curve.value.portfolio = {
  dates: ["2029-12-20", "2030-01-03", "2030-07-01"],
  indexed: ["90.00", "100.00", "120.00"],
};
assert.ok(Math.abs(Number(portfolioReturnSummary(multiYearYtd).ytd) - 0.2) < 1e-6, "multi-year YTD anchors on Jan 3 when Dec 20 is >5d stale");

// Single-account raw NAV sparkline never produces a monthly/YTD/annualized return (cash-flow fail-closed).
const rowWithSpark = structuredClone(overview.book.value[0]);
rowWithSpark.day_change = { amount: "50.00", ratio: "0.005", currency: "USD" };
rowWithSpark.sparkline_30d = {
  points: ["1000", "1040", "2000"],
  dates_from: "2030-06-01",
  dates_to: "2030-07-01",
  gap_dates: [],
};
const singleRet = bookReturnSummary(rowWithSpark);
assert.equal(singleRet.day, "0.005");
assert.equal(singleRet.month30d, null, "raw NAV sparkline never invents 30D return");
assert.equal(singleRet.ytd, null, "single-account 30d sparkline never invents YTD");
assert.equal(singleRet.annualized, null, "single-account 30d sparkline never invents CAGR");

// 3. SSR rendering checks: unified Hero, InfoTip, AccountDetailDrawer, and 100% bilingual risk tiers.
const frontend = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
const require = createRequire(join(frontend, "package.json"));
const h = require("react").createElement;
const render = element => require("react-dom/server").renderToStaticMarkup(element);
const compiled = require("esbuild").buildSync({
  stdin: {
    resolveDir: join(frontend, "src"),
    loader: "tsx",
    contents: `
      export { OverviewView, brokerBadge } from "./desk/pages/OverviewPage";
      export { InfoTip } from "./desk/components/InfoTip";
      export { AccountDetailDrawer } from "./desk/components/AccountDetailDrawer";
    `,
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  logLevel: "silent",
  loader: { ".css": "empty" },
  external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"],
  write: false,
}).outputFiles[0].text;
const mod = { exports: {} };
new Function("require", "module", "exports", compiled)(require, mod, mod.exports);
const { OverviewView, brokerBadge, InfoTip, AccountDetailDrawer } = mod.exports;

for (const language of ["zh", "en"]) {
  const t = (key, params) => deskTranslate(language, key, params);
  const html = render(h(OverviewView, {
    data: fullCurveOverview,
    source: "live",
    ribbon: { state: "ready", data: golden("ribbon", "ok") },
    t,
    language,
    narrow: false,
    usdRates: rates,
  }));

  // Top Hero includes currency switcher, scope switcher, return KPI strip, and 4-benchmark link.
  for (const code of DISPLAY_CURRENCIES) assert.ok(html.includes(`>${code}<`), `${language}: currency ${code}`);
  assert.ok(html.includes(t("overview.scope.all")), `${language}: combined scope pill`);
  assert.ok(html.includes(t("overview.returns.day")), `${language}: daily return KPI`);
  assert.ok(html.includes(t("overview.returns.month30d")), `${language}: monthly return KPI`);
  assert.ok(html.includes(t("overview.returns.ytd")), `${language}: YTD return KPI`);
  assert.ok(html.includes(t("overview.returns.annualized")), `${language}: annualized return KPI`);
  assert.ok(html.includes("SPY·QQQ·DIA·IWM"), `${language}: 4-benchmark link`);

  // InfoTip follows Modern Web Guidance: popover="hint", interestfor, popoverTargetAction="toggle", aria-controls, role="tooltip".
  assert.ok(html.includes('popover="hint"'), `${language}: InfoTip uses popover=hint`);
  assert.ok(html.includes("interestfor="), `${language}: InfoTip uses interestfor`);
  assert.match(html, /popovertargetaction="toggle"/i, `${language}: InfoTip click action=toggle`);
  assert.ok(html.includes("aria-controls="), `${language}: InfoTip exposes aria-controls`);
  assert.ok(html.includes('role="tooltip"'), `${language}: InfoTip role=tooltip`);

  // Native <dialog closedby="closerequest"> mounted for AccountDetailDrawer.
  assert.ok(html.includes('<dialog class="mrd-drawer"'), `${language}: native dialog drawer`);
  assert.ok(html.includes('closedby="closerequest"'), `${language}: closedby=closerequest`);

  // Bilingual literal checks: no raw overview.* keys or cross-language leaks.
  assert.doesNotMatch(html, /\boverview\.[a-z_.]+\b/, `${language}: no untranslated overview.* keys`);
  if (language === "zh") {
    for (const zhLiteral of ["日收益率", "月收益率（近 30 天）", "今年以来", "年化收益率", "全部综合"]) {
      assert.ok(html.includes(zhLiteral), `zh HTML must include literal "${zhLiteral}"`);
    }
    assert.doesNotMatch(
      html,
      /DD_budget|Sticky NO-NEW-RISK|V2-S0 Baseline|Full Calibration|Daily Return|Monthly \(30D\)|Year to Date|All Accounts/,
      "no untranslated English hero labels in zh-CN",
    );
  } else {
    for (const enLiteral of ["Daily Return", "Monthly (30D)", "Year to Date", "Annualized", "All Accounts"]) {
      assert.ok(html.includes(enLiteral), `en HTML must include literal "${enLiteral}"`);
    }
    assert.doesNotMatch(html, /[\u4e00-\u9fff]/, "no Chinese characters anywhere in English overview HTML or attributes");
  }
}

// Known zero day_change renders $0 and 0.0% (never overview.day.unknown).
const zeroDayOverview = structuredClone(fullCurveOverview);
zeroDayOverview.totals.day_change = { amount: "0", ratio: "0" };
const zeroDayHtml = render(h(OverviewView, {
  data: zeroDayOverview,
  source: "live",
  ribbon: { state: "ready", data: golden("ribbon", "ok") },
  t: (key, params) => deskTranslate("en", key, params),
  language: "en",
  narrow: false,
  usdRates: rates,
}));
assert.ok(zeroDayHtml.includes("$0"), "known zero day change renders $0");
assert.equal(zeroDayHtml.includes(deskTranslate("en", "overview.day.unknown")), false, "known zero day change never renders unknown");

// Selecting an account with stale NAV preserves stale qualification and age inside the Hero.
const staleAccountOverview = structuredClone(fullCurveOverview);
staleAccountOverview.book.value[0].nav = {
  status: "stale",
  amount: "50000.00",
  currency: "USD",
  usd: "50000.00",
  observed_at: "2030-07-01T10:00:00Z",
  age_seconds: 18000,
};
const staleAccountHtml = render(h(OverviewView, {
  data: staleAccountOverview,
  source: "live",
  ribbon: { state: "ready", data: golden("ribbon", "ok") },
  t: (key, params) => deskTranslate("en", key, params),
  language: "en",
  narrow: false,
  usdRates: rates,
  initialScopeTargetId: staleAccountOverview.book.value[0].target_id,
}));
assert.ok(staleAccountHtml.includes('data-read="stale"'), "stale per-account NAV keeps stale marker in Hero");

// Hero rendered with non-native HKD display currency actually renders the converted HK$ amount,
// and when FX rates are missing falls back explicitly with native-currency qualification.
const hkdHeroHtml = render(h(OverviewView, {
  data: fullCurveOverview,
  source: "live",
  ribbon: { state: "ready", data: golden("ribbon", "ok") },
  t: (key, params) => deskTranslate("en", key, params),
  language: "en",
  narrow: false,
  usdRates: rates,
  initialDisplayCurrency: "HKD",
}));
assert.ok(hkdHeroHtml.includes("HK$"), "Hero renders converted HK$ figure when HKD is selected");

const noFxHeroHtml = render(h(OverviewView, {
  data: fullCurveOverview,
  source: "live",
  ribbon: { state: "ready", data: golden("ribbon", "ok") },
  t: (key, params) => deskTranslate("en", key, params),
  language: "en",
  narrow: false,
  usdRates: {},
  initialDisplayCurrency: "HKD",
}));
assert.ok(noFxHeroHtml.includes(deskTranslate("en", "overview.currency.unavailable", { currency: "HKD" })));
assert.ok(noFxHeroHtml.includes(fullCurveOverview.reporting_currency), "Hero FX-unavailable fallback preserves native reporting currency");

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

// Drawer renders active account details and converted HKD figure cleanly when a row is selected.
const drawerHtml = render(h(AccountDetailDrawer, {
  row: rowWithSpark,
  displayCurrency: "HKD",
  usdRates: rates,
  hideAmounts: false,
  t: (key, params) => deskTranslate("zh", key, params),
  language: "zh",
  onClose() {},
}));
assert.ok(drawerHtml.includes(rowWithSpark.platform_label));
assert.ok(drawerHtml.includes("HK$"), "Drawer renders converted HK$ figure when valid rates are present");
assert.ok(drawerHtml.includes("#/desk/accounts?tab=credentials"));

// Drawer never mislabels native currency as converted when FX is unavailable (tested cleanly with hideAmounts=false).
const drawerNoFxHtml = render(h(AccountDetailDrawer, {
  row: rowWithSpark,
  displayCurrency: "HKD",
  usdRates: {},
  hideAmounts: false,
  t: (key, params) => deskTranslate("en", key, params),
  language: "en",
  onClose() {},
}));
assert.ok(drawerNoFxHtml.includes(deskTranslate("en", "overview.currency.unavailable", { currency: "HKD" })));
assert.ok(drawerNoFxHtml.includes(`${rowWithSpark.nav.currency} ${rowWithSpark.nav.amount}`), "Drawer shows native currency explicitly when FX is unavailable");

// Privacy mode masks known figures without masking unknown or FX-unavailable status.
const drawerMaskedHtml = render(h(AccountDetailDrawer, {
  row: rowWithSpark,
  displayCurrency: "HKD",
  usdRates: rates,
  hideAmounts: true,
  t: (key, params) => deskTranslate("en", key, params),
  language: "en",
  onClose() {},
}));
assert.ok(drawerMaskedHtml.includes("••••••"), "Privacy mode masks known NAV");
assert.ok(drawerMaskedHtml.includes("•••"), "Privacy mode masks known percentage metrics");

// USDT-reported portfolio converts cleanly to USD (1:1 reference) and HKD without failing closed.
const usdtOverview = structuredClone(fullCurveOverview);
usdtOverview.reporting_currency = "USDT";
const usdtHeroHtml = render(h(OverviewView, {
  data: usdtOverview,
  source: "live",
  ribbon: { state: "ready", data: golden("ribbon", "ok") },
  t: (key, params) => deskTranslate("en", key, params),
  language: "en",
  narrow: false,
  usdRates: rates,
  initialDisplayCurrency: "HKD",
}));
assert.ok(usdtHeroHtml.includes("HK$"), "USDT-reported portfolio converts to HKD cleanly");

// Broker monogram badge covers all 5 supported brokers, alias, unknown fallback, and null/empty safety.
assert.deepEqual(brokerBadge("Charles Schwab"), { code: "SC", tone: "schwab" });
assert.deepEqual(brokerBadge("IBKR"), { code: "IB", tone: "ibkr" });
assert.deepEqual(brokerBadge("Interactive Brokers"), { code: "IB", tone: "ibkr" });
assert.deepEqual(brokerBadge("Firstrade"), { code: "FT", tone: "firstrade" });
assert.deepEqual(brokerBadge("LongBridge"), { code: "LB", tone: "longbridge" });
assert.deepEqual(brokerBadge("Binance"), { code: "BN", tone: "binance" });
assert.deepEqual(brokerBadge("  Vanguard  "), { code: "VA", tone: "other" });
assert.deepEqual(brokerBadge(null), { code: "AC", tone: "other" });
assert.deepEqual(brokerBadge(""), { code: "AC", tone: "other" });
assert.ok(usdtHeroHtml.includes('class="mrd-ov-monogram"'), "Overview renders broker monogram badge on account cards");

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
assert.equal(overviewAccountRef("binance", { account_selector: "" }, "custom-slot", "Binance").account_ref, "Binance", "empty suffix falls back to clean platform label without trailing dots");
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

// FX converter for totals.observed_live handles USDT buckets and fails closed on missing rates.
assert.deepEqual(convertObservedLiveTotals({
  by_currency: [{ currency: "USD", amount: "80.00" }, { currency: "USDT", amount: "20.00" }],
  included: 2,
  eligible: 2,
  has_stale: false,
}, "USD", rates), {
  total: "100.00",
  included: 2,
  eligible: 2,
  fxUnavailableCount: 0,
  hasStale: false,
});

// FX converter for totals.observed_live fails closed when any currency bucket lacks a rate.
assert.deepEqual(convertObservedLiveTotals(projectedPartial.totals.observed_live, "USD", rates), {
  total: "80.00",
  included: 2,
  eligible: 3,
  fxUnavailableCount: 0,
  hasStale: true,
});
assert.deepEqual(convertObservedLiveTotals({
  by_currency: [{ currency: "USD", amount: "80.00" }, { currency: "JPY", amount: "1000.00" }],
  included: 2,
  eligible: 3,
  has_stale: false,
}, "USD", rates), {
  total: null,
  included: 2,
  eligible: 3,
  fxUnavailableCount: 1,
  hasStale: false,
});

// Hero surfaces server-projected totals.observed_live + partial coverage count when totals.nav is null.
const partialOverview = structuredClone(fullCurveOverview);
partialOverview.totals.status = projectedPartial.totals.status;
partialOverview.totals.nav = null;
partialOverview.totals.excluded_reasons = projectedPartial.totals.excluded_reasons;
partialOverview.totals.coverage = projectedPartial.totals.coverage;
partialOverview.totals.observed_live = projectedPartial.totals.observed_live;
assert.ok(isN1Overview(partialOverview), "isN1Overview accepts totals.observed_live");
const partialHeroHtml = render(h(OverviewView, {
  data: partialOverview,
  source: "live",
  ribbon: { state: "ready", data: golden("ribbon", "ok") },
  t: (key, params) => deskTranslate("zh", key, params),
  language: "zh",
  narrow: false,
  usdRates: rates,
}));
assert.ok(partialHeroHtml.includes("$80"), "Hero displays observed live NAV sum ($80) instead of collapsing to —");
assert.ok(partialHeroHtml.includes("2/3") || partialHeroHtml.includes("2 / 3"), "Hero displays honest observed/eligible account coverage (2/3)");
assert.ok(partialHeroHtml.includes('data-read="stale"'), "Hero discloses stale status when observed fallback includes stale NAV");

// Interlock: omitting totals.observed_live (e.g. physical_identity_unverified) suppresses Hero fallback.
const unverifiedOverview = structuredClone(partialOverview);
delete unverifiedOverview.totals.observed_live;
unverifiedOverview.totals.excluded_reasons = ["physical_identity_unverified"];
assert.ok(isN1Overview(unverifiedOverview), "isN1Overview accepts omitted totals.observed_live");
const unverifiedHtml = render(h(OverviewView, {
  data: unverifiedOverview,
  source: "live",
  ribbon: { state: "ready", data: golden("ribbon", "ok") },
  t: (key, params) => deskTranslate("zh", key, params),
  language: "zh",
  narrow: false,
  usdRates: rates,
}));
assert.equal(unverifiedHtml.includes("$80"), false, "absent totals.observed_live suppresses Hero fallback NAV");

// Interlock: book.status === 'unknown' suppresses observed fallback even when totals.observed_live is present.
const unknownBookOverview = structuredClone(partialOverview);
unknownBookOverview.book = { status: "unknown", reason: "read_failed", observed_at: null, coverage: { state: "unavailable", included: 0, total: null, reasons: ["read_failed"] } };
const unknownBookHtml = render(h(OverviewView, {
  data: unknownBookOverview,
  source: "live",
  ribbon: { state: "ready", data: golden("ribbon", "ok") },
  t: (key, params) => deskTranslate("zh", key, params),
  language: "zh",
  narrow: false,
  usdRates: rates,
}));
assert.equal(unknownBookHtml.includes("$80"), false, "unknown book suppresses observed NAV even when totals.observed_live is set");

// SSR interlock: observed_live with an unconvertible currency never renders literal "null".
const fxUnavailOverview = structuredClone(partialOverview);
fxUnavailOverview.totals.observed_live = {
  by_currency: [{ currency: "USD", amount: "80.00" }, { currency: "JPY", amount: "1000.00" }],
  included: 2,
  eligible: 3,
  has_stale: false,
};
const fxUnavailHtml = render(h(OverviewView, {
  data: fxUnavailOverview,
  source: "live",
  ribbon: { state: "ready", data: golden("ribbon", "ok") },
  t: (key, params) => deskTranslate("zh", key, params),
  language: "zh",
  narrow: false,
  usdRates: rates,
}));
assert.equal(fxUnavailHtml.includes("null"), false, "unconvertible observed_live bucket never renders literal null");
assert.equal(fxUnavailHtml.includes("$80"), false, "unconvertible observed_live bucket fails closed");

console.log("console_v2_overview_fx_and_ui_validation: PASS");

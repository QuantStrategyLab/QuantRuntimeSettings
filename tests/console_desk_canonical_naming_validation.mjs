// Regression coverage for canonical desk account naming, live runtime strategy/mode projection,
// and consistent credential summary semantics across TokensCard and AccountDrawer. Synthetic fixtures only.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { overviewProjection } from "../web/strategy-switch-console/application/desk/overview.js";

const frontendDir = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
const feRequire = createRequire(join(frontendDir, "package.json"));
const h = feRequire("react").createElement;
const renderToStaticMarkup = feRequire("react-dom/server").renderToStaticMarkup;

const compiled = feRequire("esbuild").buildSync({
  stdin: {
    resolveDir: join(frontendDir, "src"),
    loader: "tsx",
    contents: `
      export { accountIdentifier, accountName, unreadCredentials } from "./desk/home/model";
      export { TokensCard } from "./desk/home/SideCards";
      export { AccountDrawer } from "./desk/home/Drawers";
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
new Function("require", "module", "exports", compiled)(feRequire, mod, mod.exports);
const { accountIdentifier, accountName, unreadCredentials, TokensCard, AccountDrawer } = mod.exports;

// 1. Canonical account naming & identifiers across all broker platforms.
const sampleRows = [
  { target_id: "ibkr/soxl", platform: "ibkr", platform_label: "IBKR", account_ref: "U00008061", account_suffix: "8061", expectedId: "U00008061", expectedName: "IBKR U00008061" },
  { target_id: "ibkr/tqqq", platform: "ibkr", platform_label: "IBKR", account_ref: "u00008560", account_suffix: "8560", expectedId: "U00008560", expectedName: "IBKR U00008560" },
  { target_id: "ibkr/live-u00008207", platform: "ibkr", platform_label: "IBKR", account_ref: "U00008207", account_suffix: "8207", expectedId: "U00008207", expectedName: "IBKR U00008207" },
  { target_id: "longbridge/paper", platform: "longbridge", platform_label: "LongBridge", account_ref: "paper", account_suffix: "APER", expectedId: "Paper", expectedName: "LongBridge Paper" },
  { target_id: "longbridge/sg", platform: "longbridge", platform_label: "LongBridge", account_ref: "sg", account_suffix: "sg", expectedId: "SG", expectedName: "LongBridge SG" },
  { target_id: "longbridge/hk", platform: "longbridge", platform_label: "LongBridge", account_ref: "HK", account_suffix: "HK", expectedId: "HK", expectedName: "LongBridge HK" },
  { target_id: "schwab/live", platform: "schwab", platform_label: "Schwab", account_ref: "live", account_suffix: "live", expectedId: "Live", expectedName: "Schwab Live" },
  { target_id: "firstrade/live", platform: "firstrade", platform_label: "Firstrade", account_ref: "live", account_suffix: "rade", expectedId: "Live", expectedName: "Firstrade Live" },
  { target_id: "binance/live", platform: "binance", platform_label: "Binance", account_ref: "live", account_suffix: "Binance", expectedId: "Live", expectedName: "Binance Live" },
];
for (const row of sampleRows) {
  for (const lang of ["zh", "en"]) {
    assert.equal(accountIdentifier(row, lang), row.expectedId, `${row.target_id} (${lang}) identifier`);
    assert.equal(accountName(row, lang), row.expectedName, `${row.target_id} (${lang}) display name`);
  }
}

// 2. Overview projection surfaces ready runtimeLifecycle strategy_profile & execution_mode with observed_at.
{
  const now = Date.parse("2030-01-08T15:00:00Z");
  const observed = "2030-01-08T14:50:00Z";
  const proj = overviewProjection({
    config: {
      ok: true,
      value: {
        options: {
          ibkr: [{ key: "tqqq", target_name: "tqqq", account_selector: "U00000001", broker_environment: "live", runtime_status_target_id: "ibkr.tqqq" }],
        },
      },
    },
    facts: { ok: false },
    credential: { ok: false },
    summary: null,
    businessDate: "2030-01-08",
    performance: { equity: { status: "unknown", reason: "source_unavailable", observed_at: null, coverage: { state: "unavailable", included: 0, total: null, reasons: ["source_unavailable"] } } },
    now,
    runtimeLifecycle: {
      errors: [],
      targets: [{
        observed_at: observed,
        evidence_valid_for_seconds: 3600,
        freshness: { data_status: "ready" },
        deployment_freshness: { data_status: "ready" },
        target: {
          target_id: "ibkr.tqqq",
          target: { platform: "ibkr" },
          deployment: {
            observed_at: observed,
            runtime_enabled: true,
            scheduler_state: "enabled",
            strategy_profile: "tqqq_growth_income",
            execution_mode: "live",
          },
        },
      }],
    },
  });
  const bookRow = proj.book.value[0];
  assert.equal(bookRow.strategy.status, "known");
  assert.equal(bookRow.strategy.value.profile, "tqqq_growth_income");
  assert.equal(bookRow.strategy.observed_at, observed);
  assert.equal(bookRow.mode.status, "known");
  assert.equal(bookRow.mode.value, "live");
  assert.equal(bookRow.mode.observed_at, observed);
}

// 3. TokensCard and AccountDrawer never claim "nothing needs attention" when applicable credentials are unread.
{
  const readAt = "2030-01-08T15:00:00Z";
  const unreadItem = {
    id: "cred_ibkr_flex_live_a1", platform: "ibkr", label: "IBKR Flex", kind: "flex_token",
    expiry: { status: "unknown", reason: "never_read" }, limit_days: 365, phase: "unknown", requires_action: false,
    rotation: { supported: false, route: null }, runbook: null, last_rotated_at: null,
    calendar: { phase: "unknown", applicability: "applicable", evidence_source: "unobserved", days_remaining: null },
  };
  const dormantItem = {
    id: "cred_binance_live_dormant", platform: "binance", label: "Binance", kind: "api_key",
    expiry: { status: "none" }, limit_days: null, phase: "not_due", requires_action: false,
    rotation: { supported: false, route: null }, runbook: null, last_rotated_at: null,
    calendar: { phase: "not_applicable", applicability: "not_applicable", evidence_source: "operator_declared", days_remaining: null },
  };
  assert.equal(unreadCredentials([unreadItem, dormantItem]).length, 1);
  const zhCard = renderToStaticMarkup(h(TokensCard, { items: [unreadItem, dormantItem], readAt, language: "zh", onOpen: () => {} }));
  assert.ok(zhCard.includes("1 个状态未读取"), "zh card reports unread credentials");
  assert.equal(zhCard.includes("都不需要处理"), false, "zh card does not claim nothing needs attention");
  const enCard = renderToStaticMarkup(h(TokensCard, { items: [unreadItem, dormantItem], readAt, language: "en", onOpen: () => {} }));
  assert.ok(enCard.includes("1 unread"), "en card reports unread credentials");

  const drawerRow = {
    target_id: "ibkr/soxl", platform: "ibkr", platform_label: "IBKR", account_ref: "U00008061", account_suffix: "8061",
    strategy: { status: "unknown", reason: "never_read" }, mode: { status: "unknown", reason: "not_supported" },
    execution_mode: "live", runtime: { status: "unknown", reason: "not_supported" },
    nav: { status: "unknown", reason: "source_unavailable" }, day_change: null,
    sparkline_30d: { points: [], dates_from: null, dates_to: null, gap_dates: [] },
    drawdown: { ratio: null, limit_ratio: null, state: "unknown" },
    config: { state: "unknown", drift_count: { status: "unknown", reason: "not_supported", observed_at: null, coverage: { state: "unavailable", included: 0, total: 1, reasons: ["not_supported"] } }, checked_at: null },
    last_run: { status: "unknown", reason: "source_unavailable", observed_at: null, coverage: { state: "unavailable", included: 0, total: 1, reasons: ["source_unavailable"] } },
    return_basis: "unavailable",
  };
  const zhDrawer = renderToStaticMarkup(h(AccountDrawer, { open: true, row: drawerRow, credentials: [unreadItem], readAt, language: "zh", timeZone: "Asia/Shanghai", onClose: () => {}, onOpenCred: () => {} }));
  assert.ok(zhDrawer.includes("IBKR U00008061"), "drawer title uses canonical IBKR U-account");
  assert.ok(zhDrawer.includes("实盘"), "drawer surfaces observed execution_mode fallback");
  assert.ok(zhDrawer.includes("状态未读取"), "drawer uses neutral unread badge instead of urgent warning");
  assert.equal(zhDrawer.includes("APER"), false);
}

console.log("console_desk_canonical_naming_validation: PASS");

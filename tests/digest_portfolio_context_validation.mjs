import assert from "node:assert/strict";
import {
  DIGEST_PORTFOLIO_CONTEXT_PATH,
  DIGEST_PORTFOLIO_CONTEXT_SCHEMA,
  buildPortfolioContext,
  digestPortfolioContextResponse,
} from "../web/strategy-switch-console/application/digest_portfolio_context/http.js";

const TOKEN = "synthetic_digest_portfolio_context_read_token_0001";
const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const DAY = "2026-12-03";
const OTHER_TOKEN_NAMES = [
  "BINANCE_DIGEST_READ_TOKEN", "BINANCE_ACCOUNT_FACTS_SYNC_TOKEN", "ACCOUNT_FACTS_SYNC_TOKEN",
  "IBKR_ACCOUNT_FACTS_SYNC_TOKEN", "SCHWAB_ACCOUNT_FACTS_SYNC_TOKEN", "FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN",
  "RECONCILIATION_RECOVERY_SYNC_TOKEN", "RECONCILIATION_RECOVERY_CONTROLLER_TOKEN",
  "STRATEGY_SWITCH_SYNC_TOKEN", "SESSION_SECRET", "RUNTIME_SETTINGS_DISPATCH_TOKEN",
];
const BASE_ENV = Object.freeze({
  DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: TOKEN,
  SESSION_SECRET: "synthetic_session_secret_000000000000000001",
  BINANCE_DIGEST_READ_TOKEN: "synthetic_binance_digest_read_token_0000001",
});

assert.match(TOKEN, /^[A-Za-z0-9_-]{32,256}$/);
assert.equal(DIGEST_PORTFOLIO_CONTEXT_PATH, "/api/internal/digest-portfolio-context");
assert.equal(DIGEST_PORTFOLIO_CONTEXT_SCHEMA, "qsl.digest_portfolio_context.v1");

function happyDeps(overrides = {}) {
  return {
    now: () => NOW,
    readRiskSummary: () => ({
      risk_tier: "balanced_compounding", exposure_pct: 65, risk_state: "normal",
      account_id: "acct-secret", broker_name: "SecretBroker", email: "secret@example.com",
    }),
    readPerformanceSummary: () => ({ return_1d_pct: 0.48, return_30d_pct: 3.18, drawdown_pct: -1.2 }),
    readFxToBase: () => ({ base_currency: "USD", fx_to_base: { HKD: 0.128205, USDT: 1, EUR: 0.92 } }),
    readCredentialExpiryDays: () => [45, 10, 2, 2, -1],
    ...overrides,
  };
}

function makeRequest({ day = DAY, method = "GET", authorization = `Bearer ${TOKEN}` } = {}) {
  const url = new URL(`https://console.example${DIGEST_PORTFOLIO_CONTEXT_PATH}`);
  if (day !== null) url.searchParams.set("business_day", day);
  return new Request(url, { method, headers: authorization === null ? {} : { Authorization: authorization } });
}

async function call(options = {}, overrides = {}) {
  const request = makeRequest(options);
  const response = await digestPortfolioContextResponse(
    request, overrides.env ?? BASE_ENV, new URL(request.url), overrides.deps ?? happyDeps(),
  );
  const text = await response.text();
  return { response, text, body: JSON.parse(text) };
}

function expectError(result, status, error) {
  assert.equal(result.response.status, status, result.text);
  assert.equal(result.response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(result.body, { ok: false, error });
}

// Method guard.
expectError(await call({ method: "POST" }), 405, "method_not_allowed");
expectError(await call({ method: "DELETE" }), 405, "method_not_allowed");

// Dedicated token isolation: missing, weak, non-string and every reused privileged token.
for (const [label, env] of [
  ["missing", { SESSION_SECRET: BASE_ENV.SESSION_SECRET }],
  ["weak", { DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: "too-short" }],
  ["non-string", { DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: 12345678901234567890123456789012 }],
  ...OTHER_TOKEN_NAMES.map((name) => [`reused:${name}`, {
    DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: TOKEN, [name]: TOKEN,
  }]),
]) {
  const result = await call({}, { env });
  expectError(result, 503, "digest_portfolio_context_unavailable");
  assert.equal(result.text.includes(TOKEN), false, label);
}

// Bearer header must match exactly; comparisons are constant time.
for (const [label, authorization] of [
  ["missing", null],
  ["wrong", "Bearer synthetic_wrong_read_token_000000000000000001"],
  ["no-prefix", TOKEN],
  ["extra-space", `Bearer  ${TOKEN}`],
]) {
  const result = await call({ authorization });
  expectError(result, 401, "digest_portfolio_context_unauthorized");
  assert.equal(result.text.includes(TOKEN), false, label);
}

// Strict SGT business-day window.
for (const day of [null, "", "2026-2-3", "20261203", "2026-02-30", "2025-13-01", "2026-12-04"]) {
  expectError(await call({ day }), 400, "digest_portfolio_context_window_invalid");
}

// Happy path: closed shape, sanitized projection, private caching and no leakage.
{
  const result = await call();
  assert.equal(result.response.status, 200);
  assert.deepEqual(Object.keys(result.body).sort(),
    ["as_of", "business_day", "ok", "portfolio_context", "schema_version"]);
  assert.deepEqual(result.body, {
    ok: true,
    schema_version: DIGEST_PORTFOLIO_CONTEXT_SCHEMA,
    business_day: DAY,
    as_of: "2026-12-04T12:00:00.000Z",
    portfolio_context: {
      risk_tier: "balanced_compounding",
      exposure_pct: 65,
      risk_state: "normal",
      return_1d_pct: 0.48,
      return_30d_pct: 3.18,
      drawdown_pct: -1.2,
      base_currency: "USD",
      fx_to_base: { HKD: 0.128205, USDT: 1, EUR: 0.92 },
      attention_items: [
        { kind: "credential_expiry", days_remaining: 2 },
        { kind: "credential_expiry", days_remaining: 2 },
        { kind: "credential_expiry", days_remaining: 10 },
      ],
    },
  });
  assert.equal(result.response.headers.get("Content-Type"), "application/json; charset=utf-8");
  assert.equal(result.response.headers.get("Cache-Control"), "private, no-store");
  for (const secret of [TOKEN, BASE_ENV.SESSION_SECRET, BASE_ENV.BINANCE_DIGEST_READ_TOKEN,
    "acct-secret", "SecretBroker", "secret@example.com"]) {
    assert.equal(result.text.includes(secret), false, `leaked ${secret}`);
  }
}

// One failing source omits only its fields; the rest of the projection survives.
{
  const result = await call({}, { deps: happyDeps({
    readPerformanceSummary: () => { throw new Error("raw SECRET performance failure"); },
  }) });
  assert.equal(result.response.status, 200);
  const context = result.body.portfolio_context;
  assert.equal(context.risk_tier, "balanced_compounding");
  assert.equal(context.base_currency, "USD");
  assert.equal(context.attention_items.length, 3);
  for (const field of ["return_1d_pct", "return_30d_pct", "drawdown_pct"]) {
    assert.equal(field in context, false, field);
  }
  assert.equal(result.text.includes("raw SECRET performance failure"), false);
}

// NaN, Infinity, unknown/non-exact enums, invalid FX base_currency, non-int expiry and oversized countdowns fail closed.
{
  const result = await call({}, { deps: happyDeps({
    readRiskSummary: () => ({ risk_tier: "not_a_tier", exposure_pct: Infinity, risk_state: "HALTED" }),
    readPerformanceSummary: () => ({ return_1d_pct: NaN, return_30d_pct: Infinity, drawdown_pct: true }),
    readFxToBase: () => ({
      base_currency: "eur",
      fx_to_base: { GBP: 1.18, JPY: 0.0068 },
    }),
    readCredentialExpiryDays: () => [31, -1, 1.5, { days_remaining: 3 }, 0],
  }) });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.portfolio_context, {
    attention_items: [{ kind: "credential_expiry", days_remaining: 0 }],
  });
}

// Every source unavailable still returns the closed empty context.
{
  const fail = () => { throw new Error("raw SECRET unavailable"); };
  const result = await call({}, { deps: {
    now: () => NOW, readRiskSummary: fail, readPerformanceSummary: fail,
    readFxToBase: fail, readCredentialExpiryDays: fail,
  } });
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.portfolio_context, {});
  assert.equal(result.text.includes("raw SECRET unavailable"), false);
}

// Pure helper: strict field types, direct FX map support, sorted and capped attention.
assert.deepEqual(buildPortfolioContext(), {});
assert.deepEqual(buildPortfolioContext({
  risk: { risk_tier: "growth", exposure_pct: true, risk_state: "halted" },
  performance: { return_1d_pct: "1", return_30d_pct: 0, drawdown_pct: -0 },
  fx: { HKD: 0.13, USD: -1, EUR: 0, US: 1, USDT: "1" },
  credentialExpiryDays: [30, 0, { days_remaining: 5 }],
}), {
  risk_tier: "growth",
  risk_state: "halted",
  return_30d_pct: 0,
  drawdown_pct: -0,
  base_currency: "USD",
  fx_to_base: { HKD: 0.13 },
  attention_items: [
    { kind: "credential_expiry", days_remaining: 0 },
    { kind: "credential_expiry", days_remaining: 30 },
  ],
});
assert.deepEqual(buildPortfolioContext({
  risk: { risk_tier: " growth ", risk_state: "HALTED" },
  fx: { base_currency: "eur", fx_to_base: { GBP: 1.18 } },
}), {});
assert.deepEqual(buildPortfolioContext({
  risk: { exposure_pct: 100 }, performance: {}, fx: {}, credentialExpiryDays: [],
}), { exposure_pct: 100 });
assert.deepEqual(buildPortfolioContext({ risk: { exposure_pct: 101 }, fx: { USD: 0 } }), {});
const capped = buildPortfolioContext({
  credentialExpiryDays: Array.from({ length: 15 }, (_, index) => 29 - index),
});
assert.deepEqual(capped.attention_items.map((item) => item.days_remaining),
  [15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);

console.log("digest_portfolio_context_validation: PASS");

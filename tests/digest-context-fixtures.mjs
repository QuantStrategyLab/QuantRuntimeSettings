import { DIGEST_PORTFOLIO_CONTEXT_PATH, digestPortfolioContextResponse } from "../web/strategy-switch-console/application/digest_portfolio_context/http.js";

const TOKEN = "synthetic_digest_portfolio_context_read_token_0001";
const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const DAY = "2026-12-03";
const BASE_ENV = Object.freeze({
  DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN: TOKEN,
  SESSION_SECRET: "synthetic_session_secret_000000000000000001",
  BINANCE_DIGEST_READ_TOKEN: "synthetic_binance_digest_read_token_0000001",
});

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


export { TOKEN, NOW, DAY, BASE_ENV, happyDeps, makeRequest, call };

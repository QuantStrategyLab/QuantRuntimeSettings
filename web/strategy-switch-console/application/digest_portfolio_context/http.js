import { accountRowsContext } from "./account_rows.js";
import { utcInstant } from "../desk/n1.js";
import { json } from "../http_response.js";
import { SUPPORTED_EXCHANGE, resolveSession } from "../market_sessions/xnys_calendar.js";

export const DIGEST_PORTFOLIO_CONTEXT_PATH = "/api/internal/digest-portfolio-context";
export const DIGEST_PORTFOLIO_CONTEXT_SCHEMA = "qsl.digest_portfolio_context.v1";

const READ_TOKEN = "DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN";
const READ_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const RISK_TIERS = new Set([
  "capital_preservation", "conservative", "balanced_compounding",
  "balanced", "growth_compounding", "growth",
  "loss_limit_15", "loss_limit_20", "loss_limit_25", "loss_limit_30", "loss_limit_35", "loss_limit_40",
]);
const RISK_STATES = new Set(["normal", "derisking", "halted"]);

function timingSafeEqualStrings(candidate, expected) {
  const right = String(expected ?? "");
  const left = String(candidate ?? "");
  let diff = left.length ^ right.length;
  for (let index = 0; index < right.length; index += 1) {
    diff |= (left.charCodeAt(index) || 0) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function allowedKey(value, allowed) {
  return typeof value === "string" && allowed.has(value) ? value : undefined;
}

function normalizedFx(fx) {
  const source = record(fx);
  const hasExplicitBase = Object.hasOwn(source, "base_currency")
    && source.base_currency !== undefined && source.base_currency !== null;
  let base = "USD";
  if (hasExplicitBase) {
    if (typeof source.base_currency !== "string" || !/^[A-Z]{3}$/.test(source.base_currency)) {
      return null;
    }
    base = source.base_currency;
  }
  const map = record(Object.hasOwn(source, "fx_to_base") ? source.fx_to_base : source);
  const rates = {};
  for (const [code, rate] of Object.entries(map)) {
    if (/^[A-Z]{3,4}$/.test(code) && typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
      rates[code] = rate;
    }
  }
  return Object.keys(rates).length ? { base_currency: base, fx_to_base: rates } : null;
}

// The public context keeps the configured base. Live history math always uses USD.
function usdRates(fx) {
  const normalized = normalizedFx(fx);
  if (!normalized) return {};
  const { base_currency, fx_to_base } = normalized;
  if (base_currency === "USD") return fx_to_base;
  if (!fx_to_base.USD) return {};
  return Object.fromEntries(Object.entries({ ...fx_to_base, [base_currency]: 1 })
    .map(([code, rate]) => [code, rate / fx_to_base.USD]));
}

function expiryAttentionItems(entries) {
  if (!Array.isArray(entries)) return [];
  const days = entries
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 30)
    .sort((left, right) => left - right)
    .slice(0, 10);
  return days.map((value) => ({ kind: "credential_expiry", days_remaining: value }));
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function equityContext(equitySource) {
  const totalEquity = finiteNumber(equitySource.total_equity);
  const currency = typeof equitySource.currency === "string" && /^[A-Z]{3}$/.test(equitySource.currency)
    ? equitySource.currency
    : undefined;
  if (totalEquity === undefined || totalEquity < 0 || !currency) return {};
  const context = { total_equity: totalEquity, currency };
  const covered = equitySource.covered_accounts;
  const total = equitySource.total_accounts;
  if (!(Number.isSafeInteger(covered) && Number.isSafeInteger(total) && covered >= 0 && total > 0 && covered <= total)) {
    return context;
  }
  context.covered_accounts = covered;
  context.total_accounts = total;
  // Stale accounts stay inside `covered`; fx-missing accounts are never inside it.
  const stale = equitySource.stale_accounts;
  if (Number.isSafeInteger(stale) && stale > 0 && stale <= covered) context.stale_accounts = stale;
  const fxMissing = equitySource.fx_missing_accounts;
  if (Number.isSafeInteger(fxMissing) && fxMissing > 0 && fxMissing <= total - covered) {
    context.fx_missing_accounts = fxMissing;
  }
  return context;
}

// Totals per platform and currency. No account keys or labels leave the console.
function balancesContext(balances) {
  if (!Array.isArray(balances)) return {};
  const rows = balances.filter(row => typeof row?.platform === "string" && /^[a-z]{2,20}$/.test(row.platform)
    && typeof row.currency === "string" && /^[A-Z]{3,4}$/.test(row.currency) && finiteNumber(row.amount) !== undefined)
    .slice(0, 20).map(({ platform, currency, amount }) => ({ platform, currency, amount }));
  return rows.length ? { platform_balances: rows } : {};
}

function performanceContext(performanceSource) {
  const context = {};
  for (const field of ["return_1d_pct", "return_30d_pct", "drawdown_pct"]) {
    const value = finiteNumber(performanceSource[field]);
    if (value !== undefined) context[field] = value;
  }
  const asOf = performanceSource.return_1d_as_of;
  if (context.return_1d_pct !== undefined && typeof asOf === "string" && DATE_PATTERN.test(asOf)) {
    context.return_1d_as_of = asOf;
    const from = performanceSource.return_1d_from;
    if (typeof from === "string" && DATE_PATTERN.test(from) && from < asOf) context.return_1d_from = from;
  }
  const historyStart = performanceSource.history_start;
  if (context.return_30d_pct === undefined && typeof historyStart === "string" && DATE_PATTERN.test(historyStart)) {
    context.history_start = historyStart;
  }
  return context;
}

function flowAttentionItems({ missingFlowFx, mismatchedFlows }) {
  const items = [];
  if (Number.isSafeInteger(missingFlowFx) && missingFlowFx > 0) {
    items.push({
      en: `${missingFlowFx} cash flow(s) excluded due to a missing exchange rate. Returns and drawdown may be distorted.`,
    });
  }
  if (Number.isSafeInteger(mismatchedFlows) && mismatchedFlows > 0) {
    items.push({
      en: `${mismatchedFlows} cash flow(s) not applied: currency differs from the account currency. Please verify.`,
    });
  }
  return items;
}

// The XNYS calendar decides whether the business day is a session; an unresolved day sends no claim.
function businessDaySessionFlag(businessDay) {
  if (typeof businessDay !== "string" || !DATE_PATTERN.test(businessDay)) return {};
  const session = resolveSession(SUPPORTED_EXCHANGE, businessDay);
  return session.session_state === "unknown" ? {} : { business_day_is_session: session.is_trading_day === true };
}

export function buildPortfolioContext({ risk, performance, fx, equity, balances, missingFlowFx, mismatchedFlows, credentialExpiryDays, businessDay } = {}) {
  const context = {};
  const riskSource = record(risk);

  const tier = allowedKey(riskSource.risk_tier, RISK_TIERS);
  if (tier) context.risk_tier = tier;
  const exposure = finiteNumber(riskSource.exposure_pct);
  if (exposure !== undefined && exposure >= 0 && exposure <= 100) context.exposure_pct = exposure;
  const state = allowedKey(riskSource.risk_state, RISK_STATES);
  if (state) context.risk_state = state;

  Object.assign(context, equityContext(record(equity)), balancesContext(balances),
    performanceContext(record(performance)));
  if (context.return_1d_as_of !== undefined) Object.assign(context, businessDaySessionFlag(businessDay));

  // Drawdown is only indicative when flow adjustment may be incomplete (unconverted or unapplied flows,
  // or accounts missing from the total).
  const accountsMissing = context.covered_accounts !== undefined && context.covered_accounts < context.total_accounts;
  if (context.drawdown_pct !== undefined && (accountsMissing || missingFlowFx > 0 || mismatchedFlows > 0)) {
    context.drawdown_flow_incomplete = true;
  }

  const normalized = normalizedFx(fx);
  if (normalized) {
    context.base_currency = normalized.base_currency;
    context.fx_to_base = normalized.fx_to_base;
  }

  const attention = [
    ...flowAttentionItems({ missingFlowFx, mismatchedFlows }),
    ...expiryAttentionItems(credentialExpiryDays),
  ];
  if (attention.length) context.attention_items = attention;
  return context;
}

async function readOptional(read, env, day) {
  if (typeof read !== "function") return undefined;
  try {
    return await read(env, day);
  } catch {
    return undefined;
  }
}

const PRIVATE_NO_STORE = Object.freeze({ "Cache-Control": "private, no-store" });

export function portfolioReadDenied(request, env, name, prefix) {
  const token = env?.[name];
  if (typeof token !== "string" || !READ_TOKEN_PATTERN.test(token)
      || Object.entries(env).some(([key, value]) => key !== name && (key.endsWith("_TOKEN") || key === "SESSION_SECRET") && value === token)) {
    return json({ ok: false, error: `${prefix}_unavailable` }, 503, PRIVATE_NO_STORE);
  }
  if (!timingSafeEqualStrings(request.headers.get("Authorization"), `Bearer ${token}`)) {
    return json({ ok: false, error: `${prefix}_unauthorized` }, 401, PRIVATE_NO_STORE);
  }
}

export async function digestPortfolioContextResponse(request, env, url, deps = {}) {
  if (request.method !== "GET") {
    return json({ ok: false, error: "method_not_allowed" }, 405, PRIVATE_NO_STORE);
  }

  const denied = portfolioReadDenied(request, env, READ_TOKEN, "digest_portfolio_context");
  if (denied) return denied;

  const day = url.searchParams.get("business_day");
  const injectedNow = typeof deps.now === "function" ? deps.now() : undefined;
  const nowMs = injectedNow ?? Date.now();
  if (!closedWindow(day, nowMs)) {
    return json({ ok: false, error: "digest_portfolio_context_window_invalid" }, 400, PRIVATE_NO_STORE);
  }

  const { portfolio_context, fxMap } = await readContext(deps, env, day);
  const body = {
    ok: true,
    schema_version: DIGEST_PORTFOLIO_CONTEXT_SCHEMA,
    business_day: day,
    as_of: new Date(nowMs).toISOString(),
    portfolio_context,
  };
  // Opt-in read-only diagnostics (dates, counts and percentages only; no balances or account numbers).
  if (url.searchParams.get("diagnostics") === "1") {
    const diagnostics = typeof deps.readFlowDiagnostics === "function"
      ? await readOptional((e, d) => deps.readFlowDiagnostics(e, d, fxMap), env, day)
      : undefined;
    body.diagnostics = diagnostics ?? { error: "diagnostics_unavailable" };
  }
  return json(body, 200, PRIVATE_NO_STORE);
}

// Only display fields may cross the digest boundary, never a binding or a raw deployment.
function dormantGroup(value) {
  const { platform, count, drift_count, last_nav, all_paused } = record(value);
  if (typeof platform !== "string" || !/^[a-z][a-z0-9_]{0,31}$/.test(platform)) return [];
  if (!Number.isSafeInteger(count) || count < 1 || !Array.isArray(last_nav)) return [];
  if (!Number.isSafeInteger(drift_count) || drift_count < 0 || drift_count > count) return [];
  return [{
    platform,
    count,
    drift_count,
    last_nav: last_nav.slice(0, count).flatMap(dormantNav),
    ...(all_paused === true ? { all_paused: true } : {}),
  }];
}

function dormantNav(value) {
  const { amount, currency, observed_at } = record(value);
  if (typeof amount !== "string" || !/^-?(0|[1-9]\d*)(\.\d+)?$/.test(amount)) return [];
  if (typeof currency !== "string" || !/^[A-Z]{3,4}$/.test(currency)) return [];
  const time = utcInstant(observed_at);
  return time ? [{ amount, currency, observed_at: time }] : [];
}

async function readContext(deps, env, day) {
  const [risk, performanceDirect, fx, credentialExpiryDays] = await Promise.all([
    readOptional(deps.readRiskSummary, env, day),
    readOptional(deps.readPerformanceSummary, env, day),
    readOptional(deps.readFxToBase, env, day),
    readOptional(deps.readCredentialExpiryDays, env, day),
  ]);

  const fxMap = usdRates(fx);
  const snapshot = await readOptional(deps.readLiveSnapshot && ((e, d) => deps.readLiveSnapshot(e, d, fxMap)), env, day);
  const { equity, balances, missingFlowFx, mismatchedFlows, dormant } = snapshot ?? {};
  const performance = performanceDirect === undefined ? snapshot?.performance : performanceDirect;
  const portfolio_context = buildPortfolioContext({
    risk, performance, fx, equity, balances, missingFlowFx, mismatchedFlows, credentialExpiryDays, businessDay: day,
  });
  if (snapshot?.report) portfolio_context.report = snapshot.report;
  Object.assign(portfolio_context, accountRowsContext(snapshot?.accounts, portfolio_context));
  if (Array.isArray(dormant)) portfolio_context.dormant = dormant.flatMap(dormantGroup);
  return { portfolio_context, fxMap };
}

function closedWindow(day, nowMs) {
  const start = Date.parse(`${day}T06:00:00+08:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || "") || !Number.isFinite(start)) return false;
  return new Date(start + 8 * 3600000).toISOString().slice(0, 10) === day
    && Number.isFinite(nowMs) && start + 86400000 <= nowMs;
}

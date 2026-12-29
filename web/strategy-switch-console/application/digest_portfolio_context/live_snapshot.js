import { isPlatformRetired } from "../../platform_adapters.js";
import { factsRowFor, readConfig, readFactsModel } from "../desk/accounts.js";
import { cashFlowInInterval, readCohortHistories } from "../desk/performance.js";
import { dormantSummary, isDormantTarget, isPaperTarget, isQuietPausedTarget, optionsForTargets, pausedDigestGroups, portfolioScope } from "../desk/dormant.js";
import { configuredAccounts } from "../desk/ribbon.js";
import { digestReport, liveProgram } from "../desk/portfolio.js";
import { readOnce } from "../desk/n1.js";
import { accountRows } from "./account_rows.js";
import { buildPortfolioCurve } from "./portfolio_curve.js";

const DAY_MS = 86_400_000;
const RETURN_1D_MAX_GAP_DAYS = 4;
const RETURN_30D_BASE_TOLERANCE_DAYS = 7;

export { isPaperTarget };

/**
 * Convert a Frankfurter USD-base response (`{ base: "USD", rates: { HKD: 7.78, SGD: 1.34 } }`)
 * into the `fx_to_base` multiplier map expected by the daily digest (`1 unit CCY -> USD`).
 */
export function parseOverviewFxToBase(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  if (payload.base !== "USD") return undefined;
  const rawRates = payload.rates;
  if (!rawRates || typeof rawRates !== "object" || Array.isArray(rawRates)) return undefined;
  const fxToBase = {};
  for (const [code, rate] of Object.entries(rawRates)) {
    if (!/^[A-Z]{3,4}$/.test(code)) continue;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) continue;
    fxToBase[code] = 1 / rate;
  }
  return Object.keys(fxToBase).length ? { base_currency: "USD", fx_to_base: fxToBase } : undefined;
}

export function usdRateFor(currency, fxToBase) {
  if (currency === "USD") return 1;
  const rate = fxToBase?.[currency];
  return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : null;
}

// A flow is booked in the account's own currency. A manual flow in another currency is accepted only
// when it carries an explicit conversion (`fx_conversion: { to, rate }`), guarding against misfiled
// manual entries. An auto-synced broker flow (`origin: "auto"`) without an explicit override falls
// back to the live FX table (still checked by `convertCashFlows` and flagged as `unconverted` if no
// rate is available for the pair).
function accountCurrencyFlow(item, accountCurrency) {
  const from = String(item.currency || "").trim().toUpperCase();
  if (!accountCurrency || from === accountCurrency) return { from, amount: Number(item.amount) };
  const conversion = item.fx_conversion;
  if (conversion && conversion.to === accountCurrency && Number.isFinite(conversion.rate) && conversion.rate > 0) {
    return { from: accountCurrency, amount: Number(item.amount) * conversion.rate };
  }
  if (item.origin === "auto" && (conversion === undefined || conversion === null)) {
    return { from, amount: Number(item.amount) };
  }
  return null;
}

// Use the same FX snapshot for balances and flows, each in its own original currency.
// With `accountCurrency`, flows that do not belong to that account are reported in `mismatched`, never applied.
export function convertCashFlows(flows, currency, fxMap, accountCurrency = undefined) {
  const converted = [];
  const unconverted = [];
  const mismatched = [];
  const targetRate = currency === null ? null : usdRateFor(currency, fxMap);
  for (const item of flows) {
    if (!["deposit", "withdrawal"].includes(item?.type) || !Number.isFinite(Number(item.amount))) continue;
    const booked = accountCurrencyFlow(item, accountCurrency);
    if (booked === null) {
      mismatched.push(item);
      continue;
    }
    const { from, amount: bookedAmount } = booked;
    const rate = usdRateFor(from, fxMap);
    if (from !== currency && (rate === null || targetRate === null)) {
      unconverted.push(item);
      continue;
    }
    const amount = bookedAmount * (from === currency ? 1 : rate / targetRate);
    converted.push({ ...item, currency, amount });
  }
  return { converted, unconverted, mismatched };
}

function countFlowsInWindow(items, series) {
  if (!items.length) return 0;
  const points = series.points.filter(p => Number.isFinite(p?.value) && p.value > 0 && typeof p.date === "string")
    .sort((a, b) => a.date.localeCompare(b.date));
  if (points.length < 2 || points[0].date === points.at(-1).date) return 0;
  return items.filter(item => cashFlowInInterval(item, points[0], points.at(-1))).length;
}

function scaleSeriesToUsd(series, rate) {
  return {
    ...series,
    currency: "USD",
    points: series.points.map(point => ({
      ...point,
      value: typeof point?.value === "number" && Number.isFinite(point.value) ? point.value * rate : point?.value,
    })),
  };
}

export function toUsdCohort({ members, liveTargetIds, fxMap, cashFlowsByTarget } = {}) {
  const usdMembers = [];
  const usdFlows = {};
  let missingFlowFx = 0;
  let mismatchedFlows = 0;
  for (const member of Array.isArray(members) ? members : []) {
    if (!member || member.failure || isPlatformRetired(member.platform)) continue;
    if (!liveTargetIds.has(member.target_id)) continue;
    if (!Array.isArray(member.series) || member.series.length !== 1) continue;
    const series = member.series[0];
    if (!series || typeof series.currency !== "string" || !Array.isArray(series.points)) continue;
    const currency = series.currency.trim().toUpperCase();
    const rate = usdRateFor(currency, fxMap);
    const rawFlows = cashFlowsByTarget && Array.isArray(cashFlowsByTarget[member.target_id])
      ? cashFlowsByTarget[member.target_id] : [];
    // Without account FX there is no conversion target, even for native-currency flows.
    const { converted, unconverted, mismatched } = convertCashFlows(rawFlows, rate === null ? null : "USD", fxMap, currency);
    missingFlowFx += countFlowsInWindow(unconverted, series);
    mismatchedFlows += countFlowsInWindow(mismatched, series);
    if (rate === null) continue;
    if (converted.length) usdFlows[member.target_id] = converted;
    usdMembers.push({ ...member, series: [scaleSeriesToUsd(series, rate)] });
  }
  return { usdMembers, usdFlows, missingFlowFx, mismatchedFlows };
}

// Equity coverage over the live non-paper cohort. Stale accounts stay covered but are counted;
// accounts with a usable balance but no FX rate are counted separately from missing snapshots.
function summarizeEquity({ targets, factsModel, fxMap }) {
  let eligibleCount = 0;
  let coveredCount = 0;
  let staleCount = 0;
  let fxMissingCount = 0;
  let totalUsd = 0;
  const balancesByPlatform = new Map();
  const liveTargetIds = new Set();

  for (const target of targets) {
    if (!target || isPlatformRetired(target.platform)) continue;
    const row = factsModel ? factsRowFor(factsModel, target) : null;
    if (isPaperTarget(target, row)) continue;
    eligibleCount += 1;
    liveTargetIds.add(target.id);
    if (!row || row.binding_status !== "bound" || row.identity_mismatch) continue;
    if (!["fresh", "stale"].includes(row.data_status)) continue;
    const balances = Array.isArray(row.balances) ? row.balances : [];
    if (balances.length !== 1) continue;
    const { currency, net_assets: rawAmount } = balances[0] || {};
    if (typeof currency !== "string" || typeof rawAmount !== "string") continue;
    const amount = Number(rawAmount);
    if (!Number.isFinite(amount)) continue;
    const code = currency.trim().toUpperCase();
    const key = `${target.platform} ${code}`;
    balancesByPlatform.set(key, (balancesByPlatform.get(key) ?? 0) + amount);
    const rate = usdRateFor(code, fxMap);
    if (rate === null) {
      fxMissingCount += 1;
      continue;
    }
    totalUsd += amount * rate;
    coveredCount += 1;
    if (row.data_status === "stale") staleCount += 1;
  }

  const equity = coveredCount > 0 && eligibleCount > 0 && totalUsd >= 0
    ? {
        total_equity: Number(totalUsd.toFixed(2)),
        currency: "USD",
        covered_accounts: coveredCount,
        total_accounts: eligibleCount,
        ...(staleCount ? { stale_accounts: staleCount } : {}),
        ...(fxMissingCount ? { fx_missing_accounts: fxMissingCount } : {}),
      }
    : undefined;
  const balances = [...balancesByPlatform].map(([key, amount]) => {
    const [platform, currency] = key.split(" ");
    return { platform, currency, amount: Number(amount.toFixed(2)) };
  });
  return { equity, balances, liveTargetIds };
}

function daysBetween(fromDate, toDate) {
  return Math.round((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / DAY_MS);
}

function return30dFields(dates, values, lastMs) {
  const cutoffMs = lastMs - 30 * DAY_MS;
  const cutoff30 = new Date(cutoffMs).toISOString().slice(0, 10);
  // History shorter than 30 days: report where it starts instead of an unexplained gap.
  if (dates[0] > cutoff30) return { history_start: dates[0] };
  let baseIdx = 0;
  for (let i = 0; i < dates.length; i += 1) {
    if (dates[i] <= cutoff30) baseIdx = i;
    else break;
  }
  const baseMs = Date.parse(`${dates[baseIdx]}T00:00:00Z`);
  const base30 = values[baseIdx];
  if (base30 > 0 && Number.isFinite(baseMs) && (cutoffMs - baseMs) <= RETURN_30D_BASE_TOLERANCE_DAYS * DAY_MS) {
    return { return_30d_pct: Number((((values.at(-1) / base30) - 1) * 100).toFixed(4)) };
  }
  return {};
}

function return1dFields(dates, values, nowMs) {
  const lastDate = dates.at(-1);
  const prevDate = dates.at(-2);
  const lastMs = Date.parse(`${lastDate}T00:00:00Z`);
  const prevMs = Date.parse(`${prevDate}T00:00:00Z`);
  if (!(Number.isFinite(lastMs) && Number.isFinite(prevMs)
      && lastMs > prevMs && (lastMs - prevMs) <= RETURN_1D_MAX_GAP_DAYS * DAY_MS
      && Number.isFinite(nowMs) && (nowMs - lastMs) <= RETURN_1D_MAX_GAP_DAYS * DAY_MS)) {
    return {};
  }
  return {
    return_1d_pct: Number((((values.at(-1) / values.at(-2)) - 1) * 100).toFixed(4)),
    return_1d_as_of: lastDate,
    // The day return spans several sessions (e.g. Monday against Friday): say where it starts.
    ...(daysBetween(prevDate, lastDate) > 1 ? { return_1d_from: prevDate } : {}),
  };
}

function performanceFromCurve(observed, nowMs) {
  if (!observed || !Array.isArray(observed.dates) || !Array.isArray(observed.indexed) || observed.indexed.length < 2) {
    return undefined;
  }
  const values = observed.indexed.map(Number);
  if (!values.every(v => Number.isFinite(v) && v > 0)) return undefined;
  const lastMs = Date.parse(`${observed.dates.at(-1)}T00:00:00Z`);
  const perf = { ...return1dFields(observed.dates, values, nowMs) };
  if (Number.isFinite(lastMs)) Object.assign(perf, return30dFields(observed.dates, values, lastMs));
  const peak = Math.max(...values);
  if (peak > 0) {
    const dd = ((values.at(-1) / peak) - 1) * 100;
    perf.drawdown_pct = dd >= 0 ? 0 : Number(dd.toFixed(4));
  }
  return Object.keys(perf).length > 0 ? perf : undefined;
}

/**
 * Pure portfolio digest projection matching the Console Home live-account cohort:
 * - Total USD equity across non-dormant, non-paper, non-retired bound accounts (using fxToBase for non-USD).
 * - Recorded external cash flows (deposits/withdrawals) are netted out when present; otherwise the
 *   curve is raw NAV change. Flows booked in another currency than their account are not applied.
 * - Observed portfolio 1-day return, 30-day return (only when a base point exists within 7d of -30d),
 *   and peak-to-latest drawdown over the same live non-paper cohort, up to the last session that
 *   every current account has reported.
 * - The 1-day return is emitted only when the last observation is at most RETURN_1D_MAX_GAP_DAYS
 *   before `nowMs`, together with `return_1d_as_of` (that observation date).
 */
export function computePortfolioDigestMetrics({ targets, factsModel, members, fxToBase, cashFlowsByTarget, nowMs, runtimeTargets } = {}) {
  const fxMap = fxToBase && typeof fxToBase === "object" ? fxToBase : {};
  const { equity, balances, liveTargetIds } = summarizeEquity({
    targets: (targets ?? []).filter(target => target
      && !isDormantTarget(target, runtimeTargets)
      && !isQuietPausedTarget(target, factsModel ? factsRowFor(factsModel, target) : null, runtimeTargets)),
    factsModel,
    fxMap,
  });
  const { usdMembers, usdFlows, missingFlowFx, mismatchedFlows } = toUsdCohort({
    members, liveTargetIds, fxMap, cashFlowsByTarget,
  });
  const observed = buildPortfolioCurve(usdMembers, usdFlows, RETURN_1D_MAX_GAP_DAYS);
  const performance = performanceFromCurve(observed, nowMs);
  return {
    equity,
    ...(balances.length ? { balances } : {}),
    performance,
    ...(missingFlowFx ? { missingFlowFx } : {}),
    ...(mismatchedFlows ? { mismatchedFlows } : {}),
  };
}

// Keep account keys, target IDs and runtime evidence out of the digest transport.
async function dormantContext(env, deps, config, targets, model, now) {
  if (!targets.length) return {};
  const bound = targets.some(target => target.config.runtime_status_target_id);
  const snapshot = bound && deps.runtimeLifecycle ? await readOnce(() => deps.runtimeLifecycle(env)) : null;
  const { groups, drift } = dormantSummary(targets, model, configuredAccounts(config.value), snapshot?.value, now);
  const eligibleDrift = drift.filter(
    ({ target }) => !isPlatformRetired(target.platform) && !isPaperTarget(target, model ? factsRowFor(model, target) : null),
  );
  return {
    dormant: groups.map(({ platform, count, last_nav }) => ({
      platform, count, last_nav, drift_count: eligibleDrift.filter(item => item.target.platform === platform).length,
    })),
  };
}

/**
 * Cold-safe portfolio snapshot reader over KV + `DESK_READ_DO_PATH` (`SELECT` only).
 * Returns `undefined` when config or runtime storage is unbound so unit tests stay isolated.
 */
export async function readColdSafePortfolioSnapshot(env, deps, { fxToBase, day } = {}) {
  if (!env?.STRATEGY_SWITCH_CONFIG || !env?.STRATEGY_SWITCH_RUNTIME_INSTANCES) {
    return undefined;
  }
  const now = typeof deps.now === "function" ? deps.now() : Date.now();
  const config = await readConfig(env, deps);
  if (!config.ok) {
    console.warn("digest_portfolio_context_snapshot_read_failed", "config_unreadable");
    return undefined;
  }
  const scope = portfolioScope(config, deps.runtimeTargets);
  const facts = await readFactsModel(env, deps, config, now, scope);
  const quietPausedIds = facts.quietPausedIds ?? new Set();
  const monitoredTargets = quietPausedIds.size ? scope.active.filter(target => !quietPausedIds.has(target.id)) : scope.active;
  const monitoredConfig = quietPausedIds.size
    ? { ...config, value: { ...config.value, options: optionsForTargets(monitoredTargets) } }
    : scope.activeConfig;
  const hardDormant = await dormantContext(env, deps, config, scope.dormant, facts.dormantModel, now);
  // The old strategies of a paused account owe no run, however fresh its balance is.
  const program = await readOnce(() => liveProgram(env, scope.active));
  const idle = scope.paused.filter(target => target !== program.value);
  const pausedModel = facts.fullActiveModel ?? null;
  const pausedGroups = pausedDigestGroups(scope.paused, scope.active, pausedModel);
  const combinedDormant = [...(hardDormant.dormant ?? []), ...pausedGroups];
  const accounts = accountRows([
    [scope.active.filter(target => !idle.includes(target)), facts.ok ? facts.model : null, false],
    [idle, pausedModel, true],
    [scope.dormant, facts.dormantModel, true],
  ], facts.sharedAccounts);
  const dormant = { ...(combinedDormant.length ? { dormant: combinedDormant } : {}), ...(accounts.length ? { accounts } : {}) };
  if (!facts.ok) {
    console.warn("digest_portfolio_context_snapshot_read_failed", "facts_unreadable");
    if (day) return { ...dormant, report: {} };
    return Object.keys(dormant).length ? dormant : undefined;
  }
  if (day) {
    const report = await digestReport(env, deps, { scope, facts, now, day });
    return { ...dormant, report };
  }
  const members = await readCohortHistories(env, deps, { config: monitoredConfig, facts });
  const flows = typeof deps.cashFlows === "function"
    ? await readOnce(() => deps.cashFlows(env, members.map(member => member.target_id))) : null;
  const metrics = computePortfolioDigestMetrics({
    targets: monitoredTargets, runtimeTargets: deps.runtimeTargets,
    factsModel: facts.model,
    members,
    fxToBase,
    cashFlowsByTarget: flows?.value,
    nowMs: now,
  });
  return { ...metrics, ...dormant };
}

import { isPlatformPaperAccountId, isPlatformRetired } from "../../platform_adapters.js";
import { factsRowFor, readConfig, readFactsModel } from "../desk/accounts.js";
import { buildObservedCurves, readCohortHistories } from "../desk/performance.js";
import { readbackTargets } from "../desk/readback.js";

const DAY_MS = 86_400_000;
const RETURN_1D_MAX_GAP_DAYS = 4;
const RETURN_30D_BASE_TOLERANCE_DAYS = 7;

function normLower(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function isPaperTarget(target, row) {
  const selector = target?.config?.account_selector ?? row?.account_selector ?? "";
  return normLower(target?.config?.broker_environment) === "paper"
    || normLower(target?.config?.account_scope) === "paper"
    || normLower(row?.broker_environment) === "paper"
    || normLower(row?.account_scope) === "paper"
    || isPlatformPaperAccountId(target?.platform, selector);
}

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

/**
 * Restate live-cohort member series and recorded external flows in USD. Recorded flows are in the
 * account currency; they are converted so returns and drawdown are not distorted by deposits or
 * withdrawals. Shared by the digest metrics and the read-only flow diagnostics.
 */
export function toUsdCohort({ members, liveTargetIds, fxMap, cashFlowsByTarget } = {}) {
  const usdMembers = [];
  const usdFlows = {};
  for (const member of Array.isArray(members) ? members : []) {
    if (!member || member.failure || isPlatformRetired(member.platform)) continue;
    if (!liveTargetIds.has(member.target_id)) continue;
    if (!Array.isArray(member.series) || member.series.length !== 1) continue;
    const series = member.series[0];
    if (!series || typeof series.currency !== "string" || !Array.isArray(series.points)) continue;
    const rate = usdRateFor(series.currency.trim().toUpperCase(), fxMap);
    if (rate === null) continue;
    const seriesCcy = series.currency.trim().toUpperCase();
    const rawFlows = cashFlowsByTarget && Array.isArray(cashFlowsByTarget[member.target_id])
      ? cashFlowsByTarget[member.target_id] : [];
    const converted = rawFlows
      .filter(item => item?.currency === seriesCcy && Number.isFinite(Number(item.amount)))
      .map(item => ({ ...item, currency: "USD", amount: Number(item.amount) * rate }));
    if (converted.length) usdFlows[member.target_id] = converted;
    usdMembers.push({
      ...member,
      series: [{
        ...series,
        currency: "USD",
        points: series.points.map(point => ({
          ...point,
          value: typeof point?.value === "number" && Number.isFinite(point.value) ? point.value * rate : point?.value,
        })),
      }],
    });
  }
  return { usdMembers, usdFlows };
}

/**
 * Pure portfolio digest projection matching the Console Home live-account cohort:
 * - Total USD equity across all non-paper, non-retired bound accounts (using fxToBase for non-USD).
 * - Recorded external cash flows (deposits/withdrawals) are netted out when present; otherwise the
 *   curve is raw NAV change.
 * - Observed portfolio 1-day return, 30-day return (only when a base point exists within 7d of -30d),
 *   and peak-to-latest drawdown over the same live non-paper cohort.
 */
export function computePortfolioDigestMetrics({ targets, factsModel, members, fxToBase, cashFlowsByTarget } = {}) {
  const targetList = Array.isArray(targets) ? targets : [];
  const fxMap = fxToBase && typeof fxToBase === "object" ? fxToBase : {};

  let eligibleCount = 0;
  let coveredCount = 0;
  let totalUsd = 0;
  const liveTargetIds = new Set();

  for (const target of targetList) {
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
    const rate = usdRateFor(currency.trim().toUpperCase(), fxMap);
    if (rate === null) continue;
    totalUsd += amount * rate;
    coveredCount += 1;
  }

  const equity = coveredCount > 0 && eligibleCount > 0 && totalUsd >= 0
    ? {
        total_equity: Number(totalUsd.toFixed(2)),
        currency: "USD",
        covered_accounts: coveredCount,
        total_accounts: eligibleCount,
      }
    : undefined;

  const { usdMembers, usdFlows } = toUsdCohort({ members, liveTargetIds, fxMap, cashFlowsByTarget });

  let performance;
  const observed = usdMembers.length ? buildObservedCurves(usdMembers, usdFlows)?.portfolio : null;
  if (observed && Array.isArray(observed.dates) && Array.isArray(observed.indexed) && observed.indexed.length >= 2) {
    const values = observed.indexed.map(Number);
    if (values.every(v => Number.isFinite(v) && v > 0)) {
      const perf = {};
      const last = values[values.length - 1];
      const prev = values[values.length - 2];
      const lastDate = observed.dates[observed.dates.length - 1];
      const prevDate = observed.dates[observed.dates.length - 2];
      const lastMs = Date.parse(`${lastDate}T00:00:00Z`);
      const prevMs = Date.parse(`${prevDate}T00:00:00Z`);
      if (Number.isFinite(lastMs) && Number.isFinite(prevMs)
          && lastMs > prevMs && (lastMs - prevMs) <= RETURN_1D_MAX_GAP_DAYS * DAY_MS) {
        perf.return_1d_pct = Number((((last / prev) - 1) * 100).toFixed(4));
      }

      if (Number.isFinite(lastMs)) {
        const cutoffMs = lastMs - 30 * DAY_MS;
        const cutoff30 = new Date(cutoffMs).toISOString().slice(0, 10);
        if (observed.dates[0] <= cutoff30) {
          let baseIdx = 0;
          for (let i = 0; i < observed.dates.length; i += 1) {
            if (observed.dates[i] <= cutoff30) baseIdx = i;
            else break;
          }
          const baseMs = Date.parse(`${observed.dates[baseIdx]}T00:00:00Z`);
          const base30 = values[baseIdx];
          if (base30 > 0 && Number.isFinite(baseMs)
              && (cutoffMs - baseMs) <= RETURN_30D_BASE_TOLERANCE_DAYS * DAY_MS) {
            perf.return_30d_pct = Number((((last / base30) - 1) * 100).toFixed(4));
          }
        }
      }

      let peak = 0;
      for (const value of values) {
        if (value > peak) peak = value;
      }
      if (peak > 0) {
        const dd = ((last / peak) - 1) * 100;
        perf.drawdown_pct = dd >= 0 ? 0 : Number(dd.toFixed(4));
      }
      if (Object.keys(perf).length > 0) performance = perf;
    }
  }

  return { equity, performance };
}

/**
 * Cold-safe portfolio snapshot reader over KV + `DESK_READ_DO_PATH` (`SELECT` only).
 * Returns `undefined` when config or runtime storage is unbound so unit tests stay isolated.
 */
export async function readColdSafePortfolioSnapshot(env, deps, { fxToBase } = {}) {
  if (!env?.STRATEGY_SWITCH_CONFIG || !env?.STRATEGY_SWITCH_RUNTIME_INSTANCES) {
    return undefined;
  }
  const now = typeof deps.now === "function" ? deps.now() : Date.now();
  const config = await readConfig(env, deps);
  if (!config.ok) {
    console.warn("digest_portfolio_context_snapshot_read_failed", "config_unreadable");
    return undefined;
  }
  const facts = await readFactsModel(env, deps, config, now);
  if (!facts.ok) {
    console.warn("digest_portfolio_context_snapshot_read_failed", "facts_unreadable");
    return undefined;
  }
  const targets = readbackTargets(config.value);
  const members = await readCohortHistories(env, deps, { config, facts });
  let cashFlowsByTarget = null;
  if (typeof deps.cashFlows === "function") {
    try {
      cashFlowsByTarget = await deps.cashFlows(env, members.map(member => member.target_id));
    } catch {
      cashFlowsByTarget = null;
    }
  }
  return computePortfolioDigestMetrics({
    targets,
    factsModel: facts.model,
    members,
    fxToBase,
    cashFlowsByTarget,
  });
}

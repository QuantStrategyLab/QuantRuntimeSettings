import { portfolioScope } from "../desk/dormant.js";
import { isPlatformRetired } from "../../platform_adapters.js";
import { factsRowFor, readConfig, readFactsModel } from "../desk/accounts.js";
import { buildObservedCurves, cashFlowInInterval, readCohortHistories } from "../desk/performance.js";
import { readbackTargets, targetObservationRole } from "../desk/readback.js";
import { convertCashFlows, isPaperTarget, toUsdCohort, usdRateFor } from "./live_snapshot.js";

export const DIGEST_FLOW_DIAGNOSTICS_SCHEMA = "qsl.digest_flow_diagnostics.v1";

const DAY_MS = 86_400_000;
const MAX_FLOW_ROWS = 30;

const round = (value, digits) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

async function maskedAccountId(platform, targetId) {
  const bytes = new TextEncoder().encode(String(targetId));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return `${platform}:${hex.slice(-4)}`;
}

function dayGap(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** Peak-to-last drawdown over parallel dates/values; the peak is the first date reaching the maximum. */
export function drawdownOf(dates, values) {
  if (!dates.length || dates.length !== values.length) return null;
  let peakIdx = 0;
  for (let i = 1; i < values.length; i += 1) if (values[i] > values[peakIdx]) peakIdx = i;
  const last = values[values.length - 1];
  const peak = values[peakIdx];
  if (!(peak > 0)) return null;
  return { peak_date: dates[peakIdx], last_date: dates[dates.length - 1], drawdown_pct: round((last / peak - 1) * 100, 2) };
}

/** Largest-magnitude day-over-day change (signed %), with the date and the previous observation date. */
export function maxDailyChange(dates, values) {
  let best = null;
  for (let i = 1; i < values.length; i += 1) {
    if (!(values[i - 1] > 0)) continue;
    const pct = (values[i] / values[i - 1] - 1) * 100;
    if (best === null || Math.abs(pct) > Math.abs(best.pct)) best = { date: dates[i], prev_date: dates[i - 1], pct };
  }
  return best ? { ...best, pct: round(best.pct, 2) } : null;
}

function cleanSeries(points) {
  const byDate = new Map();
  for (const point of Array.isArray(points) ? points : []) {
    if (typeof point?.date === "string" && Number.isFinite(point.value) && point.value > 0) byDate.set(point.date, point);
  }
  const dates = [...byDate.keys()].sort();
  return { dates, values: dates.map(date => byDate.get(date).value), byDate };
}

function valueAtOrBefore(dates, values, date) {
  let found = null;
  for (let i = 0; i < dates.length && dates[i] <= date; i += 1) found = values[i];
  return found;
}

function flowRowsInWindow(flows, equityAt) {
  const rows = [];
  for (const flow of flows) {
    const equity = equityAt(flow.date);
    const amount = Math.abs(Number(flow.amount));
    rows.push({
      date: flow.date,
      type: flow.type,
      pct_of_equity: equity > 0 && Number.isFinite(amount) ? round((amount / equity) * 100, 1) : null,
    });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return { flows: rows.slice(0, MAX_FLOW_ROWS), flow_count: rows.length, truncated: rows.length > MAX_FLOW_ROWS };
}

function curveView(curve) {
  if (!curve) return null;
  const values = curve.indexed.map(Number);
  return { basis: curve.basis, observations: curve.dates.length, ...drawdownOf(curve.dates, values), max_daily_change: maxDailyChange(curve.dates, values) };
}

function flowSummary(flows, currency, first, last) {
  const auto = flows.filter(item => typeof item.id === "string" && item.id.startsWith("auto:"));
  const dates = (list) => list.map(item => item.date).sort();
  const autoDates = dates(auto);
  return {
    auto_count: auto.length,
    auto_deposit_count: auto.filter(item => item.type === "deposit").length,
    auto_withdrawal_count: auto.filter(item => item.type === "withdrawal").length,
    manual_count: flows.length - auto.length,
    latest_auto_flow_date: autoDates.length ? autoDates[autoDates.length - 1] : null,
    latest_flow_date: flows.length ? dates(flows)[flows.length - 1] : null,
    in_history_range_count: first && last ? flows.filter(item => cashFlowInInterval(item, first, last)).length : 0,
    currency_mismatch_count: currency ? flows.filter(item => item.currency !== currency).length : 0,
  };
}

function exclusionReason({ target, row, member, fxMap, observations }) {
  if (isPlatformRetired(target.platform)) return "retired_platform";
  if (isPaperTarget(target, row)) return "paper";
  if (!member) return "not_in_history_members";
  if (member.failure) return `history_failure:${member.failure}`;
  if (!Array.isArray(member.series) || member.series.length !== 1) return "no_single_currency_series";
  const currency = String(member.series[0]?.currency || "").trim().toUpperCase();
  if (usdRateFor(currency, fxMap) === null) return "no_fx_rate";
  if (observations < 2) return "fewer_than_2_observations";
  return null;
}

function equityBalance(row) {
  if (!row || row.binding_status !== "bound" || row.identity_mismatch) return false;
  if (!["fresh", "stale"].includes(row.data_status)) return false;
  return Array.isArray(row.balances) && row.balances.length === 1;
}

/**
 * Read-only diagnostics over the same cohort inputs the digest uses. Exposes dates, counts and
 * percentages only: never account numbers (ids are platform + last 4 hex of a SHA-256) or balances.
 */
export async function buildFlowDiagnostics({ targets, factsModel, members, fxToBase, cashFlowsByTarget } = {}) {
  const fxMap = fxToBase && typeof fxToBase === "object" ? fxToBase : {};
  const memberById = new Map((Array.isArray(members) ? members : []).map(member => [member.target_id, member]));
  const liveTargetIds = new Set();
  const accounts = [];

  for (const target of Array.isArray(targets) ? targets : []) {
    if (!target) continue;
    const row = factsModel ? factsRowFor(factsModel, target) : null;
    const member = memberById.get(target.id) || null;
    const series = member && Array.isArray(member.series) && member.series.length === 1 ? member.series[0] : null;
    const currency = typeof series?.currency === "string" ? series.currency.trim().toUpperCase() : null;
    const { dates, values, byDate } = cleanSeries(series?.points);
    const flows = Array.isArray(cashFlowsByTarget?.[target.id]) ? cashFlowsByTarget[target.id] : [];
    const reason = exclusionReason({ target, row, member, fxMap, observations: dates.length });
    if (!isPlatformRetired(target.platform) && !isPaperTarget(target, row)) liveTargetIds.add(target.id);

    const entry = {
      account: await maskedAccountId(target.platform, target.id),
      platform: target.platform,
      in_digest_cohort: reason === null,
      exclusion_reason: reason,
      in_equity_total: reason === null || reason === "fewer_than_2_observations" ? equityBalance(row) : false,
      observation_role: targetObservationRole(target),
      binding_status: row?.binding_status ?? null,
      data_status: row?.data_status ?? null,
      currency,
      first_observed_date: dates[0] ?? null,
      last_observed_date: dates[dates.length - 1] ?? null,
      observations: dates.length,
      max_gap_days: dates.length > 1 ? Math.max(...dates.slice(1).map((date, i) => dayGap(dates[i], date))) : null,
      flows: flowSummary(flows, currency, byDate.get(dates[0]), byDate.get(dates.at(-1))),
      raw: null,
      flow_adjusted: null,
      flows_in_peak_to_last_window: null,
    };
    if (dates.length >= 2) {
      const raw = drawdownOf(dates, values);
      entry.raw = { observations: dates.length, ...raw, max_daily_change: maxDailyChange(dates, values) };
      const { converted } = convertCashFlows(flows, currency, fxMap, currency);
      const curve = buildObservedCurves([member], { [target.id]: converted })?.by_target?.[target.id];
      entry.flow_adjusted = curveView(curve);
      entry.flows_in_peak_to_last_window = flowRowsInWindow(
        converted.filter(flow => cashFlowInInterval(flow, byDate.get(raw.peak_date), byDate.get(raw.last_date))),
        date => valueAtOrBefore(dates, values, date));
    }
    accounts.push(entry);
  }
  accounts.sort((a, b) => a.platform.localeCompare(b.platform) || a.account.localeCompare(b.account));

  const { usdMembers, usdFlows } = toUsdCohort({ members, liveTargetIds, fxMap, cashFlowsByTarget });
  const rawPortfolio = usdMembers.length ? buildObservedCurves(usdMembers, null)?.portfolio : null;
  const adjustedPortfolio = usdMembers.length ? buildObservedCurves(usdMembers, usdFlows)?.portfolio : null;
  let portfolioWindow = null;
  const rawView = curveView(rawPortfolio);
  if (rawView?.peak_date) {
    const included = usdMembers.map(member => ({ id: member.target_id, ...cleanSeries(member.series[0].points) }));
    // Match buildObservedCurves: an account contributes only on consecutive cohort dates it observed.
    const dates = [...new Set(included.flatMap(item => item.dates.length >= 2 ? item.dates : []))]
      .filter(date => date >= rawView.peak_date && date <= rawView.last_date).sort();
    const allFlows = included.flatMap(({ id, byDate }) => (usdFlows[id] || []).filter(flow => {
      if (!flow.effective_at) return flow.date > rawView.peak_date && flow.date <= rawView.last_date;
      for (let i = 1; i < dates.length; i += 1) {
        const previous = byDate.get(dates[i - 1]);
        const current = byDate.get(dates[i]);
        if (previous?.observed_at && current?.observed_at && cashFlowInInterval(flow, previous, current)) return true;
      }
      return false;
    }));
    portfolioWindow = flowRowsInWindow(allFlows, (date) => {
      let total = 0;
      for (const item of included) total += valueAtOrBefore(item.dates, item.values, date) ?? 0;
      return total;
    });
  }

  return {
    schema_version: DIGEST_FLOW_DIAGNOSTICS_SCHEMA,
    notes: "percentages and dates only; flow pct is relative to the account (or portfolio) equity on the flow date",
    portfolio: {
      accounts_in_cohort: accounts.filter(item => item.in_digest_cohort).length,
      accounts_excluded: accounts.filter(item => !item.in_digest_cohort).length,
      raw: rawView,
      flow_adjusted: curveView(adjustedPortfolio),
      flows_in_peak_to_last_window: portfolioWindow,
    },
    accounts,
  };
}

/** Cold-safe reader (KV + DESK_READ_DO_PATH, SELECT only); mirrors readColdSafePortfolioSnapshot inputs. */
export async function readColdSafeFlowDiagnostics(env, deps, { fxToBase } = {}) {
  if (!env?.STRATEGY_SWITCH_CONFIG || !env?.STRATEGY_SWITCH_RUNTIME_INSTANCES) return undefined;
  const now = typeof deps.now === "function" ? deps.now() : Date.now();
  const { activeConfig: config } = portfolioScope(await readConfig(env, deps), deps.runtimeTargets);
  if (!config.ok) return undefined;
  const facts = await readFactsModel(env, deps, config, now);
  if (!facts.ok) return undefined;
  const members = await readCohortHistories(env, deps, { config, facts });
  let cashFlowsByTarget = null;
  if (typeof deps.cashFlows === "function") {
    try {
      cashFlowsByTarget = await deps.cashFlows(env, members.map(member => member.target_id));
    } catch {
      cashFlowsByTarget = null;
    }
  }
  return buildFlowDiagnostics({ targets: readbackTargets(config.value), factsModel: facts.model, members, fxToBase, cashFlowsByTarget });
}

// N1 §4.D: GET /api/desk/performance[?range=&scope=] (qsl.desk.performance.v2).
//
// Minimum set: the requested window, real stored-history coverage, the return
// basis per target and a portfolio curve only for a qualified cohort. Sources
// are the stored account-facts snapshots (`account_facts_list`) and stored
// daily history (`account_facts_history_read`) through the existing pure
// builders. A curve needs identity-bound, single-currency, complete-cohort
// history with known external cash flows; asset change is never presented as
// a time-weighted return. Sharpe/Sortino/volatility/benchmark spread,
// scorecard, contribution and monthly cells are not computed here.
import {
  ACCOUNT_FACTS_HISTORY_MAX_DAYS, FIRSTRADE_ACCOUNT_FACTS_PLATFORM, SCHWAB_ACCOUNT_FACTS_PLATFORM,
  buildAccountFactsHistoryReadModel, projectAccountFactsHistoryCurrencies, projectAccountFactsHistoryPositions,
} from "../../account_facts.js";
import { platformSupportsHistory } from "../../platform_adapters.js";
import { aggregateEquity, chainReturns, cleanPoints, dateMs, isAggregateAssetAccount, rangeStart } from "../../performance_math.js";
import { factsRowFor, readConfig, readFactsModel } from "./accounts.js";
import { optionsForTargets, portfolioScope } from "./dormant.js";
import { DeskError } from "./http.js";
import { readbackTargets, targetObservationRole } from "./readback.js";
import {
  coverage, known, n1Response, n1Route, notSupported, partial, readOnce, stale, timeBasis, unknown, utcInstant, zonedDate,
} from "./n1.js";
import { buildCashflow7aSummary } from "../sizing_unit/twr_ledger.js";

export const PERFORMANCE_TIMEZONE = "Asia/Shanghai";
export const N1_RANGES = Object.freeze(["1M", "3M", "6M", "YTD", "1Y", "ALL"]);
export const DEFAULT_RANGE = "6M";
const STALE_DAYS = 3;
const DAY_MS = 86_400_000;
const NUMBER = (value) => typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null;

/** Fixed decimal text; never exponent notation, never "-0". */
export function decimal(value, digits = 6) {
  if (!Number.isFinite(value)) return null;
  const text = value.toFixed(digits).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return text === "-0" ? "0" : text;
}

/** Query: range (default 6M) and scope (all only). Anything else is rejected. */
export function performanceQuery(url) {
  const keys = [...url.searchParams.keys()];
  if (keys.some(key => !["range", "scope", "target_id"].includes(key))
      || ["range", "scope", "target_id"].some(key => url.searchParams.getAll(key).length > 1)) {
    throw new DeskError("invalid_query", 400);
  }
  const range = url.searchParams.get("range") ?? DEFAULT_RANGE;
  const scope = url.searchParams.get("scope") ?? "all";
  if (!N1_RANGES.includes(range)) throw new DeskError("invalid_range", 400);
  if (scope === "strategy") throw new DeskError("scope_not_supported", 422);
  if (scope !== "all" || url.searchParams.has("target_id")) throw new DeskError("invalid_scope", 400);
  return { range, scope };
}

/** Closed window [start, end] in the history's own date domain; ALL starts at the first stored date. */
export function performanceWindow(range, end, firstDate) {
  if (range === "ALL") return { start: firstDate, end };
  return { start: rangeStart(range.toLowerCase(), end), end };
}

/** The existing `account_facts_history_read` command for one bound account. */
export function historyCommand(binding) {
  return {
    action: "account_facts_history_read",
    platform: binding.platform,
    account_key: binding.account_key,
    account_scope: binding.account_scope,
    account_selector: binding.account_selector,
    ...(binding.platform === SCHWAB_ACCOUNT_FACTS_PLATFORM ? { broker_account_hash: binding.broker_account_hash } : {}),
    ...(binding.platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM ? { broker_account_id: binding.broker_account_id } : {}),
    target_id: binding.target_id,
    source_binding_id: binding.source_binding.id,
    ...(binding.history_source_binding_ids ? { history_source_binding_ids: binding.history_source_binding_ids } : {}),
  };
}

/**
 * Cohort members and their stored daily series. Observation-plane targets whose
 * history read is unsupported
 * remain visible in `return_basis.per_target` as `"unavailable"` without
 * poisoning the active cohort curve; explicitly active unsupported targets and
 * unbound/unreadable accounts still make the cohort incomplete instead of
 * silently shrinking it.
 */
export async function readCohortHistories(env, deps, { config, facts, report = false, review = false }) {
  const targets = readbackTargets(config.value);
  const members = [];
  for (const target of targets) {
    const row = facts.ok ? factsRowFor(facts.model, target) : null;
    if (!report && !isAggregateAssetAccount({ brokerEnvironment: target.config?.broker_environment ?? null, facts: row })) continue;
    const member = {
      target_id: target.id,
      platform: target.platform,
      key: target.key,
      observation_role: targetObservationRole(target),
      series: [],
      failure: null,
      truncated: false,
    };
    members.push(member);
    if (!platformSupportsHistory(target.platform)) { member.failure = "not_supported"; continue; }
    if (!facts.ok) { member.failure = facts.reason || "read_failed"; continue; }
    const bindings = (facts.bindings?.bindings || []).filter(item => item.platform === target.platform && item.account_key === target.key);
    if (!row || row.binding_status !== "bound" || row.identity_mismatch || bindings.length !== 1) {
      member.failure = "identity_unverified";
      continue;
    }
    const binding = bindings[0];
    const listed = await readOnce(() => deps.command(env, { ...historyCommand(binding), ...(review ? { review: true } : {}) }));
    if (!listed.ok || listed.value?.ok !== true || !Array.isArray(listed.value.days)) { member.failure = "read_failed"; continue; }
    const days = listed.value.days;
    if (report) member.windows = listed.value.externalFlow?.windows ?? [];
    if (review) {
      member.positions = projectAccountFactsHistoryPositions({ days, binding });
      member.executions = listed.value.executions;
    }
    for (const currency of projectAccountFactsHistoryCurrencies({ days, binding })) {
      const model = buildAccountFactsHistoryReadModel({
        platform: target.platform, accountKey: target.key, currency, option: target.config, binding, days,
      });
      if (model.identity_mismatch || model.binding_status !== "bound") { member.failure = "identity_unverified"; break; }
      member.truncated ||= model.series?.truncated === true;
      member.series.push({
        currency,
        // The history series' own calendar gap dates (never interpolated); used by the overview sparkline.
        gapDates: Array.isArray(model.series?.gap_dates) ? model.series.gap_dates.filter(date => typeof date === "string") : [],
        // The stored snapshot carries no qualified external cash flow: unknown, never zero.
        // `text` keeps the stored amount exactly as stored; `value` is only used for arithmetic.
        points: (model.series?.points || []).flatMap(point => NUMBER(point.net_assets) === null || point.currency !== currency ? []
          : [{ date: point.observation_date, value: NUMBER(point.net_assets), text: point.net_assets, externalFlow: null,
            observed_at: utcInstant(point.observed_finished_at) }]),
      });
    }
  }
  return members;
}

function businessAge(lastDate, end) {
  return Math.round((dateMs(end) - dateMs(lastDate)) / DAY_MS);
}

function isExcludedObservationMember(member) {
  if (member.failure !== "not_supported") return false;
  if (typeof member.observation_role === "string") return member.observation_role !== "active";
  return !platformSupportsHistory(member.platform);
}

export function cashFlowInInterval(item, previous, current) {
  if (item.effective_at) {
    const at = Date.parse(item.effective_at);
    return at > Date.parse(previous.observed_at) && at <= Date.parse(current.observed_at);
  }
  return item.date > previous.date && item.date <= current.date;
}

function sumCashFlowsBetween(flows, currency, previous, current) {
  if (!Array.isArray(flows) || flows.length === 0) return 0;
  let total = 0;
  for (const item of flows) {
    if (!item || item.currency !== currency || typeof item.date !== "string") continue;
    if (cashFlowInInterval(item, previous, current)) {
      const signed = item.type === "withdrawal" ? -Math.abs(Number(item.amount)) : Math.abs(Number(item.amount));
      if (Number.isFinite(signed)) total += signed;
    }
  }
  return total;
}

/**
 * Observed NAV-change index curves (base 100, explicitly marked `nav_change_unadjusted` —
 * never disguised as cash-flow-adjusted TWR). Per-target curves cover every bound member with
 * >= 2 positive observations; the combined USD portfolio curve chains day-over-day across the
 * matched subset of accounts present on both consecutive dates so newly onboarded accounts
 * never create synthetic vertical jumps.
 */
function fxUsdRate(currency, fxMap) {
  if (currency === "USD") return 1;
  const rate = fxMap?.[currency];
  return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : null;
}

function normalizeTargetCashFlows(flows, seriesCurrency, fxMap) {
  if (!Array.isArray(flows) || !seriesCurrency) return [];
  const target = String(seriesCurrency).trim().toUpperCase();
  const targetUsd = fxUsdRate(target, fxMap);
  const normalized = [];
  for (const item of flows) {
    if (!item || !["deposit", "withdrawal"].includes(item.type)) continue;
    const amount = Number(item.amount);
    if (!Number.isFinite(amount)) continue;
    const from = String(item.currency || "").trim().toUpperCase();
    if (from === target) {
      normalized.push(item);
      continue;
    }
    const conv = item.fx_conversion;
    if (conv && String(conv.to || "").trim().toUpperCase() === target && Number.isFinite(Number(conv.rate)) && Number(conv.rate) > 0) {
      normalized.push({ ...item, currency: target, amount: amount * Number(conv.rate) });
      continue;
    }
    if (item.origin === "auto" && (conv === undefined || conv === null)) {
      const fromUsd = fxUsdRate(from, fxMap);
      if (fromUsd !== null && targetUsd !== null) {
        normalized.push({ ...item, currency: target, amount: amount * (fromUsd / targetUsd) });
      }
    }
  }
  return normalized;
}

export function buildObservedCurves(members, cashFlowsByTarget = null, fxMap = null) {
  const byTarget = {};
  const usdEntries = [];
  for (const member of members) {
    if (member.failure || !Array.isArray(member.series) || member.series.length !== 1) continue;
    const series = member.series[0];
    if (!series || typeof series.currency !== "string" || !Array.isArray(series.points)) continue;
    const byDate = new Map();
    for (const point of series.points) {
      if (typeof point?.date === "string" && Number.isFinite(point.value) && point.value > 0) {
        byDate.set(point.date, point);
      }
    }
    const dates = [...byDate.keys()].sort();
    if (dates.length < 2) continue;
    const points = dates.map(date => byDate.get(date));
    const values = points.map(point => point.value);
    const targetFlows = cashFlowsByTarget && Array.isArray(cashFlowsByTarget[member.target_id])
      ? normalizeTargetCashFlows(cashFlowsByTarget[member.target_id], series.currency, fxMap)
      : [];
    const hasFlows = targetFlows.length > 0;
    let indexed;
    if (!hasFlows) {
      const base = values[0];
      indexed = values.map(v => decimal((100 * v) / base, 4));
    } else {
      let level = 100;
      indexed = ["100"];
      for (let i = 1; i < dates.length; i += 1) {
        const prevVal = values[i - 1];
        const currVal = values[i];
        const cf = sumCashFlowsBetween(targetFlows, series.currency, points[i - 1], points[i]);
        const adjustedEnd = currVal - cf;
        if (prevVal > 0 && adjustedEnd > 0) {
          level = level * (adjustedEnd / prevVal);
        }
        indexed.push(decimal(level, 4));
      }
    }
    if (indexed.some(v => v === null)) continue;
    const prev = values[values.length - 2];
    const last = values[values.length - 1];
    const lastFlow = hasFlows
      ? sumCashFlowsBetween(targetFlows, series.currency, points.at(-2), points.at(-1))
      : 0;
    const adjustedDelta = (last - prev) - lastFlow;
    const amount = decimal(adjustedDelta, 2);
    const ratio = prev > 0 ? decimal(adjustedDelta / prev, 6) : null;
    byTarget[member.target_id] = {
      basis: hasFlows ? "cash_flow_adjusted" : "nav_change_unadjusted",
      currency: series.currency,
      dates,
      indexed,
      history_starts: dates[0],
      day_change: amount !== null && ratio !== null ? { amount, ratio, currency: series.currency } : null,
    };
    if (series.currency === "USD") {
      usdEntries.push({ map: byDate, flows: targetFlows });
    }
  }
  let portfolio = null;
  if (usdEntries.length > 0) {
    const allDates = [...new Set(usdEntries.flatMap(entry => [...entry.map.keys()]))].sort();
    const dates = [];
    const indexed = [];
    let level = 100;
    let lastDayChange = null;
    let portfolioHasFlows = false;
    for (let i = 1; i < allDates.length; i += 1) {
      const prevDate = allDates[i - 1];
      const currDate = allDates[i];
      let sumPrev = 0;
      let sumCurr = 0;
      let sumCf = 0;
      let matched = 0;
      for (const entry of usdEntries) {
        const pv = entry.map.get(prevDate);
        const cv = entry.map.get(currDate);
        if (pv && cv) {
          sumPrev += pv.value;
          sumCurr += cv.value;
          if (entry.flows.length > 0) {
            const cf = sumCashFlowsBetween(entry.flows, "USD", pv, cv);
            if (cf !== 0) portfolioHasFlows = true;
            sumCf += cf;
          }
          matched += 1;
        }
      }
      if (matched === 0 || sumPrev <= 0) continue;
      if (dates.length === 0) {
        dates.push(prevDate);
        indexed.push("100");
      }
      const adjustedCurr = sumCurr - sumCf;
      if (adjustedCurr > 0) {
        level = level * (adjustedCurr / sumPrev);
      }
      const nextText = decimal(level, 4);
      if (nextText === null) continue;
      dates.push(currDate);
      indexed.push(nextText);
      const adjustedDelta = (sumCurr - sumPrev) - sumCf;
      const amount = decimal(adjustedDelta, 2);
      const ratio = decimal(adjustedDelta / sumPrev, 6);
      lastDayChange = matched === usdEntries.length && amount !== null && ratio !== null ? { amount, ratio } : null;
    }
    if (dates.length >= 2) {
      portfolio = {
        basis: portfolioHasFlows ? "cash_flow_adjusted" : "nav_change_unadjusted",
        currency: "USD",
        dates,
        indexed,
        included: usdEntries.length,
        total: members.filter(member => !isExcludedObservationMember(member)).length,
        history_starts: dates[0],
        day_change: lastDayChange,
      };
    }
  }
  if (!portfolio && Object.keys(byTarget).length === 0) return null;
  return { portfolio, by_target: byTarget };
}

/**
 * Pure performance projection over cohort member series. `members` entries carry
 * `{target_id, failure, truncated, series:[{currency, points:[{date,value,externalFlow}]}]}`.
 */
export function performanceProjection({ members, range, end, now, readable = true, failure = "read_failed", cashFlowsByTarget = null, fxMap = null }) {
  const unknownAll = (reason) => unknown(reason, coverage("unavailable", 0, null, [reason]));
  const excludedUnsupported = members.filter(isExcludedObservationMember);
  const curveMembers = members.filter(member => !isExcludedObservationMember(member));
  const allPoints = curveMembers.flatMap(member => member.series.flatMap(series => series.points));
  const firstDate = cleanPoints(allPoints.map(point => ({ date: point.date, value: 0 })))[0]?.date ?? null;
  const window = performanceWindow(range, end, firstDate);
  const anyTruncated = curveMembers.some(member => member.truncated);
  const truncatedBy = firstDate && window.start && window.start < firstDate ? (anyTruncated ? "retention" : "inception") : null;
  const history = {
    first_date: firstDate,
    requested_from: window.start,
    truncated_by: truncatedBy,
    retention_days: ACCOUNT_FACTS_HISTORY_MAX_DAYS,
  };
  const perTarget = {};
  for (const member of members) {
    perTarget[member.target_id] = !member.failure && member.series.some(series => series.points.length)
      ? "nav_change_unadjusted" : "unavailable";
  }
  const bases = [...new Set(Object.values(perTarget))];
  const returnBasis = { kind: bases.length === 1 ? bases[0] : bases.length ? "mixed" : "unavailable", per_target: perTarget };

  const total = curveMembers.length;
  const failed = curveMembers.filter(member => member.failure);
  const included = total - failed.length;
  const currencies = [...new Set(curveMembers.flatMap(member => member.series.filter(series => series.points.length).map(series => series.currency)))];
  const failureReasons = [...new Set(failed.map(member => member.failure))];
  const cohortCover = (reasons) => coverage(included > 0 ? "partial" : "unavailable", included, total, reasons);
  let equity;
  let qualified = null;
  if (!readable) equity = unknownAll(failure);
  else if (total === 0 && excludedUnsupported.length > 0) {
    equity = unknown("not_supported", coverage("unavailable", 0, 0, ["not_supported"]));
  } else if (total === 0) equity = unknown("insufficient_history", coverage("unavailable", 0, 0, ["insufficient_history"]));
  else if (failed.length) {
    equity = unknown(failureReasons.length === 1 && failureReasons[0] !== "not_supported" ? failureReasons[0] : "coverage_incomplete",
      cohortCover(["coverage_incomplete", ...failureReasons]));
  } else if (currencies.length > 1) {
    // No server FX: a mixed-currency cohort has no combined curve.
    equity = unknown("mixed_currency", coverage("unavailable", 0, total, ["mixed_currency"]));
  } else {
    // The curve sees exactly the arithmetic fields; the stored text is for the overview sparkline only.
    const combined = aggregateEquity(curveMembers.flatMap(member => member.series.map(series => ({ id: `${member.target_id}:${series.currency}`,
      points: series.points.map(point => ({ date: point.date, value: point.value, externalFlow: point.externalFlow, observed_at: point.observed_at })) }))));
    const points = combined.points.filter(point => (!window.start || point.date >= window.start) && point.date <= window.end);
    const chained = chainReturns(points);
    if (combined.missingAccounts.length || points.length < 2 || chained.invalidPeriod || chained.index.length < 2) {
      equity = unknown("insufficient_history", coverage("unavailable", 0, total, ["insufficient_history"]));
    } else if (chained.unknownFlow) {
      // Asset change without a qualified cash-flow source is not a return series.
      equity = unknown("source_unavailable", coverage("unavailable", 0, total, ["source_unavailable"]));
    } else {
      qualified = chained.index;
    }
  }
  let risk = {
    return_ratio: notSupported(), max_drawdown_ratio: notSupported(), best_day_ratio: notSupported(), worst_day_ratio: notSupported(),
  };
  if (qualified) {
    const base = qualified[0].value;
    let peak = -Infinity;
    const indexed = [], drawdown = [], gaps = [];
    const days = [];
    qualified.forEach((point, index) => {
      const level = point.value / base;
      peak = Math.max(peak, level);
      indexed.push(decimal(100 * level));
      drawdown.push(decimal(level / peak - 1));
      if (point.breakBefore) gaps.push(point.date);
      else if (index > 0) days.push(point.value / qualified[index - 1].value - 1);
    });
    const value = {
      dates: qualified.map(point => point.date), portfolio_indexed: indexed, drawdown_ratio: drawdown,
      gap_dates: gaps, gap_semantics: "break_before_observation",
    };
    const lastDate = qualified.at(-1).date;
    // The stored observation instant of the last day, never the response time.
    // Normalized instants keep nonzero milliseconds, so the newest is chosen by
    // epoch time, not string; equal instants normalize to the same text. Any
    // missing or unusable observation leaves the day without a time basis.
    const lastTimes = allPoints.filter(point => point.date === lastDate).map(point => utcInstant(point.observed_at ?? null));
    const observedAt = lastTimes.length && lastTimes.every(Boolean)
      ? lastTimes.reduce((newest, at) => Date.parse(at) > Date.parse(newest) ? at : newest) : null;
    const wrap = (payload) => truncatedBy
      ? partial(payload, observedAt, coverage("partial", included, total, ["insufficient_history"]))
      : businessAge(lastDate, end) > STALE_DAYS
        ? stale(payload, observedAt, now, coverage("complete", included, total))
        : known(payload, observedAt, coverage("complete", included, total));
    equity = wrap(value);
    const minDrawdown = Math.min(...drawdown.map(Number));
    risk = {
      return_ratio: wrap(decimal(qualified.at(-1).value / base - 1)),
      max_drawdown_ratio: wrap(decimal(-Math.abs(minDrawdown))),
      best_day_ratio: days.length ? wrap(decimal(Math.max(...days))) : unknownAll("insufficient_history"),
      worst_day_ratio: days.length ? wrap(decimal(Math.min(...days))) : unknownAll("insufficient_history"),
    };
  } else if (equity.status === "unknown") {
    const reason = equity.reason;
    risk = Object.fromEntries(Object.keys(risk).map(key => [key, unknown(reason, equity.coverage)]));
  }
  const observedCurves = readable ? buildObservedCurves(members, cashFlowsByTarget, fxMap) : null;
  return {
    range,
    scope: "all",
    history,
    return_basis: returnBasis,
    equity,
    ...(observedCurves ? { observed_curves: observedCurves } : {}),
    risk: {
      ...risk,
      // Not computed in this package (N2): unknown, never a UI-side fallback.
      vs_benchmark_pts: notSupported(),
      volatility_ann_ratio: notSupported(),
      sharpe: notSupported(),
      sortino: notSupported(),
      time_under_water_days: notSupported(),
    },
    scorecard: notSupported(),
    contribution: notSupported(),
    monthly: notSupported(),
  };
}

/**
 * Shared read used by the performance and overview routes: the projection plus the
 * cohort member series it was built from (one stored history read per member), so
 * the overview can reuse them without a second read.
 */
export async function readPerformanceSources(env, deps, { range, now, config, facts }) {
  const end = zonedDate(now, PERFORMANCE_TIMEZONE);
  if (!config.ok) return { end, members: [], performance: performanceProjection({ members: [], range, end, now, readable: false, failure: config.reason }) };
  const members = await readCohortHistories(env, deps, { config, facts });
  const cashFlowsByTarget = typeof deps.cashFlows === "function"
    ? await deps.cashFlows(env, members.map(m => m.target_id))
    : null;
  const needsLiveFx = Boolean(cashFlowsByTarget) && members.some(member => {
    const currency = member?.series?.length === 1 ? member.series[0]?.currency : null;
    const flows = currency ? cashFlowsByTarget[member.target_id] : null;
    return Array.isArray(flows) && flows.some(item =>
      item?.origin === "auto"
      && item?.currency && item.currency !== currency
      && (item.fx_conversion === undefined || item.fx_conversion === null));
  });
  let fxMap = null;
  if (needsLiveFx && typeof deps.readFxToBase === "function") {
    const fx = await deps.readFxToBase(env);
    fxMap = fx?.fx_to_base ?? null;
  }
  return { end, members, performance: performanceProjection({ members, range, end, now, cashFlowsByTarget, fxMap }) };
}

export async function readPerformance(env, deps, options) {
  return (await readPerformanceSources(env, deps, options)).performance;
}

export async function deskPerformanceResponse(request, env, deps) {
  return n1Route(request, env, deps, async (url, _session, env) => {
    const { range } = performanceQuery(url);
    const now = deps.now();
    const rawConfig = await readConfig(env, deps);
    const scope = portfolioScope(rawConfig, deps.runtimeTargets);
    const facts = await readFactsModel(env, deps, rawConfig, now, scope);
    const config = facts.quietPausedIds?.size
      ? { ...rawConfig, value: { ...rawConfig.value, options: optionsForTargets(scope.active.filter(target => !facts.quietPausedIds.has(target.id))) } }
      : scope.activeConfig;
    const body = await readPerformance(env, deps, { range, now, config, facts });
    return n1Response("performance", {
      time_basis: timeBasis(PERFORMANCE_TIMEZONE, [["account_facts_history", PERFORMANCE_TIMEZONE]]),
      ...body,
    }, { now });
  });
}

export function projectDesk7aPerformance({ initialState, sessions, valuations, flows, calendarProvider, evaluatedAt } = {}) {
  const { last, cashflow_7a } = buildCashflow7aSummary({ initialState, sessions, valuations, flows, calendarProvider });
  const endDate = last?.period_end_utc?.slice(0, 10) || "2025-01-08";
  const nowMs = Date.parse(evaluatedAt || last?.period_end_utc || "2025-01-08T21:00:00Z");
  const proj = performanceProjection({ members: [], range: "ALL", end: endDate, now: nowMs, readable: true });
  return {
    cashflow_7a,
    n1_envelope: {
      ok: true,
      schema_version: "qsl.desk.performance.v2",
      generated_at: utcInstant(new Date(nowMs)),
      time_basis: timeBasis(PERFORMANCE_TIMEZONE, [["account_facts_history", PERFORMANCE_TIMEZONE]]),
      ...proj,
      cashflow_7a,
    },
  };
}

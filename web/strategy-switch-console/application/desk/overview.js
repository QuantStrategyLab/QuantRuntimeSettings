// N1 §4.E: GET /api/desk/overview (qsl.desk.overview.v2).
//
// Composed from the same internal read projections as the accounts, ribbon and
// performance routes (no HTTP fan-out): stored account facts, stored daily
// history (also the per-account 30-day sparkline), the stored runtime-daily
// records for the current New York business day and the stored
// credential-maintenance record. There is no server FX
// aggregation: only a single-currency, identity-verified, complete cohort gets
// a combined NAV. Missing sources stay unknown; empty lists are never offered
// as "nothing to do" or "no accounts".
import { RUNTIME_DAILY_TIMEZONE } from "../../runtime_daily_contract.js";
import { dormantRoster, dormantSummary, driftNeed, isPausedTarget, isQuietPausedTarget, optionsForTargets, portfolioScope } from "./dormant.js";
import { accountHoldings, holdingGroups } from "./holdings.js";
import { AMOUNT_TEXT, bookNav, overviewTotals } from "./overview-totals.js";
export { bookNav, overviewTotals };
import { hasRetiredRuntime } from "../../platform_registry.js";
import { displayName } from "../../display_names.js";
import {
  FACTS_STALE_SECONDS, factsObservedAt, factsRowFor, overviewAccountRef, overviewConfigDriftFromReadbacks9a,
  platformLabel, readConfig, readCredential, readFactsModel, targetConfigFromReadback9a,
} from "./accounts.js";
import { DeskError } from "./http.js";
import { performanceProjection, readPerformanceSources } from "./performance.js";
import { isScheduledControlTarget, targetObservationRole } from "./readback.js";
import { runtimeReadbackProjection } from "../console_api/runtime_readback.js";
import { projectUnifiedOwnerQueue12A } from "../console_api/inbox.js";
import { configuredAccounts, projectFleetExecutionMode, runRowReadIncomplete, tapeOutcome } from "./ribbon.js";
import {
  addDays, coverage, daySummary, failedRead, freshness, known, runFailure, n1Response, n1Route, notSupported, partial, readOnce, stale, timeBasis, unknown, utcInstant, zonedDate,
} from "./n1.js";
import { buildCashflow7aSummary } from "../sizing_unit/twr_ledger.js";

const OVERVIEW_RANGE = "6M";
const legacyUnknown = (reason) => ({ status: "unknown", reason });
const RUN_COVERED = new Set(["ok", "stale"]);
// A stale record still counts only when its source coverage is complete.
const runCovered = (row) => Boolean(row) && RUN_COVERED.has(row.status) && row.completeness === "complete";
const SPARK_DAYS = 30;
const noSparkline = () => ({ points: [], dates_from: null, dates_to: null, gap_dates: [] });

/**
 * Frozen contract §3.3 `book[].sparkline_30d`: the stored net-asset strings of the last
 * 30 stored days (history date domain), oldest first, in the NAV's own currency, with
 * the history series' calendar gap dates inside the drawn window. Not interpolated and
 * not a return. An unread, unverified or currency-mismatched history draws nothing, and
 * fewer than two points is "no history".
 */
export function bookSparkline(member, nav, end) {
  if (!member || member.failure || !nav || nav.status === "unknown" || typeof nav.currency !== "string") return noSparkline();
  const series = (member.series || []).filter(item => item.currency === nav.currency);
  if (series.length !== 1) return noSparkline();
  const from = addDays(end, 1 - SPARK_DAYS);
  const points = series[0].points.filter(point => point.date >= from && point.date <= end)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (points.length < 2 || points.some(point => typeof point.text !== "string" || !AMOUNT_TEXT.test(point.text))
      || new Set(points.map(point => point.date)).size !== points.length) {
    return noSparkline();
  }
  const datesFrom = points[0].date;
  const datesTo = points.at(-1).date;
  const gaps = [...new Set((series[0].gapDates || []).filter(date => date >= datesFrom && date <= datesTo))].sort();
  return { points: points.map(point => point.text), dates_from: datesFrom, dates_to: datesTo, gap_dates: gaps };
}

function normalizeBrokerAccountType(row) {
  const raw = typeof row?.broker_account_type?.value === "string"
    ? row.broker_account_type.value.trim().toLowerCase()
    : "";
  if (raw === "cash" || raw === "margin") return raw;
  return null;
}

function latestFinishedRun(row) {
  const finished = (row.runs || []).map(run => ({ run, at: utcInstant(run.finished_at) })).filter(item => item.at !== null);
  // Normalized instants keep nonzero milliseconds, so order by epoch time, not string;
  // the stable sort keeps record order for an exact tie, so the last such run is picked.
  finished.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return finished.at(-1) ?? null;
}

/**
 * The latest finished run for one target as an N1 read. Known null only when the
 * stored daily record was read completely and holds no finished run; a failed,
 * missing, unbound or incomplete record is never "no run". A fresh record that was
 * read but is incomplete gives its latest finished run as a partial read (a verified
 * subset: a later run may be missing); a stale incomplete one, or one without a
 * finished run, names the coverage gap.
 */
export function lastRun(summary, summaryRow, now) {
  if (!summary) return failedRead("read_failed", 1);
  if (!runCovered(summaryRow)) {
    if (runRowReadIncomplete(summaryRow)) {
      // A partial read carries no age, so a stale incomplete record names only its coverage gap.
      const latest = summaryRow.status === "partial" ? latestFinishedRun(summaryRow) : null;
      return latest
        ? partial({ at: latest.at, outcome: tapeOutcome(latest.run) }, summaryRow.as_of, coverage("partial", 0, 1, ["coverage_incomplete"]))
        : unknown("coverage_incomplete", coverage("unavailable", 0, 1, ["coverage_incomplete"]));
    }
    const reason = runFailure(summaryRow) || "source_unavailable";
    return unknown(reason, coverage("unavailable", 0, 1, [reason]));
  }
  const latest = latestFinishedRun(summaryRow);
  const observedAt = utcInstant(summaryRow.as_of) ?? now;
  const value = latest ? { at: latest.at, outcome: tapeOutcome(latest.run) } : null;
  const cover = coverage("complete", 1, 1);
  return summaryRow.status === "stale" ? stale(value, observedAt, now, cover) : known(value, observedAt, cover);
}

function summaryRowFor(summary, target) {
  const rows = Array.isArray(summary?.accounts) ? summary.accounts : [];
  const matches = rows.filter(row => row.platform === target.platform && row.account_alias === target.key);
  return matches.length === 1 ? matches[0] : null;
}

const targetForRole = (target) => (target?.config && typeof target.config === "object"
  ? target
  : { platform: target?.platform, config: target || {} });

/**
 * Runs today, in the runtime-daily source business day (America/New_York).
 * No verified schedule source exists, so `expected` and `pending` stay null and
 * the read is never more than partial; `done` and the denominator count only
 * scheduled control targets (`observation_role === "active"`). Observation-plane
 * targets own no runtime-daily slot, so absent rows do not degrade coverage,
 * while present failed or incomplete observation rows still surface their gap.
 */
export function runsToday({ targets, summary, businessDate, now }) {
  const source = { source_business_date: businessDate, source_timezone: RUNTIME_DAILY_TIMEZONE };
  targets = targets.filter(target => !hasRetiredRuntime(targetForRole(target).config));
  if (!targets.length) return known({ done: 0, expected: 0, pending: [], ...source }, now, coverage("verified_empty", 0, 0));
  const scheduled = targets.filter(target => isScheduledControlTarget(targetForRole(target)));
  const observation = targets.filter(target => !isScheduledControlTarget(targetForRole(target)));
  if (!summary) return failedRead("read_failed", scheduled.length);
  const scheduledRows = scheduled.map(target => summaryRowFor(summary, target));
  const observationRows = observation.map(target => summaryRowFor(summary, target)).filter(Boolean);
  const coveredScheduled = scheduledRows.filter(runCovered);
  const rows = [...scheduledRows, ...observationRows];
  const failed = rows.reduce((error, row) => runFailure(row, error), null);
  const incomplete = rows.some(row => runRowReadIncomplete(row) || row?.status === "partial");
  if (!coveredScheduled.length) {
    const reason = failed || (incomplete ? "coverage_incomplete" : "source_unavailable");
    return unknown(reason, coverage("unavailable", 0, scheduled.length, [reason]));
  }
  const done = coveredScheduled.reduce((count, row) => count + (row.runs || []).filter(run => utcInstant(run.finished_at) !== null).length, 0);
  const times = coveredScheduled.map(row => utcInstant(row.as_of)).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b));
  const reasons = [
    "not_supported",
    ...(coveredScheduled.length < scheduled.length || incomplete ? ["coverage_incomplete"] : []),
    ...(failed ? [failed] : []),
  ];
  return partial({ done, expected: null, pending: null, ...source }, times[0] ?? null,
    coverage("partial", coveredScheduled.length, scheduled.length, reasons));
}

const SEVERITY = { expired: "critical", 1: "critical", 7: "warning", 30: "info" };

/** Needs-you items from stored sources read here; pending decisions are not read, so the list is partial. */
export function needsYou(credential, now, drift = []) {
  if (!credential.ok && !drift.length) return unknown("read_failed", coverage("unavailable", 0, null, ["read_failed"]));
  const items = credential.ok && credential.item.requires_action ? [{
    id: "credential:ibkr:flex_token",
    kind: "credential_expiring",
    severity: SEVERITY[credential.item.phase] || "warning",
    target_id: null,
    // Dictionary keys: the Desk translates title, detail and action label.
    title: "overview.needs.credential.title",
    detail: credential.item.expiry.status === "known" ? "overview.needs.credential.detail_known" : "overview.needs.credential.detail_unknown",
    action: { label: "overview.needs.credential.action", route: "#/desk/accounts?tab=credentials" },
  }] : [];
  const reasons = credential.ok ? ["not_supported"] : ["not_supported", "read_failed"];
  return partial([...drift.map(driftNeed), ...items], now, coverage("partial", Number(credential.ok), null, reasons));
}

function equityCurve(performance) {
  const equity = performance.equity;
  if (equity.status === "unknown") return equity;
  const value = {
    range: performance.range,
    portfolio: { dates: equity.value.dates, indexed: equity.value.portfolio_indexed },
    drawdown: equity.value.drawdown_ratio,
    history_starts: performance.history.first_date,
    return_basis: performance.return_basis.kind,
  };
  return { ...equity, value };
}

export { projectFleetExecutionMode };

function unavailableOverview({ config, performance, credential, now }) {
  const failed = failedRead(config.reason);
  return {
    snapshot_at: null, freshness: { data_status: "unavailable", age_seconds: null }, reporting_currency: "USD",
    totals: {
      status: "unavailable", excluded_reasons: ["coverage_incomplete"], coverage: failed.coverage,
      fx: { status: "unknown", reason: "not_supported" }, nav: null, day_change: null, drawdown: null,
      gross_exposure_ratio: null, leveraged_etf_exposure_ratio: null,
      runs_today: failed, config_drift: failed, data_age_seconds: null,
    },
    book: failed, equity_curve: equityCurve(performance), needs_you: needsYou(credential, now),
  };
}

function overviewFreshness(targets, facts, now) {
  const shownRows = facts.ok ? targets.map(target => factsRowFor(facts.model, target))
    .filter(row => (row?.data_status === "fresh" || row?.data_status === "stale") && row.binding_status === "bound" && !row.identity_mismatch) : [];
  const includedTimes = shownRows.map(factsObservedAt).filter(Boolean);
  // Freshness qualifies the displayed observations, not whether they aggregate: a
  // mixed-currency cohort or an uninitialized management policy keeps strict totals
  // unavailable while displayed bound facts retain their observed age.
  const fresh = shownRows.length > 0 && includedTimes.length > 0
    ? freshness(includedTimes, { now, ttlSeconds: FACTS_STALE_SECONDS, staleKnown: shownRows.some(row => row.data_status === "stale"), sessionAware: true })
    : { data_status: "unavailable", age_seconds: null };
  return { fresh, snapshot: includedTimes.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null };
}

function bookRuntime(target, configured, runtimeLifecycle, now, runtimeTargets) {
  const rt = runtimeLifecycle === undefined && !hasRetiredRuntime(target.config) ? null : runtimeReadbackProjection(
    { ...target.config, platform: target.platform, key: target.key },
    configured, runtimeLifecycle, now, runtimeTargets,
  );
  const rtObservedAt = rt?.data_status === "ready" ? utcInstant(rt.deployment_observed_at) : null;
  const observedStrategy = rtObservedAt !== null && typeof rt.strategy_profile === "string" && rt.strategy_profile.trim()
    ? {
        status: "known",
        value: {
          profile: rt.strategy_profile.trim(),
          label: displayName("strategies", rt.strategy_profile.trim(), "en", rt.strategy_profile.trim()),
        },
        observed_at: rtObservedAt,
      }
    : legacyUnknown("never_read");
  const observedMode = rtObservedAt !== null && rt.execution_mode
    ? { status: "known", value: rt.execution_mode, observed_at: rtObservedAt }
    : legacyUnknown("not_supported");
  return {
    strategy: observedStrategy,
    mode: observedMode,
    runtime: legacyUnknown("not_supported"),
    ...(rt !== null ? {
      desired_state: rt.desired_state,
      observed_state: rt.observed_state,
      observed_reason: rt.observed_reason,
      execution_mode: rt.execution_mode,
      runtime_enabled: rt.runtime_enabled,
      scheduler_state: rt.scheduler_state,
      deployment_observed_at: rt.deployment_observed_at,
      ttl_seconds: rt.ttl_seconds,
    } : {}),
  };
}

function bookRow(target, configured, inputs) {
  const { facts, historyEnd, members = [], performance, runtimeLifecycle, now, readbacks9a, summary, pilot } = inputs;
  const label = platformLabel(target.platform);
  const usePausedModel = Boolean(facts.pausedModel && facts.quietPausedIds?.has(target.id));
  const row = facts.ok ? factsRowFor(usePausedModel ? facts.pausedModel : facts.model, target) : null;
  const nav = bookNav(row, facts, now);
  const member = historyEnd ? members.find(item => item.target_id === target.id) ?? null : null;
  const { rowReturnBasis, rowDayChange } = bookPerformance(target, performance, nav);
  const brokerAccountType = normalizeBrokerAccountType(row);
  const sharedAccount = facts.sharedAccounts?.get(target.id);
  const resolvedObservationRole = targetObservationRole(target);
  const explicitObservationRole = (typeof target.config?.observation_role === "string" && target.config.observation_role.trim())
    || target.config?.snapshot_only === true
    || resolvedObservationRole !== "active"
    ? resolvedObservationRole
    : isPausedTarget(target, inputs.scope?.registry)
      ? "paused"
      : null;
  return {
    target_id: target.id,
    platform: target.platform,
    platform_label: label,
    ...overviewAccountRef(target.platform, target.config, target.key, label),
    // Configuration is not evidence of the running strategy, mode or runtime;
    // only ready producer observations from runtimeLifecycle populate them.
    ...bookRuntime(target, configured, runtimeLifecycle, now, inputs.runtimeTargets ?? inputs.scope?.registry),
    nav,
    holdings: accountHoldings(row, inputs.groups ?? holdingGroups({})),
    day_change: rowDayChange,
    sparkline_30d: bookSparkline(member, nav, historyEnd),
    drawdown: { ratio: null, limit_ratio: null, state: "unknown" },
    config: readbacks9a
      ? targetConfigFromReadback9a(target, readbacks9a, now)
      : { state: "unknown", drift_count: unknown("not_supported", coverage("unavailable", 0, 1, ["not_supported"])), checked_at: null },
    last_run: hasRetiredRuntime(target.config) ? notSupported() : lastRun(summary, summaryRowFor(summary, target), now),
    return_basis: rowReturnBasis,
    ...(target.platform === "ibkr" && target.key === pilot?.key ? { pilot_stop: pilot.stop } : {}),
    ...(explicitObservationRole !== null ? { observation_role: explicitObservationRole } : {}),
    ...(brokerAccountType !== null ? { broker_account_type: brokerAccountType } : {}),
    ...(sharedAccount ? { shared_account: sharedAccount } : {}),
  };
}

export function overviewProjection(inputs) {
  const { config, facts, credential, summary, businessDate, performance, now, runtimeLifecycle,
    ownerQueueSources, readbacks9a, scope = portfolioScope(config, inputs.runtimeTargets) } = inputs;
  if (!config.ok) return unavailableOverview(inputs);
  const targets = scope.active;
  const quietPausedIds = facts.quietPausedIds ?? (facts.ok && scope.paused?.length
    ? new Set(scope.paused.filter(target => isQuietPausedTarget(target, factsRowFor(facts.model, target), scope.registry)).map(target => target.id))
    : new Set());
  const monitoredTargets = quietPausedIds.size ? scope.active.filter(target => !quietPausedIds.has(target.id)) : scope.active;
  const monitoredConfig = quietPausedIds.size
    ? { ...config, value: { ...config.value, options: optionsForTargets(monitoredTargets) } }
    : scope.activeConfig;
  const configured = configuredAccounts(config.value);
  const dormant = dormantSummary(scope.dormant, facts.dormantModel ?? facts.model, configured, runtimeLifecycle, now, scope.registry, facts.sharedAccounts);
  const { reporting, totals } = overviewTotals({ targets: monitoredTargets, facts: portfolioFacts(scope, facts, quietPausedIds), now });
  const { fresh, snapshot } = overviewFreshness(monitoredTargets, facts, now);
  const rows = targets.map(target => bookRow(target, configured, inputs));
  const book = rows.length ? known(rows, now, coverage("complete", rows.length, rows.length)) : known([], now, coverage("verified_empty", 0, 0));
  const fleetModeSummary = runtimeLifecycle !== undefined
    ? projectFleetExecutionMode({ accounts: configured, voters: configuredAccounts(monitoredConfig.value), snapshot: runtimeLifecycle, now })
    : undefined;
  const ownerQueue12a = ownerQueueSources !== undefined
    ? projectUnifiedOwnerQueue12A({ sources: ownerQueueSources, now })
    : undefined;
  const observedDayChange = portfolioDayChange(totals, reporting, performance);
  return {
    snapshot_at: snapshot,
    freshness: fresh,
    reporting_currency: reporting,
    totals: {
      ...totals,
      day_change: observedDayChange,
      runs_today: runsToday({ targets, summary, businessDate, now }),
      // Aggregate stored, identity-bound readback comparisons when available; otherwise stay not_supported.
      config_drift: overviewConfigDriftFromReadbacks9a(monitoredTargets, readbacks9a, now)
        ?? unknown("not_supported", coverage("unavailable", 0, monitoredTargets.length, ["not_supported"])),
      data_age_seconds: fresh.age_seconds,
    },
    book,
    dormant: dormantRoster(dormant.groups, scope.registry),
    equity_curve: equityCurve(performance),
    needs_you: needsYou(credential, now, dormant.drift),
    ...(fleetModeSummary !== undefined ? { fleet_mode_summary: fleetModeSummary } : {}),
    ...(ownerQueue12a !== undefined ? { owner_queue_12a: ownerQueue12a } : {}),
  };
}

export async function deskOverviewResponse(request, env, deps) {
  return n1Route(request, env, deps, async (url, session, env) => {
    if ([...url.searchParams.keys()].length) throw new DeskError("invalid_query", 400);
    const now = deps.now();
    const config = await readConfig(env, deps);
    const scope = portfolioScope(config, deps.runtimeTargets);
    const facts = await readFactsModel(env, deps, config, now, scope);
    const credential = await readCredential(env, deps);
    const businessDate = zonedDate(now, RUNTIME_DAILY_TIMEZONE);
    let summary = null;
    if (config.ok) {
      const accounts = configuredAccounts(scope.activeConfig.value);
      const read = await readOnce(() => deps.runtimeDay(request, env, accounts, businessDate));
      summary = daySummary(read, accounts);
    }
    const perfConfig = facts.quietPausedIds?.size
      ? { ...config, value: { ...config.value, options: optionsForTargets(scope.active.filter(target => !facts.quietPausedIds.has(target.id))) } }
      : scope.activeConfig;
    const { performance, members, end } = await readPerformanceSources(env, deps, { range: OVERVIEW_RANGE, now, config: perfConfig, facts });
    const auxiliary = config.ok ? await overviewSources({ request, env, session, deps, credential, now }) : {};
    const pilot = await readPilotStop(env, deps, scope.activeConfig);
    return n1Response("overview", {
      time_basis: timeBasis("UTC", [
        ["account_facts", "UTC"], ["account_facts_history", "Asia/Shanghai"], ["runtime_daily", RUNTIME_DAILY_TIMEZONE],
      ]),
      ...overviewProjection({ config, scope, facts, credential, summary, businessDate, performance, now, members, historyEnd: end, ...auxiliary, pilot, groups: holdingGroups(env) }),
    }, { now });
  });
}

export function projectDesk7aOverview({ initialState, session, sessions, valuations, flows, calendarProvider, evaluatedAt } = {}) {
  const list = Array.isArray(sessions) ? sessions : (session ? [session] : undefined);
  const { last, cashflow_7a } = buildCashflow7aSummary({ initialState, sessions: list, valuations, flows, calendarProvider });
  const endDate = last?.period_end_utc?.slice(0, 10) || "2025-01-08";
  const nowMs = Date.parse(evaluatedAt || last?.period_end_utc || "2025-01-08T21:00:00Z");
  const perfProj = performanceProjection({ members: [], range: "ALL", end: endDate, now: nowMs, readable: true });
  const ovProj = overviewProjection({
    config: { ok: false },
    facts: { ok: false },
    credential: { ok: false },
    summary: null,
    businessDate: endDate,
    performance: perfProj,
    now: nowMs,
  });
  return {
    cashflow_7a,
    n1_envelope: {
      ok: true,
      schema_version: "qsl.desk.overview.v2",
      generated_at: utcInstant(new Date(nowMs)),
      time_basis: timeBasis("UTC", [
        ["account_facts", "UTC"], ["account_facts_history", "Asia/Shanghai"], ["runtime_daily", RUNTIME_DAILY_TIMEZONE],
      ]),
      ...ovProj,
      cashflow_7a,
    },
  };
}

async function overviewSources({ request, env, session, deps, credential, now }) {
  const result = {};
  if (typeof deps.runtimeLifecycle === "function") {
    const lc = await readOnce(() => deps.runtimeLifecycle(env));
    result.runtimeLifecycle = lc.ok && lc.value && typeof lc.value === "object"
      ? lc.value
      : { targets: null, errors: [lc.reason === "kv_daily_limit" ? lc.reason : "runtime_source_read_failed"] };
  }
  if (typeof deps.ownerQueueSources === "function") {
    const q = await readOnce(() => deps.ownerQueueSources(request, env, { credential, now }));
    result.ownerQueueSources = q.ok && q.value && typeof q.value === "object"
      ? q.value
      : { owner_decisions: null, promotion_applications: null, reconciliation_recovery: null, credential_maintenance: null };
  }
  if (typeof deps.readbacks9a === "function") {
    const rb = await readOnce(() => deps.readbacks9a(request, env, session));
    result.readbacks9a = rb.ok && rb.value && typeof rb.value === "object" ? rb.value : null;
  }
  return result;
}

// Read the durable stop independently of the compatibility role and its KV fallback.
async function readPilotStop(env, deps, config) {
  const key = env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY;
  const entry = key && config.ok && config.value.options.ibkr?.find(item => item.key === key);
  if (!entry) return null;
  const result = await readOnce(() => deps.command(env, {
    action: "runtime_control_pilot_read", platform: "ibkr", key, target_id: `ibkr/${entry.target_name}`, stop_only: true,
  }));
  const stop = result.ok && result.value?.ok ? result.value.stop : null;
  return { key, stop: stop ? { halted: stop.halted, stop_revision: stop.stop_revision, reason: stop.reason } : null };
}

function portfolioDayChange(totals, reporting, performance) {
  // Only fall back to unadjusted observed portfolio day_change when strict TWR equity is unavailable,
  // so a cash-flow-adjusted TWR portfolio never sits next to an unadjusted NAV change figure.
  return totals.day_change
    ?? (reporting === "USD" && performance?.equity?.status === "unknown"
      ? (performance?.observed_curves?.portfolio?.day_change ?? null)
      : null);
}

// Standalone callers may supply an inventory-wide model without the original
// bindings. Never reuse its total across scopes or infer physical identities.
function portfolioFacts(scope, facts, quietPausedIds = new Set()) {
  if (!facts.ok || !facts.model.totals) return facts;
  const extraDormant = !facts.dormantModel && scope.dormant.some(target => factsRowFor(facts.model, target));
  const extraPaused = !facts.pausedModel && scope.active.some(target => quietPausedIds.has(target.id) && factsRowFor(facts.model, target));
  if (!extraDormant && !extraPaused) return facts;
  return { ...facts, model: { ...facts.model, totals: null } };
}

function bookPerformance(target, performance, nav) {
  const observedCurveRow = performance?.observed_curves?.by_target?.[target.id] ?? null;
  const rowReturnBasis = performance?.return_basis?.per_target?.[target.id] ?? "unavailable";
  const rowDayChange = rowReturnBasis === "nav_change_unadjusted"
    && observedCurveRow?.day_change
    && nav.status !== "unknown"
    && observedCurveRow.day_change.currency === nav.currency
    ? observedCurveRow.day_change
    : null;
  return { rowReturnBasis, rowDayChange };
}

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
import { isPlatformPaperAccountId } from "../../platform_adapters.js";
import { displayName } from "../../display_names.js";
import {
  FACTS_STALE_SECONDS, factsObservedAt, factsRowFor, overviewAccountRef, overviewConfigDriftFromReadbacks9a,
  platformLabel, readConfig, readCredential, readFactsModel, targetConfigFromReadback9a,
} from "./accounts.js";
import { DeskError } from "./http.js";
import { performanceProjection, readPerformanceSources } from "./performance.js";
import { isScheduledControlTarget, readbackTargets, targetObservationRole } from "./readback.js";
import { runtimeReadbackProjection } from "../console_api/runtime_readback.js";
import { projectUnifiedOwnerQueue12A } from "../console_api/inbox.js";
import { configuredAccounts, projectFleetExecutionMode, runRowReadIncomplete, tapeOutcome } from "./ribbon.js";
import {
  addDays, coverage, freshness, known, n1Response, n1Route, notSupported, partial, readOnce, stale, timeBasis, unknown, utcInstant, zonedDate,
} from "./n1.js";
import { buildCashflow7aSummary } from "../sizing_unit/twr_ledger.js";

const OVERVIEW_RANGE = "6M";
const nonPaper = (target, row) => target.config?.broker_environment !== "paper" && target.config?.account_scope !== "paper"
  && row?.broker_environment !== "paper" && row?.account_scope !== "paper";
const legacyUnknown = (reason) => ({ status: "unknown", reason });
const RUN_COVERED = new Set(["ok", "stale"]);
// A stale record still counts only when its source coverage is complete.
const runCovered = (row) => Boolean(row) && RUN_COVERED.has(row.status) && row.completeness === "complete";
const SPARK_DAYS = 30;
// Same decimal text as the v2 schema; anything else (exponent, padding) fails closed.
const AMOUNT_TEXT = /^-?(0|[1-9]\d*)(\.\d+)?$/;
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

/** v1 Nav from one stored snapshot; several balances or a missing one stay unknown. */
export function bookNav(row, facts, now) {
  if (!facts.ok) return legacyUnknown("read_failed");
  if (!row) return legacyUnknown("source_unavailable");
  if (row.binding_status !== "bound" || row.identity_mismatch) return legacyUnknown("identity_unverified");
  const at = factsObservedAt(row);
  if (at === null) return legacyUnknown("source_unavailable");
  const balances = Array.isArray(row.balances) ? row.balances : [];
  if (balances.length !== 1 || typeof balances[0].net_assets !== "string" || typeof balances[0].currency !== "string") {
    return legacyUnknown("not_supported");
  }
  const { currency, net_assets: amount } = balances[0];
  const base = { currency, amount, usd: currency === "USD" ? amount : null, observed_at: at };
  if (row.data_status === "stale") {
    return { status: "stale", ...base, age_seconds: Math.max(0, Math.floor((Number(now) - Date.parse(at)) / 1000)) };
  }
  return { status: "known", ...base };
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
  if (!summary) return unknown("read_failed", coverage("unavailable", 0, 1, ["read_failed"]));
  if (!runCovered(summaryRow)) {
    if (runRowReadIncomplete(summaryRow)) {
      // A partial read carries no age, so a stale incomplete record names only its coverage gap.
      const latest = summaryRow.status === "partial" ? latestFinishedRun(summaryRow) : null;
      return latest
        ? partial({ at: latest.at, outcome: tapeOutcome(latest.run) }, summaryRow.as_of, coverage("partial", 0, 1, ["coverage_incomplete"]))
        : unknown("coverage_incomplete", coverage("unavailable", 0, 1, ["coverage_incomplete"]));
    }
    const reason = summaryRow?.status === "read_failed" ? "read_failed" : "source_unavailable";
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
  if (!targets.length) return known({ done: 0, expected: 0, pending: [], ...source }, now, coverage("verified_empty", 0, 0));
  const scheduled = targets.filter(target => isScheduledControlTarget(targetForRole(target)));
  const observation = targets.filter(target => !isScheduledControlTarget(targetForRole(target)));
  if (!summary) return unknown("read_failed", coverage("unavailable", 0, scheduled.length, ["read_failed"]));
  const scheduledRows = scheduled.map(target => summaryRowFor(summary, target));
  const observationRows = observation.map(target => summaryRowFor(summary, target)).filter(Boolean);
  const coveredScheduled = scheduledRows.filter(runCovered);
  const failed = [...scheduledRows, ...observationRows].some(row => row?.status === "read_failed");
  const incomplete = [...scheduledRows, ...observationRows].some(row => runRowReadIncomplete(row) || row?.status === "partial");
  if (!scheduled.length) {
    const reason = failed ? "read_failed" : incomplete ? "coverage_incomplete" : "source_unavailable";
    return unknown(reason, coverage("unavailable", 0, 0, [reason]));
  }
  if (!coveredScheduled.length) {
    // A failed read stays a failure; records that were read but are incomplete are a
    // coverage gap; neither is a missing source.
    const reason = failed ? "read_failed" : incomplete ? "coverage_incomplete" : "source_unavailable";
    return unknown(reason, coverage("unavailable", 0, scheduled.length, [reason]));
  }
  const done = coveredScheduled.reduce((count, row) => count + (row.runs || []).filter(run => utcInstant(run.finished_at) !== null).length, 0);
  const times = coveredScheduled.map(row => utcInstant(row.as_of)).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b));
  const reasons = [
    "not_supported",
    ...(coveredScheduled.length < scheduled.length || incomplete ? ["coverage_incomplete"] : []),
    ...(failed ? ["read_failed"] : []),
  ];
  return partial({ done, expected: null, pending: null, ...source }, times[0] ?? null,
    coverage("partial", coveredScheduled.length, scheduled.length, reasons));
}

const EXCLUDED = {
  physical_identity_unverified: "physical_identity_unverified",
  coverage_incomplete: "coverage_incomplete",
  duplicate_account_mapping: "coverage_incomplete",
  no_non_paper_accounts: "no_non_paper_accounts",
  // The management cohort reasons map onto the frozen Desk vocabulary.
  management_status_unknown: "coverage_incomplete",
  no_managed_non_paper_accounts: "no_non_paper_accounts",
};

// Under a management-aware model the live cohort is the known-managed
// non-paper accounts; a model built without a cohort keeps the older scope.
const managedLive = (model, target) => {
  const row = factsRowFor(model, target);
  return row?.management_disposition !== undefined
    ? row.management_disposition === "managed"
    : (row?.management_status === "managed" && row.evidence_state === "known");
};
const managementAware = facts => facts.ok && typeof facts.model?.asset_coverage?.management_scope === "string";

/** Non-paper cohort size and how many of its members carry a fresh, bound stored observation. */
function cohortObservations({ targets, facts }) {
  const cohort = targets.filter(target => nonPaper(target, facts.ok ? factsRowFor(facts.model, target) : null)
    && (!managementAware(facts) || managedLive(facts.model, target)));
  const included = facts.ok ? cohort.filter(target => {
    const row = factsRowFor(facts.model, target);
    return row?.binding_status === "bound" && row.data_status === "fresh" && factsObservedAt(row) !== null;
  }).length : 0;
  return { total: cohort.length, included };
}

/** Parse a validated decimal string to fixed-scale BigInt (6 fractional digits). */
function decimalToMicros(text) {
  const neg = text.startsWith("-");
  const body = neg ? text.slice(1) : text;
  const [whole, frac = ""] = body.split(".");
  const padded = (frac + "000000").slice(0, 6);
  const val = BigInt(whole) * 1000000n + BigInt(padded);
  return neg ? -val : val;
}

function microsToDecimal(val) {
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const whole = abs / 1000000n;
  const frac = String(abs % 1000000n).padStart(6, "0").replace(/0+$/, "");
  const formatted = frac.length >= 2 ? `${whole}.${frac}` : `${whole}.${frac.padEnd(2, "0")}`;
  return neg ? `-${formatted}` : formatted;
}

const SAFE_OBSERVED_LIVE_REASONS = new Set([
  "coverage_incomplete",
  "fx_unavailable",
  "mixed_currency",
  "management_status_unknown",
]);

function physicalIdentityKey(target, row) {
  if (typeof row?.physical_account_key === "string" && row.physical_account_key) return `${target.platform}:key:${row.physical_account_key}`;
  if (typeof row?.broker_account_hash === "string" && row.broker_account_hash) return `${target.platform}:hash:${row.broker_account_hash}`;
  if (typeof row?.broker_account_id === "string" && row.broker_account_id) return `${target.platform}:id:${row.broker_account_id}`;
  if (Array.isArray(row?.account_ids) && row.account_ids.length === 1 && typeof row.account_ids[0] === "string" && row.account_ids[0]) {
    return `${target.platform}:id:${row.account_ids[0]}`;
  }
  if (typeof row?.source_binding_id === "string" && row.source_binding_id) return `${target.platform}:binding:${row.source_binding_id}`;
  return target.id;
}

const isPaperAccountSelector = (target, row) => {
  const sel = String(target.config?.account_selector ?? "").trim();
  if (isPlatformPaperAccountId(target.platform, sel)) return true;
  return Array.isArray(row?.account_ids)
    && row.account_ids.some(id => isPlatformPaperAccountId(target.platform, String(id)));
};

const EXCLUDED_MANAGEMENT_DISPOSITIONS = new Set(["disabled", "not_under_management", "paper"]);
const EXCLUDED_MANAGEMENT_STATUSES = new Set(["management_disabled", "not_under_management", "paper"]);

/**
 * Authoritative partial/multi-currency observed live breakdown for the Hero when strict
 * full-cohort `totals.nav` is null. Fail-closed behind an explicit benign-reason allowlist;
 * enforces row-level `aggregation_status` (`conflict`/`unverified` fail closed, `duplicate`
 * skipped), excludes paper & disabled/not-under-management rows, and deduplicates by verified
 * physical account ID (known > stale > unknown) before summing.
 */
function observedLiveBreakdown({ targets, facts, now, aggregate }) {
  const isMixedCurrency = aggregate?.status === "by_currency" && Array.isArray(aggregate.by_currency) && aggregate.by_currency.length > 1;
  const reason = aggregate?.reason ?? null;
  if (!facts.ok) return null;
  if (reason !== null ? !SAFE_OBSERVED_LIVE_REASONS.has(reason) : !isMixedCurrency) return null;
  const explicitlyExcluded = row => EXCLUDED_MANAGEMENT_DISPOSITIONS.has(row?.management_disposition)
    || EXCLUDED_MANAGEMENT_STATUSES.has(row?.management_status);
  const cohort = targets.filter(target => {
    const row = factsRowFor(facts.model, target);
    if (!nonPaper(target, row) || isPaperAccountSelector(target, row)) return false;
    if (!managementAware(facts)) return !explicitlyExcluded(row);
    if (reason === "management_status_unknown") return !explicitlyExcluded(row);
    return managedLive(facts.model, target);
  });
  if (!cohort.length) return null;
  const navRank = nav => (nav.status === "known" ? 2 : nav.status === "stale" ? 1 : 0);
  const deduped = new Map();
  for (const target of cohort) {
    const row = factsRowFor(facts.model, target);
    if (row?.aggregation_status === "conflict") return null;
    if (row?.aggregation_status === "duplicate") continue;
    const nav = bookNav(row, facts, now);
    if ((nav.status === "known" || nav.status === "stale") && row?.aggregation_status === "unverified") return null;
    const key = physicalIdentityKey(target, row);
    const prev = deduped.get(key);
    if (!prev || navRank(nav) > navRank(prev.nav)) {
      deduped.set(key, { nav });
    }
  }
  const sumsByCurrency = new Map();
  let included = 0;
  let hasStale = false;
  for (const { nav } of deduped.values()) {
    if (nav.status !== "known" && nav.status !== "stale") continue;
    if (!AMOUNT_TEXT.test(nav.amount)) return null;
    const prev = sumsByCurrency.get(nav.currency) ?? 0n;
    sumsByCurrency.set(nav.currency, prev + decimalToMicros(nav.amount));
    included += 1;
    if (nav.status === "stale") hasStale = true;
  }
  if (included === 0) return null;
  const by_currency = [...sumsByCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, micros]) => ({ currency, amount: microsToDecimal(micros) }));
  return { by_currency, included, eligible: deduped.size, has_stale: hasStale };
}

/**
 * Strict full-cohort `totals.nav` (no server FX and no partial sums), plus an optional
 * fail-closed `totals.observed_live` per-currency breakdown for partial/multi-currency cohorts.
 */
export function overviewTotals({ targets, facts, now }) {
  const { total, included } = cohortObservations({ targets, facts });
  const base = {
    fx: { status: "unknown", reason: "not_supported" },
    nav: null, day_change: null, drawdown: null, gross_exposure_ratio: null, leveraged_etf_exposure_ratio: null,
  };
  if (!facts.ok) {
    return { reporting: "USD", totals: { ...base, status: "unavailable", excluded_reasons: ["coverage_incomplete"],
      coverage: coverage("unavailable", 0, total || null, ["read_failed"]) } };
  }
  const aggregate = facts.model.totals || { status: "unavailable", reason: "coverage_incomplete", by_currency: [] };
  // Unknown management membership keeps strict totals.nav null; observed_live still surfaces bound live rows.
  if (aggregate.reason === "management_status_unknown") {
    const observed_live = observedLiveBreakdown({ targets, facts, now, aggregate });
    return { reporting: "USD", totals: { ...base, ...(observed_live ? { observed_live } : {}), status: "unavailable",
      excluded_reasons: ["coverage_incomplete"],
      coverage: coverage("unavailable", 0, total || null, ["coverage_incomplete"]) } };
  }
  if (aggregate.status === "by_currency" && aggregate.by_currency.length === 1 && included === total && total > 0) {
    return { reporting: aggregate.by_currency[0].currency, totals: { ...base, status: "complete", excluded_reasons: [],
      nav: aggregate.by_currency[0].net_assets, coverage: coverage("complete", included, total) } };
  }
  const observed_live = observedLiveBreakdown({ targets, facts, now, aggregate });
  const observedField = observed_live ? { observed_live } : {};
  if (aggregate.status === "by_currency" && aggregate.by_currency.length > 1) {
    // Display-only USD convention: no converted value is claimed.
    return { reporting: "USD", totals: { ...base, ...observedField, status: "unavailable", excluded_reasons: ["fx_unavailable"],
      coverage: coverage("unavailable", 0, total, ["mixed_currency"]) } };
  }
  if (total === 0) {
    return { reporting: "USD", totals: { ...base, status: "unavailable", excluded_reasons: ["no_non_paper_accounts"],
      coverage: coverage("verified_empty", 0, 0) } };
  }
  const excluded = EXCLUDED[aggregate.reason] || "coverage_incomplete";
  return { reporting: "USD", totals: { ...base, ...observedField, status: included > 0 ? "partial" : "unavailable", excluded_reasons: [excluded],
    coverage: coverage(included > 0 ? "partial" : "unavailable", included, total,
      [excluded === "physical_identity_unverified" ? "identity_unverified" : "coverage_incomplete"]) } };
}

const SEVERITY = { expired: "critical", 1: "critical", 7: "warning", 30: "info" };

/** Needs-you items from stored sources read here; pending decisions are not read, so the list is partial. */
export function needsYou(credential, now) {
  if (!credential.ok) return unknown("read_failed", coverage("unavailable", 0, null, ["read_failed"]));
  const items = credential.item.requires_action ? [{
    id: "credential:ibkr:flex_token",
    kind: "credential_expiring",
    severity: SEVERITY[credential.item.phase] || "warning",
    target_id: null,
    // Dictionary keys: the Desk translates title, detail and action label.
    title: "overview.needs.credential.title",
    detail: credential.item.expiry.status === "known" ? "overview.needs.credential.detail_known" : "overview.needs.credential.detail_unknown",
    action: { label: "overview.needs.credential.action", route: "#/desk/accounts?tab=credentials" },
  }] : [];
  return partial(items, now, coverage("partial", 1, null, ["not_supported"]));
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

export function overviewProjection({ config, facts, credential, summary, businessDate, performance, now, members = [], historyEnd = null, runtimeLifecycle = undefined, ownerQueueSources = undefined, readbacks9a = null, pilot = null }) {
  if (!config.ok) {
    const failed = unknown("read_failed", coverage("unavailable", 0, null, ["read_failed"]));
    return {
      snapshot_at: null, freshness: { data_status: "unavailable", age_seconds: null }, reporting_currency: "USD",
      totals: {
        status: "unavailable", excluded_reasons: ["coverage_incomplete"], coverage: coverage("unavailable", 0, null, ["read_failed"]),
        fx: { status: "unknown", reason: "not_supported" }, nav: null, day_change: null, drawdown: null,
        gross_exposure_ratio: null, leveraged_etf_exposure_ratio: null,
        runs_today: failed, config_drift: failed, data_age_seconds: null,
      },
      book: failed, equity_curve: equityCurve(performance), needs_you: needsYou(credential, now),
    };
  }
  const targets = readbackTargets(config.value);
  const configured = configuredAccounts(config.value);
  const { reporting, totals } = overviewTotals({ targets, facts, now });
  const shownRows = facts.ok ? targets.map(target => factsRowFor(facts.model, target))
    .filter(row => (row?.data_status === "fresh" || row?.data_status === "stale") && row.binding_status === "bound" && !row.identity_mismatch) : [];
  const includedTimes = shownRows.map(factsObservedAt).filter(Boolean);
  // Freshness qualifies the displayed observations, not whether they aggregate: a
  // mixed-currency cohort or an uninitialized management policy keeps strict totals
  // unavailable while displayed bound facts retain their observed age.
  const fresh = shownRows.length > 0 && includedTimes.length > 0
    ? freshness(includedTimes, { now, ttlSeconds: FACTS_STALE_SECONDS, staleKnown: shownRows.some(row => row.data_status === "stale"), sessionAware: true })
    : { data_status: "unavailable", age_seconds: null };
  const rows = targets.map(target => {
    const label = platformLabel(target.platform);
    const row = facts.ok ? factsRowFor(facts.model, target) : null;
    const nav = bookNav(row, facts, now);
    const member = historyEnd ? members.find(item => item.target_id === target.id) ?? null : null;
    const rt = runtimeLifecycle !== undefined
      ? runtimeReadbackProjection(
          { platform: target.platform, key: target.key, runtime_status_target_id: target.config?.runtime_status_target_id || null },
          configured,
          runtimeLifecycle,
          now,
        )
      : null;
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
    const observedCurveRow = performance?.observed_curves?.by_target?.[target.id] ?? null;
    const rowReturnBasis = performance?.return_basis?.per_target?.[target.id] ?? "unavailable";
    const rowDayChange = rowReturnBasis === "nav_change_unadjusted"
      && observedCurveRow?.day_change
      && nav.status !== "unknown"
      && observedCurveRow.day_change.currency === nav.currency
      ? observedCurveRow.day_change
      : null;
    const brokerAccountType = normalizeBrokerAccountType(row);
    const resolvedObservationRole = targetObservationRole(target);
    const explicitObservationRole = (typeof target.config?.observation_role === "string" && target.config.observation_role.trim())
      || target.config?.snapshot_only === true
      || resolvedObservationRole !== "active"
      ? resolvedObservationRole
      : null;
    return {
      target_id: target.id,
      platform: target.platform,
      platform_label: label,
      ...overviewAccountRef(target.platform, target.config, target.key, label),
      // Configuration is not evidence of the running strategy, mode or runtime;
      // only ready producer observations from runtimeLifecycle populate them.
      strategy: observedStrategy,
      mode: observedMode,
      runtime: legacyUnknown("not_supported"),
      nav,
      day_change: rowDayChange,
      sparkline_30d: bookSparkline(member, nav, historyEnd),
      drawdown: { ratio: null, limit_ratio: null, state: "unknown" },
      config: readbacks9a
        ? targetConfigFromReadback9a(target, readbacks9a, now)
        : { state: "unknown", drift_count: unknown("not_supported", coverage("unavailable", 0, 1, ["not_supported"])), checked_at: null },
      last_run: lastRun(summary, summaryRowFor(summary, target), now),
      return_basis: rowReturnBasis,
      ...(target.platform === "ibkr" && target.key === pilot?.key ? { pilot_stop: pilot.stop } : {}),
      ...(explicitObservationRole !== null ? { observation_role: explicitObservationRole } : {}),
      ...(brokerAccountType !== null ? { broker_account_type: brokerAccountType } : {}),
      ...(rt !== null ? {
        execution_mode: rt.execution_mode,
        runtime_enabled: rt.runtime_enabled,
        scheduler_state: rt.scheduler_state,
        deployment_observed_at: rt.deployment_observed_at,
        ttl_seconds: rt.ttl_seconds,
      } : {}),
    };
  });
  const book = rows.length ? known(rows, now, coverage("complete", rows.length, rows.length)) : known([], now, coverage("verified_empty", 0, 0));
  const fleetModeSummary = runtimeLifecycle !== undefined
    ? projectFleetExecutionMode({ accounts: configured, snapshot: runtimeLifecycle, now })
    : undefined;
  const ownerQueue12a = ownerQueueSources !== undefined
    ? projectUnifiedOwnerQueue12A({ sources: ownerQueueSources, now })
    : undefined;
  // Only fall back to unadjusted observed portfolio day_change when strict TWR equity is unavailable,
  // so a cash-flow-adjusted TWR portfolio never sits next to an unadjusted NAV change figure.
  const observedDayChange = totals.day_change
    ?? (reporting === "USD" && performance?.equity?.status === "unknown"
      ? (performance?.observed_curves?.portfolio?.day_change ?? null)
      : null);
  return {
    snapshot_at: includedTimes.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null,
    freshness: fresh,
    reporting_currency: reporting,
    totals: {
      ...totals,
      day_change: observedDayChange,
      runs_today: runsToday({ targets, summary, businessDate, now }),
      // Aggregate stored, identity-bound readback comparisons when available; otherwise stay not_supported.
      config_drift: overviewConfigDriftFromReadbacks9a(targets, readbacks9a, now)
        ?? unknown("not_supported", coverage("unavailable", 0, targets.length, ["not_supported"])),
      data_age_seconds: fresh.age_seconds,
    },
    book,
    equity_curve: equityCurve(performance),
    needs_you: needsYou(credential, now),
    ...(fleetModeSummary !== undefined ? { fleet_mode_summary: fleetModeSummary } : {}),
    ...(ownerQueue12a !== undefined ? { owner_queue_12a: ownerQueue12a } : {}),
  };
}

export async function deskOverviewResponse(request, env, deps) {
  return n1Route(request, env, deps, async (url, session) => {
    if ([...url.searchParams.keys()].length) throw new DeskError("invalid_query", 400);
    const now = deps.now();
    const config = await readConfig(env, deps);
    const facts = await readFactsModel(env, deps, config, now);
    const credential = await readCredential(env, deps);
    const businessDate = zonedDate(now, RUNTIME_DAILY_TIMEZONE);
    let summary = null;
    if (config.ok) {
      const read = await readOnce(() => deps.runtimeDay(request, env, configuredAccounts(config.value), businessDate));
      summary = read.ok && read.value && Array.isArray(read.value.accounts) ? read.value : null;
    }
    const { performance, members, end } = await readPerformanceSources(env, deps, { range: OVERVIEW_RANGE, now, config, facts });
    let runtimeLifecycle;
    let ownerQueueSources;
    let readbacks9a = null;
    if (config.ok) {
      if (typeof deps.runtimeLifecycle === "function") {
        const lc = await readOnce(() => deps.runtimeLifecycle(env));
        runtimeLifecycle = lc.ok && lc.value && typeof lc.value === "object"
          ? lc.value
          : { targets: null, errors: ["runtime_source_read_failed"] };
      }
      if (typeof deps.ownerQueueSources === "function") {
        const q = await readOnce(() => deps.ownerQueueSources(request, env, { credential, now }));
        ownerQueueSources = q.ok && q.value && typeof q.value === "object"
          ? q.value
          : { owner_decisions: null, promotion_applications: null, reconciliation_recovery: null, credential_maintenance: null };
      }
      if (typeof deps.readbacks9a === "function") {
        const rb = await readOnce(() => deps.readbacks9a(request, env, session));
        readbacks9a = rb.ok && rb.value && typeof rb.value === "object" ? rb.value : null;
      }
    }
    // Read the durable stop independently of the compatibility role and its KV fallback.
    const key = env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY;
    const entry = key && config.ok && config.value.options.ibkr?.find(item => item.key === key);
    let pilot = null;
    if (entry) {
      const result = await readOnce(() => deps.command(env, {
        action: "runtime_control_pilot_read", platform: "ibkr", key, target_id: `ibkr/${entry.target_name}`, stop_only: true,
      }));
      const stop = result.ok && result.value?.ok ? result.value.stop : null;
      pilot = { key, stop: stop ? { halted: stop.halted, stop_revision: stop.stop_revision, reason: stop.reason } : null };
    }
    return n1Response("overview", {
      time_basis: timeBasis("UTC", [
        ["account_facts", "UTC"], ["account_facts_history", "Asia/Shanghai"], ["runtime_daily", RUNTIME_DAILY_TIMEZONE],
      ]),
      ...overviewProjection({ config, facts, credential, summary, businessDate, performance, now, members, historyEnd: end, runtimeLifecycle, ownerQueueSources, readbacks9a, pilot }),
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

// N1 §4.B: GET /api/desk/ribbon[?date=YYYY-MM-DD] (qsl.desk.ribbon.v2).
//
// The ribbon date is a UTC day, a Desk display slice only. Runs come from the
// existing stored runtime-daily records, whose business day stays
// America/New_York; a UTC day spans at most two NY business days, and only
// those are read. Tape entries are placed by their stored instant. Nothing
// here triggers a collection, readback job or provider request.
//
// Activity → tape mapping (docs/desk-n1-read-projection-contract.md):
//   finished_at instant present → state "done", otherwise "unknown";
//   runtimeDailyRunIssue(run) === "failure" → outcome "error";
//   unconfirmed runs → outcome null (never "filled" from a transport acceptance);
//   confirmed "filled" → "filled"; confirmed no_submission/no_signal/no_rebalance → "no_op".
import { runtimeDailyRunIssue, RUNTIME_DAILY_TIMEZONE } from "../../runtime_daily_contract.js";
import { runtimeReadbackProjection } from "../console_api/runtime_readback.js";
import { projectSessionClosureLabel, resolveNextTradingDate, resolveSession } from "../market_sessions/xnys_calendar.js";
import { DeskError } from "./http.js";
import { isScheduledControlTarget, readbackTargets } from "./readback.js";
import {
  coverage, freshness, known, n1Response, n1Route, notSupported, partial, readOnce, stale, timeBasis,
  unknown, utcDay, utcInstant, validDate, zonedDate,
} from "./n1.js";

const LABELS = { ibkr: "IBKR", schwab: "Schwab", longbridge: "LongBridge", binance: "Binance", firstrade: "Firstrade" };
const TAPE_LIMIT = 100;
export const RIBBON_STALE_SECONDS = 36 * 60 * 60;
const NO_OP = new Set(["no_submission", "no_signal", "no_rebalance"]);

export function platformLabel(platform) {
  return LABELS[platform] || platform.charAt(0).toUpperCase() + platform.slice(1);
}

/** Configured accounts in the shape the existing runtime-daily reader expects. */
export function configuredAccounts(config) {
  return readbackTargets(config).map(target => ({ ...target.config, platform: target.platform, key: target.key, target_id: target.id }));
}

/** The NY business dates a UTC day can overlap, oldest first, never beyond NY today. */
export function ribbonBusinessDates(date, now) {
  const first = zonedDate(Date.parse(`${date}T00:00:00Z`), RUNTIME_DAILY_TIMEZONE);
  const last = zonedDate(Date.parse(`${date}T23:59:59Z`), RUNTIME_DAILY_TIMEZONE);
  const today = zonedDate(now, RUNTIME_DAILY_TIMEZONE);
  return [...new Set([first, last])].filter(day => day <= today);
}

export function tapeOutcome(run) {
  const issue = runtimeDailyRunIssue(run);
  if (issue === "failure") return "error";
  if (issue !== null) return null;
  if (run.activity === "filled") return "filled";
  return NO_OP.has(run.activity) ? "no_op" : null;
}

/**
 * Fully read stored record: fresh or stale, but always complete. A missing record is
 * never coverage, on a weekend too: a weekend does not prove no stored or manual run.
 */
export function runRowCovered(row) {
  return ["ok", "stale"].includes(row?.status) && row.completeness === "complete";
}

/**
 * A stored record that was actually read (it carries its own observation instant) but
 * is incomplete. Its finished runs are a verified subset; it is a coverage gap, not an
 * unavailable source. A missing record or an unread conflicting binding is neither.
 */
export function runRowReadIncomplete(row) {
  return ["partial", "stale"].includes(row?.status) && row.completeness === "incomplete" && utcInstant(row.as_of) !== null;
}


/**
 * Pure tape projection. `days` holds one stored-reader summary per business date
 * (null when that read failed). Coverage counts scheduled control accounts whose
 * every relevant business day was read completely; observation-only targets may
 * still contribute their stored runs to the timeline.
 */
export function ribbonTape({ days, accounts, date, readAt }) {
  // Observation-only targets still render their stored runs, but they own no
  // runtime-daily slot: only active control targets enter the coverage denominator.
  const scheduled = accounts.filter(account => isScheduledControlTarget({ platform: account.platform, config: account }));
  const total = scheduled.length;
  if (!days.length) {
    // The UTC day has not reached any NY business day yet: nothing can have run.
    return { tape: known([], readAt, coverage("verified_empty", total, total)), observed: [], stale: false };
  }
  const entries = [];
  const observed = [];
  let anyStale = false;
  let anyFailure = false;
  let anyIncomplete = false;
  let missingAsOf = false;
  let undated = false;
  const scheduledIds = new Set(scheduled.map(account => account.target_id));
  const coveredAccounts = new Set(scheduledIds);
  for (const day of days) {
    if (!day.summary) {
      anyFailure = true;
      coveredAccounts.clear();
      continue;
    }
    for (const account of accounts) {
      const controls = scheduledIds.has(account.target_id);
      const row = (day.summary.accounts || []).find(item => item.platform === account.platform && item.account_alias === account.key);
      // Observation-only/paused targets own no runtime-daily schedule slot, so
      // an absent summary row is expected and only active control targets lose
      // coverage when absent; any present failed/incomplete/undated observation
      // row still degrades the tape below.
      if (!row) { if (controls) coveredAccounts.delete(account.target_id); continue; }
      // Any failed or incomplete read leaves stored run counts incomplete, observed targets included.
      if (row.status === "read_failed") anyFailure = true;
      if (runRowReadIncomplete(row) || row.status === "partial") anyIncomplete = true;
      if (controls && !runRowCovered(row)) coveredAccounts.delete(account.target_id);
      // A displayed run from a stale source is stale even when the target is only observed.
      if (row.status === "stale") anyStale = true;
      // Every record that was read keeps its own stored observation, stale incomplete ones too.
      if (runRowCovered(row) || runRowReadIncomplete(row) || row.status === "partial") {
        if (utcInstant(row.as_of) !== null) observed.push(row.as_of);
        else missingAsOf = true;
      }
      for (const run of Array.isArray(row.runs) ? row.runs : []) {
        const at = utcInstant(run.started_at);
        // An undated run is not silently dropped: it keeps the read's time basis unavailable.
        if (at === null) { undated = true; continue; }
        if (at.slice(0, 10) !== date) continue;
        const done = utcInstant(run.finished_at) !== null;
        entries.push({
          id: `${account.target_id}#${String(run.id ?? "").slice(0, 80)}`,
          at,
          target_id: account.target_id,
          label: platformLabel(account.platform),
          kind: "runtime_run",
          outcome: done ? tapeOutcome(run) : null,
          outcome_detail: null,
          state: done ? "done" : "unknown",
          source_business_date: day.date,
          source_timezone: RUNTIME_DAILY_TIMEZONE,
        });
      }
    }
  }
  // Normalized instants keep nonzero milliseconds, so order by epoch time, not string;
  // the entry id breaks only an exact tie.
  entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  const truncated = entries.length > TAPE_LIMIT;
  const value = truncated ? entries.slice(-TAPE_LIMIT) : entries;
  const included = coveredAccounts.size;
  const reasons = [];
  if (included < total) reasons.push(anyFailure ? "read_failed" : "coverage_incomplete");
  else if (anyFailure) reasons.push("read_failed");
  if (anyIncomplete && !reasons.includes("coverage_incomplete")) reasons.push("coverage_incomplete");
  if (undated || missingAsOf) reasons.push("time_basis_unavailable");
  if (truncated && !reasons.includes("coverage_incomplete")) reasons.push("coverage_incomplete");
  // The request time is never an observation: without a stored instant the read has no time basis.
  const observedAt = observed.map(utcInstant).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  if (total === 0) {
    // No scheduled control target: the denominator is complete at zero, while any
    // observation-only rows may still contribute their stored runs to the timeline.
    if (!value.length) {
      if (anyFailure) {
        return { tape: unknown("read_failed", coverage("unavailable", 0, 0, reasons)), observed, stale: anyStale };
      }
      if (anyIncomplete) {
        return { tape: unknown("coverage_incomplete", coverage("unavailable", 0, 0, reasons)), observed, stale: anyStale };
      }
      if (undated || missingAsOf) {
        // An undated run or a read row missing as_of has no valid observation instant.
        return { tape: unknown("time_basis_unavailable", coverage("unavailable", 0, 0, reasons)),
          observed, stale: anyStale };
      }
      const emptyCover = coverage("verified_empty", 0, 0);
      if (anyStale && observedAt === null) {
        return { tape: unknown("time_basis_unavailable", coverage("unavailable", 0, 0, ["time_basis_unavailable"])),
          observed, stale: anyStale };
      }
      const emptyTape = anyStale
        ? stale([], observedAt, readAt, emptyCover)
        : known([], observedAt ?? readAt, emptyCover);
      return { tape: emptyTape, observed, stale: anyStale };
    }
    if (observedAt === null) {
      const timeReasons = reasons.includes("time_basis_unavailable") ? reasons : [...reasons, "time_basis_unavailable"];
      return { tape: unknown("time_basis_unavailable", coverage("unavailable", 0, 0, timeReasons)), observed, stale: anyStale };
    }
    const incomplete = truncated || undated || anyFailure || anyIncomplete || missingAsOf;
    const cover = coverage(incomplete ? "partial" : "complete", 0, 0, reasons);
    const tape = incomplete
      ? partial(value, observedAt, cover)
      : anyStale ? stale(value, observedAt, readAt, cover) : known(value, observedAt, cover);
    return { tape, observed, stale: anyStale };
  }
  let tape;
  if (included === total && !undated && !missingAsOf && !truncated && !anyFailure && !anyIncomplete) {
    const cover = coverage(value.length ? "complete" : "verified_empty", included, total);
    tape = anyStale ? stale(value, observedAt, readAt, cover) : known(value, observedAt, cover);
  } else if (value.length === 0 && included === 0) {
    tape = unknown(anyFailure ? "read_failed" : anyIncomplete ? "coverage_incomplete" : "source_unavailable", coverage("unavailable", 0, total, reasons));
  } else {
    tape = partial(value, observedAt, coverage("partial", included, total, reasons));
  }
  return { tape, observed, stale: anyStale };
}

const NEXT_RUN_UNVERIFIED = new Set(["schedule_unverified", "target_disabled"]);

/**
 * Next scheduled observation from the stored runtime-daily schedule of the current New
 * York business day (opt-in `schedule` rows). Only a complete, schedule-verified record
 * whose `next_due_at` is still in the future at request time is a candidate. Known (or
 * stale) only when every scheduled control account has one; otherwise the earliest candidate is
 * a partial read, never the global next run. A null or past `next_due_at` proves no
 * absence of a future run, so no candidates stays unknown. Expected/pending counts are
 * not derived from these instants.
 */
export function nextScheduledRun({ summary, accounts, businessDate, now }) {
  // Observation-only targets have no runtime-daily schedule to be due.
  const scheduled = accounts.filter(account => isScheduledControlTarget({ platform: account.platform, config: account }));
  const total = scheduled.length;
  // Unknown reads keep a null total, as before this projection existed.
  if (!summary) return unknown("read_failed", coverage("unavailable", 0, null, ["read_failed"]));
  if (total === 0) return unknown("source_unavailable", coverage("unavailable", 0, null, ["source_unavailable"]));
  const candidates = [];
  let anyFailure = false;
  let anyIncomplete = false;
  for (const account of scheduled) {
    const rows = (summary.accounts || []).filter(item => item.platform === account.platform && item.account_alias === account.key);
    const row = rows.length === 1 ? rows[0] : null;
    if (row?.status === "read_failed") anyFailure = true;
    if (runRowReadIncomplete(row)) anyIncomplete = true;
    const schedule = row?.schedule;
    if (!row || !runRowCovered(row) || !schedule || utcInstant(row.as_of) === null) continue;
    if (schedule.business_date !== businessDate || schedule.timezone !== RUNTIME_DAILY_TIMEZONE || schedule.state === "unevaluable") continue;
    if ((row.read_error_codes || []).some(code => NEXT_RUN_UNVERIFIED.has(code))) continue;
    const due = utcInstant(schedule.next_due_at);
    if (due === null || Date.parse(due) <= Number(now)) continue;
    candidates.push({ target_id: account.target_id, due_at: due, observed_at: utcInstant(row.as_of), stale: row.status === "stale" });
  }
  if (!candidates.length) {
    const reason = anyFailure ? "read_failed" : anyIncomplete ? "coverage_incomplete" : "source_unavailable";
    return unknown(reason, coverage("unavailable", 0, null, [reason]));
  }
  // Normalized instants keep nonzero milliseconds, so order by epoch time, not string;
  // the target id breaks only an exact tie.
  candidates.sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at) || a.target_id.localeCompare(b.target_id));
  const value = { target_id: candidates[0].target_id, kind: "scheduled_run", due_at: candidates[0].due_at };
  const observedAt = candidates.map(item => item.observed_at).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  if (candidates.length < total) {
    return partial(value, observedAt, coverage("partial", candidates.length, total, [anyFailure ? "read_failed" : "coverage_incomplete"]));
  }
  const cover = coverage("complete", total, total);
  return candidates.some(item => item.stale) ? stale(value, observedAt, now, cover) : known(value, observedAt, cover);
}

export function ribbonDate(url, now) {
  const values = url.searchParams.getAll("date");
  if ([...url.searchParams.keys()].some(key => key !== "date") || values.length > 1) throw new DeskError("invalid_query", 400);
  if (!values.length) return utcDay(now);
  if (!validDate(values[0]) || values[0] > utcDay(now)) throw new DeskError("invalid_date", 400);
  return values[0];
}

export function ribbonSessions(date, now) {
  const usDate = date === utcDay(now) ? zonedDate(now, RUNTIME_DAILY_TIMEZONE) : date;
  const resolveVenue = (market) => {
    if (market !== "US") {
      // C-SA-22 explicitly fails closed to unknown for unsupported venues (HK/CN).
      resolveSession(market === "HK" ? "XHKG" : "SSE", usDate);
      return { market, state: "unknown", open_utc: null, close_utc: null, next_change_at: null, holiday: null };
    }
    const session = resolveSession("XNYS", usDate);
    if (session.session_state === "unknown") {
      return { market: "US", state: "unknown", open_utc: null, close_utc: null, next_change_at: null, holiday: null };
    }
    const projectedClosure = projectSessionClosureLabel(session.session_state);
    if (projectedClosure === "closed" || !session.is_trading_day) {
      const nextDate = resolveNextTradingDate(usDate);
      const nextOpen = nextDate ? resolveSession("XNYS", nextDate).open_utc : null;
      return {
        market: "US",
        state: "closed",
        open_utc: null,
        close_utc: null,
        next_change_at: nextOpen ? utcInstant(nextOpen) : null,
        holiday: session.holiday_name,
      };
    }
    const openMs = Date.parse(session.open_utc);
    const closeMs = Date.parse(session.close_utc);
    let state;
    let nextChangeAt = null;
    if (now < openMs) {
      state = "pre";
      nextChangeAt = utcInstant(session.open_utc);
    } else if (now < closeMs) {
      state = "open";
      nextChangeAt = utcInstant(session.close_utc);
    } else {
      state = "post";
      const nextDate = resolveNextTradingDate(usDate);
      const nextOpen = nextDate ? resolveSession("XNYS", nextDate).open_utc : null;
      nextChangeAt = nextOpen ? utcInstant(nextOpen) : null;
    }
    return {
      market: "US",
      state,
      open_utc: session.open_utc.slice(11, 16),
      close_utc: session.close_utc.slice(11, 16),
      next_change_at: nextChangeAt,
      holiday: session.holiday_name,
    };
  };
  return ["US", "HK", "CN"].map(resolveVenue);
}

export function projectFleetExecutionMode({ accounts, snapshot, now = Date.now() } = {}) {
  // The fleet-mode vote is a control-plane fact: snapshot-only/archived targets
  // keep their observations but never define the expected execution cohort.
  const all = Array.isArray(accounts) ? accounts : [];
  const list = all.filter(account => isScheduledControlTarget({ platform: account.platform, config: account }));
  const cohortBasis = list.length === all.length ? "all_configured_targets" : "scheduled_control_targets";
  const modes = { dry_run: 0, paper: 0, live: 0 };
  const semantics = { monitoring_only: true, not_trading_or_books: true };
  const snapshotErrors = Array.isArray(snapshot?.errors) ? snapshot.errors.filter(Boolean) : [];
  // Binding uniqueness spans every configured target (active and observation alike),
  // independent of snapshot availability or whether conflicting targets vote.
  const bindingCounts = new Map();
  for (const account of all) {
    const id = account?.runtime_status_target_id;
    if (id) bindingCounts.set(id, (bindingCounts.get(id) || 0) + 1);
  }
  const allConflictCount = [...bindingCounts.values()].reduce((sum, count) => sum + (count > 1 ? count : 0), 0);
  if (list.length === 0) {
    const failedCount = !snapshot || snapshotErrors.some(code => code !== "runtime_target_lifecycle_source_stale") ? 1 : 0;
    const conflictCount = allConflictCount;
    const reasons = failedCount ? (snapshotErrors.length ? [...new Set(snapshotErrors)] : ["runtime_source_unavailable"]) : [];
    if (conflictCount) reasons.push("runtime_binding_conflict");
    return {
      status: failedCount || conflictCount ? "incomplete" : "verified_empty",
      mode: null,
      observed_at: null,
      cohort_count: 0,
      observed_count: 0,
      modes,
      missing_count: 0,
      stale_count: 0,
      failed_count: failedCount,
      conflict_count: conflictCount,
      reasons,
      cohort_basis: cohortBasis,
      semantics,
    };
  }
  if (!snapshot || !Array.isArray(snapshot.targets)) {
    const baseReasons = snapshotErrors.length ? [...new Set(snapshotErrors)] : ["runtime_source_unavailable"];
    if (allConflictCount && !baseReasons.includes("runtime_binding_conflict")) {
      baseReasons.push("runtime_binding_conflict");
    }
    return {
      status: "incomplete",
      mode: null,
      observed_at: null,
      cohort_count: list.length,
      observed_count: 0,
      modes,
      missing_count: 0,
      stale_count: 0,
      failed_count: list.length,
      conflict_count: allConflictCount,
      reasons: baseReasons,
      cohort_basis: cohortBasis,
      semantics,
    };
  }
  const failedPlatforms = new Set();
  for (const code of snapshotErrors) {
    const idx = typeof code === "string" ? code.lastIndexOf(":") : -1;
    if (idx > 0) failedPlatforms.add(code.slice(idx + 1));
  }
  let observedCount = 0;
  let missingCount = 0;
  let staleCount = 0;
  let failedCount = 0;
  let conflictCount = 0;
  const distinctModes = new Set();
  const observedTimes = [];
  const reasons = new Set();
  for (const account of list) {
    const targetErrors = snapshotErrors.filter(code => {
      if (typeof code !== "string") return true;
      const idx = code.lastIndexOf(":");
      if (idx === -1) return true;
      return code.slice(idx + 1) === account.platform;
    });
    // Binding uniqueness spans every configured target; only the vote itself is
    // limited to the active scheduled control cohort.
    const rt = runtimeReadbackProjection(account, all, { ...snapshot, errors: targetErrors }, now);
    if (rt.reason === "runtime_binding_conflict") {
      conflictCount += 1;
      reasons.add("runtime_binding_conflict");
    } else if (rt.data_status === "stale") {
      staleCount += 1;
      reasons.add(rt.reason || "runtime_observation_stale");
    } else if (rt.data_status === "ready" && rt.execution_mode !== null) {
      observedCount += 1;
      modes[rt.execution_mode] += 1;
      distinctModes.add(rt.execution_mode);
      const ms = Date.parse(rt.deployment_observed_at);
      if (Number.isFinite(ms)) observedTimes.push(ms);
    } else if (rt.data_status === "ready" && rt.execution_mode === null) {
      missingCount += 1;
      reasons.add("runtime_mode_unavailable");
    } else if (failedPlatforms.has(account.platform) || rt.reason === "runtime_source_incomplete") {
      failedCount += 1;
      reasons.add(rt.reason || "runtime_source_incomplete");
    } else {
      missingCount += 1;
      reasons.add(rt.reason || "runtime_observation_missing");
    }
  }
  if (allConflictCount > conflictCount) {
    conflictCount = allConflictCount;
    reasons.add("runtime_binding_conflict");
  }
  const oldestAt = observedTimes.length ? utcInstant(Math.min(...observedTimes)) : null;
  let status = "incomplete";
  let mode = null;
  if (observedCount === list.length && missingCount === 0 && staleCount === 0 && failedCount === 0 && conflictCount === 0) {
    if (distinctModes.size === 1) {
      status = "single_mode";
      mode = [...distinctModes][0];
    } else if (distinctModes.size > 1) {
      status = "mixed";
      mode = null;
    }
  }
  return {
    status,
    mode,
    observed_at: oldestAt,
    cohort_count: list.length,
    observed_count: observedCount,
    modes,
    missing_count: missingCount,
    stale_count: staleCount,
    failed_count: failedCount,
    conflict_count: conflictCount,
    reasons: [...reasons],
    cohort_basis: cohortBasis,
    semantics,
  };
}

export async function ribbonProjection(request, env, deps, { date, now, config, runtimeLifecycle } = {}) {
  const accounts = configuredAccounts(config);
  const dates = ribbonBusinessDates(date, now);
  // Only the current NY business day's read opts in to its schedule fields; no extra read.
  const today = zonedDate(now, RUNTIME_DAILY_TIMEZONE);
  const days = [];
  for (const businessDate of dates) {
    const read = await readOnce(() => (businessDate === today
      ? deps.runtimeDay(request, env, accounts, businessDate, { schedule: true })
      : deps.runtimeDay(request, env, accounts, businessDate)));
    days.push({ date: businessDate, summary: read.ok && read.value && Array.isArray(read.value.accounts) ? read.value : null });
  }
  const result = ribbonTape({ days, accounts, date, readAt: now });
  const todayRead = days.find(day => day.date === today);
  // Until NY midnight, yesterday's UTC slice still overlaps NY today and reads its record
  // (with the opt-in); only a UTC day that no longer overlaps NY today leaves it unknown.
  const nextRun = todayRead
    ? nextScheduledRun({ summary: todayRead.summary, accounts, businessDate: today, now })
    : unknown("source_unavailable", coverage("unavailable", 0, null, ["source_unavailable"]));
  const fleetModeSummary = runtimeLifecycle !== undefined
    ? projectFleetExecutionMode({ accounts, snapshot: runtimeLifecycle, now })
    : undefined;
  // A complete single-mode fleet is the only trusted global runtime mode source;
  // incomplete, mixed or absent lifecycle evidence keeps the N1 not_supported default.
  const fleetMode = fleetModeSummary !== undefined && fleetModeSummary.status === "single_mode"
    && fleetModeSummary.cohort_count > 0
    && fleetModeSummary.observed_count === fleetModeSummary.cohort_count
    && fleetModeSummary.stale_count === 0
    && fleetModeSummary.conflict_count === 0
    && ["dry_run", "paper", "live"].includes(fleetModeSummary.mode)
    && utcInstant(fleetModeSummary.observed_at) !== null
    ? known(fleetModeSummary.mode, fleetModeSummary.observed_at,
        coverage("complete", fleetModeSummary.observed_count, fleetModeSummary.cohort_count))
    : notSupported();
  return {
    date,
    date_basis: "utc_day",
    freshness: freshness(result.observed, { now, ttlSeconds: RIBBON_STALE_SECONDS, staleKnown: result.stale }),
    console_state: {
      mode: fleetMode,
      gateways: { status: "unknown", reason: "not_supported" },
    },
    // No alerts store exists: unknown, never zero.
    alert_badge: notSupported(),
    sessions: ribbonSessions(date, now),
    // Observed schedule instants only; "no next run" is never inferred.
    next_run: nextRun,
    tape: result.tape,
    ...(fleetModeSummary !== undefined ? { fleet_mode_summary: fleetModeSummary } : {}),
  };
}

export async function deskRibbonResponse(request, env, deps) {
  return n1Route(request, env, deps, async (url) => {
    const now = deps.now();
    const date = ribbonDate(url, now);
    const config = await readOnce(() => deps.options(env));
    let body;
    if (!config.ok || !config.value?.options || typeof config.value.options !== "object") {
      body = {
        date, date_basis: "utc_day", freshness: { data_status: "unavailable", age_seconds: null },
        console_state: { mode: notSupported(), gateways: { status: "unknown", reason: "not_supported" } },
        alert_badge: notSupported(),
        sessions: ribbonSessions(date, now),
        next_run: unknown("source_unavailable", coverage("unavailable", 0, null, ["source_unavailable"])),
        tape: unknown("read_failed", coverage("unavailable", 0, null, ["read_failed"])),
      };
    } else {
      let runtimeLifecycle;
      if (typeof deps.runtimeLifecycle === "function") {
        const lc = await readOnce(() => deps.runtimeLifecycle(env));
        runtimeLifecycle = lc.ok ? lc.value : { targets: null, errors: ["runtime_source_read_failed"] };
      }
      body = await ribbonProjection(request, env, deps, { date, now, config: config.value, runtimeLifecycle });
    }
    return n1Response("ribbon", {
      time_basis: timeBasis("UTC", [["runtime_daily", RUNTIME_DAILY_TIMEZONE]]),
      ...body,
    }, { now });
  });
}

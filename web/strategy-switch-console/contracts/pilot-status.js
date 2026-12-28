// Shared by the monitor ingress, KV reader and Desk. No free-form text slots.
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const count = value => Number.isSafeInteger(value) && value >= 0;
const nullable = check => value => value === null || check(value);
const flag = nullable(value => typeof value === "boolean");
const code = value => typeof value === "string" && value.length <= 48
  && /^(?:[A-Z]+(?:_[A-Z]+)*|[a-z]+(?:_[a-z]+)*)$/.test(value) && !/^[a-f]{8,}$/i.test(value);

export function pilotTimestamp(value) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
}

// Preserve sub-millisecond ordering for UTC producer timestamps.
export function pilotTimeKey(value) {
  const [seconds, fraction = ""] = value.replace(/(?:Z|\+00:00)$/, "").split(".");
  return seconds + "." + fraction.padEnd(9, "0");
}

function snapshotValid(service, snapshot) {
  if (!exact(snapshot, ["sampled_at", "fields", "reasons"]) || !nullable(pilotTimestamp)(snapshot.sampled_at)) return false;
  const checks = {
    working_orders: nullable(count), pilot_working_orders: nullable(count), pending_reservations: nullable(count),
    unknown_attempts: nullable(count), unresolved_attempts: nullable(count),
    daily_locked: flag, cumulative_locked: flag, review_required: flag,
    lease_state: value => [null, "free", "held"].includes(value),
    [service === "live" && Object.hasOwn(snapshot.fields ?? {}, "halted") ? "halted" : "permit_enabled"]: flag,
    stop_revision: nullable(Number.isSafeInteger),
  };
  const { fields, reasons } = snapshot;
  return exact(fields, Object.keys(checks)) && Object.entries(checks).every(([key, check]) => check(fields[key]))
    && object(reasons) && Object.entries(reasons).every(([key, reason]) => Object.hasOwn(checks, key) && code(reason));
}

function decisionValid(item, index, decisions) {
  return exact(item, ["action", "result", "reason", "at"])
    && ["resume", "reset-paper", "register", "register-capture"].includes(item.action)
    && ["opened", "completed", "refused", "unknown"].includes(item.result)
    && code(item.reason) && pilotTimestamp(item.at)
    && (index === 0 || pilotTimeKey(item.at) <= pilotTimeKey(decisions[index - 1].at));
}

const stopResults = ["stop_sent", "draining", "stopped", "stop_unconfirmed", "not_confirmed"];

// Optional double-zero evidence from the last stop: at most two samples, null when incomplete.
function stopValid(stop) {
  const checks = object(stop) && Object.hasOwn(stop, "zero_checks") ? stop.zero_checks : undefined;
  const keys = checks === undefined ? ["last_kind", "last_result", "at"] : ["last_kind", "last_result", "at", "zero_checks"];
  return exact(stop, keys) && [null, "pause", "emergency"].includes(stop.last_kind)
    && (stop.last_result === null || stopResults.includes(stop.last_result)) && nullable(pilotTimestamp)(stop.at)
    && (checks === undefined || (Array.isArray(checks) && checks.length <= 2 && checks.every(item =>
      exact(item, ["sampled_at", "all_zero"]) && pilotTimestamp(item.sampled_at) && flag(item.all_zero))));
}

const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const generation = value => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
const sampleFields = ["working_orders", "pilot_working_orders", "pending_reservations"];
const sampleReasons = [
  "BROKER_BOOK_UNAVAILABLE", "LEASE_UNAVAILABLE", "PILOT_ATTEMPT_UNRESOLVED",
  "PILOT_ORDER_KEYS_UNAVAILABLE", "PILOT_RISK_UNAVAILABLE", "PILOT_STATE_UNAVAILABLE",
  "READ_FAILED", "STOP_UNAVAILABLE",
];
const outcomes = [
  "blocked", "busy", "completed",
  "config_invalid", "error", "not_started",
  "receipt_publish_failed", "skipped_not_session", "unknown",
];
export const publicReasons = [
  "BROKER_HEARTBEAT", "CENTRAL_HALT", "FUSE_LEVEL_BLOCKED", "FUSE_READBACK_STALE_FAIL_CLOSED",
  "FUSE_SESSION_BLOCKED", "MAX_LOSS_REACHED", "NOT_A_SESSION", "PILOT_ACK_UNAVAILABLE",
  "PILOT_ATTEMPT_UNRESOLVED", "PILOT_BASELINE_OWNER_REVIEW_REQUIRED", "PILOT_BROKER_ORDER_TERMINAL",
  "PILOT_CAP_LIMIT", "PILOT_CHILD_LIMIT", "PILOT_CLOCK_INVALID", "PILOT_CLOCK_SKEW",
  "PILOT_CONTROL_UNAVAILABLE", "PILOT_DAILY_LOSS_LATCHED", "PILOT_DAILY_LOSS_LIMIT",
  "PILOT_DAILY_TURNOVER_LIMIT", "PILOT_EXECUTION_CLAIM_DENIED", "PILOT_FACTS_INCOMPLETE",
  "PILOT_FLEX_UNAVAILABLE", "PILOT_LIMIT_DEVIATION", "PILOT_MAX_LOSS_LIMIT",
  "PILOT_ORDER_IDENTITY_CONFLICT", "PILOT_ORDER_KEYS_UNAVAILABLE", "PILOT_ORDER_LIMIT",
  "PILOT_PLACEMENT_WINDOW_CLOSED", "PILOT_QUOTE_CHANGED", "PILOT_QUOTE_INVALID",
  "PILOT_QUOTE_PACING", "PILOT_QUOTE_SPREAD", "PILOT_QUOTE_TIME", "PILOT_QUOTE_UNAVAILABLE",
  "PILOT_REASON_REDACTED", "PILOT_RECONCILIATION_REQUIRED", "PILOT_REQUOTE_LIMIT",
  "PILOT_REQUOTE_PENDING", "PILOT_RISK_UNAVAILABLE", "PILOT_RUN_LEASE_UNAVAILABLE",
  "PILOT_SETTLED_CASH", "PILOT_SIGNAL_HISTORY_UNAVAILABLE", "PILOT_SIGNAL_STATE_UNAVAILABLE",
  "PILOT_SMOKE_REVIEW", "PILOT_STATE_UNAVAILABLE", "PILOT_STOP_ACTIVE", "PILOT_TARGET_LIMIT",
  "PILOT_TARGET_MISMATCH", "PILOT_WORKING_ORDER_OPEN", "PILOT_WRITER_AUTHORITY_UNAVAILABLE",
  "receipt_publish_failed",
];

function withOptions(value, required, options) {
  return object(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || (Object.hasOwn(options, key) && options[key](value[key])));
}

function deliveryValid(value) {
  return exact(value, ["pending", "failed", "oldest_pending_seconds", "overdue"])
    && [value.pending, value.failed, value.overdue].every(count) && nullable(count)(value.oldest_pending_seconds);
}

export function validPilotHeartbeat(value) {
  return withOptions(value, ["checked_at"], { delivery: deliveryValid }) && pilotTimestamp(value.checked_at);
}

function sampleValid(value) {
  return exact(value, [...sampleFields, "sampled_at", "reasons"]) && pilotTimestamp(value.sampled_at)
    && exact(value.reasons, sampleFields) && sampleFields.every(key => nullable(count)(value[key])
      && (value.reasons[key] === null || sampleReasons.includes(value.reasons[key])));
}

function checkValid(check) {
  return exact(check, ["check_id", "samples"]) && nullable(uuid)(check.check_id)
    && Array.isArray(check.samples) && check.samples.length === 2 && check.samples.every(sampleValid);
}

function stopsValid(rows) {
  // Publication order is independent of the finished_at times projected as at.
  return Array.isArray(rows) && rows.length <= 3 && rows.every(row =>
    withOptions(row, ["request_id", "kind", "result", "at", "permit_disabled", "permit_generation", "jobs_paused", "check"], {
      settle_until: pilotTimestamp, runtime_revision: nullable(value => Number.isSafeInteger(value) && value > 0),
    })
    && uuid(row.request_id) && ["pause", "emergency"].includes(row.kind)
    && stopResults.includes(row.result) && pilotTimestamp(row.at) && flag(row.jobs_paused)
    && (row.permit_disabled === null || row.permit_disabled === true)
    && (row.permit_generation === null || (row.permit_disabled === true && generation(row.permit_generation)))
    && (row.check === null || checkValid(row.check)))
    && new Set(rows.map(row => row.request_id)).size === rows.length;
}

const controlFlags = ["resume_allowed", "reset_allowed", "reconcile_reset_allowed", "cancel_all_required",
  "open_emergency", "zero_check_pending"];

function controlsValid(value) {
  return exact(value, ["as_of", "permit", "jobs", "awaiting", ...controlFlags])
    && pilotTimestamp(value.as_of)
    && ["enabled", "disabled", "may_be_enabled", "unknown"].includes(value.permit)
    && ["paused", "enabled", "mixed", "unknown"].includes(value.jobs)
    && [null, "registration", "resume", "reset", "reconcile"].includes(value.awaiting)
    && controlFlags.every(key => typeof value[key] === "boolean");
}

// Shared by the transaction and Desk. Missing receipts differ from an empty store (null).
export function pilotObservation(record, latestRequestAt, nowIso) {
  const asOf = record?.status.controls?.as_of ?? record?.generated_at;
  const known = latestRequestAt === null || pilotTimestamp(latestRequestAt);
  if (!record || !pilotTimestamp(nowIso)) return { available: false, pending: false, stale: false };
  const times = [asOf, record.generated_at];
  const pending = known && latestRequestAt !== null && times.some(at => pilotTimeKey(latestRequestAt) > pilotTimeKey(at));
  const stale = times.some(at => {
    const age = Date.parse(nowIso) - Date.parse(at);
    return age < 0 || age > 900_000;
  });
  return { available: known && !pending && !stale, pending, stale };
}

function currentValid(value) {
  return exact(value, ["at", "source", "permit", "jobs_paused", "jobs_at", "snapshot_historical"])
    && nullable(pilotTimestamp)(value.at) && nullable(pilotTimestamp)(value.jobs_at)
    && [null, "snapshot", "stop", "resume", "register", "register-capture", "reset-paper"].includes(value.source)
    && (value.permit === null || ["enabled", "disabled", "may_be_enabled"].includes(value.permit))
    && flag(value.jobs_paused) && typeof value.snapshot_historical === "boolean";
}

function distinct(values, allowed, min, max) {
  return Array.isArray(values) && values.length >= min && values.length <= max
    && values.every(value => allowed.includes(value)) && new Set(values).size === values.length;
}

function callsValid(rows) {
  return Array.isArray(rows) && rows.length <= 5 && rows.every((row, index) =>
    exact(row, ["at", "outcome", "reasons", "orders"]) && pilotTimestamp(row.at)
    && (!index || pilotTimeKey(row.at) <= pilotTimeKey(rows[index - 1].at))
    && outcomes.includes(row.outcome) && distinct(row.reasons, publicReasons, 0, 3)
    && distinct(row.orders, ["submitted", "cancel_requested", "terminal", "unknown"], 1, 4));
}

export function pilotZeroPair(check, confirmedAt) {
  if (!pilotTimestamp(confirmedAt) || !checkValid(check)) return false;
  const [first, second] = check.samples.map(sample => pilotTimeKey(sample.sampled_at));
  const nextMinute = new Date(Date.parse(first.slice(0, 19) + "Z") + 60_000).toISOString();
  return first > pilotTimeKey(confirmedAt) && !nextMinute.startsWith("+")
    && second >= nextMinute.slice(0, 19) + first.slice(19)
    && check.samples.every(sample => sampleFields.every(key => sample[key] === 0 && sample.reasons[key] === null));
}

// Only the most recently requested post-confirmation check can establish cancellation.
export function pilotZeroConfirmed(check, checkId, confirmedAt) {
  return uuid(checkId) && check?.check_id === checkId && pilotZeroPair(check, confirmedAt);
}

function monitorValid(monitor) {
  if (!withOptions(monitor, ["last_run_at", "missing_calls", "failed_calls", "alerts_today"], {
    counter_state: value => ["not_checked", "read_failed", "checked"].includes(value), delivery: deliveryValid,
  }) || !pilotTimestamp(monitor.last_run_at)) return false;
  const counts = [monitor.missing_calls, monitor.failed_calls, monitor.alerts_today];
  // Earlier v1 producers used integer placeholders even when no counts were available.
  return counts.every(count) || (["not_checked", "read_failed"].includes(monitor.counter_state)
    && counts.every(value => value === null));
}

function runValid({ run, controls, decisions_complete }) {
  return exact(run, ["registered", "awaiting"]) && flag(run.registered)
    && [null, "registration", "resume", "reset"].includes(run.awaiting)
    && (decisions_complete !== false || (run.awaiting === null && !controls?.awaiting && !controls?.resume_allowed));
}

// Optional session-close evidence from the pilot, independent of saved preferences.
function portfolioValid(row) {
  return exact(row, ["date", "drawdown", "dd_eff_current", "stage", "book", "manual_trades"])
    && typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.date)
    && Number.isFinite(row.drawdown) && row.drawdown >= 0 && row.drawdown <= 1
    && Number.isFinite(row.dd_eff_current) && row.dd_eff_current > 0 && row.dd_eff_current <= 1
    && ["first", "full", "second", "ended"].includes(row.stage)
    && [null, "full", "simplified"].includes(row.book) && nullable(count)(row.manual_trades);
}

// The intraday sleeve reports exchange-local offsets and stays quiet outside its session.
const instant = value => typeof value === "string" && Number.isFinite(Date.parse(value))
  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value);
const intradayProblems = [
  "One or both jobs missed startup", "Job progress stopped", "Complete broker read overdue",
  "Order attempt unresolved", "Review required", "Broker requests throttled",
  "Position still open after close", "Flat receipts missing", "Broker token expires within seven days",
  "Entry permit expires within seven days", "Monitoring evidence unavailable",
];

function tradeValid(row) {
  return exact(row, ["at", "symbol", "side", "quantity", "price"]) && instant(row.at)
    && typeof row.symbol === "string" && /^[A-Z][A-Z0-9.]{0,14}$/.test(row.symbol)
    && ["buy", "sell"].includes(row.side)
    && [row.quantity, row.price].every(value => Number.isFinite(value) && value > 0);
}

export function validIntraday(row) {
  return exact(row, ["mode", "state", "paused", "stop_request_id", "sampled_at", "generated_at",
    "position_value", "today", "since_start", "last_problem", "last_trade"])
    && ["shadow", "paper", "live"].includes(row.mode) && code(row.state) && flag(row.paused)
    && nullable(uuid)(row.stop_request_id) && nullable(instant)(row.sampled_at) && instant(row.generated_at)
    && [row.position_value, row.today, row.since_start].every(nullable(Number.isFinite))
    && nullable(value => intradayProblems.includes(value))(row.last_problem) && nullable(tradeValid)(row.last_trade);
}

export function validPilotRecord(service, record) {
  if (!["paper", "live"].includes(service) || !withOptions(record, ["generated_at", "status"], { heartbeat: validPilotHeartbeat }) || !pilotTimestamp(record.generated_at)
      || !withOptions(record.status, ["snapshot", "run", "approval", "monitor", "decisions", "stop"], {
        controls: value => service === "paper" && controlsValid(value),
        decisions_complete: value => service === "paper" && typeof value === "boolean",
        stops: stopsValid, current: currentValid, calls: callsValid, portfolio: portfolioValid,
        intraday: value => service === "paper" && nullable(validIntraday)(value),
      })) return false;
  const { snapshot, approval, monitor, decisions, stop } = record.status;
  return snapshotValid(service, snapshot)
    && runValid(record.status)
    && exact(approval, ["valid_until", "days_left"]) && nullable(pilotTimestamp)(approval.valid_until)
    && nullable(Number.isSafeInteger)(approval.days_left)
    && monitorValid(monitor)
    && Array.isArray(decisions) && decisions.length <= 5 && decisions.every(decisionValid)
    && stopValid(stop);
}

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
    [service === "paper" ? "permit_enabled" : "halted"]: flag,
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

// Optional double-zero evidence from the last stop: at most two samples, null when incomplete.
function stopValid(stop) {
  const checks = object(stop) && Object.hasOwn(stop, "zero_checks") ? stop.zero_checks : undefined;
  const keys = checks === undefined ? ["last_kind", "last_result", "at"] : ["last_kind", "last_result", "at", "zero_checks"];
  return exact(stop, keys) && [null, "pause", "emergency"].includes(stop.last_kind)
    && [null, "stopped", "stop_unconfirmed"].includes(stop.last_result) && nullable(pilotTimestamp)(stop.at)
    && (checks === undefined || (Array.isArray(checks) && checks.length <= 2 && checks.every(item =>
      exact(item, ["sampled_at", "all_zero"]) && pilotTimestamp(item.sampled_at) && flag(item.all_zero))));
}

export function validPilotRecord(service, record) {
  if (!exact(record, ["generated_at", "status"]) || !pilotTimestamp(record.generated_at)
      || !exact(record.status, ["snapshot", "run", "approval", "monitor", "decisions", "stop"])) return false;
  const { snapshot, run, approval, monitor, decisions, stop } = record.status;
  return snapshotValid(service, snapshot)
    && exact(run, ["registered", "awaiting"]) && flag(run.registered) && [null, "registration", "resume", "reset"].includes(run.awaiting)
    && exact(approval, ["valid_until", "days_left"]) && nullable(pilotTimestamp)(approval.valid_until)
    && nullable(Number.isSafeInteger)(approval.days_left)
    && exact(monitor, ["last_run_at", "missing_calls", "failed_calls", "alerts_today"]) && pilotTimestamp(monitor.last_run_at)
    && [monitor.missing_calls, monitor.failed_calls, monitor.alerts_today].every(count)
    && Array.isArray(decisions) && decisions.length <= 5 && decisions.every(decisionValid)
    && stopValid(stop);
}

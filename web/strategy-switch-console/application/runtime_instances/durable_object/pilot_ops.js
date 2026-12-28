import { pilotTimestamp, pilotObservation } from "../../../contracts/pilot-status.js";
import { HK_STOP_REQUEST_ID } from "../../hk_stop/constants.js";
import { HttpError } from "../../http_error.js";
import { PILOT_SERVICES, PILOT_STOP_KINDS, PILOT_STOP_SERVICES } from "../../pilot_ops/constants.js";
import { pilotRequest, validPilotOutcome } from "../../pilot_ops/helpers.js";

function exists(sql) {
  return sql.exec("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'pilot_ops_receipt'").toArray().length > 0;
}

function readReceipt(sql, id) {
  const row = sql.exec("SELECT * FROM pilot_ops_receipt WHERE request_id = ?", id).toArray()[0];
  if (row?.operation === "reset-paper" || row?.operation === "reconcile-reset") {
    if (![0, 1].includes(row.cancel_all)) throw new HttpError("pilot_request_conflict", 409);
    return { ...row, cancel_all: row.cancel_all === 1 };
  }
  return row;
}

function project(row) {
  const { request_id, kind, operation, requested_at, phase, workflow_run_id } = row;
  if ((operation === "stop" && row.stop_request_id !== null)
      || !HK_STOP_REQUEST_ID.test(request_id) || !PILOT_STOP_KINDS.includes(kind) || !pilotTimestamp(requested_at)) {
    throw new HttpError("pilot_receipt_invalid", 503);
  }
  const valid = validPilotOutcome(phase, workflow_run_id) || (phase === "reserved" && workflow_run_id === null);
  return { request_id, kind, operation, requested_at, phase: valid ? phase : "unknown", workflow_run_id: valid ? workflow_run_id : null };
}

function recentStops(sql, service) {
  const rows = sql.exec(`SELECT * FROM pilot_ops_receipt WHERE service = ? AND operation = 'stop'
    ORDER BY rowid DESC LIMIT 4`, service).toArray();
  const stops = rows.slice(0, 3);
  // Keep the latest emergency visible even after multiple subsequent pauses.
  if (rows.length > 3 && !stops.some(stop => stop.kind === "emergency")) {
    const emergency = sql.exec(`SELECT * FROM pilot_ops_receipt WHERE service = ? AND operation = 'stop'
      AND kind = 'emergency' ORDER BY rowid DESC LIMIT 1`, service).toArray()[0];
    if (emergency) stops.push(emergency);
  }
  return { complete: rows.length <= 3, stops: stops.map(row => {
    const confirmed_at = pilotTimestamp(row.confirmed_at) ? row.confirmed_at : null;
    const check = confirmed_at && sql.exec(`SELECT * FROM pilot_ops_receipt WHERE service = 'paper'
      AND operation = 'zero-check' AND stop_request_id = ? ORDER BY rowid DESC LIMIT 1`, row.request_id).toArray()[0];
    return { ...project(row), confirmed_at, check: check ? project(check) : null };
  }) };
}

function latestRequest(sql, service) {
  // Commands store canonical UTC ISO strings. Include all operations, even
  // reservations and checks outside both receipt display windows.
  const row = sql.exec(`SELECT * FROM pilot_ops_receipt WHERE service = ?
    ORDER BY requested_at DESC LIMIT 1`, service).toArray()[0];
  if (!row) return null;
  // Confirmation is an update to the original stop. Old tables lack this column.
  const confirmed = row.confirmed_at === undefined ? null : sql.exec(
    "SELECT MAX(confirmed_at) AS at FROM pilot_ops_receipt WHERE service = ?", service).toArray()[0].at;
  if (!pilotTimestamp(row.requested_at) || (confirmed !== null && !pilotTimestamp(confirmed))) {
    throw new HttpError("pilot_receipt_invalid", 503);
  }
  return confirmed && confirmed > row.requested_at ? confirmed : row.requested_at;
}

function recentDecisions(sql, service) {
  const rows = sql.exec(`SELECT * FROM pilot_ops_receipt WHERE service = ?
    AND operation IN ('reset-paper', 'register-capture', 'open-resume', 'reconcile-reset')
    ORDER BY rowid DESC LIMIT 5`, service).toArray();
  // Preserve a routing target for reconciliation even after five unrelated requests.
  if (rows.length === 5 && !rows.some(row => row.operation === "reset-paper" && row.phase !== "rejected")) {
    const reset = sql.exec(`SELECT * FROM pilot_ops_receipt WHERE service = ?
      AND operation = 'reset-paper' AND phase != 'rejected' ORDER BY rowid DESC LIMIT 1`, service).toArray()[0];
    if (reset) rows[4] = reset;
  }
  return rows.map(project);
}

// Called on the SELECT-only Desk path. An absent table means no console receipts yet.
export function readPilotOps(sql) {
  const ready = exists(sql);
  const services = {};
  for (const service of PILOT_STOP_SERVICES) {
    const history = ready ? recentStops(sql, service) : { stops: [], complete: true };
    history.latest_request_at = ready ? latestRequest(sql, service) : null;
    if (service !== "live") history.decisions = ready ? recentDecisions(sql, service) : [];
    services[service] = history;
  }
  return { ok: true, services };
}

function requireEmergency(sql, id) {
  const stop = exists(sql) && readReceipt(sql, id);
  if (!stop || stop.operation !== "stop" || stop.kind !== "emergency" || !PILOT_SERVICES.includes(stop.service)) {
    throw new HttpError("pilot_emergency_required", 409);
  }
  return stop;
}

function confirmCancel(sql, id) {
  const stop = requireEmergency(sql, id);
  if (stop.confirmed_at === undefined) sql.exec("ALTER TABLE pilot_ops_receipt ADD COLUMN confirmed_at TEXT");
  if (stop.confirmed_at != null && !pilotTimestamp(stop.confirmed_at)) throw new HttpError("pilot_receipt_invalid", 503);
  const confirmed_at = stop.confirmed_at ?? new Date().toISOString();
  if (!stop.confirmed_at) sql.exec("UPDATE pilot_ops_receipt SET confirmed_at = ? WHERE request_id = ?", confirmed_at, id);
  return { ok: true, request_id: id, confirmed_at };
}

// The sleeve reports only during its session. An overnight pause is known from its receipt.
// QIO checks the exact permit, release and flat evidence before it opens the decision.
function intradayPause(sql, input, record) {
  const latest = sql.exec(`SELECT * FROM pilot_ops_receipt WHERE service = 'intraday' AND operation = 'stop'
    AND phase != 'rejected' ORDER BY rowid DESC LIMIT 1`).toArray()[0];
  const status = record?.status.intraday;
  const known = [latest?.request_id, status?.paused === true ? status.stop_request_id : null];
  if (!known.includes(input.stop_request_id)) throw new HttpError("pilot_paper_pause_required", 409);
  return "pause";
}

function claimedKind(sql, input, record) {
  if (!input.stop_request_id && !input.reset_decision_id) return input.kind;
  if (input.service === "intraday") return intradayPause(sql, input, record);
  const controls = record?.status.controls;
  if (!controls || !pilotObservation(record, latestRequest(sql, "paper"), new Date().toISOString()).available) {
    throw new HttpError("pilot_controls_unavailable", 409);
  }
  if (input.operation === "zero-check") {
    const stop = requireEmergency(sql, input.stop_request_id);
    if (!controls.zero_check_pending || stop.service !== "paper") throw new HttpError("pilot_emergency_required", 409);
    if (!pilotTimestamp(stop.confirmed_at)) throw new HttpError("pilot_cancel_all_required", 409);
    return stop.kind;
  }
  if (controls.cancel_all_required && !input.cancel_all) throw new HttpError("pilot_cancel_all_required", 409);
  if (input.operation === "reconcile-reset") {
    const original = readReceipt(sql, input.reset_decision_id);
    if (!controls.reconcile_reset_allowed || original?.operation !== "reset-paper" || original.service !== "paper"
        || original.phase === "rejected" || !PILOT_STOP_KINDS.includes(original.kind)) {
      throw new HttpError("pilot_reset_required", 409);
    }
    return original.kind;
  }
  const resume = input.operation === "open-resume";
  const stop = record.status.stops?.[0];
  if (!(resume ? controls.resume_allowed : controls.reset_allowed) || stop?.request_id !== input.stop_request_id
      || (resume && stop.kind !== "pause")) {
    throw new HttpError(resume ? "pilot_paper_pause_required" : "pilot_paper_stop_required", 409);
  }
  return stop.kind;
}

function reserve(sql, input, status) {
  const kind = claimedKind(sql, input, status);
  const now = new Date().toISOString();
  sql.exec(`INSERT INTO pilot_ops_receipt
    (request_id, operation, service, kind, stop_request_id, phase, requested_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)`,
    input.request_id, input.operation, input.service, kind, input.stop_request_id, now, now);
  if (input.cancel_all !== undefined) {
    // Upgrade pre-reset tables only on explicit commands, outside the stop path.
    const columns = sql.exec("PRAGMA table_info(pilot_ops_receipt)").toArray().map(column => column.name);
    if (!columns.includes("cancel_all")) sql.exec("ALTER TABLE pilot_ops_receipt ADD COLUMN cancel_all INTEGER");
    sql.exec("UPDATE pilot_ops_receipt SET cancel_all = ? WHERE request_id = ?", Number(input.cancel_all), input.request_id);
    if (input.reset_decision_id) {
      if (!columns.includes("reset_decision_id")) sql.exec("ALTER TABLE pilot_ops_receipt ADD COLUMN reset_decision_id TEXT");
      sql.exec("UPDATE pilot_ops_receipt SET reset_decision_id = ? WHERE request_id = ?", input.reset_decision_id, input.request_id);
    }
  }
  return { ok: true, state: "reserved", record: readReceipt(sql, input.request_id) };
}

// Called inside the runtime-instance transaction. Stops never wait for other operations.
export function pilotOpsCommand(sql, command) {
  const input = pilotRequest(command.operation, command.body);
  const { request_id: id } = input;
  if (command.action === "pilot_ops_confirm" || input.operation === "cancel-all") {
    if (command.action !== "pilot_ops_confirm" || input.operation !== "cancel-all") throw new HttpError("pilot_request_invalid", 400);
    return confirmCancel(sql, id);
  }
  const claim = command.action === "pilot_ops_claim";
  if (claim) sql.exec(`CREATE TABLE IF NOT EXISTS pilot_ops_receipt (
    request_id TEXT PRIMARY KEY, operation TEXT NOT NULL, service TEXT NOT NULL, kind TEXT NOT NULL,
    stop_request_id TEXT, phase TEXT NOT NULL, workflow_run_id TEXT, cancel_all INTEGER,
    requested_at TEXT NOT NULL, updated_at TEXT NOT NULL, confirmed_at TEXT, reset_decision_id TEXT
  )`);
  const stored = readReceipt(sql, id);
  if (!stored && claim) return reserve(sql, input, command.status);
  if (!stored || Object.keys(input).some(key => stored[key] !== input[key])) {
    throw new HttpError("pilot_request_conflict", 409);
  }
  if (claim) return { ok: true, state: "replay", record: stored };
  if (stored.phase !== "reserved" || stored.workflow_run_id !== null) throw new HttpError("pilot_result_conflict", 409);
  if (!validPilotOutcome(command.phase, command.run_id)) throw new HttpError("pilot_result_invalid", 400);
  sql.exec(`UPDATE pilot_ops_receipt SET phase = ?, workflow_run_id = ?, updated_at = ?
    WHERE request_id = ? AND phase = 'reserved'`, command.phase, command.run_id, new Date().toISOString(), id);
  return { ok: true, record: readReceipt(sql, id) };
}

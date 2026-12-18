import { HttpError } from "../../http_error.js";
import { PILOT_STOP_KINDS } from "../../pilot_ops/constants.js";
import { pilotRequest, validPilotOutcome } from "../../pilot_ops/helpers.js";

function readReceipt(sql, id) {
  const row = sql.exec("SELECT * FROM pilot_ops_receipt WHERE request_id = ?", id).toArray()[0];
  if (row?.operation === "reset-paper") {
    if (![0, 1].includes(row.cancel_all)) throw new HttpError("pilot_request_conflict", 409);
    return { ...row, cancel_all: row.cancel_all === 1 };
  }
  return row;
}

function requirePaperStop(sql, input) {
  const resume = input.operation === "open-resume";
  const stop = sql.exec(`SELECT * FROM pilot_ops_receipt
    WHERE operation = 'stop' AND service = 'paper' ORDER BY rowid DESC LIMIT 1`).toArray()[0];
  if (!stop || stop.request_id !== input.stop_request_id || stop.stop_request_id !== null
      || !PILOT_STOP_KINDS.includes(stop.kind) || (resume && stop.kind !== "pause")
      || stop.phase !== "accepted" || !validPilotOutcome(stop.phase, stop.workflow_run_id)) {
    throw new HttpError(resume ? "pilot_paper_pause_required" : "pilot_paper_stop_required", 409);
  }
  if (stop.kind === "emergency" && !input.cancel_all) throw new HttpError("pilot_cancel_all_required", 409);
  return stop.kind;
}

function reserve(sql, input) {
  const kind = input.stop_request_id ? requirePaperStop(sql, input) : input.kind;
  const now = new Date().toISOString();
  sql.exec(`INSERT INTO pilot_ops_receipt
    (request_id, operation, service, kind, stop_request_id, phase, requested_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)`,
    input.request_id, input.operation, input.service, kind, input.stop_request_id, now, now);
  if (input.operation === "reset-paper") {
    // Upgrade pre-reset tables only when needed, outside the stop path.
    if (!sql.exec("PRAGMA table_info(pilot_ops_receipt)").toArray().some(column => column.name === "cancel_all")) {
      sql.exec("ALTER TABLE pilot_ops_receipt ADD COLUMN cancel_all INTEGER");
    }
    sql.exec("UPDATE pilot_ops_receipt SET cancel_all = ? WHERE request_id = ?", Number(input.cancel_all), input.request_id);
  }
  return { ok: true, state: "reserved", record: readReceipt(sql, input.request_id) };
}

// Called inside the runtime-instance transaction. Stops never wait for other operations.
export function pilotOpsCommand(sql, command) {
  const input = pilotRequest(command.operation, command.body);
  const { request_id: id } = input;
  const claim = command.action === "pilot_ops_claim";
  if (claim) sql.exec(`CREATE TABLE IF NOT EXISTS pilot_ops_receipt (
    request_id TEXT PRIMARY KEY, operation TEXT NOT NULL, service TEXT NOT NULL, kind TEXT NOT NULL,
    stop_request_id TEXT, phase TEXT NOT NULL, workflow_run_id TEXT, cancel_all INTEGER,
    requested_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`);
  const stored = readReceipt(sql, id);
  if (!stored && claim) return reserve(sql, input);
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

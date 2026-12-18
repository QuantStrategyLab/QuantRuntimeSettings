import { HttpError } from "../../http_error.js";
import { pilotRequest, validPilotOutcome } from "../../pilot_ops/helpers.js";

function readReceipt(sql, id) {
  return sql.exec("SELECT * FROM pilot_ops_receipt WHERE request_id = ?", id).toArray()[0];
}

function requirePaperPause(sql, id) {
  const stop = sql.exec(`SELECT * FROM pilot_ops_receipt
    WHERE operation = 'stop' AND service = 'paper' ORDER BY rowid DESC LIMIT 1`).toArray()[0];
  if (!stop || stop.request_id !== id || stop.kind !== "pause" || stop.stop_request_id !== null
      || stop.phase !== "accepted" || !validPilotOutcome(stop.phase, stop.workflow_run_id)) {
    throw new HttpError("pilot_paper_pause_required", 409);
  }
}

function reserve(sql, input) {
  if (input.operation === "open-resume") requirePaperPause(sql, input.stop_request_id);
  const now = new Date().toISOString();
  sql.exec(`INSERT INTO pilot_ops_receipt
    (request_id, operation, service, kind, stop_request_id, phase, requested_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)`,
    input.request_id, input.operation, input.service, input.kind, input.stop_request_id, now, now);
  return { ok: true, state: "reserved", record: readReceipt(sql, input.request_id) };
}

// Called inside the runtime-instance transaction. Stops never wait for other operations.
export function pilotOpsCommand(sql, command) {
  const input = pilotRequest(command.operation, command.body);
  const { request_id: id } = input;
  const claim = command.action === "pilot_ops_claim";
  if (claim) sql.exec(`CREATE TABLE IF NOT EXISTS pilot_ops_receipt (
    request_id TEXT PRIMARY KEY, operation TEXT NOT NULL, service TEXT NOT NULL, kind TEXT NOT NULL,
    stop_request_id TEXT, phase TEXT NOT NULL, workflow_run_id TEXT,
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

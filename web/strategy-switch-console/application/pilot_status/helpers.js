import { validIntraday, validPilotRecord } from "../../contracts/pilot-status.js";
import { PILOT_SERVICES } from "../pilot_ops/constants.js";
import { PILOT_STATUS_SCHEMA } from "./constants.js";

export function pilotStatusRecords(body) {
  if (!body || body.schema_version !== PILOT_STATUS_SCHEMA || Object.keys(body).some(key =>
    !["schema_version", "generated_at", "services", "heartbeat"].includes(key))
      || !body.services || typeof body.services !== "object" || Array.isArray(body.services)) return null;
  const heartbeat = Object.hasOwn(body, "heartbeat") ? { heartbeat: body.heartbeat } : {};
  const paper = body.services.paper;
  // Unreadable sleeve evidence becomes unknown. It never drops the core status.
  const services = paper?.intraday && !validIntraday(paper.intraday)
    ? { ...body.services, paper: { ...paper, intraday: null } } : body.services;
  const records = Object.entries(services).map(([service, status]) => [service, { generated_at: body.generated_at, status, ...heartbeat }]);
  if (!records.length || !records.every(([service, record]) => PILOT_SERVICES.includes(service) && validPilotRecord(service, record))) return null;
  return records;
}

export function storedPilotStatus(service, text) {
  if (!text) return null;
  try {
    const record = JSON.parse(text);
    return validPilotRecord(service, record) ? record : null;
  } catch {
    return null;
  }
}

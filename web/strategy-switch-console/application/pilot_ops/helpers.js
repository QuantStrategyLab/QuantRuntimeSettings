import { HttpError } from "../http_error.js";
import { HK_STOP_REQUEST_ID } from "../hk_stop/constants.js";
import { PILOT_SERVICES, PILOT_STOP_KINDS } from "./constants.js";

function uuid(value) {
  return typeof value === "string" && HK_STOP_REQUEST_ID.test(value);
}

function invalid() {
  throw new HttpError("pilot_request_invalid", 400);
}

const fields = {
  stop: ["service", "kind", "request_id"],
  "open-resume": ["stop_request_id", "decision_id"],
  "reset-paper": ["stop_request_id", "cancel_all", "decision_id"],
  "register-capture": ["decision_id"],
};

export function pilotRequest(operation, body, newId) {
  if (!body || typeof body !== "object" || Array.isArray(body)) invalid();
  if (!Object.hasOwn(fields, operation) || Object.keys(body).some(key => !fields[operation].includes(key))) invalid();
  const stop = operation === "stop";
  const field = stop ? "request_id" : "decision_id";
  const request_id = Object.hasOwn(body, field) ? body[field] : newId?.();
  if (!uuid(request_id)) invalid();
  if (stop) {
    const { service, kind } = body;
    if (!PILOT_SERVICES.includes(service) || !PILOT_STOP_KINDS.includes(kind)) invalid();
    return { operation, service, kind, request_id, stop_request_id: null };
  }
  if (operation === "register-capture") {
    // The relay requires a kind even for decisions without a stop.
    return { operation, service: "paper", kind: "pause", request_id, stop_request_id: null };
  }
  if (!uuid(body.stop_request_id) || request_id === body.stop_request_id) invalid();
  if (operation === "reset-paper") {
    if (typeof body.cancel_all !== "boolean") invalid();
    // Only the durable stop receipt can supply the kind.
    return { operation, service: "paper", request_id, stop_request_id: body.stop_request_id, cancel_all: body.cancel_all };
  }
  return { operation, service: "paper", kind: "pause", request_id, stop_request_id: body.stop_request_id };
}

export function pilotRelayInputs({ operation, service, kind, request_id, stop_request_id, cancel_all }) {
  return { action: operation, service, kind, request_id, ...(stop_request_id ? { stop_request_id } : {}),
    ...(operation === "reset-paper" ? { cancel_all } : {}) };
}

export function validPilotOutcome(phase, runId) {
  if (phase === "accepted") {
    return typeof runId === "string" && /^[1-9][0-9]*$/.test(runId) && Number.isSafeInteger(Number(runId));
  }
  return (phase === "unknown" || phase === "rejected") && runId === null;
}

import { pilotTimeKey } from "../../contracts/pilot-status.js";
import { deskErrorResponse, deskResponse } from "../desk/http.js";
import { PILOT_SERVICES } from "../pilot_ops/constants.js";
import { canonicalResearchTaskJson } from "../research_task/helpers.js";
import { closeUpdates, splitCloses } from "./closes.js";
import { PILOT_STATUS_MAX_BYTES, PILOT_STATUS_PREFIX } from "./constants.js";
import { pilotStatusRecords, storedPilotStatus } from "./helpers.js";

export function pilotAuthError(request, env, name, json) {
  const token = env[name];
  if (typeof token !== "string" || !token.trim() || Object.entries(env).some(([key, value]) =>
    key !== name && (key.endsWith("_TOKEN") || key === "SESSION_SECRET") && value === token)) {
    return json({ ok: false, error: "pilot_status_auth_unavailable" }, 503);
  }
  if (request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] !== token) {
    return json({ ok: false, error: "pilot_status_auth_invalid" }, 401);
  }
}

export async function syncPilotStatusResponseImpl(request, env, { json, readBoundedJson, configStore }) {
  const denied = pilotAuthError(request, env, "PILOT_STATUS_SYNC_TOKEN", json);
  if (denied) return denied;
  const store = configStore(env);
  if (!store) return json({ ok: false, error: "pilot_status_store_unavailable" }, 503);
  const { body, closes } = splitCloses(await readBoundedJson(request, PILOT_STATUS_MAX_BYTES));
  const records = pilotStatusRecords(body);
  if (!records) return json({ ok: false, error: "pilot_status_invalid" }, 400);

  try {
    // Check every supplied service before writing. An exact retry skips completed writes.
    const updates = [];
    for (const [service, record] of records) {
      const key = PILOT_STATUS_PREFIX + service;
      const previous = storedPilotStatus(service, await store.get(key));
      if (previous && pilotTimeKey(previous.generated_at) >= pilotTimeKey(record.generated_at)) {
        if (canonicalResearchTaskJson(previous) === canonicalResearchTaskJson(record)) continue;
        return json({ ok: false, error: "pilot_status_conflict" }, 409);
      }
      updates.push([key, JSON.stringify(record)]);
    }
    updates.push(...await closeUpdates(store, closes));
    await Promise.all(updates.map(([key, value]) => store.put(key, value)));
    return json({ ok: true, updated: updates.length });
  } catch {
    return json({ ok: false, error: "pilot_status_store_unavailable" }, 503);
  }
}

export async function pilotStatusResponseImpl({ authorize, read, readOps, repository }) {
  try {
    await authorize();
  } catch (error) {
    return deskErrorResponse(error);
  }
  // A service without any stored record has never reported. A failed read or a broken record does not count as that.
  const unreported = [];
  const entries = await Promise.all(PILOT_SERVICES.map(async service => {
    try {
      const text = await read(PILOT_STATUS_PREFIX + service);
      if (text === null) unreported.push(service);
      return [service, storedPilotStatus(service, text)];
    } catch {
      return [service, null];
    }
  }));
  const services = Object.fromEntries(entries);
  let ops = null;
  try {
    const result = await readOps();
    if (result.ok) ops = result.services;
  } catch { /* The summary remains useful when receipts are unavailable. */ }
  const stop_repository = typeof repository === "string" && /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/.test(repository)
    ? repository : null;
  return deskResponse("pilot_status", { services, ops, stop_repository, complete: entries.every(([, record]) => record !== null), unreported });
}

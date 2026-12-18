import { pilotTimeKey } from "../../contracts/pilot-status.js";
import { deskErrorResponse, deskResponse } from "../desk/http.js";
import { PILOT_SERVICES } from "../pilot_ops/constants.js";
import { canonicalResearchTaskJson } from "../research_task/helpers.js";
import { PILOT_STATUS_MAX_BYTES, PILOT_STATUS_PREFIX } from "./constants.js";
import { pilotStatusRecords, storedPilotStatus } from "./helpers.js";

export async function syncPilotStatusResponseImpl(request, env, { json, readBoundedJson, configStore }) {
  const token = env.PILOT_STATUS_SYNC_TOKEN;
  if (typeof token !== "string" || !token.trim() || Object.entries(env).some(([key, value]) =>
    key !== "PILOT_STATUS_SYNC_TOKEN" && (key.endsWith("_TOKEN") || key === "SESSION_SECRET") && value === token)) {
    return json({ ok: false, error: "pilot_status_auth_unavailable" }, 503);
  }
  if (request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] !== token) {
    return json({ ok: false, error: "pilot_status_auth_invalid" }, 401);
  }
  const store = configStore(env);
  if (!store) return json({ ok: false, error: "pilot_status_store_unavailable" }, 503);
  const records = pilotStatusRecords(await readBoundedJson(request, PILOT_STATUS_MAX_BYTES));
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
    await Promise.all(updates.map(([key, value]) => store.put(key, value)));
    return json({ ok: true, updated: updates.length });
  } catch {
    return json({ ok: false, error: "pilot_status_store_unavailable" }, 503);
  }
}

export async function pilotStatusResponseImpl({ authorize, read }) {
  try {
    await authorize();
  } catch (error) {
    return deskErrorResponse(error);
  }
  const entries = await Promise.all(PILOT_SERVICES.map(async service => {
    try {
      return [service, storedPilotStatus(service, await read(PILOT_STATUS_PREFIX + service))];
    } catch {
      return [service, null];
    }
  }));
  return deskResponse("pilot_status", { services: Object.fromEntries(entries), complete: entries.every(([, record]) => record !== null) });
}

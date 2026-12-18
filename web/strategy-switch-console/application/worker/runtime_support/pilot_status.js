import { configStore } from "../../config_kv.js";
import { pilotStatusResponseImpl, syncPilotStatusResponseImpl } from "../../pilot_status/http.js";
import { json, readBoundedJson } from "./http_utils.js";
import { deskAuth } from "./session_auth.js";

export function syncPilotStatusResponse(request, env) {
  return syncPilotStatusResponseImpl(request, env, { configStore, json, readBoundedJson });
}

export function pilotStatusResponse(request, env) {
  return pilotStatusResponseImpl({
    authorize: () => deskAuth(request, env, { admin: true }),
    read: key => env.STRATEGY_SWITCH_CONFIG?.get(key),
  });
}

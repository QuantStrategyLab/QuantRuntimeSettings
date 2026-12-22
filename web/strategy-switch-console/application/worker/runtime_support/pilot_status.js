import { runtimeInstanceDeskRead } from "../../runtime_instances/command.js";
import { configStore } from "../../config_kv.js";
import { pilotStatusResponseImpl, syncPilotStatusResponseImpl } from "../../pilot_status/http.js";
import { json, readBoundedJson } from "./http_utils.js";
import { deskAuth } from "./session_auth.js";

export function syncPilotStatusResponse(request, env) {
  return syncPilotStatusResponseImpl(request, env, { configStore, json, readBoundedJson });
}

export function pilotStatusResponse(request, env) {
  return pilotStatusResponseImpl({
    authorize: () => deskAuth(request, env, { admin: true, readonlyVerify: true }),
    readOps: () => runtimeInstanceDeskRead(env, { action: "pilot_ops_read" }),
    repository: env.PILOT_STOP_REPOSITORY,
    read: key => env.STRATEGY_SWITCH_CONFIG?.get(key),
  });
}

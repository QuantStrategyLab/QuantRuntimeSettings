import { currentPilotControl } from "../../pilot_ops/http.js";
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
    async readOps() {
      const result = await runtimeInstanceDeskRead(env, { action: "pilot_ops_read" });
      if (result.ok && env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY) {
        result.services.live.runtime = await currentPilotControl(env, runtimeInstanceDeskRead).catch(() => null);
      }
      return result;
    },
    repository: env.PILOT_STOP_REPOSITORY,
    read: key => env.STRATEGY_SWITCH_CONFIG?.get(key),
  });
}

import { readSession } from "../../auth/session.js";
import { fetchWithTimeout } from "../../auth/fetch.js";
import { PILOT_STATUS_PREFIX } from "../../pilot_status/constants.js";
import { storedPilotStatus } from "../../pilot_status/helpers.js";
import { pilotOpsResponse, pilotRuntimeResponse } from "../../pilot_ops/http.js";
import { runtimeInstanceCommand, runtimeInstanceDeskRead } from "../../runtime_instances/command.js";
import { DEFAULT_REPOSITORY } from "./constants.js";
import { json, readBoundedJson, requireSameOrigin } from "./http_utils.js";

const deps = {
  async paperStatus(env) {
    try {
      return storedPilotStatus("paper", await env.STRATEGY_SWITCH_CONFIG?.get(PILOT_STATUS_PREFIX + "paper"));
    } catch {
      return null;
    }
  },
  command: runtimeInstanceCommand, defaultRepository: DEFAULT_REPOSITORY,
  fetchWithTimeout, json, readBoundedJson, readSession, requireSameOrigin,
};

export function pilotStopResponse(request, env) {
  return pilotOpsResponse(request, env, "stop", deps);
}

export function pilotResumePaperResponse(request, env) {
  return pilotOpsResponse(request, env, "open-resume", deps);
}

export function pilotResetPaperResponse(request, env) {
  return pilotOpsResponse(request, env, "reset-paper", deps);
}

export function pilotRegisterCaptureResponse(request, env) {
  return pilotOpsResponse(request, env, "register-capture", deps);
}

export function pilotCommandResponse(request, env) {
  const operation = new URL(request.url).pathname.split("/").at(-1);
  return pilotOpsResponse(request, env, operation === "resume-paper" ? "open-resume" : operation, deps);
}

export function pilotRuntimeControlResponse(request, env) {
  return pilotRuntimeResponse(request, env, { ...deps, read: runtimeInstanceDeskRead });
}

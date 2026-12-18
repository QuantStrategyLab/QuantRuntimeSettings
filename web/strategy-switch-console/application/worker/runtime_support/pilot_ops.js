import { readSession } from "../../auth/session.js";
import { fetchWithTimeout } from "../../auth/fetch.js";
import { pilotOpsResponse } from "../../pilot_ops/http.js";
import { runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { DEFAULT_REPOSITORY } from "./constants.js";
import { json, readBoundedJson, requireSameOrigin } from "./http_utils.js";

const deps = {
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

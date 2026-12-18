import { HttpError } from "../http_error.js";
import { githubHeaders } from "../auth/github.js";
import { PILOT_RELAY_WORKFLOW, PILOT_REQUEST_MAX_BYTES, PILOT_STOP_KINDS } from "./constants.js";
import { pilotRequest, pilotRelayInputs, validPilotOutcome } from "./helpers.js";

async function dispatchRelay(env, request, deps) {
  const repo = env.RUNTIME_SETTINGS_REPO || deps.defaultRepository;
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${PILOT_RELAY_WORKFLOW}/dispatches`;
  if (!env.RUNTIME_SETTINGS_DISPATCH_TOKEN) return { phase: "rejected", run_id: null };
  try {
    const response = await deps.fetchWithTimeout(url, {
      method: "POST", redirect: "error", headers: githubHeaders(env.RUNTIME_SETTINGS_DISPATCH_TOKEN),
      body: JSON.stringify({ ref: "main", return_run_details: true, inputs: pilotRelayInputs(request) }),
    });
    if (response.status === 200) {
      const { workflow_run_id: id } = await response.json();
      if (Number.isSafeInteger(id) && id > 0) return { phase: "accepted", run_id: String(id) };
    } else if (response.status >= 400 && response.status < 500 && response.status !== 429) {
      return { phase: "rejected", run_id: null };
    }
  } catch { /* Delivery may have succeeded. Never resend a claimed request. */ }
  return { phase: "unknown", run_id: null };
}

function receipt(json, input, record, replayed) {
  const valid = validPilotOutcome(record?.phase, record?.workflow_run_id);
  const reserved = record?.phase === "reserved" && record.workflow_run_id === null;
  const phase = valid || reserved ? record.phase : "unknown";
  const rejected = phase === "rejected";
  return json({ ...input, phase, workflow_run_id: valid ? record.workflow_run_id : null,
    ok: !rejected, replayed, ...(rejected ? { error: "pilot_dispatch_rejected" } : {}) },
    rejected ? 502 : 200);
}

export async function pilotOpsResponse(request, env, operation, deps) {
  const { requireSameOrigin, readSession, readBoundedJson, command, json } = deps;
  if (request.method !== "POST") throw new HttpError("method_not_allowed", 405);
  requireSameOrigin(request, { requireOrigin: true });
  const session = await readSession(request, env);
  if (!session) throw new HttpError("login_required", 401);
  if (!session.admin || session.readonlyVerify) throw new HttpError("admin_required", 403);

  const body = await readBoundedJson(request, PILOT_REQUEST_MAX_BYTES);
  const input = pilotRequest(operation, body, () => crypto.randomUUID());
  const args = { operation, body: { ...body, [operation === "stop" ? "request_id" : "decision_id"]: input.request_id } };
  const claim = await command(env, { action: "pilot_ops_claim", ...args });
  if (!claim.ok || Object.keys(input).some(key => claim.record?.[key] !== input[key])) {
    throw new HttpError("pilot_claim_unconfirmed", 503);
  }
  if (operation === "reset-paper") {
    const { kind } = claim.record;
    if (!PILOT_STOP_KINDS.includes(kind) || (kind === "emergency" && !input.cancel_all)) {
      throw new HttpError("pilot_claim_unconfirmed", 503);
    }
    input.kind = kind;
  }
  if (claim.state === "replay") return receipt(json, input, claim.record, true);
  if (claim.state !== "reserved" || claim.record.phase !== "reserved" || claim.record.workflow_run_id !== null) {
    throw new HttpError("pilot_claim_unconfirmed", 503);
  }

  const outcome = await dispatchRelay(env, input, deps);
  try {
    const result = await command(env, { action: "pilot_ops_record", ...args, ...outcome });
    return receipt(json, input, result.record, false);
  } catch {
    return receipt(json, input, null, false);
  }
}

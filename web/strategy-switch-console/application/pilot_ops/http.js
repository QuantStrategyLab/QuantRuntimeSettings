import { HK_STOP_REQUEST_ID } from "../hk_stop/constants.js";
import { pilotAuthError } from "../pilot_status/http.js";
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

function receipt(input, record, replayed) {
  const valid = validPilotOutcome(record?.phase, record?.workflow_run_id);
  const reserved = record?.phase === "reserved" && record.workflow_run_id === null;
  const phase = valid || reserved ? record.phase : "unknown";
  const rejected = phase === "rejected";
  const identity = input.operation === "zero-check"
    ? { operation: input.operation, service: input.service, kind: input.kind, request_id: input.stop_request_id, check_id: input.request_id }
    : input;
  return { ...identity, phase, workflow_run_id: valid ? record.workflow_run_id : null,
    ok: !rejected, replayed, ...(rejected ? { error: "pilot_dispatch_rejected" } : {}) };
}

function pilotIdentity(env) {
  const key = env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY;
  if (typeof key !== "string" || !key.trim()) throw new HttpError("pilot_unconfigured", 503);
  return { platform: "ibkr", key, joint: true };
}

export async function currentPilotControl(env, read) {
  const result = await read(env, { ...pilotIdentity(env), action: "runtime_control_pilot_read" });
  if (result?.ok !== true || result.service !== "live" || typeof result.enabled !== "boolean"
      || !Number.isSafeInteger(result.stop_revision) || result.stop_revision < 1) {
    throw new HttpError("pilot_control_unavailable", 503);
  }
  return result;
}

async function writeControl(env, command, fields) {
  const identity = pilotIdentity(env);
  const result = await command(env, { ...identity, requested_at: new Date().toISOString(), reason: "paused",
    action: fields.enabled ? "runtime_control_pilot_resume" : "runtime_control_pilot_stop", ...fields });
  const row = result?.record;
  if (result?.ok !== true || row?.canonical_account_key !== identity.key || row.halted !== !fields.enabled
      || !Number.isSafeInteger(row.stop_revision) || row.stop_revision < 1
      || (fields.stop_request_id ? row.stop_request_id !== fields.stop_request_id || row.kind !== fields.kind
        : row.request_id !== fields.request_id || row.stop_revision !== fields.expected_stop_revision + 1)) {
    throw new HttpError("pilot_control_unavailable", 503);
  }
  return { ok: result.role_written === true, enabled: !row.halted, stop_revision: row.stop_revision,
    runtime_request_id: row.request_id };
}

export async function pilotRuntimeResponse(request, env, { json, readBoundedJson, command, read }) {
  const get = request.method === "GET";
  const denied = pilotAuthError(request, env, get ? "PILOT_RUNTIME_CONTROL_READ_TOKEN" : "PILOT_RUNTIME_CONTROL_TOKEN", json);
  if (denied) return denied;
  if (new URL(request.url).search) throw new HttpError("pilot_invalid_query", 400);
  if (get) return json(await currentPilotControl(env, read));
  const body = await readBoundedJson(request, PILOT_REQUEST_MAX_BYTES);
  if (body?.service !== "live" || Object.keys(body).length !== 4 || typeof body.enabled !== "boolean"
      || typeof body.request_id !== "string" || !HK_STOP_REQUEST_ID.test(body.request_id)
      || !Number.isSafeInteger(body.expected_revision) || body.expected_revision < 1) throw new HttpError("pilot_request_invalid", 400);
  const { request_id, enabled, expected_revision } = body;
  const result = await writeControl(env, command, { actor: "qio", request_id, enabled, expected_stop_revision: expected_revision });
  return json(result.ok ? result : { ...result, error: "pilot_role_write_unconfirmed" }, result.ok ? 200 : 503);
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
  if (operation === "cancel-all") {
    const result = await command(env, { action: "pilot_ops_confirm", operation, body });
    return json(result);
  }
  const relay = relayReceipt(env, operation, input, body, deps);
  if (operation !== "stop" || input.service !== "live") {
    const result = await relay;
    return json(result, result.ok ? 200 : 502);
  }
  // Neither the dispatch claim nor the runtime latch waits for the other.
  const runtimeId = crypto.randomUUID();
  const runtime = writeControl(env, command, { actor: session.login, enabled: false,
    request_id: runtimeId, stop_request_id: input.request_id, kind: input.kind });
  const [sent, applied] = await Promise.allSettled([relay, runtime]);
  if (sent.status === "rejected") throw sent.reason;
  const control = applied.status === "fulfilled" ? applied.value : null;
  const result = sent.value;
  const ok = result.phase === "accepted" && control?.ok === true;
  return json({ ...result, ok, runtime_request_id: control?.runtime_request_id ?? runtimeId,
    runtime_revision: control?.stop_revision ?? null, runtime_applied: control?.ok === true,
    ...(!ok && { error: result.error ?? "pilot_stop_unconfirmed" }) }, result.ok ? 200 : 502);
}

async function relayReceipt(env, operation, input, body, deps) {
  const { command } = deps;
  const field = operation === "stop" ? "request_id" : operation === "zero-check" ? "check_id" : "decision_id";
  const args = { operation, body: { ...body, [field]: input.request_id } };
  // The stop path has no dependency on the status cache.
  const status = ["open-resume", "reset-paper", "reconcile-reset", "zero-check"].includes(operation)
    ? await deps.paperStatus(env) : null;
  let claim;
  try {
    claim = await command(env, { action: "pilot_ops_claim", ...args, status });
  } catch (error) {
    // An unavailable receipt store must not also take down the independent LIVE relay.
    // QIO deduplicates by the original UUID. Never claim delivery without a durable receipt.
    const unavailable = error?.status >= 500 || error?.message === "runtime_instance_transaction_failed";
    if (operation !== "stop" || input.service !== "live" || !unavailable) throw error;
    await dispatchRelay(env, input, deps);
    return receipt(input, null, false);
  }
  if (!claim.ok || Object.keys(input).some(key => claim.record?.[key] !== input[key])) {
    throw new HttpError("pilot_claim_unconfirmed", 503);
  }
  if (operation === "reset-paper" || operation === "reconcile-reset") {
    const { kind } = claim.record;
    if (!PILOT_STOP_KINDS.includes(kind) || (kind === "emergency" && !input.cancel_all)) {
      throw new HttpError("pilot_claim_unconfirmed", 503);
    }
    input.kind = kind;
  }
  if (claim.state === "replay") return receipt(input, claim.record, true);
  if (claim.state !== "reserved" || claim.record.phase !== "reserved" || claim.record.workflow_run_id !== null) {
    throw new HttpError("pilot_claim_unconfirmed", 503);
  }

  const outcome = await dispatchRelay(env, input, deps);
  try {
    const result = await command(env, { action: "pilot_ops_record", ...args, ...outcome });
    return receipt(input, result.record, false);
  } catch {
    return receipt(input, null, false);
  }
}

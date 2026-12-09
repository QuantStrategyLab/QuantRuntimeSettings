// Dedicated sync-token and cycle-health guards extracted from runtime_support.js.
import { ACCOUNT_FACTS_FUTURE_SKEW_MS, ACCOUNT_FACTS_MAX_BODY_BYTES, ACCOUNT_FACTS_STALE_MS, accountFactsOptionMatchesBinding } from "../../../account_facts.js";
import { canonicalCycleJson, compareCycleInstants, CycleHealthError, cycleHealthSha256, normalizeCycleHealth, normalizeCycleInstant } from "../../../runtime_cycle_health.js";
import { normalizeControlPlaneIdentifier } from "../../control_plane/helpers.js";
import { HttpError } from "../../http_error.js";
import { hasRuntimeInstanceStore, runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { normalizeRuntimeTargetLifecycleSourceSnapshot } from "../../runtime_target_lifecycle/helpers.js";
import { loadAccountFactsBindings, requireDedicatedAccountFactsSyncToken } from "./account_facts.js";
import { loadAccountOptionsConfig } from "./config_store.js";
import { json, readBoundedJson } from "./http_utils.js";

export function requireDedicatedStrategyHealthSyncToken(request, env) {
  const expected = String(env.STRATEGY_HEALTH_SYNC_TOKEN || "");
  if (!expected) throw new HttpError("strategy health sync token is not configured", 500);
  const header = request.headers.get("Authorization") || "";
  const token = header.match(/^Bearer\s+(.+)$/i)?.[1] || "";
  if (token !== expected) throw new HttpError("strategy health sync token is invalid", 401);
}

export function requireDedicatedAdaptiveSelectionSyncToken(request, env) {
  const expected = String(env.ADAPTIVE_SELECTION_SYNC_TOKEN || "");
  if (!expected) throw new HttpError("adaptive selection sync token is not configured", 500);
  const header = request.headers.get("Authorization") || "";
  const token = header.match(/^Bearer\s+(.+)$/i)?.[1] || "";
  if (token !== expected) throw new HttpError("adaptive selection sync token is invalid", 401);
}

export function requireDedicatedExecutionEvidenceSyncToken(request, env) {
  const expected = String(env.EXECUTION_EVIDENCE_SYNC_TOKEN || "");
  if (!expected) throw new HttpError("execution evidence sync token is not configured", 500);
  const header = request.headers.get("Authorization") || "";
  const token = header.match(/^Bearer\s+(.+)$/i)?.[1] || "";
  if (token !== expected) throw new HttpError("execution evidence sync token is invalid", 401);
}

export function requireCycleHealthProvisionToken(request, env) {
  const expected = String(env.STRATEGY_SWITCH_SYNC_TOKEN || env.RUNTIME_SETTINGS_DISPATCH_TOKEN || "");
  if (!expected) throw new HttpError("cycle_health_provisioner_unavailable", 503);
  const sourceTokens = [
    env.ACCOUNT_FACTS_SYNC_TOKEN, env.IBKR_ACCOUNT_FACTS_SYNC_TOKEN,
    env.SCHWAB_ACCOUNT_FACTS_SYNC_TOKEN, env.FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN, env.BINANCE_ACCOUNT_FACTS_SYNC_TOKEN,
    env.EXECUTION_EVIDENCE_SYNC_TOKEN, env.STRATEGY_HEALTH_SYNC_TOKEN, env.ADAPTIVE_SELECTION_SYNC_TOKEN,
  ].filter(Boolean).map(String);
  if (sourceTokens.includes(expected)) throw new HttpError("cycle_health_provisioner_token_alias", 503);
  const token = (request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1] || "";
  if (token !== expected) throw new HttpError("cycle_health_provisioner_token_invalid", 401);
}

export async function resolveCycleHealthBindingFingerprint(env, targetId, bindingId) {
  const config = await loadAccountOptionsConfig(env);
  const options = Array.isArray(config?.options?.longbridge) ? config.options.longbridge : [];
  const matches = options.filter(o => o.runtime_status_target_id === targetId);
  const allMatches = Object.entries(config?.options || {}).flatMap(([platform, items]) =>
    (Array.isArray(items) ? items : []).filter(o => o.runtime_status_target_id === targetId).map(o => ({ platform, key: o.key })));
  if (matches.length !== 1 || allMatches.length !== 1 || allMatches[0].platform !== "longbridge"
    || options.filter(o => o.key === matches[0]?.key).length !== 1) throw new HttpError("cycle_health_option_not_unique", 409);
  const bindings = await loadAccountFactsBindings(env);
  const bound = bindings?.bindings?.filter(b => b.platform === "longbridge" && b.account_key === matches[0].key) || [];
  if (bound.length !== 1 || bound[0].account_scope !== "paper" || bound[0].source_binding.id !== bindingId
    || !accountFactsOptionMatchesBinding(matches[0], bound[0])) throw new HttpError("cycle_health_binding_mismatch", 409);
  return cycleHealthSha256({ binding: bound[0], runtime_status_target_id: targetId });
}

export async function runtimeCycleHealthAdmissionResponse(request, env) {
  try {
    requireCycleHealthProvisionToken(request, env);
    if (!hasRuntimeInstanceStore(env)) throw new HttpError("cycle_health_store_unavailable", 503);
    const raw = await readBoundedJson(request, 8192);
    const fields = ["source_id", "target_id", "configuration_sha256", "required_from", "expected_authority_revision"];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)
      || Object.keys(raw).length !== fields.length || fields.some(field => !Object.hasOwn(raw, field))) {
      throw new HttpError("cycle_health_admission_request_invalid", 400);
    }
    const sourceId = normalizeControlPlaneIdentifier(raw.source_id, "source_id", false);
    const targetId = raw.target_id;
    if (targetId !== "longbridge.paper" || !/^[a-f0-9]{64}$/.test(raw.configuration_sha256 || "")
      || !Number.isSafeInteger(raw.expected_authority_revision) || raw.expected_authority_revision < 0) {
      throw new HttpError("cycle_health_admission_request_invalid", 400);
    }
    const requiredFrom = normalizeCycleInstant(raw.required_from);
    const bindingId = request.headers.get("X-QSL-Source-Binding-ID") || "";
    if (!/^[a-f0-9]{64}$/.test(bindingId)) throw new HttpError("cycle_health_binding_required", 409);
    const bindingFingerprint = await resolveCycleHealthBindingFingerprint(env, targetId, bindingId);
    return json(await runtimeInstanceCommand(env, {
      action: "cycle_health_provision", source_id: sourceId, target_id: targetId,
      binding_fingerprint: bindingFingerprint, configuration_sha256: raw.configuration_sha256,
      required_from: requiredFrom, expected_authority_revision: raw.expected_authority_revision,
    }));
  } catch (error) {
    if (error instanceof HttpError || error instanceof CycleHealthError) {
      return json({ ok: false, error: error.message }, error.status || 400);
    }
    console.error("cycle_health_admission_unexpected_error", error?.name || "Error");
    return json({ ok: false, error: "cycle_health_admission_unavailable" }, 500);
  }
}

export async function runtimeCycleHealthSourceResponse(request, env) {
  try {
    const platform = requireDedicatedAccountFactsSyncToken(request, env);
    if (platform !== "longbridge") throw new HttpError("cycle_health_token_platform_mismatch", 403);
    const dedicated = String(env.ACCOUNT_FACTS_SYNC_TOKEN || "");
    if ([env.EXECUTION_EVIDENCE_SYNC_TOKEN, env.BINANCE_ACCOUNT_FACTS_SYNC_TOKEN].some(t => t && String(t) === dedicated)) {
      throw new HttpError("cycle_health_token_alias", 503);
    }
    if (!hasRuntimeInstanceStore(env)) throw new HttpError("cycle_health_store_unavailable", 503);
    const url = new URL(request.url);
    let source, targetId, sourceId, historyCursor = null;
    const bindingId = request.headers.get("X-QSL-Source-Binding-ID") || "";
    if (!/^[a-f0-9]{64}$/.test(bindingId)) throw new HttpError("cycle_health_binding_required", 409);
    if (request.method === "GET") {
      if ([...url.searchParams.keys()].some(k => !["source_id", "target_id", "history_cursor"].includes(k))
        || url.searchParams.getAll("source_id").length !== 1 || url.searchParams.getAll("target_id").length !== 1
        || url.searchParams.getAll("history_cursor").length > 1) throw new HttpError("cycle_health_invalid_query", 400);
      sourceId = normalizeControlPlaneIdentifier(url.searchParams.get("source_id"), "source_id", false);
      targetId = url.searchParams.get("target_id");
      historyCursor = url.searchParams.get("history_cursor");
      if (historyCursor !== null) {
        if (historyCursor.length > 512) throw new HttpError("cycle_health_history_cursor_invalid", 400);
      }
    } else {
      const raw = await readBoundedJson(request, ACCOUNT_FACTS_MAX_BODY_BYTES);
      if (!Array.isArray(raw?.targets) || raw.targets.length !== 1) throw new HttpError("cycle_health_one_target_required", 400);
      const { cycle_health: health, ...legacyTarget } = raw.targets[0];
      if (!health) throw new HttpError("cycle_health_extension_required", 400);
      // Reuse the lifecycle shape with the companion member removed. The legacy
      // normalizer and legacy POST still reject this extension as before.
      source = normalizeRuntimeTargetLifecycleSourceSnapshot({ ...raw, targets: [legacyTarget] });
      normalizeCycleInstant(raw.generated_at); normalizeCycleInstant(raw.computed_at);
      if (raw.generated_at !== raw.computed_at || source.data_status !== "ready") throw new HttpError("cycle_health_observation_time_mismatch", 400);
      source.generated_at = raw.generated_at; source.computed_at = raw.computed_at;
      if (legacyTarget.deployment?.observed_at !== undefined) {
        source.targets[0].deployment.observed_at = normalizeCycleInstant(legacyTarget.deployment.observed_at);
        if (compareCycleInstants(legacyTarget.deployment.observed_at, raw.computed_at) > 0) throw new HttpError("cycle_health_deployment_chronology", 400);
      }
      const age = Date.now() - Date.parse(source.computed_at);
      if (age > ACCOUNT_FACTS_STALE_MS || age < -ACCOUNT_FACTS_FUTURE_SKEW_MS) throw new HttpError("cycle_health_observation_age", 409);
      targetId = source.targets[0].target_id; sourceId = source.source_id;
      source.targets[0].cycle_health = await normalizeCycleHealth(health, {
        target_id: targetId, source_binding_id: bindingId, observed_at: source.computed_at,
      });
    }
    if (targetId !== "longbridge.paper" || (source && (source.targets[0].target.platform !== "longbridge" || source.targets[0].target.execution_mode !== "paper"))) throw new HttpError("cycle_health_paper_target_required", 403);
    const bindingFingerprint = await resolveCycleHealthBindingFingerprint(env, targetId, bindingId);
    const identity = { source_id: sourceId, target_id: targetId, binding_fingerprint: bindingFingerprint, source_binding_id: bindingId };
    const admission = await runtimeInstanceCommand(env, { ...identity, action: "cycle_health_admission" });
    if (source && source.targets[0].cycle_health.configuration_sha256 !== admission.configuration_sha256) throw new HttpError("cycle_health_configuration_not_admitted", 409);
    const command = { ...identity, ...admission, action: source ? "cycle_health_put" : "cycle_health_read",
      ...(historyCursor ? { history_cursor: historyCursor } : {}) };
    if (source) {
      command.observation = source;
      command.observation_json = canonicalCycleJson(source);
      command.observation_sha256 = await cycleHealthSha256(source);
      command.received_at = new Date().toISOString();
    }
    return json(await runtimeInstanceCommand(env, command));
  } catch (error) {
    if (error instanceof HttpError || error instanceof CycleHealthError) {
      return json({ ok: false, error: error.message }, error.status || 400);
    }
    console.error("cycle_health_source_unexpected_error", error?.name || "Error");
    return json({ ok: false, error: "cycle_health_invalid_source" }, 500);
  }
}

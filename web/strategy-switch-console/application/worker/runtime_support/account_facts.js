// Account-facts bindings, sync dispatch and read response helpers extracted from runtime_support.js.
import { ACCOUNT_FACTS_BINDINGS_KEY, ACCOUNT_FACTS_MAX_BODY_BYTES, AccountFactsError, accountFactsOptionMatchesBinding, accountFactsReadModelEnabled, accountFactsScopesMatchForPlatform, FIRSTRADE_ACCOUNT_FACTS_PLATFORM, IBKR_ACCOUNT_FACTS_PLATFORM, normalizeAccountFactsBindings, normalizeIbkrPeriodReturn, resolveTrustedAccountFactsBinding, SCHWAB_ACCOUNT_FACTS_PLATFORM } from "../../../account_facts.js";
import { normalizeExecutions } from "../../account_facts/executions.js";
import { dateOnlyExternalFlow, externalFlowEnabled, normalizeExternalFlow } from "../../account_facts/external_flow.js";
import { accountFactsHistoryResponse as accountFactsHistoryResponseImpl, accountFactsResponse as accountFactsResponseImpl } from "../../account_facts/read.js";
import { syncAccountFactsResponse as syncAccountFactsResponseImpl } from "../../account_facts/sync.js";
import { readSession } from "../../auth/session.js";
import { HttpError } from "../../http_error.js";
import { sha256Hex } from "../../research_task/helpers.js";
import { mirrorExternalFlowsToKv } from "../../runtime_control_config/http.js";
import { fetchManagementReadback } from "../../runtime_instances/account_management_readback.js";
import { hasRuntimeInstanceStore, runtimeInstanceCommand, runtimeInstanceDeskRead } from "../../runtime_instances/command.js";
import { hasConfigStore, loadAccountOptionsConfig, readConfigJson, writeConfigJson } from "./config_store.js";
import { json, readBoundedJson } from "./http_utils.js";

export function requireDedicatedAccountFactsSyncToken(request, env) {
  const configured = [
    ["longbridge", String(env.ACCOUNT_FACTS_SYNC_TOKEN || "")],
    [IBKR_ACCOUNT_FACTS_PLATFORM, String(env.IBKR_ACCOUNT_FACTS_SYNC_TOKEN || "")],
    [SCHWAB_ACCOUNT_FACTS_PLATFORM, String(env.SCHWAB_ACCOUNT_FACTS_SYNC_TOKEN || "")],
    [FIRSTRADE_ACCOUNT_FACTS_PLATFORM, String(env.FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN || "")],
  ].filter(([, token]) => token);
  const firstradeToken = String(env.FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN || "");
  if (firstradeToken && [env.BINANCE_ACCOUNT_FACTS_SYNC_TOKEN, env.EXECUTION_EVIDENCE_SYNC_TOKEN,
    env.STRATEGY_SWITCH_SYNC_TOKEN, env.RECONCILIATION_RECOVERY_SYNC_TOKEN,
    env.RECONCILIATION_RECOVERY_CONTROLLER_TOKEN, env.CYCLE_HEALTH_PROVISIONER_TOKEN]
    .some(other => other && String(other) === firstradeToken)) {
    throw new HttpError("account_facts_sync_token_ambiguous", 503);
  }
  if (new Set(configured.map(([, token]) => token)).size !== configured.length) {
    throw new HttpError("account_facts_sync_token_ambiguous", 503);
  }
  if (!configured.length) throw new HttpError("account_facts_sync_token_not_configured", 500);
  const header = request.headers.get("Authorization") || "";
  const token = header.match(/^Bearer\s+(.+)$/i)?.[1] || "";
  const match = configured.find(([, expected]) => token === expected);
  if (match) return match[0];
  throw new HttpError("account_facts_sync_token_invalid", 401);
}

export function accountFactsDisabledResponse() {
  return json({ ok: false, error: "account_facts_disabled" }, 404);
}

export function accountFactsErrorResponse(error, endpoint = "read") {
  const code = error instanceof AccountFactsError ? error.code
    : error instanceof HttpError ? error.message
    : error?.message || "invalid_account_facts_history";
  const status = error?.status || 400;
  console.warn("account_facts_refused", {
    endpoint,
    http_status: status,
    error_category: typeof code === "string" && /^[a-z][a-z0-9_]{2,63}$/.test(code) ? code : "unknown",
  });
  return json({ ok: false, error: code }, status);
}

export async function loadAccountFactsBindings(env, { propagateReadErrors = false } = {}) {
  if (!hasConfigStore(env)) {
    if (propagateReadErrors) throw new Error("account_facts_bindings_store_unavailable");
    return null;
  }
  let raw;
  try {
    raw = await readConfigJson(env, ACCOUNT_FACTS_BINDINGS_KEY);
  } catch (error) {
    if (propagateReadErrors) throw error;
    return null;
  }
  if (!raw) return null;
  return normalizeAccountFactsBindings(raw);
}

export async function loadStoredAccountFactsMap(env, accountOptions, bindings) {
  if (!hasRuntimeInstanceStore(env)) throw new HttpError("account_facts_store_unavailable", 503);
  const accounts = [];
  const bindingByAccount = new Map(
    (bindings?.bindings || []).map((item) => [`${item.platform}:${item.account_key}`, item]),
  );
  for (const [platform, options] of Object.entries(accountOptions || {})) {
    if (!Array.isArray(options)) continue;
    for (const option of options) {
      if (!option || typeof option.key !== "string" || !option.key) continue;
      const binding = bindingByAccount.get(`${platform}:${option.key}`);
      if (!binding || !accountFactsOptionMatchesBinding(option, binding)) continue;
      accounts.push({
        platform,
        account_key: option.key,
        account_scope: binding.account_scope,
        account_selector: binding.account_selector,
        ...(platform === SCHWAB_ACCOUNT_FACTS_PLATFORM
          ? { broker_account_hash: binding.broker_account_hash }
          : {}),
        ...(platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM ? { broker_account_id: binding.broker_account_id } : {}),
        target_id: binding.target_id,
        source_binding_id: binding.source_binding.id,
      });
    }
  }
  const listed = await runtimeInstanceDeskRead(env, {
    action: "account_facts_list",
    accounts,
  });
  const storedByAccount = new Map();
  for (const row of listed.observations || []) {
    if (!row?.platform || !row?.account_key || !row?.payload) continue;
    storedByAccount.set(`${row.platform}:${row.account_key}`, row.payload);
  }
  return storedByAccount;
}

export function periodReturnCommand(binding, action) {
  return { action, platform: "ibkr", account_key: binding.account_key, account_scope: binding.account_scope,
    account_selector: binding.account_selector, target_id: binding.target_id, source_binding_id: binding.source_binding.id,
    ...(binding.history_source_binding_ids ? { history_source_binding_ids: binding.history_source_binding_ids } : {}) };
}

export async function readBoundAccountExecutions(option, env) {
  if (option.platform !== "ibkr" || !accountFactsReadModelEnabled(env)) return null;
  const bindings = await loadAccountFactsBindings(env);
  const matches = (bindings?.bindings || []).filter(binding => binding.platform === option.platform
    && binding.account_key === option.key);
  if (!matches.length) return null;
  if (matches.length !== 1 || !accountFactsOptionMatchesBinding(option, matches[0])) {
    throw new HttpError("execution_account_unattributed", 409);
  }
  const stored = await runtimeInstanceCommand(env, periodReturnCommand(matches[0], "account_executions_read"));
  if (!stored.ok) throw new HttpError("execution_store_unavailable", 503);
  return stored.executions;
}

export async function syncAccountExternalFlowResponse(request, env) {
  if (!accountFactsReadModelEnabled(env)) return accountFactsDisabledResponse();
  try {
    const platform = requireDedicatedAccountFactsSyncToken(request, env);
    if (!hasConfigStore(env) || !hasRuntimeInstanceStore(env)) throw new HttpError("account_facts_store_unavailable", 503);
    const raw = await readBoundedJson(request, ACCOUNT_FACTS_MAX_BODY_BYTES);
    const fields = ["schema_version", "target_id", "source_binding_id", "account_scope", "account_selector", "externalFlow"];
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length !== fields.length
        || fields.some(key => !Object.hasOwn(raw, key)) || raw.schema_version !== "account_external_flow.v1") {
      throw new HttpError("invalid_external_flow", 400);
    }
    const bindings = await loadAccountFactsBindings(env);
    const resolved = resolveTrustedAccountFactsBinding(bindings, raw.target_id, raw.source_binding_id);
    if (!resolved.ok || resolved.binding.platform !== platform) throw new HttpError("account_facts_identity_mismatch", 409);
    const binding = resolved.binding;
    if (
      typeof raw.account_scope !== "string" || !raw.account_scope.trim()
      || typeof raw.account_selector !== "string" || !raw.account_selector.trim()
      || !accountFactsScopesMatchForPlatform(platform, binding.account_scope, raw.account_scope)
    ) {
      throw new HttpError("account_facts_identity_mismatch", 409);
    }
    const selectorMatches = raw.account_selector === binding.account_selector
      || (platform === "longbridge"
        && typeof binding.account_scope === "string" && binding.account_scope.trim() !== ""
        && raw.account_selector.trim().toUpperCase() === binding.account_scope.trim().toUpperCase())
      || (platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM
        && typeof binding.broker_account_id === "string" && binding.broker_account_id.trim() !== ""
        && raw.account_selector === binding.broker_account_id);
    if (!selectorMatches) {
      throw new HttpError("account_facts_identity_mismatch", 409);
    }
    const config = await loadAccountOptionsConfig(env);
    const options = (config.options?.[platform] || []).filter(item => item.key === binding.account_key);
    if (options.length !== 1 || !accountFactsOptionMatchesBinding(options[0], binding)) throw new HttpError("account_facts_account_unattributed", 409);
    const flow = normalizeExternalFlow(raw.externalFlow);
    if (!externalFlowEnabled(env) && !dateOnlyExternalFlow(flow)) throw new HttpError("external_flow_disabled", 409);
    const source = { ibkr: "ibkr_flex", schwab: "schwab_transactions", longbridge: "longbridge_cashflow", firstrade: "firstrade_history" }[platform];
    if (!source || flow.windows.some(w => w.source !== source)) throw new HttpError("external_flow_source_mismatch", 409);
    const stored = await runtimeInstanceCommand(env, { action: "account_external_flow_put", platform,
      account_key: binding.account_key, account_scope: binding.account_scope, account_selector: binding.account_selector,
      target_id: binding.target_id, source_binding_id: binding.source_binding.id,
      ...(platform === SCHWAB_ACCOUNT_FACTS_PLATFORM ? { broker_account_hash: binding.broker_account_hash } : {}),
      ...(platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM ? { broker_account_id: binding.broker_account_id } : {}),
      externalFlow: flow });
    try {
      await mirrorExternalFlowsToKv(env, {
        targetId: `${platform}/${binding.account_key}`,
        externalFlow: flow,
        readConfigJson,
        writeConfigJson,
      });
    } catch (error) {
      console.error("mirror_external_flows_failed", error?.name || "error");
    }
    return json({ ok: true, stored: true, unchanged: stored.unchanged === true, readback_verified: stored.readback_verified === true,
      account_key: binding.account_key, window_count: flow.windows.length,
      record_count: new Set(flow.windows.flatMap(w => w.records.map(r => r.source_ref))).size });
  } catch (error) {
    if (error instanceof AccountFactsError || error instanceof HttpError || error?.code?.startsWith("external_flow")
        || error?.code === "invalid_external_flow") return accountFactsErrorResponse(error, "external_flow_sync");
    return json({ ok: false, error: "account_external_flow_unavailable" }, 503);
  }
}

export async function syncAccountExecutionsResponse(request, env) {
  if (!accountFactsReadModelEnabled(env)) return accountFactsDisabledResponse();
  try {
    if (requireDedicatedAccountFactsSyncToken(request, env) !== "ibkr") throw new HttpError("account_facts_sync_token_platform_mismatch", 403);
    if (!hasConfigStore(env) || !hasRuntimeInstanceStore(env)) throw new HttpError("account_facts_store_unavailable", 503);
    const raw = await readBoundedJson(request, ACCOUNT_FACTS_MAX_BODY_BYTES);
    const bindings = await loadAccountFactsBindings(env);
    const resolved = resolveTrustedAccountFactsBinding(bindings, raw?.target_id, raw?.source_binding_id);
    if (!resolved.ok || resolved.binding.platform !== "ibkr") throw new HttpError("account_facts_identity_mismatch", 409);
    const binding = resolved.binding;
    const config = await loadAccountOptionsConfig(env);
    const options = (config.options?.ibkr || []).filter(item => item.key === binding.account_key);
    if (options.length !== 1 || !accountFactsOptionMatchesBinding(options[0], binding)) throw new HttpError("account_facts_account_unattributed", 409);
    const payload = normalizeExecutions(raw, { binding });
    if (payload.records.some(row => row.report_ref !== payload.source_ref)) throw new HttpError("invalid_broker_executions", 400);
    const stored = await runtimeInstanceCommand(env, { ...periodReturnCommand(binding, "account_executions_put"), payload });
    return json({ ok: true, stored: true, unchanged: stored.unchanged === true,
      account_key: binding.account_key, period: payload.period, record_count: payload.records.length });
  } catch (error) {
    if (error instanceof AccountFactsError || error instanceof HttpError || error?.code?.startsWith("execution_")
        || error?.code === "invalid_broker_executions") return accountFactsErrorResponse(error, "executions_sync");
    return json({ ok: false, error: "account_executions_unavailable" }, 503);
  }
}

export async function syncAccountPeriodReturnResponse(request, env) {
  if (!accountFactsReadModelEnabled(env)) return accountFactsDisabledResponse();
  try {
    if (requireDedicatedAccountFactsSyncToken(request, env) !== "ibkr") throw new HttpError("account_facts_sync_token_platform_mismatch", 403);
    if (!hasConfigStore(env) || !hasRuntimeInstanceStore(env)) throw new HttpError("account_facts_store_unavailable", 503);
    const raw = await readBoundedJson(request, ACCOUNT_FACTS_MAX_BODY_BYTES);
    const bindings = await loadAccountFactsBindings(env);
    const resolved = resolveTrustedAccountFactsBinding(bindings, raw?.target_id, raw?.source_binding_id);
    if (!resolved.ok || resolved.binding.platform !== "ibkr") throw new HttpError("account_facts_identity_mismatch", 409);
    const binding = resolved.binding;
    const config = await loadAccountOptionsConfig(env);
    const options = (config.options?.ibkr || []).filter(item => item.key === binding.account_key);
    if (options.length !== 1 || !accountFactsOptionMatchesBinding(options[0], binding)) throw new HttpError("account_facts_account_unattributed", 409);
    const payload = normalizeIbkrPeriodReturn(raw, { binding });
    const stored = await runtimeInstanceCommand(env, { ...periodReturnCommand(binding, "account_period_return_put"), payload,
      historical: new URL(request.url).searchParams.get("historical") === "true" });
    return json({ ok: true, stored: true, unchanged: stored.unchanged === true, account_key: binding.account_key,
      period: payload.period, currency: payload.currency, method: payload.method });
  } catch (error) {
    if (error instanceof AccountFactsError || error instanceof HttpError) return accountFactsErrorResponse(error, "period_return_sync");
    return json({ ok: false, error: "account_period_return_unavailable" }, 503);
  }
}

export async function syncAccountFactsResponse(request, env, options) {
  return syncAccountFactsResponseImpl(request, env, {
    json,
    hasConfigStore,
    hasRuntimeInstanceStore,
    loadAccountOptionsConfig,
    loadAccountFactsBindings,
    runtimeInstanceCommand,
    readBoundedJson,
    requireDedicatedAccountFactsSyncToken,
    accountFactsErrorResponse: (error) => accountFactsErrorResponse(
      error, options?.historical ? "history_sync" : "current_sync"),
    mirrorExternalFlows: (e, targetId, externalFlow) => mirrorExternalFlowsToKv(e, {
      targetId,
      externalFlow,
      readConfigJson,
      writeConfigJson,
    }),
  }, options);
}

export async function accountFactsResponse(request, env) {
  return accountFactsResponseImpl(request, env, {
    json,
    readSession,
    hasConfigStore,
    hasRuntimeInstanceStore,
    loadAccountOptionsConfig,
    loadAccountFactsBindings: (env) => loadAccountFactsBindings(env, { propagateReadErrors: true }),
    loadStoredAccountFactsMap,
    runtimeInstanceCommand,
    periodReturnCommand,
    accountFactsErrorResponse,
    // The shared management cohort of the totals and coverage (Q5).
    managementReadback: fetchManagementReadback,
  });
}

export async function accountFactsHistoryResponse(request, env, url) {
  return accountFactsHistoryResponseImpl(request, env, url, {
    json,
    readSession,
    hasConfigStore,
    hasRuntimeInstanceStore,
    loadAccountOptionsConfig,
    loadAccountFactsBindings: (env) => loadAccountFactsBindings(env, { propagateReadErrors: true }),
    runtimeInstanceCommand,
    accountFactsErrorResponse,
    sha256Hex,
  });
}

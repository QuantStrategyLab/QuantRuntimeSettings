// Strategy-profile synchronisation and health-sync response helpers extracted from runtime_support.js.
import { DEFAULT_STRATEGY_PROFILES } from "../../../strategy_profiles_asset.js";
import { readSession } from "../../auth/session.js";
import { HttpError } from "../../http_error.js";
import { isDcaProfile, normalizeAccountOptionsPayload, normalizeStrategyProfilesPayload } from "../../strategy_and_account_normalizers/helpers.js";
import { strategyHealthResponseImpl, syncStrategyHealthResponseImpl } from "../../strategy_health_snapshot/http.js";
import { appendAuditLog, hasConfigStore, readConfigJson, writeConfigJson } from "./config_store.js";
import { ACCOUNT_OPTIONS_KEY, STRATEGY_PROFILES_KEY } from "./constants.js";
import { json, readBoundedJson } from "./http_utils.js";
import { cashOnlyExecutionModeFromInputs, dcaControlsFromInputs } from "./runtime_target_variables.js";
import { accountOptionMatchesInputs } from "./switch_inputs.js";
import { requireDedicatedStrategyHealthSyncToken } from "./sync_guards.js";

export function requireInternalSyncToken(request, env) {
  const expected = env.STRATEGY_SWITCH_SYNC_TOKEN || env.RUNTIME_SETTINGS_DISPATCH_TOKEN;
  if (!expected) throw new HttpError("internal sync token is not configured", 500);
  const header = request.headers.get("Authorization") || "";
  const token = header.match(/^Bearer\s+(.+)$/i)?.[1] || "";
  if (token !== expected) throw new HttpError("internal sync token is invalid", 401);
}

export async function syncStrategyProfilesResponse(request, env) {
  requireInternalSyncToken(request, env);
  const result = await syncStrategyProfilesConfig(env, { login: "github-actions" });
  const kvSyncSkipped = result.reason === "kv_not_bound";
  const strategyProfilesSync = kvSyncSkipped ? { ...result, skipped: true } : result;
  return json(
    {
      ok: result.synced || kvSyncSkipped,
      strategy_profiles_sync: strategyProfilesSync,
      strategy_profiles_count: result.count,
    },
    result.synced || kvSyncSkipped ? 200 : 500,
  );
}

function strategyHealthRuntimeDeps() {
  return {
    requireDedicatedStrategyHealthSyncToken,
    hasConfigStore,
    json,
    readBoundedJson,
    readConfigJson,
    writeConfigJson,
    appendAuditLog,
    readSession,
  };
}

export async function syncStrategyHealthResponse(request, env) {
  return syncStrategyHealthResponseImpl(request, env, strategyHealthRuntimeDeps());
}

export async function strategyHealthResponse(request, env) {
  return strategyHealthResponseImpl(request, env, strategyHealthRuntimeDeps());
}

export async function mirrorConfigJson(env, key, value) {
  try {
    await writeConfigJson(env, key, value);
    return true;
  } catch {
    return false;
  }
}

export async function readLegacyConfig(env, key) {
  try {
    return { value: await readConfigJson(env, key), blocked: false, unreadable: false };
  } catch (error) {
    if (String(error?.message || "").includes("must be valid JSON")) return { value: null, blocked: true, unreadable: false };
    return { value: null, blocked: false, unreadable: true };
  }
}

export async function syncStrategyProfilesConfig(env, session) {
  const profiles = normalizeStrategyProfilesPayload(DEFAULT_STRATEGY_PROFILES, "DEFAULT_STRATEGY_PROFILES");
  if (!hasConfigStore(env)) return { synced: false, reason: "kv_not_bound", count: profiles.length };
  let changed = true;
  try {
    const current = await readConfigJson(env, STRATEGY_PROFILES_KEY);
    if (current) {
      const normalizedCurrent = normalizeStrategyProfilesPayload(current, STRATEGY_PROFILES_KEY);
      changed = JSON.stringify(normalizedCurrent) !== JSON.stringify(profiles);
    }
  } catch {
    changed = true;
  }
  let auditLogged = false;
  if (changed) {
    await writeConfigJson(env, STRATEGY_PROFILES_KEY, profiles);
    try {
      await appendAuditLog(env, {
        ts: new Date().toISOString(),
        login: session?.login || "",
        action: "sync_strategy_profiles",
        count: profiles.length,
      });
      auditLogged = true;
    } catch {
      auditLogged = false;
    }
  }
  return { synced: true, changed, count: profiles.length, audit_logged: auditLogged };
}

export function updateAccountOptionsDefaultStrategy(accountOptions, inputs) {
  const options = normalizeAccountOptionsPayload(accountOptions || {}, ACCOUNT_OPTIONS_KEY);
  const platformOptions = options[inputs.platform] || [];
  const rawPlatformOptions = Array.isArray(accountOptions?.[inputs.platform]) ? accountOptions[inputs.platform] : [];
  let matched = false;
  let changed = false;
  const updatedPlatformOptions = platformOptions.map((option, index) => {
    if (!accountOptionMatchesInputs(option, inputs)) return option;
    matched = true;
    const rawOption = rawPlatformOptions[index] && typeof rawPlatformOptions[index] === "object"
      ? rawPlatformOptions[index]
      : {};
    const nextOption = { ...option };
    let optionChanged = false;
    if ("ibit_zscore_exit_mode" in rawOption) optionChanged = true;
    if (inputs.plugin_mode === "none") {
      const currentPluginMode = nextOption.plugin_mode || "none";
      if (currentPluginMode !== inputs.plugin_mode) {
        nextOption.plugin_mode = inputs.plugin_mode;
        optionChanged = true;
      }
    }
    if (inputs.option_overlay_mode === "enabled" || inputs.option_overlay_mode === "disabled") {
      if (nextOption.option_overlay_mode !== inputs.option_overlay_mode) {
        nextOption.option_overlay_mode = inputs.option_overlay_mode;
        optionChanged = true;
      }
    }
    const cashOnlyExecutionMode = cashOnlyExecutionModeFromInputs(inputs);
    if (cashOnlyExecutionMode === "enabled" || cashOnlyExecutionMode === "disabled") {
      if (nextOption.cash_only_execution_mode !== cashOnlyExecutionMode) {
        nextOption.cash_only_execution_mode = cashOnlyExecutionMode;
        optionChanged = true;
      }
    }
    const dcaControls = dcaControlsFromInputs(inputs);
    if (isDcaProfile(inputs.strategy_profile)) {
      if (dcaControls.dca_mode && nextOption.dca_mode !== dcaControls.dca_mode) {
        nextOption.dca_mode = dcaControls.dca_mode;
        optionChanged = true;
      }
      if (
        dcaControls.dca_base_investment_usd &&
        nextOption.dca_base_investment_usd !== dcaControls.dca_base_investment_usd
      ) {
        nextOption.dca_base_investment_usd = dcaControls.dca_base_investment_usd;
        optionChanged = true;
      }
    } else {
      for (const field of ["dca_mode", "dca_base_investment_usd"]) {
        if (field in nextOption) {
          delete nextOption[field];
          optionChanged = true;
        }
      }
    }
    if ("ibit_zscore_exit_mode" in nextOption) {
      delete nextOption.ibit_zscore_exit_mode;
      optionChanged = true;
    }
    changed = changed || optionChanged;
    if (!optionChanged) return option;
    return nextOption;
  });
  if (!matched) throw new Error("switch inputs do not match configured account options");
  return {
    options: { ...options, [inputs.platform]: updatedPlatformOptions },
    changed,
  };
}

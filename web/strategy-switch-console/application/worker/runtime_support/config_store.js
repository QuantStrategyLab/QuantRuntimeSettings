// KV config store, audit log and account-options loader helpers extracted from runtime_support.js.
import { OBSERVATION_ROLES } from "../../../account_options_schema.js";
import { directoryCommand, indexedKey } from "../../../kv_directory.js";
import { DEFAULT_STRATEGY_PROFILES } from "../../../strategy_profiles_asset.js";
import { readConfigJsonBatch } from "../../config_kv.js";
import { targetObservationRole } from "../../desk/readback.js";
import { HttpError } from "../../http_error.js";
import { RISK_PROFILE_BINDINGS_KEY } from "../../risk_profile_bindings/constants.js";
import { normalizeRiskProfileBindingRegistry } from "../../risk_profile_bindings/helpers.js";
import { hasRuntimeInstanceStore, runtimeInstanceCommand, runtimeInstanceDeskRead } from "../../runtime_instances/command.js";
import { SUPPORTED_PLATFORMS } from "../../strategy_and_account_normalizers/constants.js";
import { normalizeAccountOptionsPayload, normalizeStrategyProfilesPayload, parseAccountOptions, parseStrategyProfiles } from "../../strategy_and_account_normalizers/helpers.js";
import { ACCOUNT_OPTIONS_KEY, AUDIT_LOG_KEY, AUDIT_LOG_LIMIT, STRATEGY_PROFILES_KEY } from "./constants.js";

const OBSERVATION_ROLE_SET = new Set(OBSERVATION_ROLES);

async function applyOptionalObservationRoleOverrides(env, options) {
  if (!options || typeof options !== "object" || !hasConfigStore(env)) return options;
  const perTargetKeys = [];
  for (const [platform, list] of Object.entries(options)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const declaredRole = typeof item.observation_role === "string" ? item.observation_role.trim().toLowerCase() : "";
      // Archived stays immutable. snapshot_only is a selectable mode, so its
      // persisted role override must be read like every other live target.
      if (declaredRole === "archived") continue;
      perTargetKeys.push(`account_observation_role:${platform}/${item.key}`);
    }
  }
  let batch = null;
  let kvFailed = false;
  try {
    batch = await readConfigJsonBatch(env, ["account_observation_roles", ...perTargetKeys]);
  } catch (error) {
    if (error instanceof TypeError || error instanceof ReferenceError) throw error;
    kvFailed = true;
  }
  const mapEntry = batch?.get("account_observation_roles");
  const overrides = mapEntry?.ok ? mapEntry.value : null;
  const mapOverrides = overrides && typeof overrides === "object" && !Array.isArray(overrides) ? overrides : null;
  const out = {};
  for (const [platform, list] of Object.entries(options)) {
    if (!Array.isArray(list)) {
      out[platform] = list;
      continue;
    }
    out[platform] = list.map((item) => {
      if (!item || typeof item !== "object") return item;
      const declaredRole = typeof item.observation_role === "string" ? item.observation_role.trim().toLowerCase() : "";
      if (declaredRole === "archived") return item;
      const defaultRole = targetObservationRole({ platform, key: item.key, config: item });
      const snapshotItem = item.snapshot_only === true || declaredRole === "snapshot_only" || defaultRole === "snapshot_only";
      if (kvFailed) return snapshotItem ? item : { ...item, observation_role: "paused" };
      const targetId = `${platform}/${item.key}`;
      const perEntry = batch?.get(`account_observation_role:${targetId}`);
      if (perEntry && !perEntry.ok) {
        // Fail closed on corrupt/unreadable per-target KV entry so a paused live account never reverts to active.
        return snapshotItem ? item : { ...item, observation_role: "paused" };
      }
      const perTarget = perEntry?.value ?? null;
      let rawRole = undefined;
      let fromPerTarget = false;
      if (typeof perTarget === "string") {
        rawRole = perTarget;
        fromPerTarget = true;
      } else if (perTarget && typeof perTarget === "object" && typeof perTarget.observation_role === "string") {
        rawRole = perTarget.observation_role;
        fromPerTarget = true;
      }
      if (!fromPerTarget && item.observation_role === undefined && mapOverrides && Object.hasOwn(mapOverrides, targetId)) {
        rawRole = mapOverrides[targetId];
      }
      // Unrecognized/non-string role values are ignored by contract (pinned in desk_n1_projection_validation.mjs).
      if (typeof rawRole !== "string") return item;
      const normalized = rawRole.trim().toLowerCase();
      if (!OBSERVATION_ROLE_SET.has(normalized)) return item;
      // The legacy whole-table map predates the per-account switch: it must never
      // clear snapshot_only or promote a snapshot-only target to active by itself.
      if (!fromPerTarget && snapshotItem) return item;
      // A per-account persisted role supersedes the dormant snapshot_only marker;
      // otherwise a switched read-only account would stay snapshot-only forever.
      return snapshotItem
        ? { ...item, observation_role: normalized, snapshot_only: false }
        : { ...item, observation_role: normalized };
    });
  }
  return out;
}

export async function loadAccountOptionsConfig(env) {
  if (hasRuntimeInstanceStore(env)) {
    const state = await runtimeInstanceDeskRead(env);
    if (state.initialized) {
      return {
        options: await applyOptionalObservationRoleOverrides(env, state.account_options),
        source: "durable_object",
        revision: state.revision,
      };
    }
    // Existing execution can read the frozen legacy configuration during import;
    // every instance writer rejects this uninitialized state.
  }
  const legacy = await loadLegacyAccountOptionsConfig(env);
  return { ...legacy, options: await applyOptionalObservationRoleOverrides(env, legacy.options) };
}

export async function loadLegacyAccountOptionsConfig(env) {
  if (hasConfigStore(env)) {
    const stored = await readConfigJson(env, ACCOUNT_OPTIONS_KEY);
    if (stored) {
      return {
        options: normalizeAccountOptionsPayload(stored, ACCOUNT_OPTIONS_KEY),
        source: "kv",
      };
    }
  }
  return {
    options: parseAccountOptions(env.STRATEGY_SWITCH_ACCOUNT_OPTIONS_JSON || "", "STRATEGY_SWITCH_ACCOUNT_OPTIONS_JSON"),
    source: env.STRATEGY_SWITCH_ACCOUNT_OPTIONS_JSON ? "secret" : "none",
  };
}

export async function loadStrategyProfilesConfig(env) {
  if (hasConfigStore(env)) {
    const stored = await readConfigJson(env, STRATEGY_PROFILES_KEY);
    if (stored) return normalizeStrategyProfilesPayload(stored, STRATEGY_PROFILES_KEY);
  }
  const configured = parseStrategyProfiles(
    env.STRATEGY_SWITCH_STRATEGY_PROFILES_JSON || "",
    "STRATEGY_SWITCH_STRATEGY_PROFILES_JSON",
  );
  if (configured) return configured;
  return normalizeStrategyProfilesPayload(DEFAULT_STRATEGY_PROFILES, "DEFAULT_STRATEGY_PROFILES");
}

export async function readRiskProfileLegacy(env) {
  if (!hasConfigStore(env)) return { state: "absent" };
  try {
    const stored = await readConfigJson(env, RISK_PROFILE_BINDINGS_KEY);
    if (!stored) return { state: "absent" };
    return { state: "valid", bindings: await normalizeRiskProfileBindingRegistry(stored) };
  } catch {
    return { state: "blocked" };
  }
}

export async function loadRiskProfileBindings(env) {
  if (!hasRuntimeInstanceStore(env)) {
    return { bindings: [], revision: null, account_options: null, error: "runtime_instances_not_bound", status: 503 };
  }
  const legacy = await readRiskProfileLegacy(env);
  try {
    const state = await runtimeInstanceCommand(env, { action: "risk_profile_read", actor: "risk-profile-read", legacy });
    return { bindings: state.bindings, revision: state.revision, account_options: state.account_options, error: null, status: 200 };
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 503;
    return {
      bindings: [],
      revision: null,
      account_options: null,
      error: error instanceof HttpError ? error.message : "runtime_instances_unavailable",
      status,
    };
  }
}

export function hasConfigStore(env) {
  return Boolean(configStore(env));
}

export function configStore(env) {
  const store = env.STRATEGY_SWITCH_CONFIG;
  if (!store || typeof store.get !== "function" || typeof store.put !== "function") return null;
  return store;
}

export async function readConfigJson(env, key) {
  const store = configStore(env);
  if (!store) return null;
  const text = await store.get(key);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`STRATEGY_SWITCH_CONFIG.${key} must be valid JSON`, { cause: error });
  }
}

export async function writeConfigJson(env, key, value) {
  const store = configStore(env);
  if (!store) throw new Error("STRATEGY_SWITCH_CONFIG KV binding is required");
  const text = JSON.stringify(value, null, 2);
  if (indexedKey(key)) await directoryCommand(env, { action: "put", key, value: text });
  else await store.put(key, text);
}

function normalizeBoundedAuditEntries(payload) {
  return payload
    .filter((entry) => entry && !Array.isArray(entry) && typeof entry === "object")
    .slice(0, AUDIT_LOG_LIMIT);
}

export async function loadAuditLog(env, { preserveAvailability = false } = {}) {
  if (!preserveAvailability) {
    if (!hasConfigStore(env)) return [];
    const payload = await readConfigJson(env, AUDIT_LOG_KEY);
    if (!Array.isArray(payload)) return [];
    return normalizeBoundedAuditEntries(payload);
  }
  const store = configStore(env);
  if (!store) return null;
  const text = await store.get(AUDIT_LOG_KEY);
  if (text === null || text === undefined) return [];
  if (typeof text !== "string") return null;
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`STRATEGY_SWITCH_CONFIG.${AUDIT_LOG_KEY} must be valid JSON`);
  }
  if (!Array.isArray(payload)) return null;
  return normalizeBoundedAuditEntries(payload);
}

export async function appendAuditLog(env, entry) {
  if (!hasConfigStore(env)) return;
  const current = await loadAuditLog(env, { preserveAvailability: true });
  if (!Array.isArray(current)) {
    throw new Error(`STRATEGY_SWITCH_CONFIG.${AUDIT_LOG_KEY} must be a JSON array`);
  }
  await writeConfigJson(env, AUDIT_LOG_KEY, [entry, ...current].slice(0, AUDIT_LOG_LIMIT));
}

export function accountCounts(accountOptions) {
  const counts = {};
  for (const platform of SUPPORTED_PLATFORMS) {
    counts[platform] = Array.isArray(accountOptions[platform]) ? accountOptions[platform].length : 0;
  }
  return counts;
}

import { known, unknown } from "./read.js";
import { DeskError, deskResponse, deskJson, deskErrorResponse } from "./http.js";
import { withIdempotency } from "./idempotency.js";
import { runtimeReadbackProjection } from "../console_api/runtime_readback.js";
import { OBSERVATION_ROLES } from "../strategy_and_account_normalizers/constants.js";
import { platformDefaultObservationRole } from "../../platform_adapters.js";

export const READBACK_KEYS = Object.freeze(["strategy_profile", "broker_environment", "income_layer_enabled",
  "option_overlay_enabled", "reserved_cash_floor", "reserved_cash_ratio", "dca_mode",
  "dca_base_investment_usd", "enabled", "account_selector", "cash_currency", "runtime_status_target_id"]);
const booleans = new Set(["enabled", "income_layer_enabled", "option_overlay_enabled"]);
const decimals = new Set(["reserved_cash_floor", "reserved_cash_ratio", "dca_base_investment_usd"]);
const TTL = 86400_000;
const REFRESH_INTERVAL = 30_000;
// Live GET readbacks reach GitHub with the shared dispatch token. They stay
// storage-write-free, so throttling is held in Durable Object memory instead:
// one in-flight read per actor and a small burst per refresh window.
const LIVE_READ_BURST = 5;
const LIVE_READ_TRACKED_ACTORS = 1024;
const admissionPrefix = "desk:readbacks:admission:";
// GitHub login is stable across sessions and case-insensitive.
const admissionKey = actor => admissionPrefix + actor.toLowerCase();
const prefix = "desk:readbacks:record:";
// Complete native IBKR account ID, as account facts validate it: U (live) or DU (paper) plus digits.
const IBKR_ACCOUNT_ID_RE = /^(?:U|DU)[0-9]+$/;

const OBSERVATION_ROLE_SET = new Set(OBSERVATION_ROLES);

/**
 * Control-plane role of one configured target. An explicit, recognized
 * `config.observation_role` wins; a target without one keeps the V2 Option A
 * dormant default (`snapshot_only: true` or the Binance snapshot-only platform)
 * and everything else is an active control target.
 */
export function targetObservationRole(target) {
  const declared = target?.config?.observation_role;
  if (declared !== undefined && declared !== null && String(declared).trim() !== "") {
    if (typeof declared === "string") {
      const normalized = declared.trim().toLowerCase();
      if (OBSERVATION_ROLE_SET.has(normalized)) return normalized;
    }
    // An unrecognized declared role fails safe into the control plane across all
    // platforms (including Binance) so a typo cannot silently shrink coverage.
    return "active";
  }
  if (target?.config?.snapshot_only === true) return "snapshot_only";
  return platformDefaultObservationRole(target?.platform);
}

/** True only for targets that own a runtime-daily schedule and control-plane slot. */
export function isScheduledControlTarget(target) {
  return targetObservationRole(target) === "active";
}

/** The validated IBKR account ID shown on authenticated surfaces, or null. Presentation only. */
export function ibkrAccountId(platform, selector) {
  const raw = typeof selector === "string" ? selector.trim() : "";
  return platform === "ibkr" && IBKR_ACCOUNT_ID_RE.test(raw) ? raw : null;
}

/** IBKR selectors display in full only when the raw value is a valid ID; anything else keeps the suffix mask. */
function selectorDisplay(platform, raw, normalized) {
  const valid = new Set((Array.isArray(raw) ? raw : String(raw ?? "").split(/[,\s]+/))
    .map(item => ibkrAccountId(platform, item)).filter(Boolean));
  return normalized.map(selector => valid.has(selector.toUpperCase()) ? selector.toUpperCase() : `•••${selector.slice(-4)}`).join(", ");
}

export function normalizeReadbackValue(key, value, cleanRatio, splitSelectorValues) {
  if (key === "account_selector") {
    const values = Array.isArray(value) ? value : [value];
    if (!values.length || values.some(item => typeof item !== "string" || !item.trim())) return null;
    const selectors = splitSelectorValues(value);
    return selectors.length ? [...new Set(selectors)].sort() : null;
  }
  if (value === null || value === undefined || !["string", "boolean", "number"].includes(typeof value)) return null;
  const text = String(value).trim();
  if (booleans.has(key)) return /^(true|1)$/i.test(text) ? "true" : /^(false|0)$/i.test(text) ? "false" : null;
  if (decimals.has(key)) {
    if (!/^(?:\d+|\d*\.\d+)$/.test(text) || (key.endsWith("_ratio") && !cleanRatio(text))) return null;
    // Canonical decimal spelling without floating-point rounding.
    return text.replace(/^\./, "0.").replace(/^0+(?=\d)/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  }
  return text || null;
}

const EXECUTION_MODE_VALUES = new Set(["dry_run", "paper", "live"]);
const MUTUAL_OBSERVED_AXES = [
  { key: "strategy_profile", observedKey: "strategy_profile" },
  { key: "enabled", observedKey: "runtime_enabled" },
  { key: "execution_mode", observedKey: "execution_mode", rawKeys: ["execution_mode", "default_execution_mode"] },
];
const MUTUAL_OBSERVED_KEYS = new Set(MUTUAL_OBSERVED_AXES.filter(item => !item.rawKeys).map(item => item.key));
const defaultCleanRatio = text => (/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(String(text).trim()) ? String(text).trim() : null);
const defaultSplitSelectors = value => (Array.isArray(value) ? value : String(value ?? "").split(/[\s,;]+/))
  .map(item => String(item).trim())
  .filter(Boolean);

function layerConfigValues(targetPlatform, rawValues, normalizedMap) {
  const out = {};
  for (const key of READBACK_KEYS) {
    const norm = normalizedMap.get(key);
    if (norm === null) {
      out[key] = null;
    } else if (key === "account_selector") {
      out[key] = selectorDisplay(targetPlatform, rawValues[key], norm);
    } else if (booleans.has(key)) {
      out[key] = norm === "true";
    } else {
      out[key] = norm;
    }
  }
  return out;
}

function normalizeObservedDeployment(deployment) {
  const semantics = { monitoring_only: true, not_trading_or_books: true };
  if (!deployment || typeof deployment !== "object" || Array.isArray(deployment)) {
    return {
      data_status: "unavailable",
      reason: "runtime_observation_missing",
      observed_at: null,
      ttl_seconds: null,
      execution_mode: null,
      runtime_enabled: null,
      scheduler_state: "unknown",
      strategy_profile: null,
      semantics,
    };
  }
  const dataStatus = ["ready", "stale", "unavailable"].includes(deployment.data_status) ? deployment.data_status : "unavailable";
  const observedAt = typeof deployment.observed_at === "string" && Number.isFinite(Date.parse(deployment.observed_at))
    ? deployment.observed_at
    : null;
  const ttlSeconds = Number.isSafeInteger(deployment.ttl_seconds) && deployment.ttl_seconds >= 0
    ? deployment.ttl_seconds
    : null;
  const executionMode = dataStatus === "ready" && ["dry_run", "paper", "live"].includes(deployment.execution_mode)
    ? deployment.execution_mode
    : null;
  const runtimeEnabled = dataStatus === "ready" && typeof deployment.runtime_enabled === "boolean"
    ? deployment.runtime_enabled
    : null;
  const schedulerState = dataStatus === "ready" && typeof deployment.scheduler_state === "string" && deployment.scheduler_state
    ? deployment.scheduler_state
    : "unknown";
  const strategyProfile = dataStatus === "ready" && typeof deployment.strategy_profile === "string" && deployment.strategy_profile
    ? deployment.strategy_profile
    : null;
  return {
    data_status: dataStatus,
    reason: typeof deployment.reason === "string" ? deployment.reason : (dataStatus === "ready" ? null : "runtime_observation_unavailable"),
    observed_at: observedAt,
    ttl_seconds: ttlSeconds,
    execution_mode: executionMode,
    runtime_enabled: runtimeEnabled,
    scheduler_state: schedulerState,
    strategy_profile: strategyProfile,
    semantics,
  };
}

function pickExplicitExecutionMode(rawLayer, rawKeys) {
  if (!rawLayer || typeof rawLayer !== "object") return null;
  for (const rawKey of rawKeys) {
    const val = typeof rawLayer[rawKey] === "string" ? rawLayer[rawKey].trim().toLowerCase() : "";
    if (EXECUTION_MODE_VALUES.has(val)) return val;
  }
  return null;
}

function compareLayerToObserved(layerValues, observedDeployment, rawLayer = null) {
  const skipped = READBACK_KEYS.filter(key => !MUTUAL_OBSERVED_KEYS.has(key));
  if (observedDeployment.data_status !== "ready") {
    return {
      status: "unknown",
      compared_fields: [],
      mismatched_fields: [],
      skipped_non_mutual_fields: [...skipped, ...MUTUAL_OBSERVED_AXES.map(a => a.key)],
      reason: observedDeployment.reason || "runtime_observation_unavailable",
    };
  }
  const compared = [];
  const mismatched = [];
  for (const { key, observedKey, rawKeys } of MUTUAL_OBSERVED_AXES) {
    const leftVal = rawKeys ? pickExplicitExecutionMode(rawLayer, rawKeys) : layerValues[key];
    const rightVal = observedDeployment[observedKey];
    if (leftVal === null || leftVal === undefined || rightVal === null || rightVal === undefined) {
      skipped.push(key);
      continue;
    }
    compared.push(key);
    if (leftVal !== rightVal) mismatched.push(key);
  }
  const status = mismatched.length ? "drift" : compared.length ? "match" : "unknown";
  return {
    status,
    compared_fields: compared,
    mismatched_fields: mismatched,
    skipped_non_mutual_fields: skipped,
    reason: status === "unknown" ? "no_mutual_fields_available" : null,
  };
}

export function buildReadback({ target, observed, platform = {}, platformReason = "never_read", now, cleanRatio = defaultCleanRatio, splitSelectorValues = defaultSplitSelectors, platformMeta = null, deployment = null }) {
  const nowMs = typeof now === "number" && Number.isFinite(now) ? now : Date.parse(now);
  const time = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
  const revision = observed?.instance_revision ?? target.revision;
  if (!Number.isSafeInteger(revision) || revision < 0) throw new DeskError("store_unavailable", 503);
  const config = observed?.config || target.config;
  const draft = observed?.draft;
  const saved = { ...config, strategy_profile: config.default_strategy_profile ?? config.strategy_profile, enabled: observed?.enabled };
  if (draft?.status === "current") Object.assign(saved, draft.overrides);
  const savedNormalized = new Map();
  const platformNormalized = new Map();
  const fields = READBACK_KEYS.map(key => {
    const left = normalizeReadbackValue(key, saved[key], cleanRatio, splitSelectorValues);
    const right = normalizeReadbackValue(key, platform[key], cleanRatio, splitSelectorValues);
    const savedUnknown = !observed ? "source_unavailable" : draft?.status === "identity_conflict" ? "identity_unverified" : "never_read";
    const wrap = (value, raw, reason) => value === null ? unknown(reason) : known(key === "account_selector" ? selectorDisplay(target.platform, raw, value) : value, time);
    // Compare complete selector identities before choosing what to display.
    const equal = key === "account_selector" ? JSON.stringify(left) === JSON.stringify(right) : left === right;
    const a = draft?.status === "identity_conflict" || !observed ? null : left;
    savedNormalized.set(key, a);
    platformNormalized.set(key, right);
    return { key, label: key, saved: wrap(a, saved[key], savedUnknown), platform: wrap(right, platform[key], platformReason),
      state: a === null || right === null ? "unknown" : equal ? "match" : "drift" };
  });
  const summary = { match: 0, drift: 0, unknown: 0 };
  for (const field of fields) summary[field.state]++;
  const savedValues = layerConfigValues(target.platform, saved, savedNormalized);
  const platformValues = layerConfigValues(target.platform, platform, platformNormalized);
  const savedSettings = {
    instance_revision: revision,
    draft_revision: Number.isSafeInteger(draft?.revision) ? draft.revision : null,
    draft_status: typeof draft?.status === "string" ? draft.status : null,
    values: savedValues,
  };
  const platformConfiguration = {
    source: typeof platformMeta?.source === "string" && platformMeta.source ? platformMeta.source : "github_runtime_configuration",
    read_at: typeof platformMeta?.read_at === "string" ? platformMeta.read_at : time,
    source_as_of: typeof platformMeta?.source_as_of === "string" ? platformMeta.source_as_of : null,
    values: platformValues,
  };
  const observedDeployment = normalizeObservedDeployment(deployment);
  const savedVsPlatformCompared = fields.filter(f => f.state !== "unknown").map(f => f.key);
  const savedVsPlatformMismatched = fields.filter(f => f.state === "drift").map(f => f.key);
  const savedVsPlatformSkipped = fields.filter(f => f.state === "unknown").map(f => f.key);
  // execution_mode is not a READBACK_KEY; compare it directly when either layer
  // states it explicitly, so a dry_run/live drift surfaces without deployment data.
  const executionModeKeys = MUTUAL_OBSERVED_AXES.find(axis => axis.key === "execution_mode").rawKeys;
  const savedMode = draft?.status === "identity_conflict" || !observed ? null : pickExplicitExecutionMode(saved, executionModeKeys);
  const platformMode = pickExplicitExecutionMode(platform, executionModeKeys);
  if (savedMode !== null && platformMode !== null) {
    savedVsPlatformCompared.push("execution_mode");
    if (savedMode !== platformMode) savedVsPlatformMismatched.push("execution_mode");
  } else if (savedMode !== null || platformMode !== null) {
    savedVsPlatformSkipped.push("execution_mode");
  }
  const savedVsPlatformStatus = savedVsPlatformMismatched.length
    ? "drift"
    : savedVsPlatformSkipped.length === 0 && savedVsPlatformCompared.length > 0
    ? "match"
    : "unknown";
  const comparisons = {
    saved_vs_platform: {
      status: savedVsPlatformStatus,
      compared_fields: savedVsPlatformCompared,
      mismatched_fields: savedVsPlatformMismatched,
      skipped_non_mutual_fields: savedVsPlatformSkipped,
      reason: savedVsPlatformStatus === "unknown" ? (platformReason || "comparison_incomplete") : null,
    },
    platform_vs_observed: compareLayerToObserved(platformValues, observedDeployment, platform),
    saved_vs_observed: compareLayerToObserved(
      savedValues,
      observedDeployment,
      draft?.status === "identity_conflict" || !observed ? null : saved,
    ),
  };
  return { target_id: target.id, readback_id: `rb_${crypto.randomUUID()}`, read_at: time,
    saved_revision: revision,
    overall: summary.drift || savedVsPlatformStatus === "drift" ? "drift" : summary.unknown || savedVsPlatformStatus === "unknown" ? "unknown" : "match", summary, fields,
    identity: { account_suffix: config.account_selector ? String(config.account_selector).slice(-4) : null,
      broker_environment: ["live", "paper"].includes(config.broker_environment) ? config.broker_environment : null,
      service: config.service_name || null, runtime_status_target_id: config.runtime_status_target_id || null },
    facts_binding: unknown("identity_unverified"), alert_route: null,
    actions: {
      reapply_saved: { status: "not_enabled", allowed: false, reason_code: "not_enabled" },
      adopt_platform: { status: "not_enabled", allowed: false, reason_code: "not_enabled" },
    },
    saved_settings: savedSettings,
    platform_configuration: platformConfiguration,
    observed_deployment: observedDeployment,
    comparisons };
}

export function readbackTargets(config) {
  return Object.entries(config.options || {}).flatMap(([platform, options]) => options.map(option => ({
    id: `${platform}/${option.target_name}`, platform, key: option.key, config: option, revision: config.revision, optionsCount: options.length,
  })));
}

/**
 * Desk target readback use-case. Inject runtime_support helpers via DI so this
 * module never imports runtime_support.js (avoids circular Worker/DO graphs).
 */
export function createDeskTargetReadback(deps) {
  const {
    runtimeInstanceCommand,
    readRiskProfileLegacy,
    platformRepositories,
    fetchGithubVariables,
    resolveCurrentStrategyForAccount,
    resolveVariableScope,
    resolveGithubEnvironment,
    runtimeTargetFromServiceTargets,
    parseJsonObject,
    runtimeTargetMatchesAccount,
    cleanCurrentRatio,
    splitSelectorValues,
    readLifecycleSnapshot,
  } = deps;

  // Desk reads deliberately bypass the current-strategies memory/KV cache. Raw
  // variable maps stay local; only explicit resolver fields enter the projection.
  return async function deskTargetReadback(env, target, actor, suppliedObserved = undefined, suppliedAccountOptions = undefined) {
    let observed = suppliedObserved;
    if (observed === undefined) {
      try {
        observed = await runtimeInstanceCommand(env, { action: "account_settings_read", actor,
          platform: target.platform, key: target.key, legacy: await readRiskProfileLegacy(env) });
      } catch { observed = null; }
    }
    if (observed && observed.config?.target_name !== target.config.target_name) throw new DeskError("not_found", 404);
    const config = observed?.config || target.config;
    const token = env.RUNTIME_SETTINGS_DISPATCH_TOKEN;
    const repository = platformRepositories(env)?.[target.platform];
    let platform = {}, platformReason = "source_unavailable";
    if (token && repository && config) {
      const cache = new Map();
      let failed = false;
      const readVariable = async (repo, scope, environment, name) => {
        const key = JSON.stringify([repo, scope, environment]);
        if (!cache.has(key)) cache.set(key, fetchGithubVariables(token, repo, scope, environment, { reportReadErrors: true }));
        const variables = await cache.get(key);
        if (variables === null) failed = true;
        return variables?.get(name) || "";
      };
      try {
        const options = observed?.account_options?.[target.platform] || [];
        const current = await resolveCurrentStrategyForAccount({ platform: target.platform, option: config,
          optionsCount: options.length || target.optionsCount || 1, repository, readVariable });
        if (failed) throw new Error("read_failed");
        const scope = resolveVariableScope(target.platform, config);
        const environment = resolveGithubEnvironment(target.platform, config, scope);
        // Identity must come from a uniquely matched runtime record, never config.
        const service = current?.source === "CLOUD_RUN_SERVICE_TARGETS_JSON"
          ? runtimeTargetFromServiceTargets(await readVariable(repository, "repository", "", "CLOUD_RUN_SERVICE_TARGETS_JSON"), target.platform, config) : null;
        const runtime = current?.source === "RUNTIME_TARGET_JSON"
          ? parseJsonObject(await readVariable(repository, scope, environment, "RUNTIME_TARGET_JSON")) : null;
        if (failed) throw new Error("read_failed");
        const identity = current?.source === "CLOUD_RUN_SERVICE_TARGETS_JSON" ? service
          : runtime && runtimeTargetMatchesAccount(runtime, target.platform, config) ? runtime : null;
        platform = { strategy_profile: current?.strategy_profile, execution_mode: current?.execution_mode,
          enabled: current?.runtime_target_enabled,
          income_layer_enabled: current?.income_layer_enabled, option_overlay_enabled: current?.option_overlay_enabled,
          reserved_cash_floor: current?.min_reserved_cash_usd, reserved_cash_ratio: current?.reserved_cash_ratio,
          dca_mode: current?.dca_mode, dca_base_investment_usd: current?.dca_base_investment_usd,
          broker_environment: identity?.broker_environment, account_selector: identity?.account_selector,
          cash_currency: identity?.cash_currency, runtime_status_target_id: identity?.runtime_status_target_id };
        platformReason = "never_read";
      } catch { platform = {}; platformReason = "read_failed"; }
    }
    const nowMs = Date.now();
    let deployment = null;
    if (typeof readLifecycleSnapshot === "function") {
      try {
        const snapshot = await readLifecycleSnapshot(env);
        if (snapshot && Array.isArray(snapshot.targets)) {
          const optMap = (observed?.account_options && typeof observed.account_options === "object")
            ? observed.account_options
            : (suppliedAccountOptions && typeof suppliedAccountOptions === "object" ? suppliedAccountOptions : null);
          if (optMap) {
            const configured = Object.entries(optMap).flatMap(([p, rows]) =>
              (Array.isArray(rows) ? rows : []).map(row => ({ ...row, platform: p }))
            );
            deployment = runtimeReadbackProjection(
              { platform: target.platform, key: target.key, runtime_status_target_id: config?.runtime_status_target_id || null },
              configured,
              snapshot,
              nowMs,
            );
          } else {
            deployment = { data_status: "unavailable", reason: "runtime_binding_cohort_unavailable" };
          }
        } else {
          const readFailed = snapshot?.errors?.includes("runtime_source_read_failed");
          deployment = {
            data_status: "unavailable",
            reason: readFailed ? "runtime_source_read_failed" : "runtime_source_incomplete",
          };
        }
      } catch {
        deployment = { data_status: "unavailable", reason: "runtime_source_read_failed" };
      }
    }
    return buildReadback({
      target,
      observed,
      platform,
      platformReason,
      now: nowMs,
      cleanRatio: cleanCurrentRatio,
      splitSelectorValues,
      platformMeta: {
        source: "github_runtime_configuration",
        read_at: new Date(nowMs).toISOString(),
        source_as_of: null,
      },
      deployment,
    });
  };
}

export async function deskReadbackSessionOwner(request, session) {
  const cookie = (request.headers.get("Cookie") || "").split(";").map(part => part.trim())
    .filter(part => part.startsWith("qsl_switch_session=")).at(-1)?.slice(19) || "";
  const sessionKey = decodeURIComponent(cookie).split(".", 2).join(".");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sessionKey || session.login));
  return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, "0")).join("");
}

export async function deskReadbackResponse(request, env, deps) {
  try {
    const url = new URL(request.url);
    const session = await deps.auth(request, env, { write: request.method === "POST" });
    // Session cookie is hashed; no raw session token is persisted or forwarded.
    // Match readSession's last-cookie-wins decoding and accepted token parts.
    const owner = await deskReadbackSessionOwner(request, session);
    const command = async data => {
      try { return await deps.command(env, { ...data, owner, actor: session.login }); }
      catch (error) { throw new DeskError([400, 404, 409, 429, 503].includes(error.status) ? error.message : "store_unavailable", [400, 404, 409, 429, 503].includes(error.status) ? error.status : 503); }
    };
    const targetsForRequest = async () => {
      try { return readbackTargets(await deps.options(env)); }
      catch { throw new DeskError("store_unavailable", 503); }
    };
    const targetMatch = url.pathname.match(/^\/api\/desk\/targets\/(.+)\/readback$/);
    if (request.method === "GET" && targetMatch) {
      const targets = await targetsForRequest();
      const target = targets.find(item => item.id === decodeURIComponent(targetMatch[1]));
      if (!target) throw new DeskError("not_found", 404);
      const { payload } = await command({ action: "desk_readback_read", id: target.id });
      return deskResponse("readback", payload);
    }
    const pollMatch = url.pathname.match(/^\/api\/desk\/readbacks\/([A-Za-z0-9_-]+)$/);
    if (request.method === "GET" && pollMatch) {
      const { payload } = await command({ action: "desk_readback_get", id: pollMatch[1] });
      return deskResponse(payload.target_id ? "readback" : "readback_job", payload);
    }
    if (request.method !== "POST" || url.pathname !== "/api/desk/readbacks") throw new DeskError("not_found", 404);
    if (!(request.headers.get("Content-Type") || "").match(/^application\/json(?:\s*;|$)/i)) throw new DeskError("invalid_json", 400);
    const reader = request.body?.getReader();
    const chunks = [];
    let length = 0;
    if (reader) for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 8192) { await reader.cancel(); throw new DeskError("body_too_large", 400); }
      chunks.push(value);
    }
    const text = await new Blob(chunks).text();
    let body;
    try { body = JSON.parse(text); } catch { throw new DeskError("invalid_json", 400); }
    if (!body || Array.isArray(body) || typeof body !== "object" || Object.keys(body).some(key => !["target_ids", "idempotency_key"].includes(key))) throw new DeskError("invalid_request", 400);
    const targets = await targetsForRequest();
    const ids = Object.hasOwn(body, "target_ids") ? body.target_ids : targets.map(target => target.id);
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 20 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== "string")) throw new DeskError("invalid_targets", 400);
    if (ids.some(id => !targets.some(target => target.id === id))) throw new DeskError("not_found", 404);
    const result = await command({ action: "desk_readback_start", body, ids });
    return deskJson(result.body, result.status);
  } catch (error) { return deskErrorResponse(error); }
}

// Uses the existing RuntimeInstances DO. Alarms perform one fresh target read at
// a time, survive Worker lifetimes, and physically expire snapshots after 24h.
export class DeskReadbackStore {
  constructor(storage, read, now = () => Date.now()) {
    this.storage = storage; this.read = read; this.now = now;
    this.liveReads = new Map();
  }
  admitLiveRead(actor, now) {
    const key = actor.toLowerCase();
    let state = this.liveReads.get(key);
    if (state && now - state.windowStart >= REFRESH_INTERVAL) state = { active: state.active, windowStart: now, count: 0 };
    if (state?.active) throw new DeskError("readback_in_progress", 429);
    if (state && state.count >= LIVE_READ_BURST) throw new DeskError("readback_rate_limited", 429);
    if (!state && this.liveReads.size >= LIVE_READ_TRACKED_ACTORS) {
      for (const [other, entry] of this.liveReads) {
        if (!entry.active && now - entry.windowStart >= REFRESH_INTERVAL) this.liveReads.delete(other);
      }
      // Fail closed rather than evict an actor that is still inside its window.
      if (this.liveReads.size >= LIVE_READ_TRACKED_ACTORS) throw new DeskError("readback_rate_limited", 429);
    }
    const next = { active: true, windowStart: state?.windowStart ?? now, count: (state?.count ?? 0) + 1 };
    this.liveReads.set(key, next);
    return () => { next.active = false; };
  }
  async claim(txn, actor, id, now) {
    const key = admissionKey(actor);
    const current = await txn.get(key);
    if (current?.expires > now) {
      if (current.active) throw new DeskError("readback_in_progress", 429);
      if (current.nextAllowed > now) throw new DeskError("readback_rate_limited", 429);
    }
    await txn.put(key, { active: id, nextAllowed: now + REFRESH_INTERVAL, expires: now + TTL });
    const alarm = await txn.getAlarm();
    if (alarm === null || alarm > now + TTL) await txn.setAlarm(now + TTL);
  }
  async release(actor, id) {
    await this.storage.transaction(async txn => {
      const key = admissionKey(actor);
      if ((await txn.get(key))?.active === id) {
        const now = this.now();
        await txn.put(key, { active: null, nextAllowed: now + REFRESH_INTERVAL, expires: now + TTL });
      }
    });
  }
  async command(command) {
    const { storage } = this;
    const now = this.now();
    if (!command.owner || !command.actor) throw new DeskError("login_required", 401);
    if (command.action === "desk_readback_read") {
      const done = this.admitLiveRead(command.actor, now);
      try {
        return { payload: await this.read(command.id, command.actor) };
      } finally { done(); }
    }
    if (command.action === "desk_readback_start") {
      const payloadFor = id => ({ readback_id: `rbj_${id}`, state: "running", started_at: new Date(now).toISOString(), retry_after_ms: 2000 });
      return withIdempotency(storage, {
        scope: `${command.owner}:POST:/api/desk/readbacks`, body: command.body,
        reserve: async (txn, id) => {
          const payload = payloadFor(id);
          await this.claim(txn, command.actor, payload.readback_id, now);
          await txn.put(prefix + payload.readback_id, { owner: command.owner, actor: command.actor, expires: now + TTL, payload, pending: command.ids, results: [] });
          await txn.setAlarm(now + 1);
        },
      }, async id => ({ status: 202, body: await deskResponse("readback_start", { ...payloadFor(id), no_order: true }, { now }).json() }));
    }
    if (command.action === "desk_readback_put") {
      await storage.transaction(async txn => {
        await txn.put(prefix + command.payload.readback_id, { owner: command.owner, expires: now + TTL, payload: command.payload });
        const alarm = await txn.getAlarm();
        if (alarm === null || alarm > now + TTL) await txn.setAlarm(now + TTL);
      });
      return { ok: true };
    }
    if (command.action === "desk_readback_get") {
      const record = await storage.get(prefix + command.id);
      if (!record || record.owner !== command.owner || record.expires <= now) throw new DeskError("not_found", 404);
      return { payload: record.payload };
    }
    if (command.action === "desk_readback_latest") {
      const records = await storage.list({ prefix });
      const readbacks = {};
      for (const record of records.values()) {
        if (!record || record.owner !== command.owner || record.expires <= now) continue;
        const payload = record.payload;
        const targetId = payload?.target_id;
        if (typeof targetId !== "string" || !targetId) continue;
        const prev = readbacks[targetId];
        const prevMs = prev ? Date.parse(prev.read_at || "") : -Infinity;
        const currMs = Date.parse(payload.read_at || "");
        if (!prev || (Number.isFinite(currMs) ? (!Number.isFinite(prevMs) || currMs >= prevMs) : false)) {
          readbacks[targetId] = payload;
        }
      }
      return { readbacks };
    }
    throw new DeskError("invalid_request", 400);
  }
  async alarm() {
    const { storage } = this;
    const now = this.now();
    const records = await storage.list({ prefix });
    // Re-arm before source I/O; an interrupted read can safely be retried.
    await storage.setAlarm(now + 1000);
    let ran = false;
    for (const [key, record] of records) {
      if (record.expires <= now) {
        await storage.delete(key);
        continue;
      }
      if (record.payload.state !== "running" || ran) continue;
      ran = true;
      const targetId = record.pending[0];
      try {
        const payload = await this.read(targetId, record.actor);
        await this.command({ action: "desk_readback_put", payload, owner: record.owner, actor: record.actor });
        const failed = payload.fields.every(field => field.platform.status === "unknown");
        record.results.push(failed ? { target_id: targetId, state: "failed", error: "read_failed" }
          : { target_id: targetId, state: "done", overall: payload.overall, readback_id: payload.readback_id });
      } catch { record.results.push({ target_id: targetId, state: "failed", error: "read_failed" }); }
      record.pending.shift();
      if (!record.pending.length) {
        const failures = record.results.filter(result => result.state === "failed").length;
        record.payload = { readback_id: record.payload.readback_id, state: failures === record.results.length ? "failed" : failures ? "partial" : "done", results: record.results };
        await this.release(record.actor, record.payload.readback_id);
      }
      await storage.put(key, record);
    }
    // Re-read transactionally: a new session may have queued a job during I/O.
    await storage.transaction(async txn => {
      let next = Infinity;
      for (const record of (await txn.list({ prefix })).values()) {
        next = Math.min(next, record.payload.state === "running" ? this.now() + 1 : record.expires);
      }
      for (const [key, admission] of await txn.list({ prefix: admissionPrefix })) {
        if (admission.expires <= this.now()) await txn.delete(key);
        else next = Math.min(next, admission.expires);
      }
      if (Number.isFinite(next)) await txn.setAlarm(next);
      else await txn.deleteAlarm();
    });
  }
}

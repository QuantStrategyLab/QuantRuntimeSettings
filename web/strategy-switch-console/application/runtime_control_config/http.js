import { pilotRoleMatches } from "../runtime_control/helpers.js";
import { json } from "../http_response.js";
import { targetObservationRole } from "../desk/readback.js";
import { dormantAccount } from "./helpers.js";
import { PLATFORM_CONFIG } from "../../config.js";
import { isPlatformPaperAccountId } from "../../platform_adapters.js";

export const RUNTIME_CONTROL_CONFIG_PATH = "/api/internal/runtime-control-config";
export const OBSERVATION_ROLES_PATH = "/api/desk/observation-roles";
export const CASH_FLOWS_PATH = "/api/desk/cash-flows";
export const RUNTIME_CONTROL_CONFIG_SCHEMA = "qsl.runtime_control_config.v1";
const PILOT_SCHEMA = "qsl.pilot_runtime_control.v1";

const READ_TOKEN = "RUNTIME_CONTROL_CONFIG_READ_TOKEN";
const READ_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const OTHER_TOKEN_NAMES = [
  "DIGEST_PORTFOLIO_CONTEXT_READ_TOKEN",
  "BINANCE_DIGEST_READ_TOKEN",
  "BINANCE_ACCOUNT_FACTS_SYNC_TOKEN",
  "ACCOUNT_FACTS_SYNC_TOKEN",
  "IBKR_ACCOUNT_FACTS_SYNC_TOKEN",
  "SCHWAB_ACCOUNT_FACTS_SYNC_TOKEN",
  "FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN",
  "RECONCILIATION_RECOVERY_SYNC_TOKEN",
  "RECONCILIATION_RECOVERY_CONTROLLER_TOKEN",
  "STRATEGY_SWITCH_SYNC_TOKEN",
  "SESSION_SECRET",
  "RUNTIME_SETTINGS_DISPATCH_TOKEN",
];

const ALLOWED_PLATFORMS = new Set(["ibkr", "schwab", "firstrade", "longbridge", "qmt"]);
const ACCOUNT_PARAM_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;
const OBSERVATION_ROLES = new Set(["active", "paused", "snapshot_only", "archived"]);
const RISK_TIERS = new Set(["CAPITAL_PRESERVATION", "BALANCED_COMPOUNDING", "GROWTH_COMPOUNDING"]);
const PRIVATE_NO_STORE = Object.freeze({ "Cache-Control": "private, no-store" });

function timingSafeEqualStrings(candidate, expected) {
  const right = String(expected ?? "");
  const left = String(candidate ?? "");
  let diff = left.length ^ right.length;
  for (let index = 0; index < right.length; index += 1) {
    diff |= (left.charCodeAt(index) || 0) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function matchAccountEntry(entries, account) {
  if (!Array.isArray(entries)) return null;
  const target = account.toLowerCase();
  for (const item of entries) {
    if (!item || typeof item !== "object") continue;
    const candidates = [
      item.key,
      item.target_name,
      item.account_scope,
      item.service_name,
    ];
    if (candidates.some((c) => cleanString(c).toLowerCase() === target)) {
      return item;
    }
  }
  return null;
}

function matchRiskTier(bindings, platform, accountEntry, account) {
  if (!Array.isArray(bindings)) return null;
  const keys = new Set(
    [
      account,
      accountEntry?.key,
      accountEntry?.target_name,
      accountEntry?.account_scope,
      accountEntry?.service_name,
    ]
      .map((v) => cleanString(v).toLowerCase())
      .filter(Boolean),
  );
  const exactScopes = new Set();
  for (const key of keys) {
    exactScopes.add(key);
    exactScopes.add(`${platform}:${key}`);
    exactScopes.add(`${platform}/${key}`);
  }
  for (const binding of bindings) {
    if (!binding || typeof binding !== "object") continue;
    if (cleanString(binding.platform).toLowerCase() !== platform) continue;
    const targetName = cleanString(binding.target_name).toLowerCase();
    const scopeId = cleanString(binding.scope_id).toLowerCase();
    if (keys.has(targetName) || exactScopes.has(scopeId)) {
      const tier = cleanString(binding.profile_selection?.risk_preference).toUpperCase();
      if (RISK_TIERS.has(tier)) return tier;
    }
  }
  return null;
}

const PAPER_ACCOUNT_NAME = /(?:^|[-_\s])(?:paper|papertrading|sim|demo|sandbox)(?:$|[-_\s\d])/i;

function selectorTokens(value) {
  if (Array.isArray(value)) {
    return value.flatMap(item => selectorTokens(item));
  }
  const text = cleanString(value);
  if (!text) return [];
  return text.split(",").map(part => part.trim()).filter(Boolean);
}

function isPaperAccountEntry(platform, entry) {
  if (!entry || typeof entry !== "object") return false;
  const key = cleanString(entry.key);
  const label = cleanString(entry.label);
  const targetId = cleanString(entry.target_id);
  const targetName = cleanString(entry.target_name);
  const accountScope = cleanString(entry.account_scope).toLowerCase();
  const brokerEnvironment = cleanString(entry.broker_environment).toLowerCase();
  const selectors = selectorTokens(entry.account_selector);
  const paperExecution = [entry.execution_mode, entry.default_execution_mode]
    .some(value => cleanString(value).toLowerCase() === "paper");
  return brokerEnvironment === "paper"
    || accountScope === "paper"
    || paperExecution
    || isPlatformPaperAccountId(platform, key)
    || selectors.some(token => isPlatformPaperAccountId(platform, token) || PAPER_ACCOUNT_NAME.test(token))
    || [key, label, targetId, targetName].some(value => value && PAPER_ACCOUNT_NAME.test(value));
}

export function resolveRuntimeControlConfig({ platform, account, accountOptions, riskBindings, revision = null } = {}) {
  const entries = accountOptions && typeof accountOptions === "object" ? accountOptions[platform] : null;
  const entry = matchAccountEntry(entries, account);
  if (!entry) {
    return {
      found: false,
      observation_role: "paused",
      execution_mode: "paused",
      strategy_profile: null,
      trading_enabled: false,
      risk_tier: null,
      revision,
    };
  }

  const snapshotOnly = entry.snapshot_only === true;
  const rawRole = cleanString(entry.observation_role).toLowerCase();
  const observationRole = snapshotOnly
    ? "snapshot_only"
    : OBSERVATION_ROLES.has(rawRole)
      ? rawRole
      : "paused";

  const strategyProfile = cleanString(entry.default_strategy_profile) || null;
  const entryEnv = cleanString(entry.broker_environment).toLowerCase();
  const isPaperEntry = isPaperAccountEntry(platform, entry);
  const platformDefaults = PLATFORM_CONFIG && typeof PLATFORM_CONFIG === "object" ? PLATFORM_CONFIG[platform] : null;
  const rawExecMode = isPaperEntry
    ? "paper"
    : cleanString(
        entry.default_execution_mode
        || entry.execution_mode
        || entryEnv
        || (entry.dry_run_only === true ? "dry_run" : "")
        || platformDefaults?.default_execution_mode
        || platformDefaults?.execution_mode,
      ).toLowerCase();
  const isSnapshotStrategy = strategyProfile !== null && strategyProfile.toLowerCase() === "snapshot_only";

  let executionMode = "paused";
  if (dormantAccount(platform, entry.key) || observationRole === "paused") {
    // A stop takes precedence even over the read-only snapshot mode.
    executionMode = "paused";
  } else if (observationRole === "snapshot_only" || isSnapshotStrategy) {
    executionMode = "snapshot_only";
  } else if (observationRole === "active") {
    if (rawExecMode === "live" || rawExecMode === "paper" || rawExecMode === "dry_run") {
      executionMode = rawExecMode;
    } else {
      executionMode = "paused";
    }
  } else {
    executionMode = "paused";
  }

  // Strictly live-only: paper/dry_run/paused/snapshot_only never enable live order execution.
  const tradingEnabled = Boolean(
    observationRole === "active"
    && !snapshotOnly
    && strategyProfile
    && !isSnapshotStrategy
    && executionMode === "live",
  );

  const riskTier = matchRiskTier(riskBindings, platform, entry, account);

  return {
    found: true,
    observation_role: observationRole,
    execution_mode: executionMode,
    strategy_profile: strategyProfile,
    trading_enabled: tradingEnabled,
    risk_tier: riskTier,
    revision,
  };
}

async function pilotConfigResponse(env, params, deps) {
  const platform = params.get("platform");
  const account = params.get("account");
  const target_id = params.get("target_id");
  const deny = (error, status = 409, stop = null) => json({
    ok: false, error, schema_version: PILOT_SCHEMA, trading_enabled: false,
    ...(stop ? { stop_revision: stop.stop_revision, halted: stop.halted } : {}),
  }, status, PRIVATE_NO_STORE);
  if (params.get("pilot") !== "1" || new Set(params.keys()).size !== params.size
      || !ACCOUNT_PARAM_PATTERN.test(account || "") || !ACCOUNT_PARAM_PATTERN.test(target_id || "")) {
    return deny("pilot_invalid_query", 400);
  }
  if (!env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY) return deny("pilot_unconfigured", 503);
  if (platform !== "ibkr" || account !== env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY) return deny("pilot_identity_conflict");
  let role, result;
  try {
    role = await deps.readConfigJson(env, `${OBSERVATION_ROLE_KEY_PREFIX}${platform}/${account}`);
  } catch {
    return deny("pilot_role_unavailable", 503);
  }
  try {
    // Read the latch last, so a stop committed during the KV read takes precedence.
    result = await deps.readPilotControl(env, { action: "runtime_control_pilot_read", platform, key: account, target_id });
  } catch (error) {
    if (["pilot_stop_missing", "pilot_identity_conflict", "pilot_risk_invalid"].includes(error?.message)) {
      return deny(error.message);
    }
    return deny("pilot_control_unavailable", 503);
  }
  const stop = result?.stop;
  if (result?.ok !== true || !Number.isSafeInteger(stop?.stop_revision) || stop.stop_revision < 1
      || typeof stop.halted !== "boolean") return deny("pilot_stop_invalid", 503);
  if (stop.halted) return deny("pilot_stop_active", 409, stop);
  const { entry, revision, risk_revision, risk_tier } = result;
  if (entry?.key !== account || target_id !== `${platform}/${entry.target_name}`) return deny("pilot_identity_conflict");
  if (!role) return deny("pilot_role_missing");
  if (!pilotRoleMatches(role, stop, target_id)) return deny("pilot_role_invalid");
  if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(risk_revision) || risk_revision < 0) {
    return deny("pilot_revision_invalid", 503);
  }
  for (const [name, value] of Object.entries({ revision, risk_revision, stop_revision: stop.stop_revision })) {
    const expected = params.get(`expected_${name}`);
    if (expected !== null && expected !== String(value)) return deny("pilot_revision_conflict", 409, stop);
  }
  const profile = cleanString(entry.default_strategy_profile);
  if (isPaperAccountEntry(platform, entry) || entry.broker_environment !== "live" || entry.default_execution_mode !== "live"
      || entry.snapshot_only === true || entry.observation_role === "archived" || entry.dry_run_only === true
      || !profile || profile.toLowerCase() === "snapshot_only" || !RISK_TIERS.has(risk_tier)) return deny("pilot_control_ineligible");
  return json({
    ok: true, configured: true, schema_version: PILOT_SCHEMA, platform, account, target_id,
    as_of: new Date(deps.now?.() ?? Date.now()).toISOString(),
    control: {
      found: true, observation_role: "active", execution_mode: "live", trading_enabled: true,
      strategy_profile: profile, risk_tier, revision, risk_revision, stop_revision: stop.stop_revision,
      halted: false, updated_at: stop.updated_at, source: "durable_object", role_source: "account_observation_role",
    },
  }, 200, PRIVATE_NO_STORE);
}

export async function runtimeControlConfigResponse(request, env, url, deps = {}) {
  if (request.method !== "GET") {
    return json({ ok: false, error: "method_not_allowed" }, 405, PRIVATE_NO_STORE);
  }

  const token = env?.[READ_TOKEN];
  if (
    typeof token !== "string"
    || !READ_TOKEN_PATTERN.test(token)
    || OTHER_TOKEN_NAMES.some((name) => env?.[name] === token)
  ) {
    return json({ ok: false, error: "runtime_control_config_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  if (!timingSafeEqualStrings(request.headers.get("Authorization"), `Bearer ${token}`)) {
    return json({ ok: false, error: "runtime_control_config_unauthorized" }, 401, PRIVATE_NO_STORE);
  }

  if (url.searchParams.has("pilot")) return pilotConfigResponse(env, url.searchParams, deps);
  const platform = cleanString(url.searchParams.get("platform")).toLowerCase();
  const account = cleanString(url.searchParams.get("account"));
  if (!ALLOWED_PLATFORMS.has(platform) || !ACCOUNT_PARAM_PATTERN.test(account)) {
    return json({ ok: false, error: "runtime_control_config_invalid_query" }, 400, PRIVATE_NO_STORE);
  }

  let optionsState = null;
  let riskState = null;
  try {
    if (typeof deps.loadAccountOptions === "function") {
      optionsState = await deps.loadAccountOptions(env);
    }
    if (typeof deps.loadRiskBindings === "function") {
      riskState = await deps.loadRiskBindings(env);
    }
  } catch {
    return json({ ok: false, error: "runtime_control_config_read_failed" }, 503, PRIVATE_NO_STORE);
  }

  const nowMs = typeof deps.now === "function" ? deps.now() : Date.now();
  const control = resolveRuntimeControlConfig({
    platform,
    account,
    accountOptions: optionsState?.options ?? null,
    riskBindings: riskState?.bindings ?? [],
    revision: optionsState?.revision ?? riskState?.revision ?? null,
  });

  return json(
    {
      ok: true,
      schema_version: RUNTIME_CONTROL_CONFIG_SCHEMA,
      as_of: new Date(nowMs).toISOString(),
      platform,
      account,
      control,
    },
    200,
    PRIVATE_NO_STORE,
  );
}

const MUTABLE_OBSERVATION_ROLES = new Set(["snapshot_only", "paused", "active"]);
const OBSERVATION_ROLE_KEY_PREFIX = "account_observation_role:";

async function savePilotRole(env, deps, entry, body, role, login) {
  const target_id = `ibkr/${entry.target_name}`;
  const identity = { platform: "ibkr", key: entry.key, target_id };
  const resume = role === "active";
  const failure = (error, status = 503) => json({ ok: false, error, role_written: false }, status, PRIVATE_NO_STORE);
  if (resume && body.action !== "resume") {
    // Selecting active alone can only challenge the administrator to confirm a specific stop.
    try {
      const { stop } = await deps.readPilotControl(env, { ...identity, action: "runtime_control_pilot_read" });
      if (!stop?.halted) return failure("pilot_not_halted", 409);
      return json({ ok: false, error: "pilot_resume_required", stop_revision: stop.stop_revision }, 409, PRIVATE_NO_STORE);
    } catch {
      return failure("pilot_stop_unconfirmed");
    }
  }
  if (body.action !== undefined && (!resume || body.action !== "resume")) return failure("pilot_request_invalid", 400);
  const command = {
    ...identity, actor: login, requested_at: new Date(deps.now?.() ?? Date.now()).toISOString(),
    action: resume ? "runtime_control_pilot_resume" : "runtime_control_pilot_stop",
    request_id: body.request_id === undefined ? crypto.randomUUID() : body.request_id, reason: role,
    ...(resume ? { expected_stop_revision: body.expected_stop_revision,
      reconciled: body.reconciled, incident_closed: body.incident_closed } : {}),
  };
  let result;
  try {
    result = await deps.writePilotControl(env, command);
  } catch (error) {
    if (["pilot_revision_conflict", "pilot_request_conflict", "pilot_resume_confirmation_required",
      "pilot_request_invalid", "pilot_identity_conflict"].includes(error?.message)) return failure(error.message, error.status);
    return failure(resume ? "pilot_resume_unconfirmed" : "pilot_stop_unconfirmed");
  }
  const record = result?.record;
  if (result?.ok !== true || record?.target_id !== target_id || record.canonical_account_key !== entry.key
      || record.request_id !== command.request_id || record.halted !== !resume
      || !Number.isSafeInteger(record.stop_revision) || record.stop_revision < 1) {
    return failure(resume ? "pilot_resume_unconfirmed" : "pilot_stop_unconfirmed");
  }
  const receipt = { target_id, request_id: record.request_id, stop_revision: record.stop_revision,
    halted: record.halted, updated_at: record.updated_at, observation_role: role };
  const roleWritten = result.role_written === true;
  if (!result.replayed && deps.appendAuditLog) {
    try {
      await deps.appendAuditLog(env, { ...receipt, action: command.action, ts: record.updated_at,
        login, role_written: roleWritten });
    } catch {
      console.warn("pilot_audit_mirror_failed");
    }
  }
  return json({ ...receipt, ok: roleWritten, role_written: roleWritten, replayed: result.replayed,
    ...(!roleWritten ? { error: "pilot_role_write_unconfirmed" } : {}) }, roleWritten ? 200 : 503, PRIVATE_NO_STORE);
}

export async function saveAccountObservationRoleResponse(request, env, deps = {}) {
  if (request.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405, PRIVATE_NO_STORE);
  }
  if (typeof deps.requireSameOrigin !== "function") {
    return json({ ok: false, error: "origin_guard_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  deps.requireSameOrigin(request, { requireOrigin: true });
  const session = typeof deps.readSession === "function" ? await deps.readSession(request, env) : null;
  if (!session) return json({ ok: false, error: "login_required" }, 401, PRIVATE_NO_STORE);
  if (!session.admin) return json({ ok: false, error: "admin_required" }, 403, PRIVATE_NO_STORE);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400, PRIVATE_NO_STORE);
  }

  const targetId = cleanString(body?.target_id);
  const observationRole = cleanString(body?.observation_role).toLowerCase();
  const slashIndex = targetId.indexOf("/");
  if (slashIndex <= 0 || slashIndex === targetId.length - 1 || !MUTABLE_OBSERVATION_ROLES.has(observationRole)) {
    return json({ ok: false, error: "invalid_observation_role_request" }, 400, PRIVATE_NO_STORE);
  }
  const platform = targetId.slice(0, slashIndex).toLowerCase();
  const accountKey = targetId.slice(slashIndex + 1);
  if (!ALLOWED_PLATFORMS.has(platform) || !ACCOUNT_PARAM_PATTERN.test(accountKey)) {
    return json({ ok: false, error: "invalid_observation_role_request" }, 400, PRIVATE_NO_STORE);
  }

  if (typeof deps.loadAccountOptions !== "function") {
    return json({ ok: false, error: "account_options_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  let optionsState = null;
  try {
    optionsState = await deps.loadAccountOptions(env);
  } catch {
    return json({ ok: false, error: "account_options_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  const entries = optionsState?.options && typeof optionsState.options === "object" ? optionsState.options[platform] : null;
  const pilotKey = platform === "ibkr" ? env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY : null;
  // Legacy callers address account keys. Desk explicitly addresses target names.
  const kind = body.target_kind === undefined ? "account_key" : body.target_kind;
  if (kind !== "account_key" && kind !== "desk") {
    return json({ ok: false, error: "invalid_observation_role_request" }, 400, PRIVATE_NO_STORE);
  }
  const matches = Array.isArray(entries) ? entries.filter(item =>
    kind === "desk" ? item?.target_name === accountKey : cleanString(item?.key) === accountKey) : [];
  const entry = matches[0];
  const isPilot = Boolean(pilotKey && entry?.key === pilotKey);
  if (matches.length > 1 || (entry && entries.some(item => item !== entry && item?.key === entry.key))
      || (isPilot && body.target_id !== `ibkr/${accountKey}`) || (body.action === "resume" && !isPilot)) {
    return json({ ok: false, error: "pilot_identity_conflict" }, 409, PRIVATE_NO_STORE);
  }
  if (!entry) {
    return json({ ok: false, error: "unknown_target_id" }, 404, PRIVATE_NO_STORE);
  }
  const effectiveRole = targetObservationRole({ platform, key: entry.key, config: entry });
  if (isPaperAccountEntry(platform, entry)) {
    return json({ ok: false, error: "paper_target_cannot_toggle" }, 409, PRIVATE_NO_STORE);
  }
  // Only archived is immutable now; snapshot_only is one of the three selectable modes.
  if (!MUTABLE_OBSERVATION_ROLES.has(effectiveRole)) {
    return json({ ok: false, error: "observation_role_not_mutable" }, 409, PRIVATE_NO_STORE);
  }

  if (isPilot) return savePilotRole(env, deps, entry, body, observationRole, session.login);
  if (typeof deps.writeConfigJson !== "function") {
    return json({ ok: false, error: "observation_roles_store_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  const canonicalTargetId = `${platform}/${entry.key}`;
  const updatedAt = new Date(typeof deps.now === "function" ? deps.now() : Date.now()).toISOString();

  // Per-target KV key avoids read-modify-write races across accounts.
  try {
    await deps.writeConfigJson(env, `${OBSERVATION_ROLE_KEY_PREFIX}${canonicalTargetId}`, {
      observation_role: observationRole,
      updated_at: updatedAt,
      updated_by: session.login,
    });
  } catch {
    return json({ ok: false, error: "observation_roles_write_failed" }, 503, PRIVATE_NO_STORE);
  }

  if (typeof deps.appendAuditLog === "function") {
    try {
      await deps.appendAuditLog(env, {
        ts: updatedAt,
        login: session.login,
        action: "save_account_observation_role",
        target_id: canonicalTargetId,
        previous_role: effectiveRole,
        observation_role: observationRole,
      });
    } catch (error) {
      console.warn("save_account_observation_role_audit_failed", error?.name || "error");
    }
  }

  return json(
    {
      ok: true,
      target_id: canonicalTargetId,
      observation_role: observationRole,
    },
    200,
    PRIVATE_NO_STORE,
  );
}

const CASH_FLOW_KEY_PREFIX = "account_cash_flows:";
const AUTO_CASH_FLOW_KEY_PREFIX = "account_external_flows_auto:";
const CASH_FLOW_TYPES = new Set(["deposit", "withdrawal"]);
const CASH_FLOW_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CASH_FLOW_CURRENCY_PATTERN = /^[A-Z]{3,4}$/;
const MAX_CASH_FLOW_ENTRIES = 250;
const MAX_AUTO_CASH_FLOW_ENTRIES = 500;

function validStoredCashFlow(item) {
  return Boolean(
    item && typeof item === "object"
    && typeof item.date === "string" && CASH_FLOW_DATE_PATTERN.test(item.date)
    && CASH_FLOW_TYPES.has(item.type)
    && typeof item.amount === "number" && Number.isFinite(item.amount) && item.amount > 0
    && typeof item.currency === "string" && CASH_FLOW_CURRENCY_PATTERN.test(item.currency),
  );
}

function cashFlowFingerprint(item) {
  return `${item.date}|${item.type}|${item.currency}|${Math.round(Number(item.amount) * 100)}`;
}

export async function mirrorExternalFlowsToKv(env, { targetId, externalFlow, readConfigJson, writeConfigJson } = {}) {
  if (
    typeof targetId !== "string" || !targetId.includes("/")
    || !externalFlow || !Array.isArray(externalFlow.windows)
    || typeof readConfigJson !== "function" || typeof writeConfigJson !== "function"
  ) {
    return { mirrored: false, count: 0 };
  }
  const incoming = [];
  for (const w of externalFlow.windows) {
    const currency = cleanString(w?.currency).toUpperCase();
    const source = cleanString(w?.source);
    if (!CASH_FLOW_CURRENCY_PATTERN.test(currency) || !Array.isArray(w?.records)) continue;
    for (const r of w.records) {
      const ref = cleanString(r?.source_ref);
      const rawDate = cleanString(r?.effective_date || (typeof r?.effective_at === "string" ? r.effective_at.slice(0, 10) : ""));
      const rawAmt = Number(r?.amount);
      const type = r?.type === "deposit" || r?.type === "transfer_in"
        ? "deposit"
        : (r?.type === "withdrawal" || r?.type === "transfer_out" ? "withdrawal" : "");
      if (!ref || !CASH_FLOW_DATE_PATTERN.test(rawDate) || !type || !Number.isFinite(rawAmt) || rawAmt === 0) continue;
      const absAmt = Math.round(Math.abs(rawAmt) * 100) / 100;
      if (absAmt <= 0) continue;
      incoming.push({
        id: `auto:${ref}`,
        source_ref: ref,
        date: rawDate,
        ...(source === "schwab_transactions" && r.effective_at ? { effective_at: r.effective_at } : {}),
        type,
        amount: absAmt,
        currency,
        source,
      });
    }
  }
  if (incoming.length === 0) return { mirrored: true, count: 0, unchanged: true };

  const kvKey = `${AUTO_CASH_FLOW_KEY_PREFIX}${targetId}`;
  const existing = await readConfigJson(env, kvKey);
  const byRef = new Map();
  if (Array.isArray(existing)) {
    for (const item of existing) {
      if (validStoredCashFlow(item) && typeof item.source_ref === "string" && item.source_ref) {
        byRef.set(item.source_ref, item);
      }
    }
  }
  const beforeJson = JSON.stringify([...byRef.values()].sort((a, b) => a.date.localeCompare(b.date) || a.source_ref.localeCompare(b.source_ref)));
  for (const item of incoming) {
    const saved = byRef.get(item.source_ref);
    if (saved?.effective_at && !item.effective_at && saved.source === item.source
        && cashFlowFingerprint(saved) === cashFlowFingerprint(item)) continue;
    byRef.set(item.source_ref, item);
  }
  const nextList = [...byRef.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.source_ref.localeCompare(b.source_ref))
    .slice(-MAX_AUTO_CASH_FLOW_ENTRIES);
  if (JSON.stringify(nextList) === beforeJson) {
    return { mirrored: true, count: nextList.length, unchanged: true };
  }
  await writeConfigJson(env, kvKey, nextList);
  return { mirrored: true, count: nextList.length, unchanged: false };
}

export async function readAccountCashFlows(env, targetIds, readConfigJson, readConfigJsonBatch = null) {
  if (!Array.isArray(targetIds) || targetIds.length === 0) return {};
  if (typeof readConfigJson !== "function" && typeof readConfigJsonBatch !== "function") return {};
  const uniqueIds = [...new Set(targetIds.filter((id) => typeof id === "string" && id.includes("/")))];
  if (uniqueIds.length === 0) return {};
  let batch = null;
  if (typeof readConfigJsonBatch === "function") {
    const allKeys = uniqueIds.flatMap((id) => [`${AUTO_CASH_FLOW_KEY_PREFIX}${id}`, `${CASH_FLOW_KEY_PREFIX}${id}`]);
    try {
      batch = await readConfigJsonBatch(env, allKeys);
    } catch (error) {
      if (error instanceof TypeError || error instanceof ReferenceError) throw error;
      console.warn("read_account_cash_flows_failed", error?.name || "error");
      return {};
    }
  }
  const entries = await Promise.all(uniqueIds.map(async (targetId) => {
    const readSafe = async (key) => {
      if (batch instanceof Map) {
        const entry = batch.get(key);
        if (!entry) return [];
        if (!entry.ok) {
          console.warn("read_account_cash_flows_failed", entry.error?.name || "error");
          return [];
        }
        return Array.isArray(entry.value) ? entry.value.filter(validStoredCashFlow) : [];
      }
      try {
        const stored = await readConfigJson(env, key);
        return Array.isArray(stored) ? stored.filter(validStoredCashFlow) : [];
      } catch (error) {
        if (error instanceof TypeError || error instanceof ReferenceError) throw error;
        console.warn("read_account_cash_flows_failed", error?.name || "error");
        return [];
      }
    };
    const [autoList, manualList] = await Promise.all([
      readSafe(`${AUTO_CASH_FLOW_KEY_PREFIX}${targetId}`),
      readSafe(`${CASH_FLOW_KEY_PREFIX}${targetId}`),
    ]);
    const autoFingerprints = new Set(autoList.map(cashFlowFingerprint));
    const merged = [
      ...autoList,
      ...manualList.filter((item) => !autoFingerprints.has(cashFlowFingerprint(item))),
    ].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    return [targetId, merged];
  }));
  return Object.fromEntries(entries.filter(([, list]) => list.length > 0));
}

function sanitizeCashFlowForRead(item, origin) {
  const fx = item.fx_conversion && typeof item.fx_conversion === "object"
    && typeof item.fx_conversion.to === "string"
    && CASH_FLOW_CURRENCY_PATTERN.test(item.fx_conversion.to.trim().toUpperCase())
    && Number.isFinite(Number(item.fx_conversion.rate)) && Number(item.fx_conversion.rate) > 0
    ? { to: item.fx_conversion.to.trim().toUpperCase(), rate: Number(item.fx_conversion.rate) }
    : undefined;
  return {
    id: cleanString(item.id) || `${origin}:${cashFlowFingerprint(item)}`,
    date: item.date,
    type: item.type,
    amount: Math.round(Number(item.amount) * 100) / 100,
    currency: item.currency.toUpperCase(),
    ...(cleanString(item.note) ? { note: cleanString(item.note).slice(0, 120) } : {}),
    ...(fx ? { fx_conversion: fx } : {}),
    origin,
    deletable: origin === "manual" && Boolean(cleanString(item.id)),
  };
}

function resolveCashFlowEntry(entries, accountKey) {
  if (!Array.isArray(entries)) return { entry: null, conflict: false };
  const byKey = entries.filter((item) => cleanString(item?.key) === accountKey);
  if (byKey.length > 1) return { entry: null, conflict: true };
  if (byKey.length === 1) return { entry: byKey[0], conflict: false };
  const byTarget = entries.filter((item) => cleanString(item?.target_name) === accountKey);
  if (byTarget.length > 1) return { entry: null, conflict: true };
  return { entry: byTarget[0] ?? null, conflict: false };
}

export async function listAccountCashFlowsResponse(request, env, deps = {}) {
  if (request.method !== "GET") {
    return json({ ok: false, error: "method_not_allowed" }, 405, PRIVATE_NO_STORE);
  }
  const session = typeof deps.readSession === "function" ? await deps.readSession(request, env) : null;
  if (!session) return json({ ok: false, error: "login_required" }, 401, PRIVATE_NO_STORE);
  if (!session.admin) return json({ ok: false, error: "admin_required" }, 403, PRIVATE_NO_STORE);

  const url = new URL(request.url);
  const targetId = cleanString(url.searchParams.get("target_id"));
  const slashIndex = targetId.indexOf("/");
  if (slashIndex <= 0 || slashIndex === targetId.length - 1) {
    return json({ ok: false, error: "invalid_cash_flow_request" }, 400, PRIVATE_NO_STORE);
  }
  const platform = targetId.slice(0, slashIndex).toLowerCase();
  const accountKey = targetId.slice(slashIndex + 1);
  if (!ALLOWED_PLATFORMS.has(platform) || !ACCOUNT_PARAM_PATTERN.test(accountKey)) {
    return json({ ok: false, error: "invalid_cash_flow_request" }, 400, PRIVATE_NO_STORE);
  }
  if (typeof deps.loadAccountOptions !== "function") {
    return json({ ok: false, error: "account_options_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  let optionsState = null;
  try {
    optionsState = await deps.loadAccountOptions(env);
  } catch {
    return json({ ok: false, error: "account_options_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  const entries = optionsState?.options && typeof optionsState.options === "object" ? optionsState.options[platform] : null;
  const { entry, conflict } = resolveCashFlowEntry(entries, accountKey);
  if (conflict) return json({ ok: false, error: "target_identity_conflict" }, 409, PRIVATE_NO_STORE);
  if (!entry) return json({ ok: false, error: "unknown_target_id" }, 404, PRIVATE_NO_STORE);
  if (typeof deps.readConfigJson !== "function") {
    return json({ ok: false, error: "cash_flow_store_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  const canonicalTargetId = `${platform}/${entry.key}`;
  let autoRaw;
  let manualRaw;
  try {
    [autoRaw, manualRaw] = await Promise.all([
      deps.readConfigJson(env, `${AUTO_CASH_FLOW_KEY_PREFIX}${canonicalTargetId}`),
      deps.readConfigJson(env, `${CASH_FLOW_KEY_PREFIX}${canonicalTargetId}`),
    ]);
  } catch {
    return json({ ok: false, error: "cash_flow_read_failed" }, 503, PRIVATE_NO_STORE);
  }
  const autoList = Array.isArray(autoRaw) ? autoRaw.filter(validStoredCashFlow) : [];
  const manualList = Array.isArray(manualRaw) ? manualRaw.filter(validStoredCashFlow) : [];
  const autoFingerprints = new Set(autoList.map(cashFlowFingerprint));
  const flows = [
    ...autoList.map((item) => sanitizeCashFlowForRead(item, "auto")),
    ...manualList
      .filter((item) => !autoFingerprints.has(cashFlowFingerprint(item)))
      .map((item) => sanitizeCashFlowForRead(item, "manual")),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)));

  return json({ ok: true, target_id: canonicalTargetId, flows }, 200, PRIVATE_NO_STORE);
}

export async function saveAccountCashFlowResponse(request, env, deps = {}) {
  if (request.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405, PRIVATE_NO_STORE);
  }
  if (typeof deps.requireSameOrigin !== "function") {
    return json({ ok: false, error: "origin_guard_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  deps.requireSameOrigin(request, { requireOrigin: true });
  const session = typeof deps.readSession === "function" ? await deps.readSession(request, env) : null;
  if (!session) return json({ ok: false, error: "login_required" }, 401, PRIVATE_NO_STORE);
  if (!session.admin) return json({ ok: false, error: "admin_required" }, 403, PRIVATE_NO_STORE);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400, PRIVATE_NO_STORE);
  }

  const targetId = cleanString(body?.target_id);
  const slashIndex = targetId.indexOf("/");
  if (slashIndex <= 0 || slashIndex === targetId.length - 1) {
    return json({ ok: false, error: "invalid_cash_flow_request" }, 400, PRIVATE_NO_STORE);
  }
  const platform = targetId.slice(0, slashIndex).toLowerCase();
  const accountKey = targetId.slice(slashIndex + 1);
  if (!ALLOWED_PLATFORMS.has(platform) || !ACCOUNT_PARAM_PATTERN.test(accountKey)) {
    return json({ ok: false, error: "invalid_cash_flow_request" }, 400, PRIVATE_NO_STORE);
  }

  if (typeof deps.loadAccountOptions !== "function") {
    return json({ ok: false, error: "account_options_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  let optionsState = null;
  try {
    optionsState = await deps.loadAccountOptions(env);
  } catch {
    return json({ ok: false, error: "account_options_unavailable" }, 503, PRIVATE_NO_STORE);
  }
  const entries = optionsState?.options && typeof optionsState.options === "object" ? optionsState.options[platform] : null;
  const { entry, conflict } = resolveCashFlowEntry(entries, accountKey);
  if (conflict) {
    return json({ ok: false, error: "target_identity_conflict" }, 409, PRIVATE_NO_STORE);
  }
  if (!entry) {
    return json({ ok: false, error: "unknown_target_id" }, 404, PRIVATE_NO_STORE);
  }
  if (typeof deps.readConfigJson !== "function" || typeof deps.writeConfigJson !== "function") {
    return json({ ok: false, error: "cash_flow_store_unavailable" }, 503, PRIVATE_NO_STORE);
  }

  const canonicalTargetId = `${platform}/${entry.key}`;
  const kvKey = `${CASH_FLOW_KEY_PREFIX}${canonicalTargetId}`;
  let existing;
  try {
    existing = await deps.readConfigJson(env, kvKey);
  } catch {
    return json({ ok: false, error: "cash_flow_read_failed" }, 503, PRIVATE_NO_STORE);
  }
  if (existing !== null && existing !== undefined && !Array.isArray(existing)) {
    return json({ ok: false, error: "cash_flow_store_corrupt" }, 503, PRIVATE_NO_STORE);
  }
  const currentList = Array.isArray(existing) ? [...existing] : [];
  const action = cleanString(body?.action || "add").toLowerCase();
  const nowMs = typeof deps.now === "function" ? deps.now() : Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let nextList = currentList;
  let savedEntry = null;
  let deletedEntry = null;
  if (action === "delete") {
    const entryId = cleanString(body?.id);
    if (!entryId) return json({ ok: false, error: "invalid_cash_flow_request" }, 400, PRIVATE_NO_STORE);
    deletedEntry = currentList.find((item) => item?.id === entryId) ?? null;
    nextList = currentList.filter((item) => item?.id !== entryId);
  } else if (action === "add") {
    if (currentList.length >= MAX_CASH_FLOW_ENTRIES) {
      return json(
        { ok: false, error: "cash_flow_limit_reached", max_entries: MAX_CASH_FLOW_ENTRIES },
        409,
        PRIVATE_NO_STORE,
      );
    }
    const date = cleanString(body?.date);
    const type = cleanString(body?.type).toLowerCase();
    const amount = Number(body?.amount);
    const currency = cleanString(body?.currency).toUpperCase();
    const note = cleanString(body?.note).slice(0, 120);
    const parsedDate = Date.parse(`${date}T00:00:00Z`);
    if (
      !CASH_FLOW_DATE_PATTERN.test(date)
      || !Number.isFinite(parsedDate)
      || new Date(parsedDate).toISOString().slice(0, 10) !== date
      || !CASH_FLOW_TYPES.has(type)
      || !Number.isFinite(amount) || amount <= 0 || amount > 1e10
      || !CASH_FLOW_CURRENCY_PATTERN.test(currency)
    ) {
      return json({ ok: false, error: "invalid_cash_flow_request" }, 400, PRIVATE_NO_STORE);
    }
    savedEntry = {
      id: `cf_${nowMs}_${Math.random().toString(36).slice(2, 8)}`,
      date,
      type,
      amount: Math.round(amount * 100) / 100,
      currency,
      ...(note ? { note } : {}),
      created_at: nowIso,
      created_by: session.login,
    };
    nextList = [...currentList, savedEntry]
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  } else {
    return json({ ok: false, error: "invalid_cash_flow_request" }, 400, PRIVATE_NO_STORE);
  }

  try {
    await deps.writeConfigJson(env, kvKey, nextList);
  } catch {
    return json({ ok: false, error: "cash_flow_write_failed" }, 503, PRIVATE_NO_STORE);
  }

  let auditLogged = null;
  if (typeof deps.appendAuditLog === "function") {
    auditLogged = true;
    try {
      await deps.appendAuditLog(env, {
        ts: nowIso,
        login: session.login,
        action: "save_account_cash_flow",
        operation: action,
        target_id: canonicalTargetId,
        ...(savedEntry
          ? {
              id: savedEntry.id,
              date: savedEntry.date,
              type: savedEntry.type,
              amount: savedEntry.amount,
              currency: savedEntry.currency,
              ...(savedEntry.note ? { note: savedEntry.note } : {}),
            }
          : {
              id: cleanString(body?.id),
              ...(deletedEntry
                ? {
                    date: deletedEntry.date,
                    type: deletedEntry.type,
                    amount: deletedEntry.amount,
                    currency: deletedEntry.currency,
                  }
                : {}),
            }),
      });
    } catch (error) {
      auditLogged = false;
      console.error("save_account_cash_flow_audit_failed", error?.name || "error");
    }
  }

  return json(
    {
      ok: true,
      target_id: canonicalTargetId,
      count: nextList.length,
      ...(savedEntry ? { entry: savedEntry } : {}),
      ...(auditLogged !== null ? { audit_logged: auditLogged } : {}),
    },
    200,
    PRIVATE_NO_STORE,
  );
}

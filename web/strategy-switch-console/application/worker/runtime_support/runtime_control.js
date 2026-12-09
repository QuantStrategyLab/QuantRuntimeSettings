// Runtime control, stop, resume and switch dispatch helpers extracted from runtime_support.js.
import { sameStrategyProfile } from "../../../strategy_identity.js";
import { accountSettingsIdentity } from "../../account_settings/helpers.js";
import { SESSION_COOKIE } from "../../auth/constants.js";
import { clearCookie } from "../../auth/cookies.js";
import { requireEnv } from "../../auth/require_env.js";
import { isReadonlyVerifyMutation, READONLY_VERIFY_MUTATION_ERROR, readSession } from "../../auth/session.js";
import { HK_STOP_REQUEST_ID, HK_STOP_TARGET_ID } from "../../hk_stop/constants.js";
import { hkStopObservation, presentHkStop } from "../../hk_stop/helpers.js";
import { acceptHkStopResult as acceptHkStopResultImpl, loadHkStopAccount as loadHkStopAccountImpl } from "../../hk_stop/http.js";
import { HttpError } from "../../http_error.js";
import { canonicalResearchTaskJson, sha256Hex } from "../../research_task/helpers.js";
import { presentRuntimeControl, runtimeControlStopRequest as runtimeControlStopRequestImpl } from "../../runtime_control/helpers.js";
import { dispatchPlatformRuntimeControl as dispatchPlatformRuntimeControlImpl, readPlatformRuntimeControl as readPlatformRuntimeControlImpl, runtimeControlSource as runtimeControlSourceImpl } from "../../runtime_control/http.js";
import { hasRuntimeInstanceStore, runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { managementPreflight } from "../../runtime_instances/management_preflight.js";
import { cleanChoice, cleanSlug } from "../../schema_validators.js";
import { SUPPORTED_PLATFORMS } from "../../strategy_and_account_normalizers/constants.js";
import { isFrozenStrategyProfile, platformRepositories } from "../../strategy_and_account_normalizers/helpers.js";
import { loadAccountOptionsConfig, loadStrategyProfilesConfig } from "./config_store.js";
import { DEFAULT_REPOSITORY, DEFAULT_WORKFLOW, SWITCH_ACTIVATION_CONNECTED } from "./constants.js";
import { fetchGithubVariables, githubHeaders } from "./github_variables.js";
import { json, readBoundedJson, requireSameOrigin } from "./http_utils.js";
import { fetchWithTimeout } from "./net_utils.js";
import { parseJsonObject } from "./runtime_target_variables.js";
import { requireInternalSyncToken } from "./strategy_sync.js";
import { assertConfiguredAccount, assertStrategyAllowedForAccount, assertSwitchIntent, configuredAccountForInputs, defaultInputValue, normalizeSwitchInputs, resolvedVariableScope } from "./switch_inputs.js";
import { requireDedicatedExecutionEvidenceSyncToken } from "./sync_guards.js";

export function logout(request) {
  requireSameOrigin(request, { requireOrigin: true });
  return json({ ok: true }, 200, {
    "Set-Cookie": clearCookie(SESSION_COOKIE),
  });
}

export async function acceptHkStopResult(request, env) {
  return acceptHkStopResultImpl(request, env, {
    requireDedicatedExecutionEvidenceSyncToken,
    readBoundedJson,
    json,
  });
}

export async function loadHkStopAccount(env) {
  return loadHkStopAccountImpl(env, { loadAccountOptionsConfig });
}

function runtimeControlRuntimeDeps() {
  return {
    loadAccountOptionsConfig,
    accountSettingsIdentity,
    resolvedVariableScope,
    cleanSlug,
    defaultRepository: DEFAULT_REPOSITORY,
    json,
  };
}

export async function runtimeControlSource(env, platform, targetName) {
  return runtimeControlSourceImpl(env, platform, targetName, runtimeControlRuntimeDeps());
}

export async function readPlatformRuntimeControl(env, platform, targetName) {
  return readPlatformRuntimeControlImpl(env, platform, targetName, runtimeControlRuntimeDeps());
}

export function runtimeControlStopRequest(env, platform, targetName, source) {
  return runtimeControlStopRequestImpl(env, platform, targetName, source, runtimeControlRuntimeDeps());
}

export async function dispatchPlatformRuntimeControl(env, raw) {
  return dispatchPlatformRuntimeControlImpl(env, raw, runtimeControlRuntimeDeps());
}

export async function dispatchPlatformControlReadback(env, raw) {
  if (raw.confirm !== "READ_ONLY" || !["ibkr", "schwab"].includes(raw.platform)
      || Object.keys(raw).some(key => !["platform", "target_name", "operation", "confirm"].includes(key))) throw new HttpError("runtime_control_request_invalid", 400);
  const targetName = cleanSlug(raw.target_name, "target_name");
  const source = await runtimeControlSource(env, raw.platform, targetName);
  const args = { platform: raw.platform, key: source.item.key };
  // Reconcile the original QRS run first. The platform run ID can only come
  // from its validated safe artifact and never from the client.
  await readPlatformRuntimeControl(env, raw.platform, targetName);
  let { record } = await runtimeInstanceCommand(env, { action: "runtime_control_read", ...args });
  if (!record || !["accepted", "unknown", "partial"].includes(record.phase)) return json(presentRuntimeControl(record));
  const checkId = crypto.randomUUID();
  const begun = await runtimeInstanceCommand(env, { action: "runtime_control_begin_check", ...args, request_id: record.request_id, check_id: checkId });
  if (begun.state !== "reserved") return json(presentRuntimeControl(begun.record));
  record = begun.record;
  let parsedDetails = null;
  try { parsedDetails = JSON.parse(record.result_json || "{}"); } catch { parsedDetails = null; }
  const details = parsedDetails && typeof parsedDetails === "object" && !Array.isArray(parsedDetails) ? parsedDetails : {};
  let runId = null, rejected = false;
  try {
    const response = await fetchWithTimeout(`https://api.github.com/repos/${env.RUNTIME_SETTINGS_REPO || DEFAULT_REPOSITORY}/actions/workflows/manual-runtime-stop.yml/dispatches`, {
      method: "POST", headers: githubHeaders(env.RUNTIME_SETTINGS_DISPATCH_TOKEN), body: JSON.stringify({ ref: "main", return_run_details: true,
        inputs: { stop_request: JSON.stringify(runtimeControlStopRequest(env, raw.platform, targetName, source)), apply: "false", confirm: "READ_ONLY", apply_hk_stop: "false",
          runtime_control_mode: "readback", runtime_control_operation: record.action, runtime_control_request_id: record.request_id,
          runtime_control_check_id: checkId, runtime_control_platform_run_id: details.platform_run_id } }),
    });
    if (response.status === 200) {
      const body = await response.json();
      if (Number.isSafeInteger(body.workflow_run_id) && body.workflow_run_id > 0) runId = String(body.workflow_run_id);
    } else if (response.status >= 400 && response.status < 500 && response.status !== 429) rejected = true;
  } catch { /* Readback outcome may be unknown; next explicit refresh reads the same check. */ }
  if (runId || rejected) ({ record } = await runtimeInstanceCommand(env, { action: "runtime_control_record_check", ...args,
    request_id: record.request_id, check_id: checkId, run_id: runId, complete: rejected, reason: rejected ? "readback_dispatch_rejected" : null }));
  return json(presentRuntimeControl(record));
}

export async function readRuntimeStop(request, env, url) {
  requireSameOrigin(request);
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  const platform = url.searchParams.get("platform");
  const targetName = url.searchParams.get("target_name");
  if (["ibkr", "schwab"].includes(platform) && targetName) return json(await readPlatformRuntimeControl(env, platform, targetName));
  if (platform !== "longbridge" || targetName !== "hk") {
    return json({
      ok: true, configured: false, platform_applied: false, request_succeeded: false,
      phase: null, runtime_observation: { status: "unknown", request_succeeded: false },
    });
  }
  if (!hasRuntimeInstanceStore(env)) throw new HttpError("runtime_instances_not_bound", 503);
  const stored = await runtimeInstanceCommand(env, { action: "hk_stop_read" });
  const observation = await hkStopObservation(env, stored.record);
  const repository = env.RUNTIME_SETTINGS_REPO || DEFAULT_REPOSITORY;
  return json(presentHkStop(stored.record, observation, repository));
}

export async function dispatchHkRuntimeStop(env, raw) {
  if (!hasRuntimeInstanceStore(env)) throw new HttpError("runtime_instances_not_bound", 503);
  const requestId = raw.request_id ? String(raw.request_id).trim().toLowerCase() : crypto.randomUUID();
  if (!HK_STOP_REQUEST_ID.test(requestId)) throw new HttpError("invalid_hk_stop_request_id", 400);
  const source = await loadHkStopAccount(env);
  const identity = source.identity;
  const identityJson = canonicalResearchTaskJson(identity);
  const runtimeJson = canonicalResearchTaskJson({
    platform_id: identity.platform_id,
    deployment_selector: identity.deployment_selector,
    account_selector: identity.account_selector,
    account_scope: identity.account_scope,
    service_name: identity.service_name,
  });
  const claimed = await runtimeInstanceCommand(env, {
    action: "hk_stop_claim",
    request_id: requestId,
    action_name: "stop",
    source_revision: source.revision,
    identity: source.identity,
    source_identity_sha256: await sha256Hex(identityJson),
    runtime_identity_sha256: await sha256Hex(runtimeJson),
  });
  const repository = env.RUNTIME_SETTINGS_REPO || DEFAULT_REPOSITORY;
  if (claimed.state !== "reserved") {
    const observation = await hkStopObservation(env, claimed.record);
    const body = presentHkStop({ ...claimed.record, reused: true }, observation, repository);
    if (claimed.state === "blocked") return json({ ...body, ok: false, error: "hk_stop_request_pending" }, 409);
    return json(body);
  }
  const stored = claimed.record;
  const stopRequest = {
    target_id: HK_STOP_TARGET_ID,
    github: {
      repository: "QuantStrategyLab/LongBridgePlatform",
      variable_scope: "environment",
      environment: identity.github_environment,
    },
    runtime_target: {
      platform_id: "longbridge",
      deployment_selector: identity.deployment_selector,
      account_selector: identity.account_selector,
      account_scope: identity.account_scope,
      service_name: identity.service_name,
    },
    correlation: {
      request_id: stored.request_id,
      source_revision: stored.source_revision,
      source_identity_sha256: stored.source_identity_sha256,
    },
  };
  let outcome = "unknown";
  try {
    const response = await fetchWithTimeout(`https://api.github.com/repos/${repository}/actions/workflows/manual-runtime-stop.yml/dispatches`, {
      method: "POST",
      headers: githubHeaders(env.RUNTIME_SETTINGS_DISPATCH_TOKEN),
      body: JSON.stringify({
        ref: env.RUNTIME_SETTINGS_REF || "main",
        inputs: {
          stop_request: JSON.stringify(stopRequest),
          apply: "true",
          confirm: "STOP_ONLY",
          apply_hk_stop: "true",
        },
      }),
    });
    if (response.status === 204) outcome = "accepted";
    else if (response.status >= 400 && response.status < 500) outcome = "rejected";
  } catch {
    outcome = "unknown";
  }
  try {
    const recorded = await runtimeInstanceCommand(env, {
      action: "hk_stop_record",
      request_id: claimed.record.request_id,
      phase: outcome,
    });
    const observation = await hkStopObservation(env, recorded.record);
    return json(presentHkStop(recorded.record, observation, repository));
  } catch {
    const observation = { status: "unknown", request_succeeded: false };
    return json(presentHkStop({ ...claimed.record, phase: "reserved", dispatch_result: null, persisted: false }, observation, repository));
  }
}

export async function dispatchRuntimeStop(request, env) {
  requireEnv(env, "RUNTIME_SETTINGS_DISPATCH_TOKEN");
  requireSameOrigin(request, { requireOrigin: true });
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  if (!session.admin) return json({ ok: false, error: "admin required" }, 403);
  const raw = await request.json();
  if (raw && !Array.isArray(raw) && typeof raw === "object" && ["ibkr", "schwab"].includes(raw.platform) && raw.operation === "inspect")
    return await dispatchPlatformControlReadback(env, raw);
  if (raw && !Array.isArray(raw) && typeof raw === "object" && ["ibkr", "schwab"].includes(raw.platform) && raw.operation)
    return await dispatchPlatformRuntimeControl(env, raw);
  const hkStop = raw && !Array.isArray(raw) && raw.platform === "longbridge" && raw.target_name === "hk";
  const allowedKeys = hkStop ? ["platform", "target_name", "confirm", "request_id"] : ["platform", "target_name", "confirm"];
  if (!raw || Array.isArray(raw) || typeof raw !== "object"
    || Object.keys(raw).some((key) => !allowedKeys.includes(key))
    || raw.confirm !== "STOP_ONLY") {
    throw new HttpError("stop accepts only platform, target_name and STOP_ONLY confirmation", 400);
  }
  const platform = cleanChoice(raw.platform, SUPPORTED_PLATFORMS, "platform");
  const targetName = cleanSlug(raw.target_name, "target_name");
  if (platform === "longbridge" && targetName === "hk") return await dispatchHkRuntimeStop(env, raw);
  const accountConfig = await loadAccountOptionsConfig(env);
  const matches = (accountConfig.options?.[platform] || []).filter((item) => item.target_name === targetName);
  if (matches.length !== 1) throw new HttpError("stop requires one configured target", 400);
  // Derive routing only from protected account configuration, not form edits.
  // The workflow independently checks this identity against current variables.
  const inputs = { ...matches[0], platform, target_name: targetName };
  inputs.variable_scope = resolvedVariableScope(inputs.variable_scope, inputs);
  for (const field of ["deployment_selector", "account_scope", "account_selector", "service_name", "github_environment"]) {
    inputs[field] = inputs[field] || defaultInputValue(field, inputs);
  }
  const identity = {
    platform_id: platform,
    deployment_selector: inputs.deployment_selector,
    account_selector: String(inputs.account_selector || "").split(",").map((item) => item.trim()).filter(Boolean),
    account_scope: inputs.account_scope,
    service_name: inputs.service_name,
  };
  if (!identity.deployment_selector || !identity.account_selector.length || !identity.account_scope || !identity.service_name) {
    throw new HttpError("stop target identity is incomplete", 400);
  }
  const github = { repository: platformRepositories(env)[platform], variable_scope: inputs.variable_scope };
  if (github.variable_scope === "environment") github.environment = inputs.github_environment;
  const stopRequest = { target_id: `${platform}/${targetName}`, github, runtime_target: identity };
  const repository = env.RUNTIME_SETTINGS_REPO || DEFAULT_REPOSITORY;
  const workflow = "manual-runtime-stop.yml";
  try {
    const response = await fetchWithTimeout(`https://api.github.com/repos/${repository}/actions/workflows/${workflow}/dispatches`, {
      method: "POST",
      headers: githubHeaders(env.RUNTIME_SETTINGS_DISPATCH_TOKEN),
      body: JSON.stringify({
        ref: env.RUNTIME_SETTINGS_REF || "main",
        inputs: { stop_request: JSON.stringify(stopRequest), apply: "true", confirm: "STOP_ONLY" },
      }),
    });
    if (!response.ok) throw new Error("dispatch failed");
  } catch {
    return json({ ok: false, error: "stop dispatch unverified; check the existing run before retrying" }, 502);
  }
  return json({
    ok: true, configured: false, platform_applied: false,
    actions_url: `https://github.com/${repository}/actions/workflows/${workflow}`,
  });
}

export async function binanceResumeTarget(values, option) {
  const target = parseJsonObject(values.RUNTIME_TARGET_JSON);
  const continuity = target?.live_continuity;
  if (values.RUNTIME_TARGET_ENABLED !== "false" || values.BINANCE_RECOVERY_CONTROL_ENABLED !== "true"
    || !["", "false"].includes(values.BINANCE_DRY_RUN || "")
    || !["", "crypto_live_pool_rotation"].includes(values.STRATEGY_PROFILE || "")
    || values.CLOUD_RUN_SERVICE_TARGETS_JSON
    || target?.platform_id !== "binance" || target.strategy_profile !== "crypto_live_pool_rotation"
    || target.execution_mode !== "live" || target.dry_run_only !== false
    || continuity?.baseline_kind !== "legacy_authorized"
    || !["RECONCILE_ONLY", "ACTIVE_LKG"].includes(continuity?.state)
    || typeof continuity.baseline_id !== "string" || !continuity.baseline_id.trim()
    || typeof continuity.captured_at !== "string" || !continuity.captured_at.trim()
    || !/^[a-f0-9]{64}$/.test(continuity.baseline_target_sha256 || "")) return null;
  const inputs = { ...option, platform: "binance" };
  const identity = { platform_id: "binance" };
  for (const field of ["deployment_selector", "account_selector", "account_scope", "service_name"]) {
    const value = inputs[field] || defaultInputValue(field, inputs);
    identity[field] = field === "account_selector"
      ? String(value || "").split(",").map((item) => item.trim()).filter(Boolean) : value;
    if (!value || JSON.stringify(identity[field]) !== JSON.stringify(target[field])) return null;
  }
  return {
    runtime_target: identity,
    runtime_target_sha256: await sha256Hex(values.RUNTIME_TARGET_JSON),
  };
}

export async function dispatchBinanceResume(request, env) {
  requireEnv(env, "RUNTIME_SETTINGS_DISPATCH_TOKEN");
  requireSameOrigin(request, { requireOrigin: true });
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  if (!session.admin) return json({ ok: false, error: "admin required" }, 403);
  const raw = await request.json();
  if (!raw || Array.isArray(raw) || typeof raw !== "object"
    || Object.keys(raw).some((key) => !["platform", "target_name", "runtime_target_sha256", "confirm"].includes(key))
    || raw.platform !== "binance" || raw.confirm !== "RESUME_EXISTING"
    || typeof raw.runtime_target_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.runtime_target_sha256)) {
    throw new HttpError("resume accepts only the existing Binance target and RESUME_EXISTING confirmation", 400);
  }
  const config = await loadAccountOptionsConfig(env);
  const matches = (config.options?.binance || []).filter((item) => item.target_name === raw.target_name);
  const repository = platformRepositories(env).binance;
  if (matches.length !== 1 || repository !== "QuantStrategyLab/BinancePlatform"
    || resolvedVariableScope(matches[0].variable_scope, { ...matches[0], platform: "binance" }) !== "repository") {
    throw new HttpError("resume requires one configured Binance repository target", 400);
  }
  let target;
  try {
    const variables = await fetchGithubVariables(env.RUNTIME_SETTINGS_DISPATCH_TOKEN, repository, "repository", "");
    target = await binanceResumeTarget(Object.fromEntries(variables), matches[0]);
  } catch {
    return json({ ok: false, error: "resume source unavailable; no request submitted" }, 502);
  }
  if (!target || target.runtime_target_sha256 !== raw.runtime_target_sha256) {
    return json({ ok: false, error: "existing recovery configuration changed or unavailable; refresh before continuing" }, 409);
  }
  // Only the external switch is requested. The platform's private ACTIVE_LKG
  // validator remains mandatory; a console confirmation cannot activate it.
  const resumeRequest = { target_id: `binance/${matches[0].target_name}`,
    github: { repository, variable_scope: "repository" }, ...target };
  const settingsRepository = env.RUNTIME_SETTINGS_REPO || DEFAULT_REPOSITORY;
  const workflow = "manual-binance-resume.yml";
  try {
    const response = await fetchWithTimeout(`https://api.github.com/repos/${settingsRepository}/actions/workflows/${workflow}/dispatches`, {
      method: "POST", headers: githubHeaders(env.RUNTIME_SETTINGS_DISPATCH_TOKEN),
      body: JSON.stringify({ ref: "main", inputs: { resume_request: JSON.stringify(resumeRequest), apply: "true", confirm: "RESUME_EXISTING" } }),
    });
    if (!response.ok) throw new Error("dispatch failed");
  } catch {
    return json({ ok: false, error: "resume dispatch unverified; check the existing run before retrying" }, 502);
  }
  return json({ ok: true, configured: false, platform_applied: false,
    actions_url: `https://github.com/${settingsRepository}/actions/workflows/${workflow}` });
}

export async function dispatchSwitch(request, env) {
  requireEnv(env, "RUNTIME_SETTINGS_DISPATCH_TOKEN");
  requireSameOrigin(request, { requireOrigin: true });
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  if (isReadonlyVerifyMutation(request, session)) return json({ ok: false, error: READONLY_VERIFY_MUTATION_ERROR }, 403);

  const rawInput = await request.json();
  const inputs = normalizeSwitchInputs(rawInput);
  assertSwitchIntent(inputs);
  if (inputs.live_continuity_state !== "NONE") {
    return json({
      ok: false,
      error: "legacy continuity recovery requires the private reconciliation recovery controller; manual switch cannot restore execution",
    }, 409);
  }
  const accountConfig = await loadAccountOptionsConfig(env);
  const accountOption = assertConfiguredAccount(inputs, accountConfig.options);
  assertStrategyAllowedForAccount(inputs, accountOption, await loadStrategyProfilesConfig(env));
  // A switch needs a positive current local management admission before any
  // dispatch branch. An absent store or an unreadable answer is a denial too.
  if (!hasRuntimeInstanceStore(env)) {
    return json({ ok: false, error: "management_status_unknown", workflow_dispatched: false, no_order: true, execution_authority_granted: false }, 409);
  }
  let decision = null;
  try {
    decision = await runtimeInstanceCommand(env, { action: "account_management_admission_check", actor: "strategy-switch-entrance", platform: inputs.platform, key: accountOption.key });
  } catch (error) {
    const denial = error instanceof HttpError && error.status === 409 ? error.message : "management_status_unknown";
    return json({ ok: false, error: denial, workflow_dispatched: false, no_order: true, execution_authority_granted: false }, 409);
  }
  // Transport success is not a decision: only an affirmative answer admits.
  if (decision?.ok !== true || decision?.admitted !== true) {
    return json({ ok: false, error: "management_status_unknown", workflow_dispatched: false, no_order: true, execution_authority_granted: false }, 409);
  }
  if (!SWITCH_ACTIVATION_CONNECTED) {
    return json({
      ok: false,
      error: "账户应用尚未接通，系统未提交变更",
      workflow_dispatched: false,
    }, 409);
  }
  const repository = env.RUNTIME_SETTINGS_REPO || DEFAULT_REPOSITORY;
  const workflow = env.RUNTIME_SETTINGS_WORKFLOW || DEFAULT_WORKFLOW;
  const apiUrl = `https://api.github.com/repos/${repository}/actions/workflows/${workflow}/dispatches`;
  const response = await fetchWithTimeout(apiUrl, {
    method: "POST",
    headers: githubHeaders(env.RUNTIME_SETTINGS_DISPATCH_TOKEN),
    body: JSON.stringify({
      ref: env.RUNTIME_SETTINGS_REF || "main",
      inputs,
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    return json({ ok: false, error: `GitHub dispatch failed: ${text.slice(0, 600)}` }, 502);
  }

  return json({
    ok: true,
    repository,
    workflow,
    actions_url: `https://github.com/${repository}/actions/workflows/${workflow}`,
    account_options_sync: {
      synced: false,
      deferred: true,
      reason: "workflow_success_required",
    },
    inputs,
  });
}

export async function syncDefaultStrategyForAccount(env, accountOptions, inputs, session) {
  if (hasRuntimeInstanceStore(env)) {
    try {
      await runtimeInstanceCommand(env, { action: "sync_defaults", actor: session?.login || "github-actions", inputs });
      return { synced: true, audit_logged: true };
    } catch (error) {
      return { synced: false, reason: error instanceof HttpError ? error.message : "runtime_instances_unavailable" };
    }
  }
  // Default sync is processing admission: without the authority Durable
  // Object there is no KV-only write path.
  return { synced: false, reason: "management_authority_unavailable" };
}

export async function syncAccountDefaultResponse(request, env) {
  requireInternalSyncToken(request, env);
  let rawInput;
  try {
    rawInput = await request.json();
  } catch {
    return json({ ok: false, error: "request body must be valid JSON" }, 400);
  }
  let inputs;
  try {
    inputs = normalizeSwitchInputs(rawInput);
  } catch (error) {
    if (isFrozenStrategyProfile({ profile: rawInput?.strategy_profile })) {
      throw new HttpError("frozen strategy requires valid continuity input", 409);
    }
    throw error;
  }
  const accountConfig = await loadAccountOptionsConfig(env);
  const strategyProfiles = await loadStrategyProfilesConfig(env);
  const strategy = strategyProfiles.find((item) => sameStrategyProfile(item.profile, inputs.strategy_profile));
  if (!strategy) throw new Error(`strategy ${inputs.strategy_profile} is not configured`);

  const accountOptions = accountConfig.options;
  const accountOption = configuredAccountForInputs(inputs, accountOptions);
  if (!accountOption) {
    if (isFrozenStrategyProfile(strategy)) throw new HttpError(`strategy ${inputs.strategy_profile} is frozen for new selection`, 409);
    throw new HttpError("runtime_instance_registration_requires_management", 409);
  }
  if (isFrozenStrategyProfile(strategy) && !sameStrategyProfile(accountOption.default_strategy_profile, inputs.strategy_profile)) {
    throw new HttpError(`strategy ${inputs.strategy_profile} requires an existing matching account default`, 409);
  }
  assertStrategyAllowedForAccount(inputs, accountOption, strategyProfiles);
  // Advisory preflight before any fallback write; the object gates again inside its transaction.
  const denial = hasRuntimeInstanceStore(env) ? await managementPreflight(env, [{ platform: inputs.platform, key: accountOption.key }]) : null;
  if (denial) {
    return json({ ok: false, account_options_sync: { synced: false, reason: denial.error }, legacy_continuity_account_registered: false }, denial.status);
  }
  const result = await syncDefaultStrategyForAccount(env, accountOptions, inputs, {
    login: "github-actions",
  });
  // A management denial is a 409 admission outcome, not a sync failure.
  const denied = typeof result.reason === "string" && result.reason.startsWith("management_");
  return json(
    {
      ok: result.synced,
      account_options_sync: result,
      legacy_continuity_account_registered: false,
    },
    result.synced ? 200 : denied ? 409 : 500,
  );
}

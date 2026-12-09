// Account-settings read/write and admin projection helpers extracted from runtime_support.js.
import { DCA_SUPPORTED_PLATFORMS } from "../../../config.js";
import { accountDraftStrategyChoices as accountDraftStrategyChoicesImpl, accountSettingsIdentityIsComplete, assertAccountDraftPatch as assertAccountDraftPatchImpl, dcaDraftSupported as dcaDraftSupportedImpl } from "../../account_settings/helpers.js";
import { accountSettingsResponse as accountSettingsResponseImpl, approveAccountSettingsProfileApplication as approveAccountSettingsProfileApplicationImpl, claimAccountSettingsProfileApplicationFromGitHub as claimAccountSettingsProfileApplicationFromGitHubImpl, loadAccountDraftProfiles as loadAccountDraftProfilesImpl, presentAccountSettings as presentAccountSettingsImpl, riskProfileBindingsResponse as riskProfileBindingsResponseImpl, saveAccountSettings as saveAccountSettingsImpl, saveCombinedAccountDraft as saveCombinedAccountDraftImpl, saveRiskProfileBindings as saveRiskProfileBindingsImpl } from "../../account_settings/http.js";
import { AUTH_CONFIG_KEY } from "../../auth/constants.js";
import { normalizeLoginList, normalizeOrgList, parseLoginList, parseOrgList, uniqueStrings } from "../../auth/identity_lists.js";
import { hasOrgMatch, loadAuthConfig } from "../../auth/principals.js";
import { readSession } from "../../auth/session.js";
import { runControls } from "../../console_api/run_controls.js";
import { HttpError } from "../../http_error.js";
import { canonicalResearchTaskJson } from "../../research_task/helpers.js";
import { RISK_PROFILE_BINDING_REGISTRY_SCHEMA_VERSION, RISK_PROFILE_BINDINGS_KEY } from "../../risk_profile_bindings/constants.js";
import { buildRiskProfileBindings, riskProfileBindingTargets } from "../../risk_profile_bindings/helpers.js";
import { hasRuntimeInstanceStore, runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { RUNTIME_TARGET_ENABLED_VARIABLE } from "../../strategy_and_account_normalizers/constants.js";
import { assertDcaPlatform, isDcaProfile, isFrozenStrategyProfile, normalizeAccountOptionsInput, normalizeAccountOptionsPayload, platformRepositories, supportedDomainsForAccount, supportedExecutionModesForPlatform, validateAccountOptionsSchemaOrThrow } from "../../strategy_and_account_normalizers/helpers.js";
import { accountCounts, appendAuditLog, hasConfigStore, loadAccountOptionsConfig, loadAuditLog, loadLegacyAccountOptionsConfig, loadRiskProfileBindings, loadStrategyProfilesConfig, readRiskProfileLegacy, writeConfigJson } from "./config_store.js";
import { ACCOUNT_OPTIONS_KEY } from "./constants.js";
import { resolveCurrentStrategyForAccount } from "./current_strategies.js";
import { fetchGithubVariables, resolveGithubEnvironment, resolveVariableScope } from "./github_variables.js";
import { json, readBoundedJson, requireSameOrigin } from "./http_utils.js";
import { binanceResumeTarget, loadHkStopAccount, readPlatformRuntimeControl } from "./runtime_control.js";
import { cleanCurrentRatio } from "./runtime_target_variables.js";
import { mirrorConfigJson } from "./strategy_sync.js";
import { defaultInputValue, resolvedVariableScope } from "./switch_inputs.js";

export async function saveAdminConfig(request, env) {
  requireSameOrigin(request, { requireOrigin: true });
  const session = await readSession(request, env);
  if (!session) return json({ ok: false, error: "login required" }, 401);
  if (!session.admin) return json({ ok: false, error: "admin required" }, 403);
  if (!hasConfigStore(env)) {
    return json({ ok: false, error: "STRATEGY_SWITCH_CONFIG KV binding is required to save admin config" }, 400);
  }

  let raw;
  try {
    raw = await request.json();
  } catch (error) {
    return json({ ok: false, error: "request body must be valid JSON" }, 400);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return json({ ok: false, error: "request body must be a JSON object" }, 400);
  }
  const bootstrapAdmins = parseLoginList(env.STRATEGY_SWITCH_ADMIN_LOGINS || "", "STRATEGY_SWITCH_ADMIN_LOGINS");
  const bootstrapAdminOrgs = parseOrgList(env.STRATEGY_SWITCH_ADMIN_ORGS || "", "STRATEGY_SWITCH_ADMIN_ORGS");
  const allowedLogins = normalizeLoginList(raw.allowed_logins, "allowed_logins");
  const allowedOrgs = normalizeOrgList(raw.allowed_orgs, "allowed_orgs");
  const submittedAdmins = normalizeLoginList(raw.admin_logins, "admin_logins");
  const submittedAdminOrgs = normalizeOrgList(raw.admin_orgs, "admin_orgs");
  const effectiveAdmins = uniqueStrings([...bootstrapAdmins, ...submittedAdmins]);
  const effectiveAdminOrgs = uniqueStrings([...bootstrapAdminOrgs, ...submittedAdminOrgs]);
  if (!effectiveAdmins.includes(session.login) && !hasOrgMatch(session.orgs, effectiveAdminOrgs)) {
    throw new Error("current admin login or org must remain in admin config");
  }
  const authConfig = {
    allowed_logins: uniqueStrings([...allowedLogins, ...effectiveAdmins]),
    allowed_orgs: allowedOrgs,
    admin_logins: effectiveAdmins,
    admin_orgs: effectiveAdminOrgs,
  };
  const accountOptions = normalizeAccountOptionsInput(raw.account_options, "account_options");

  if (hasRuntimeInstanceStore(env)) {
    const instances = await runtimeInstanceCommand(env);
    if (!instances.initialized || canonicalResearchTaskJson(accountOptions) !== canonicalResearchTaskJson(normalizeAccountOptionsPayload(instances.account_options))) {
      throw new HttpError("runtime_instances_managed_separately", 409);
    }
  }
  await writeConfigJson(env, AUTH_CONFIG_KEY, authConfig);
  if (!hasRuntimeInstanceStore(env)) await writeConfigJson(env, ACCOUNT_OPTIONS_KEY, validateAccountOptionsSchemaOrThrow(accountOptions));
  await appendAuditLog(env, {
    ts: new Date().toISOString(),
    login: session.login,
    action: "save_config",
    allowed_count: authConfig.allowed_logins.length,
    allowed_org_count: authConfig.allowed_orgs.length,
    admin_count: authConfig.admin_logins.length,
    admin_org_count: authConfig.admin_orgs.length,
    account_counts: accountCounts(accountOptions),
  });
  return json(await buildAdminState(session, env));
}

function accountSettingsDraftDeps() {
  return {
    supportedDomainsForAccount,
    supportedExecutionModesForPlatform,
    assertDcaPlatform,
    isFrozenStrategyProfile,
    isDcaProfile,
  };
}

function accountSettingsRuntimeDeps() {
  return {
    ...accountSettingsDraftDeps(),
    readSession,
    json,
    requireSameOrigin,
    readBoundedJson,
    readRiskProfileLegacy,
    effectiveAccountSettings,
    loadStrategyProfilesConfig,
    buildRiskProfileBindings,
    loadRiskProfileBindings,
    loadLegacyAccountOptionsConfig,
    riskProfileBindingTargets,
    mirrorConfigJson,
    RISK_PROFILE_BINDINGS_KEY,
    RISK_PROFILE_BINDING_REGISTRY_SCHEMA_VERSION,
    appendAuditLog,
    canonicalResearchTaskJson,
    accountSettingsProfileRuntimeReadback,
    resolveVariableScope,
    resolveGithubEnvironment,
    platformRepositories,
    saveAccountSettings,
  };
}

export async function riskProfileBindingsResponse(request, env) {
  return riskProfileBindingsResponseImpl(request, env, accountSettingsRuntimeDeps());
}

export async function saveRiskProfileBindings(request, env) {
  return saveRiskProfileBindingsImpl(request, env, accountSettingsRuntimeDeps());
}

export async function consoleRunControls(_request, env, account, session) {
  return runControls(account, session, {
    dispatchAvailable: Boolean(env.RUNTIME_SETTINGS_DISPATCH_TOKEN),
    platformControl: ["ibkr", "schwab"].includes(account.platform)
      ? () => readPlatformRuntimeControl(env, account.platform, account.target_name) : null,
    stopReady: async () => {
      if (account.platform === "longbridge" && account.target_name === "hk") {
        if (account.key !== "hk") return false;
        await loadHkStopAccount(env);
        const { record } = await runtimeInstanceCommand(env, { action: "hk_stop_read" });
        return !record || !["reserved", "accepted", "unknown", "stopped"].includes(record.phase);
      }
      const config = await loadAccountOptionsConfig(env);
      if (!account.target_name || (config.options?.[account.platform] || []).filter(a => a.target_name === account.target_name).length !== 1) return false;
      const inputs = { ...account, platform: account.platform };
      const values = Object.fromEntries(["deployment_selector", "account_scope", "account_selector", "service_name"]
        .map(field => [field, inputs[field] || defaultInputValue(field, inputs)]));
      return Object.values(values).every(Boolean) && String(values.account_selector).split(",").some(value => value.trim());
    },
    resumeTarget: async () => {
      const repository = platformRepositories(env).binance;
      const config = await loadAccountOptionsConfig(env);
      if (repository !== "QuantStrategyLab/BinancePlatform" || !account.target_name ||
        (config.options?.binance || []).filter(a => a.target_name === account.target_name).length !== 1 ||
        resolvedVariableScope(account.variable_scope, { ...account, platform: "binance" }) !== "repository") return null;
      const variables = await fetchGithubVariables(env.RUNTIME_SETTINGS_DISPATCH_TOKEN, repository, "repository", "");
      return binanceResumeTarget(Object.fromEntries(variables), account);
    },
    profileState: async () => {
      if (!hasRuntimeInstanceStore(env)) return { reason: "runtime_instances_not_bound" };
      const observed = await runtimeInstanceCommand(env, { action: "account_settings_read", actor: session.login, platform: account.platform, key: account.key });
      const draft = observed.draft;
      if (draft?.status === "identity_conflict") return { reason: "account_settings_identity_conflict" };
      const next = draft?.overrides?.strategy_profile;
      if (draft?.status !== "current" || typeof next !== "string" || Object.keys(draft.overrides).length !== 1 ||
        !accountSettingsIdentityIsComplete(observed.identity) ||
        canonicalResearchTaskJson(draft.identity) !== canonicalResearchTaskJson(observed.identity)) return { reason: "profile_draft_required" };
      if (isDcaProfile(next)) return { reason: "profile_only_required" };
      const profiles = await loadAccountDraftProfiles(env);
      if (!accountDraftStrategyChoices(account.platform, observed.config, profiles).some(p => p.profile === next && !p.dca_supported)) return { reason: "profile_not_selectable" };
      const readback = await accountSettingsProfileRuntimeReadback(env, observed);
      if (!readback) return { reason: "runtime_readback_unavailable" };
      if (readback.runtime_target_enabled !== "false") return { reason: "runtime_target_not_disabled" };
      if (!readback.strategy_profile || readback.strategy_profile === next || isDcaProfile(readback.strategy_profile)) return { reason: "current_profile_conflict" };
      const history = await runtimeInstanceCommand(env, { action: "console_settings_history", actor: session.login, platform: account.platform, key: account.key });
      if (history.approvals.some(row => row.status === "claimed" || (row.status === "approved" &&
        row.identity_json === canonicalResearchTaskJson(observed.identity) && Number(row.instance_revision) === observed.instance_revision &&
        Number(row.draft_revision) === draft.revision && row.old_profile === readback.strategy_profile && row.new_profile === next)))
        return { reason: "profile_application_pending" };
      return { ready: true };
    },
  });
}

export function dcaDraftSupported(platform, profiles, profileId) {
  return dcaDraftSupportedImpl(platform, profiles, profileId, accountSettingsDraftDeps());
}

export function accountDraftStrategyChoices(platform, accountOption, profiles) {
  return accountDraftStrategyChoicesImpl(platform, accountOption, profiles, accountSettingsDraftDeps());
}

export function assertAccountDraftPatch(profiles, observed, patch, trustedProfile, options = {}) {
  return assertAccountDraftPatchImpl(profiles, observed, patch, trustedProfile, options, accountSettingsDraftDeps());
}

export async function loadAccountDraftProfiles(env) {
  return loadAccountDraftProfilesImpl(env, accountSettingsRuntimeDeps());
}

export async function presentAccountSettings(env, observed, admin) {
  return presentAccountSettingsImpl(env, observed, admin, accountSettingsRuntimeDeps());
}

export async function accountSettingsResponse(request, env) {
  return accountSettingsResponseImpl(request, env, accountSettingsRuntimeDeps());
}

export async function saveCombinedAccountDraft(request, env) {
  return saveCombinedAccountDraftImpl(request, env, accountSettingsRuntimeDeps());
}

export async function saveAccountSettings(request, env) {
  return saveAccountSettingsImpl(request, env, accountSettingsRuntimeDeps());
}

export async function approveAccountSettingsProfileApplication(request, env) {
  return approveAccountSettingsProfileApplicationImpl(request, env, accountSettingsRuntimeDeps());
}

export async function claimAccountSettingsProfileApplicationFromGitHub(request, env) {
  return claimAccountSettingsProfileApplicationFromGitHubImpl(request, env, accountSettingsRuntimeDeps());
}

export async function buildAdminState(session, env) {
  const authConfig = await loadAuthConfig(env);
  const accountConfig = await loadAccountOptionsConfig(env);
  const riskProfileBindingState = await loadRiskProfileBindings(env);
  const runtimeInstances = hasRuntimeInstanceStore(env) ? await runtimeInstanceCommand(env) : null;
  let runtimeInstanceStrategies = [];
  if (runtimeInstances) {
    try {
      runtimeInstanceStrategies = (await loadStrategyProfilesConfig(env)).filter((item) => !isFrozenStrategyProfile(item) && (item.allowed_execution_modes || []).includes("dry_run")).map((item) => ({ profile: item.profile, label: item.label, domain: item.domain }));
    } catch {
      // Catalog failure affects draft authoring, never existing instance
      // readback, retirement requests, or `/api/admin/config` readback.
    }
  }
  return {
    ok: true,
    session: { login: session.login, admin: true },
    kvAvailable: hasConfigStore(env),
    authConfig,
    accountOptions: accountConfig.options || {},
    accountOptionSource: accountConfig.source,
    riskProfileBindings: riskProfileBindingState.bindings,
    riskProfileRevision: riskProfileBindingState.revision,
    riskProfileBindingsError: riskProfileBindingState.error,
    riskProfileBindingTargets: riskProfileBindingTargets(riskProfileBindingState.account_options || accountConfig.options || {}),
    auditLog: await loadAuditLog(env),
    runtimeInstances,
    runtimeInstanceStrategies,
    runtimeInstanceStrategiesAvailable: runtimeInstanceStrategies.length > 0,
  };
}

export async function effectiveAccountSettings(env, observed) {
  const broker = observed.identity?.broker_environment === "live" || observed.identity?.broker_environment === "paper"
    ? { status: "known", value: observed.identity.broker_environment }
    : { status: "unknown" };
  // Keep the legacy value shape: non-DCA settings remain absent for old clients.
  const effective = {
    strategy_profile: { status: "unknown" },
    broker_environment: broker,
    income_layer_enabled: { status: "unknown" },
    option_overlay_enabled: { status: "unknown" },
    reserved_cash_floor: { status: "unknown" },
    reserved_cash_ratio: { status: "unknown" },
  };
  const fields = ["strategy_profile", "dca_mode", "dca_base_investment_usd", "income_layer_enabled",
    "option_overlay_enabled", "reserved_cash_floor", "reserved_cash_ratio"];
  // This names the resolver path, not a particular variable, deployment or broker readback.
  const finish = (reason = "runtime_setting_unresolved", dcaReason = reason) => ({
    effective,
    effectiveRead: Object.fromEntries(fields.map(field => [field, {
      status: effective[field]?.status === "known" ? "known" : "unknown",
      source: "github_runtime_configuration",
      source_as_of: null,
      reason: effective[field]?.status === "known" ? null : field.startsWith("dca_") ? dcaReason : reason,
    }])),
  });
  const token = env.RUNTIME_SETTINGS_DISPATCH_TOKEN;
  const repository = platformRepositories(env)?.[observed.platform];
  if (!token) return finish("reader_not_configured");
  if (!repository) return finish("repository_not_configured");
  if (!observed.config) return finish("account_config_unavailable");
  const options = Array.isArray(observed.account_options?.[observed.platform]) ? observed.account_options[observed.platform] : [];
  const variableCache = new Map();
  let readFailed = false;
  const readVariable = async (repo, scope, githubEnvironment, name) => {
    const cacheKey = [repo, scope, githubEnvironment || ""].join("|");
    if (!variableCache.has(cacheKey)) variableCache.set(cacheKey, fetchGithubVariables(token, repo, scope, githubEnvironment, { reportReadErrors: true }));
    const values = await variableCache.get(cacheKey);
    if (values === null) readFailed = true;
    return values?.get(name) || "";
  };
  let current = null;
  try {
    current = await resolveCurrentStrategyForAccount({
      platform: observed.platform,
      option: observed.config,
      optionsCount: options.length || 1,
      repository,
      readVariable,
    });
  } catch {
    return finish("runtime_configuration_read_failed");
  }
  // A failed later page must discard earlier values, never certify missing settings.
  if (readFailed) return finish("runtime_configuration_read_failed");
  if (!current || typeof current !== "object") current = {};
  if (typeof current.strategy_profile === "string" && current.strategy_profile) {
    effective.strategy_profile = { status: "known", value: current.strategy_profile };
  }
  if (typeof current.income_layer_enabled === "boolean") effective.income_layer_enabled = { status: "known", value: current.income_layer_enabled };
  if (typeof current.option_overlay_enabled === "boolean") effective.option_overlay_enabled = { status: "known", value: current.option_overlay_enabled };
  if (typeof current.min_reserved_cash_usd === "string" && current.min_reserved_cash_usd) {
    effective.reserved_cash_floor = { status: "known", value: current.min_reserved_cash_usd };
  }
  if (typeof current.reserved_cash_ratio === "string") {
    const ratio = cleanCurrentRatio(current.reserved_cash_ratio);
    if (ratio) effective.reserved_cash_ratio = { status: "known", value: ratio };
  }
  const profile = effective.strategy_profile.status === "known" ? effective.strategy_profile.value : "";
  if (isDcaProfile(profile) && DCA_SUPPORTED_PLATFORMS.has(observed.platform)) {
    const mode = current.dca_mode === "fixed" || current.dca_mode === "smart" ? current.dca_mode : "";
    const amount = typeof current.dca_base_investment_usd === "string" ? current.dca_base_investment_usd : "";
    effective.dca_mode = mode ? { status: "known", value: mode } : { status: "unknown" };
    effective.dca_base_investment_usd = amount ? { status: "known", value: amount } : { status: "unknown" };
    return finish();
  }
  return finish("runtime_setting_unresolved", !DCA_SUPPORTED_PLATFORMS.has(observed.platform) || profile
    ? "dca_not_applicable" : "strategy_profile_unresolved");
}

export async function accountSettingsProfileRuntimeReadback(env, observed, resolved = null) {
  const token = env.RUNTIME_SETTINGS_DISPATCH_TOKEN;
  const repository = resolved?.repository ?? platformRepositories(env)?.[observed.platform];
  if (!token || !repository || !observed.config) return null;
  const options = Array.isArray(observed.account_options?.[observed.platform])
    ? observed.account_options[observed.platform] : [];
  const variableCache = new Map();
  const readVariable = async (repo, scope, githubEnvironment, name) => {
    const cacheKey = [repo, scope, githubEnvironment || ""].join("|");
    if (!variableCache.has(cacheKey)) {
      variableCache.set(cacheKey, fetchGithubVariables(token, repo, scope, githubEnvironment));
    }
    return (await variableCache.get(cacheKey)).get(name) || "";
  };
  try {
    const current = await resolveCurrentStrategyForAccount({
      platform: observed.platform,
      option: observed.config,
      optionsCount: options.length || 1,
      repository,
      readVariable,
    });
    if (!current) return null;
    const variableScope = resolved?.variableScope ?? resolveVariableScope(observed.platform, observed.config);
    const githubEnvironment = resolved?.githubEnvironment ?? resolveGithubEnvironment(observed.platform, observed.config, variableScope);
    const variables = await variableCache.get([repository, variableScope, githubEnvironment || ""].join("|"));
    return {
      strategy_profile: current.strategy_profile || null,
      runtime_target_enabled: variables?.get(RUNTIME_TARGET_ENABLED_VARIABLE) || null,
    };
  } catch {
    return null;
  }
}

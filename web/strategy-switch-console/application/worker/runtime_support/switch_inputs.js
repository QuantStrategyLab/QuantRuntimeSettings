// Switch input normalisation and account-selection helpers extracted from runtime_support.js.
import { assertLiveSwitchAllowed } from "../../../catalog.js";
import { DEFAULT_VARIABLE_SCOPES as DEFAULT_VARIABLE_SCOPE } from "../../../config.js";
import { PLATFORM_CASH_ONLY_EXECUTION_VARIABLES_MAP as PLATFORM_CASH_ONLY_EXECUTION_VARIABLES } from "../../../platform_registry.js";
import { sameStrategyProfile } from "../../../strategy_identity.js";
import { HttpError } from "../../http_error.js";
import { normalizeM0ResearchDate } from "../../m0_research/helpers.js";
import { cleanBoolean, cleanChoice, cleanNonNegativeNumber, cleanPositiveNumber, cleanRatio, cleanSlug } from "../../schema_validators.js";
import { CASH_ONLY_EXECUTION_MODES, DCA_BASE_INVESTMENT_VARIABLE, DCA_MODE_VARIABLE, IBIT_ZSCORE_EXIT_ENABLED_VARIABLE, IBIT_ZSCORE_EXIT_MODE_VARIABLE, IBIT_ZSCORE_EXIT_PARKING_SYMBOL_VARIABLE, LEGACY_CASH_ONLY_EXECUTION_VARIABLE, OPTION_OVERLAY_MODES, SUPPORTED_PLATFORMS } from "../../strategy_and_account_normalizers/constants.js";
import { addOptional, assertDcaPlatform, cleanAccountOption, cleanCsv, cleanDcaMode, cleanExecutionMode, cleanLifecycleStage, isDcaProfile, isFrozenStrategyProfile, normalizeAccountOptionsPayload, rejectResearchOnlyExtraVariables, supportedDomainsForAccount, supportedExecutionModesForPlatform } from "../../strategy_and_account_normalizers/helpers.js";
import { hasConfigStore } from "./config_store.js";
import { ACCOUNT_OPTIONS_KEY, LIVE_CONTINUITY_STATES } from "./constants.js";
import { cleanOptionalJsonObject, dcaPayloadFromObject, stripLegacyIbitZscoreExitControls } from "./runtime_target_variables.js";

export function normalizeSwitchInputs(raw) {
  const platform = cleanChoice(raw.platform, SUPPORTED_PLATFORMS, "platform");
  const targetName = cleanSlug(raw.target_name, "target_name");
  const strategyProfile = cleanSlug(raw.strategy_profile, "strategy_profile").toLowerCase();
  assertDcaPlatform(platform, strategyProfile);
  const executionMode = cleanExecutionMode(raw.execution_mode || "live");
  if (!supportedExecutionModesForPlatform(platform).includes(executionMode)) {
    throw new Error(`${platform} does not support ${executionMode} control execution`);
  }
  const liveContinuity = normalizeLiveContinuityInputs(raw, executionMode);
  // "current" is used only by internal deployment reconciliation to retain
  // a service's existing plugin mount.  It is deliberately not exposed as a
  // console editing mode, where operators can still select only "none".
  const requestedPluginMode = cleanChoice(raw.plugin_mode || "none", ["auto", "none", "current"], "plugin_mode");
  const pluginMode = requestedPluginMode === "auto" ? "none" : requestedPluginMode;
  if (String(raw.custom_plugin_mounts_json || "").trim()) {
    throw new Error("legacy custom plugin mounts are retired pending a P1/P2/P3-bound signal.v2 adapter");
  }
  const optionOverlayMode = cleanChoice(raw.option_overlay_mode || "current", OPTION_OVERLAY_MODES, "option_overlay_mode");
  if (optionOverlayMode === "enabled") {
    throw new Error("option overlay is retired; migrate existing option settings and obligations explicitly");
  }
  const cashOnlyExecutionMode = cleanChoice(
    raw.cash_only_execution_mode || "enabled",
    CASH_ONLY_EXECUTION_MODES,
    "cash_only_execution_mode",
  );
  const variableScope = cleanChoice(
    raw.variable_scope || "default",
    ["default", "repository", "environment"],
    "variable_scope",
  );
  const apply = cleanBoolean(raw.apply);
  const triggerPlatformSync = cleanBoolean(raw.trigger_platform_sync) && apply;
  const extraVariablesJson = cleanOptionalJsonObject(raw.extra_variables_json || "", "extra_variables_json");
  const extraVariables = extraVariablesJson ? JSON.parse(extraVariablesJson) : {};
  const directDcaVariables = [DCA_MODE_VARIABLE, DCA_BASE_INVESTMENT_VARIABLE].filter((name) =>
    extraVariables[name] !== undefined && String(extraVariables[name] || "").trim() !== "",
  );
  if (directDcaVariables.length) {
    throw new Error("use dca_mode and dca_base_investment_usd control fields instead of DCA_MODE variables");
  }
  const directIbitZscoreVariables = [
    IBIT_ZSCORE_EXIT_ENABLED_VARIABLE,
    IBIT_ZSCORE_EXIT_MODE_VARIABLE,
    IBIT_ZSCORE_EXIT_PARKING_SYMBOL_VARIABLE,
    "IBIT_ZSCORE_EXIT_RISK_REDUCED_EXPOSURE",
    "IBIT_ZSCORE_EXIT_RISK_OFF_EXPOSURE",
    "IBIT_ZSCORE_EXIT_ALLOW_OUTSIDE_EXECUTION_WINDOW",
  ].filter((name) => extraVariables[name] !== undefined && String(extraVariables[name] || "").trim() !== "");
  if (directIbitZscoreVariables.length) {
    throw new Error(
      "IBIT_ZSCORE_EXIT variables are derived from ibit_smart_dca smart DCA mode; do not set them directly",
    );
  }
  rejectResearchOnlyExtraVariables(extraVariables);
  const directCashOnlyVariables = [
    LEGACY_CASH_ONLY_EXECUTION_VARIABLE,
    ...Object.values(PLATFORM_CASH_ONLY_EXECUTION_VARIABLES),
  ].filter((name) => extraVariables[name] !== undefined && String(extraVariables[name] || "").trim() !== "");
  if (directCashOnlyVariables.length) {
    throw new Error("use cash_only_execution_mode instead of CASH_ONLY_EXECUTION variables");
  }
  const dcaExtraControls = dcaPayloadFromObject(extraVariables);
  stripLegacyIbitZscoreExitControls(extraVariables);

  const inputs = {
    platform,
    target_name: targetName,
    strategy_profile: strategyProfile,
    execution_mode: executionMode,
    live_continuity_state: liveContinuity.state,
    variable_scope: variableScope,
    plugin_mode: pluginMode,
    option_overlay_mode: optionOverlayMode,
    service_targets_mode: "auto",
    apply: apply ? "true" : "false",
    trigger_platform_sync: triggerPlatformSync ? "true" : "false",
    confirm_apply: apply ? (triggerPlatformSync ? "APPLY_AND_SYNC" : "APPLY") : "",
    platform_sync_workflow: "sync-cloud-run-env.yml",
  };

  if (liveContinuity.state !== "NONE") {
    inputs.live_continuity_baseline_id = liveContinuity.baseline_id;
    inputs.live_continuity_captured_at = liveContinuity.captured_at;
  }

  addOptional(inputs, "github_environment", raw.github_environment, cleanSlug);
  addOptional(inputs, "deployment_selector", raw.deployment_selector, cleanSlug);
  addOptional(inputs, "account_selector", raw.account_selector, cleanCsv);
  addOptional(inputs, "account_scope", raw.account_scope, cleanSlug);
  addOptional(inputs, "service_name", raw.service_name, cleanSlug);
  addOptional(inputs, "reserved_cash_ratio", raw.reserved_cash_ratio, cleanRatio);
  addOptional(inputs, "min_reserved_cash_usd", raw.min_reserved_cash_usd, cleanNonNegativeNumber);
  addOptional(inputs, "income_layer_start_usd", raw.income_layer_start_usd, cleanNonNegativeNumber);
  addOptional(inputs, "income_layer_max_ratio", raw.income_layer_max_ratio, cleanRatio);
  const rawHasDcaMode = raw.dca_mode !== undefined && raw.dca_mode !== null && String(raw.dca_mode).trim() !== "";
  const rawHasDcaBase = raw.dca_base_investment_usd !== undefined &&
    raw.dca_base_investment_usd !== null &&
    String(raw.dca_base_investment_usd).trim() !== "";
  const dcaModeValue = rawHasDcaMode ? raw.dca_mode : dcaExtraControls.dca_mode;
  const dcaBaseInvestmentValue = rawHasDcaBase
    ? raw.dca_base_investment_usd
    : dcaExtraControls.dca_base_investment_usd;
  const hasDcaMode = Boolean(String(dcaModeValue || "").trim());
  const hasDcaBase = Boolean(String(dcaBaseInvestmentValue || "").trim());
  if (!isDcaProfile(strategyProfile) && (hasDcaMode || hasDcaBase)) {
    throw new Error("DCA settings are only supported for DCA strategy profiles");
  }
  if (isDcaProfile(strategyProfile)) {
    if (hasDcaMode) extraVariables.dca_mode = cleanDcaMode(dcaModeValue);
    if (hasDcaBase) extraVariables.dca_base_investment_usd = cleanPositiveNumber(
      dcaBaseInvestmentValue,
      "dca_base_investment_usd",
    );
  }
  const cashOnlyMode = cleanChoice(
    raw.cash_only_execution_mode || extraVariables.cash_only_execution_mode || "enabled",
    CASH_ONLY_EXECUTION_MODES,
    "cash_only_execution_mode",
  );
  if (cashOnlyMode !== "current") {
    extraVariables.cash_only_execution_mode = cashOnlyMode;
  }
  if (Object.keys(extraVariables).length) inputs.extra_variables_json = JSON.stringify(extraVariables);
  return inputs;
}

export function normalizeLiveContinuityInputs(raw, executionMode) {
  const state = String(raw.live_continuity_state || "NONE").trim().toUpperCase();
  if (!LIVE_CONTINUITY_STATES.includes(state)) {
    throw new Error(`live_continuity_state must be one of ${LIVE_CONTINUITY_STATES.join(", ")}`);
  }
  const rawBaselineId = String(raw.live_continuity_baseline_id || "").trim();
  const rawCapturedAt = String(raw.live_continuity_captured_at || "").trim();
  if (state === "NONE") {
    if (rawBaselineId || rawCapturedAt) {
      throw new Error("live continuity baseline fields require a non-NONE live_continuity_state");
    }
    return { state };
  }
  if (executionMode !== "live") {
    throw new Error("live continuity is only valid for live execution_mode");
  }
  return {
    state,
    baseline_id: cleanSlug(rawBaselineId, "live_continuity_baseline_id"),
    captured_at: normalizeM0ResearchDate(rawCapturedAt, "live_continuity_captured_at"),
  };
}

export function assertSwitchIntent(inputs) {
  if (
    inputs.apply !== "true" ||
    inputs.trigger_platform_sync !== "true" ||
    inputs.confirm_apply !== "APPLY_AND_SYNC"
  ) {
    throw new Error("switch endpoint requires apply=true and APPLY_AND_SYNC");
  }
}

export function assertConfiguredAccount(inputs, accountOptions) {
  if (!accountOptions) throw new Error("account options are not configured");
  const matched = configuredAccountForInputs(inputs, accountOptions);
  if (!matched) throw new Error("switch inputs do not match configured account options");
  return matched;
}

export function configuredAccountForInputs(inputs, accountOptions) {
  if (!accountOptions) return null;
  const options = accountOptions[inputs.platform] || [];
  return options.find((option) => accountOptionMatchesInputs(option, inputs)) || null;
}

export function registerLegacyContinuityAccount(env, accountOptions, inputs, strategy) {
  if (!hasConfigStore(env)) {
    throw new Error("switch inputs do not match configured account options");
  }
  if (!isEligibleLegacyContinuityInput(inputs, strategy)) {
    throw new Error("switch inputs do not match configured account options");
  }
  const platformOptions = accountOptions[inputs.platform] || [];
  if (platformOptions.some((option) => option.target_name === inputs.target_name)) {
    throw new Error("legacy continuity account target conflicts with configured account options");
  }
  if (platformOptions.some((option) => option.service_name
    && option.service_name === inputs.service_name
    && accountOptionMatchesInputs(option, { ...inputs, target_name: option.target_name }))) {
    throw new HttpError("deployment already has a configured account; use its existing target", 400);
  }
  if (platformOptions.length >= 20) {
    throw new Error(`account options for ${inputs.platform} have reached the maximum`);
  }

  const account = cleanAccountOption(
    {
      key: inputs.target_name,
      label: `Legacy continuity ${inputs.target_name}`,
      target_name: inputs.target_name,
      account_selector: inputs.account_selector,
      deployment_selector: inputs.deployment_selector,
      account_scope: inputs.account_scope,
      service_name: inputs.service_name,
      github_environment: inputs.github_environment,
      variable_scope: resolvedVariableScope(inputs.variable_scope, inputs),
      supported_domains: [strategy.domain],
    },
    inputs.platform,
    platformOptions.length,
  );
  const options = normalizeAccountOptionsPayload(
    { ...accountOptions, [inputs.platform]: [...platformOptions, account] },
    ACCOUNT_OPTIONS_KEY,
  );
  return { options, account: options[inputs.platform].at(-1), registered: true };
}

export function assertStrategyAllowedForAccount(inputs, accountOption, strategyProfiles) {
  const strategy = strategyProfiles.find((item) => sameStrategyProfile(item.profile, inputs.strategy_profile));
  if (!strategy) {
    throw new Error(`strategy ${inputs.strategy_profile} is not configured`);
  }
  const supportedDomains = supportedDomainsForAccount(inputs.platform, accountOption);
  if (!supportedDomains.includes(strategy.domain)) {
    throw new Error(
      `strategy domain ${strategy.domain} is not supported by ${inputs.platform}/${accountOption.key}`,
    );
  }
  const executionMode = cleanExecutionMode(inputs.execution_mode);
  if (!supportedExecutionModesForPlatform(inputs.platform).includes(executionMode)) {
    throw new Error(`${inputs.platform} does not support ${executionMode} control execution`);
  }
  const allowedModes = strategy.allowed_execution_modes || [];
  if (isFrozenStrategyProfile(strategy) && !(
    ["RECONCILE_ONLY", "RISK_REDUCTION_ONLY"].includes(inputs.live_continuity_state)
    && isEligibleLegacyContinuityInput(inputs, strategy)
  )) {
    throw new HttpError(`strategy ${inputs.strategy_profile} is frozen for new selection`, 409);
  }
  if (executionMode === "live") {
    if (isEligibleLegacyContinuityInput(inputs, strategy)) {
      assertDcaPlatform(inputs.platform, inputs.strategy_profile);
      return;
    }
    assertLiveSwitchAllowed(strategy, inputs.strategy_profile);
    const lifecycleStage = cleanLifecycleStage(strategy.lifecycle_stage || "research_active");
    if (!["live_enabled", "runtime_enabled"].includes(lifecycleStage)) {
      throw new Error(`strategy ${inputs.strategy_profile} is not live-enabled`);
    }
    if (!allowedModes.includes(executionMode)) {
      throw new Error(`strategy ${inputs.strategy_profile} is not live-enabled`);
    }
    if (strategy.blocked_live_reason) {
      throw new Error(`strategy ${inputs.strategy_profile} is blocked for live: ${strategy.blocked_live_reason}`);
    }
  } else if (allowedModes.length && !allowedModes.includes(executionMode)) {
    throw new Error(`strategy ${inputs.strategy_profile} does not allow ${executionMode} execution`);
  }
  if (inputs.option_overlay_mode === "enabled" && strategy.option_overlay_enabled !== true) {
    throw new Error(`strategy ${inputs.strategy_profile} does not define an option overlay`);
  }
  assertDcaPlatform(inputs.platform, inputs.strategy_profile);
}

export function isEligibleLegacyContinuityInput(inputs, strategy) {
  if (
    inputs.execution_mode !== "live" ||
    !inputs.live_continuity_state ||
    inputs.live_continuity_state === "NONE" ||
    !inputs.live_continuity_baseline_id ||
    !inputs.live_continuity_captured_at ||
    inputs.plugin_mode !== "current" ||
    inputs.option_overlay_mode !== "current" ||
    inputs.reserved_cash_ratio ||
    inputs.min_reserved_cash_usd ||
    inputs.income_layer_start_usd ||
    inputs.income_layer_max_ratio
  ) {
    return false;
  }
  const extraVariables = inputs.extra_variables_json ? JSON.parse(inputs.extra_variables_json) : {};
  const extraVariableNames = Object.keys(extraVariables);
  if (
    extraVariableNames.length > 1 ||
    (extraVariableNames.length === 1 && (
      extraVariableNames[0] !== "RUNTIME_TARGET_ENABLED" ||
      extraVariables.RUNTIME_TARGET_ENABLED !== "true"
    ))
  ) {
    return false;
  }
  const policy = strategy?.live_continuity;
  return policy?.eligible === true && Array.isArray(policy.allowed_platforms) && policy.allowed_platforms.includes(inputs.platform);
}

import {
  accountOptionMatchesInputs,
  defaultInputValue,
  resolvedVariableScope,
} from "../../strategy_and_account_normalizers/input_matching.js";

export {
  accountOptionMatchesInputs,
  defaultInputValue,
  resolvedVariableScope,
};

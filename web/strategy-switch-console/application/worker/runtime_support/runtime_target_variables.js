// Runtime target variable payload builders and normalisers extracted from runtime_support.js.
import { PLATFORM_MIN_RESERVED_CASH_VARIABLES, PLATFORM_RESERVED_CASH_RATIO_VARIABLES } from "../../../config.js";
import { PLATFORM_CASH_ONLY_EXECUTION_VARIABLES_MAP as PLATFORM_CASH_ONLY_EXECUTION_VARIABLES } from "../../../platform_registry.js";
import { cleanOptionalBoolean } from "../../schema_validators.js";
import { DCA_BASE_INVESTMENT_VARIABLE, DCA_MODE_VARIABLE, INCOME_LAYER_ENABLED_VARIABLE, INCOME_LAYER_MAX_RATIO_VARIABLE, INCOME_LAYER_START_USD_VARIABLE, LEGACY_CASH_ONLY_EXECUTION_VARIABLE, OPTION_OVERLAY_ENABLED_VARIABLE, RUNTIME_TARGET_ENABLED_VARIABLE } from "../../strategy_and_account_normalizers/constants.js";
import { cleanDcaMode, isDcaProfile } from "../../strategy_and_account_normalizers/helpers.js";

export function runtimeTargetFromServiceTargets(rawValue, platform, option) {
  const payload = parseJsonValue(rawValue);
  const targets = Array.isArray(payload)
    ? payload
    : (Array.isArray(payload?.targets) ? payload.targets : []);
  const matches = [];
  for (const entry of targets) {
    if (!entry || Array.isArray(entry) || typeof entry !== "object") continue;
    const runtimeTarget = entry.runtime_target && typeof entry.runtime_target === "object"
      ? entry.runtime_target
      : {};
    if (!runtimeTargetMatchesAccount(runtimeTarget, platform, option, entry)) continue;
    // Match deployment identity before reading overrides. The deploy planner
    // supports nested env values and gives explicit top-level values precedence.
    const nestedEnv = entry.env && typeof entry.env === "object" && !Array.isArray(entry.env)
      ? entry.env : {};
    const settings = { ...nestedEnv, ...entry };
    matches.push({
      ...runtimeTarget,
      strategy_profile: runtimeTarget.strategy_profile || entry.strategy_profile,
      ...reservedCashPayloadFromObject(platform, settings),
      ...incomeLayerPayloadFromObject(settings),
      ...optionOverlayPayloadFromObject(settings),
      ...runtimeTargetEnabledPayloadFromObject(settings),
      ...dcaPayloadFromObject(settings),
      ...cashOnlyPayloadFromObject(platform, settings),
    });
  }
  return matches.length === 1 ? matches[0] : null;
}

export async function readCashOnlyVariables({ platform, repository, variableScope, githubEnvironment, readVariable }) {
  const platformVariable = PLATFORM_CASH_ONLY_EXECUTION_VARIABLES[platform];
  const [platformValue, legacyValue] = await Promise.all([
    readVariable(repository, variableScope, githubEnvironment, platformVariable),
    readVariable(repository, variableScope, githubEnvironment, LEGACY_CASH_ONLY_EXECUTION_VARIABLE),
  ]);
  return cashOnlyPayloadFromValues(platformValue ?? legacyValue);
}

export function cashOnlyPayloadFromObject(platform, payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== "object") return {};
  return cashOnlyPayloadFromValues(
    payload[PLATFORM_CASH_ONLY_EXECUTION_VARIABLES[platform]] ??
      payload[LEGACY_CASH_ONLY_EXECUTION_VARIABLE] ??
      payload.cash_only_execution,
  );
}

export function cashOnlyPayloadFromValues(value) {
  const enabled = cleanOptionalBoolean(value);
  if (enabled === null) return {};
  return { cash_only_execution: enabled };
}

export async function readReservedCashVariables({ platform, repository, variableScope, githubEnvironment, readVariable }) {
  const [floorValue, ratioValue] = await Promise.all([
    readVariable(repository, variableScope, githubEnvironment, PLATFORM_MIN_RESERVED_CASH_VARIABLES[platform]),
    readVariable(repository, variableScope, githubEnvironment, PLATFORM_RESERVED_CASH_RATIO_VARIABLES[platform]),
  ]);
  return reservedCashPayloadFromValues(floorValue, ratioValue);
}

export async function readIncomeLayerVariables({ repository, variableScope, githubEnvironment, readVariable }) {
  const [enabledValue, startUsdValue, maxRatioValue] = await Promise.all([
    readVariable(repository, variableScope, githubEnvironment, INCOME_LAYER_ENABLED_VARIABLE),
    readVariable(repository, variableScope, githubEnvironment, INCOME_LAYER_START_USD_VARIABLE),
    readVariable(repository, variableScope, githubEnvironment, INCOME_LAYER_MAX_RATIO_VARIABLE),
  ]);
  return incomeLayerPayloadFromValues(enabledValue, startUsdValue, maxRatioValue);
}

export async function readOptionOverlayVariables({ repository, variableScope, githubEnvironment, readVariable }) {
  const enabledValue = await readVariable(repository, variableScope, githubEnvironment, OPTION_OVERLAY_ENABLED_VARIABLE);
  return optionOverlayPayloadFromValue(enabledValue);
}

export async function readRuntimeTargetEnabledVariable({ repository, variableScope, githubEnvironment, readVariable }) {
  const value = await readVariable(repository, variableScope, githubEnvironment, RUNTIME_TARGET_ENABLED_VARIABLE);
  return runtimeTargetEnabledPayloadFromValue(value);
}

export async function readDcaVariables({ repository, variableScope, githubEnvironment, readVariable }) {
  const [modeValue, baseInvestmentValue] = await Promise.all([
    readVariable(repository, variableScope, githubEnvironment, DCA_MODE_VARIABLE),
    readVariable(repository, variableScope, githubEnvironment, DCA_BASE_INVESTMENT_VARIABLE),
  ]);
  return dcaPayloadFromValues(modeValue, baseInvestmentValue);
}

export function reservedCashPayloadFromObject(platform, payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== "object") return {};
  return reservedCashPayloadFromValues(
    payload[PLATFORM_MIN_RESERVED_CASH_VARIABLES[platform]] ??
      payload.min_reserved_cash_usd ??
      payload.reserved_cash_floor_usd,
    payload[PLATFORM_RESERVED_CASH_RATIO_VARIABLES[platform]] ??
      payload.reserved_cash_ratio,
  );
}

export function reservedCashPayloadFromValues(floorValue, ratioValue) {
  const result = {};
  const floor = cleanCurrentNonNegativeNumber(floorValue);
  const ratio = cleanCurrentRatio(ratioValue);
  if (floor) result.min_reserved_cash_usd = floor;
  if (ratio) result.reserved_cash_ratio = ratio;
  return result;
}

export function incomeLayerPayloadFromObject(payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== "object") return {};
  return incomeLayerPayloadFromValues(
    payload[INCOME_LAYER_ENABLED_VARIABLE] ?? payload.income_layer_enabled,
    payload[INCOME_LAYER_START_USD_VARIABLE] ?? payload.income_layer_start_usd,
    payload[INCOME_LAYER_MAX_RATIO_VARIABLE] ?? payload.income_layer_max_ratio,
  );
}

export function incomeLayerPayloadFromValues(enabledValue, startUsdValue, maxRatioValue) {
  const result = {};
  const enabled = cleanOptionalBoolean(enabledValue);
  const startUsd = cleanCurrentNonNegativeNumber(startUsdValue);
  const maxRatio = cleanCurrentRatio(maxRatioValue);
  if (enabled !== null) result.income_layer_enabled = enabled;
  if (startUsd) result.income_layer_start_usd = startUsd;
  if (maxRatio) result.income_layer_max_ratio = maxRatio;
  return result;
}

export function optionOverlayPayloadFromObject(payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== "object") return {};
  return optionOverlayPayloadFromValue(
    payload[OPTION_OVERLAY_ENABLED_VARIABLE] ?? payload.option_overlay_enabled,
  );
}

export function optionOverlayPayloadFromValue(value) {
  const enabled = cleanOptionalBoolean(value);
  return enabled === null ? {} : { option_overlay_enabled: enabled };
}

export function runtimeTargetEnabledPayloadFromObject(payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== "object") return {};
  return runtimeTargetEnabledPayloadFromValue(
    payload[RUNTIME_TARGET_ENABLED_VARIABLE] ?? payload.runtime_target_enabled,
  );
}

export function runtimeTargetEnabledPayloadFromValue(value) {
  const enabled = cleanOptionalBoolean(value);
  return enabled === null ? {} : { runtime_target_enabled: enabled };
}

export function dcaPayloadFromObject(payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== "object") return {};
  return dcaPayloadFromValues(
    payload[DCA_MODE_VARIABLE] ?? payload.dca_mode,
    payload[DCA_BASE_INVESTMENT_VARIABLE] ??
      payload.dca_base_investment_usd ??
      payload.base_investment_usd,
  );
}

export function stripLegacyIbitZscoreExitControls(payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== "object") return;
  for (const field of [
    "ibit_zscore_exit_mode",
    "ibit_zscore_exit_enabled",
    "ibit_zscore_exit_parking_symbol",
    "ibit_zscore_exit_risk_reduced_exposure",
    "ibit_zscore_exit_risk_off_exposure",
    "ibit_zscore_exit_allow_outside_execution_window",
  ]) {
    delete payload[field];
  }
}

export function dcaPayloadFromValues(modeValue, baseInvestmentValue) {
  const result = {};
  const mode = cleanCurrentDcaMode(modeValue);
  const baseInvestmentUsd = cleanCurrentPositiveNumber(baseInvestmentValue);
  if (mode) result.dca_mode = mode;
  if (baseInvestmentUsd) result.dca_base_investment_usd = baseInvestmentUsd;
  return result;
}

export function dcaControlsFromInputs(inputs) {
  const payload = inputs?.extra_variables_json ? JSON.parse(inputs.extra_variables_json) : {};
  return {
    ...dcaPayloadFromObject(payload),
    ...dcaPayloadFromObject(inputs),
  };
}

export function cashOnlyExecutionModeFromInputs(inputs) {
  const direct = String(inputs?.cash_only_execution_mode || "").trim().toLowerCase();
  if (direct === "enabled" || direct === "disabled") return direct;
  try {
    const payload = inputs?.extra_variables_json ? JSON.parse(inputs.extra_variables_json) : {};
    const mode = String(payload.cash_only_execution_mode || "").trim().toLowerCase();
    return mode === "enabled" || mode === "disabled" ? mode : "";
  } catch {
    return "";
  }
}

export function dcaPayloadForProfile(profile, payload) {
  return isDcaProfile(profile) ? payload : {};
}

export function runtimeModePayload(runtimeTarget) {
  const executionMode = normalizeRuntimeExecutionMode(runtimeTarget?.execution_mode, runtimeTarget?.dry_run_only);
  const payload = {};
  if (executionMode) payload.execution_mode = executionMode;
  const dryRunOnly = cleanOptionalBoolean(runtimeTarget?.dry_run_only);
  if (dryRunOnly !== null) payload.dry_run_only = dryRunOnly;
  return payload;
}

export function normalizeRuntimeExecutionMode(value, dryRunOnly) {
  const mode = String(value || "").trim().toLowerCase();
  if (mode === "live" || mode === "dry_run") return mode;
  if (mode === "paper" && cleanOptionalBoolean(dryRunOnly) !== true) return mode;
  const dryRun = cleanOptionalBoolean(dryRunOnly);
  if (dryRun === true) return "dry_run";
  if (dryRun === false) return "live";
  return "";
}

export function cleanCurrentNonNegativeNumber(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > 32 || !/^(?:\d+|\d*\.\d+)$/.test(text)) return "";
  const numeric = Number(text);
  if (!Number.isFinite(numeric) || numeric < 0) return "";
  return text;
}

export function cleanCurrentRatio(value) {
  const text = cleanCurrentNonNegativeNumber(value);
  if (!text) return "";
  const numeric = Number(text);
  if (numeric < 0 || numeric > 1) return "";
  return text;
}

export function cleanCurrentPositiveNumber(value) {
  const text = cleanCurrentNonNegativeNumber(value);
  if (!text || Number(text) <= 0) return "";
  return text;
}

export function cleanCurrentDcaMode(value) {
  try {
    return cleanDcaMode(value || "");
  } catch {
    return "";
  }
}

export function runtimeTargetMatchesAccount(runtimeTarget, platform, option, entry = {}) {
  const runtimePlatform = String(runtimeTarget?.platform_id || "").trim().toLowerCase();
  if (runtimePlatform && runtimePlatform !== platform) return false;

  const serviceName = String(option?.service_name || defaultCurrentServiceName(platform, option?.target_name || option?.key) || "");
  const serviceCandidates = [
    runtimeTarget?.service_name,
    entry?.service,
    entry?.service_name,
  ].filter((value) => normalizeMatchValue(value));
  if (serviceName && serviceCandidates.length) {
    return hasCandidate(serviceName, serviceCandidates);
  }

  if (hasCandidate(option?.account_scope, [
    runtimeTarget?.account_scope,
    entry?.ACCOUNT_GROUP,
    entry?.account_scope,
  ])) return true;

  if (hasCandidate(option?.deployment_selector, [
    runtimeTarget?.deployment_selector,
    entry?.deployment_selector,
  ])) return true;

  const optionSelectors = splitSelectorValues(option?.account_selector);
  const runtimeSelectors = splitSelectorValues(runtimeTarget?.account_selector || entry?.account_selector);
  if (optionSelectors.some((value) => runtimeSelectors.includes(value))) return true;

  const targetName = String(option?.target_name || option?.key || "").trim();
  return Boolean(targetName && hasCandidate(targetName, [
    runtimeTarget?.target_name,
    runtimeTarget?.deployment_selector,
    runtimeTarget?.account_scope,
    entry?.target_name,
  ]));
}

export function defaultCurrentServiceName(platform, targetName) {
  const normalized = String(targetName || "").trim().toLowerCase();
  if (!normalized) return "";
  if (platform === "longbridge") return `longbridge-quant-${normalized}-service`;
  if (platform === "ibkr") return `interactive-brokers-${normalized}-service`;
  if (platform === "schwab") return "charles-schwab-quant-service";
  if (platform === "firstrade") return "firstrade-quant-service";
  if (platform === "qmt") return "qmt-quant-service";
  return "";
}

export function hasCandidate(expected, candidates) {
  const normalizedExpected = normalizeMatchValue(expected);
  if (!normalizedExpected) return false;
  return candidates.some((candidate) => normalizeMatchValue(candidate) === normalizedExpected);
}

export function splitSelectorValues(value) {
  if (Array.isArray(value)) return value.map(normalizeMatchValue).filter(Boolean);
  return String(value || "")
    .split(/[,\s]+/)
    .map(normalizeMatchValue)
    .filter(Boolean);
}

export function normalizeMatchValue(value) {
  return String(value || "").trim().toLowerCase();
}

export function parseJsonObject(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  for (const candidate of [text, text.replaceAll("\\n", "\n")]) {
    try {
      const payload = JSON.parse(candidate);
      return payload && !Array.isArray(payload) && typeof payload === "object" ? payload : null;
    } catch {
      // Try the next representation.
    }
  }
  return null;
}

export function parseJsonValue(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  for (const candidate of [text, text.replaceAll("\\n", "\n")]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next representation.
    }
  }
  return null;
}

export function cleanJson(value, field) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (text.length > 8000) throw new Error(`${field} is too long`);
  JSON.parse(text);
  return text;
}

export function cleanOptionalJsonObject(value, field) {
  const text = cleanJson(value, field);
  if (!text) return "";
  const payload = JSON.parse(text);
  if (!payload || Array.isArray(payload) || typeof payload !== "object") {
    throw new Error(`${field} must be a JSON object`);
  }
  for (const name of Object.keys(payload)) {
    if (looksLikeSecretName(name)) {
      throw new Error(`${field}.${name} looks like a secret and must not be stored here`);
    }
  }
  return text;
}

export function looksLikeSecretName(name) {
  const upperName = String(name || "").toUpperCase();
  if (/_SECRET_(ID|NAME|REF|RESOURCE|RESOURCE_NAME|VERSION)$/.test(upperName)) return false;
  return /PASSWORD|PRIVATE_KEY|TOKEN|API_KEY|ACCESS_KEY|CLIENT_SECRET|SECRET/.test(upperName);
}

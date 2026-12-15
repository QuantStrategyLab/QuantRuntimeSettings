// Current-strategy cache, catalog and GitHub fan-out helpers extracted from runtime_support.js.
import { RUNTIME_CATALOG_PROJECTION } from "../../../config.js";
import { currentStrategiesSignature, directoryCommand } from "../../../kv_directory.js";
import { requestKvReads } from "../../config_kv.js";
import { readSession } from "../../auth/session.js";
import { accountExecutionEvidence, strategyTargetExecution } from "../../console_api/strategy_execution.js";
import { runtimeDailyReadModelEnabled } from "../../runtime_daily_projection/helpers.js";
import { SUPPORTED_PLATFORMS } from "../../strategy_and_account_normalizers/constants.js";
import { cleanCurrentStrategy, platformRepositories } from "../../strategy_and_account_normalizers/helpers.js";
import { hasConfigStore, loadAccountOptionsConfig, loadStrategyProfilesConfig, readConfigJson, writeConfigJson } from "./config_store.js";
import { CURRENT_STRATEGIES_CACHE_KEY, CURRENT_STRATEGIES_KV_BUMP_MS, CURRENT_STRATEGIES_KV_FRESH_MS, CURRENT_STRATEGIES_MEMO_TTL_MS, CURRENT_STRATEGIES_STALE_TTL_MS, CURRENT_STRATEGIES_TIMEOUT_MS } from "./constants.js";
import { fetchGithubVariables, resolveGithubEnvironment, resolveVariableScope } from "./github_variables.js";
import { json } from "./http_utils.js";
import { withTimeout } from "./net_utils.js";
import { loadPlatformMeta } from "./platform_meta.js";
import { binanceResumeTarget } from "./runtime_control.js";
import { runtimeDailyPublicBindings } from "./runtime_daily.js";
import { cashOnlyPayloadFromObject, dcaPayloadForProfile, dcaPayloadFromObject, incomeLayerPayloadFromObject, normalizeMatchValue, optionOverlayPayloadFromObject, parseJsonObject, readCashOnlyVariables, readDcaVariables, readIncomeLayerVariables, readOptionOverlayVariables, readReservedCashVariables, readRuntimeTargetEnabledVariable, reservedCashPayloadFromObject, runtimeModePayload, runtimeTargetEnabledPayloadFromObject, runtimeTargetFromServiceTargets, runtimeTargetMatchesAccount } from "./runtime_target_variables.js";

let _memCurrentStrategies = null;

let _memCurrentStrategiesTs = 0;

let _memRefreshing = false;  // prevent concurrent background refreshes

export function resetCurrentStrategiesMemo() {
  _memCurrentStrategies = null;
  _memCurrentStrategiesTs = 0;
  _memRefreshing = false;
}

export function isConfigJsonParseError(error) {
  return /^STRATEGY_SWITCH_CONFIG\.[^\s]+ must be valid JSON$/.test(String(error?.message || ""));
}

export async function readCurrentStrategiesCacheEntry(env) {
  try {
    return await readConfigJson(env, CURRENT_STRATEGIES_CACHE_KEY);
  } catch (error) {
    if (!isConfigJsonParseError(error)) throw error;
    return null;
  }
}

export async function writeCurrentStrategiesCache(env, payload, ts) {
  if (env.STRATEGY_SWITCH_RUNTIME_INSTANCES) {
    try {
      await directoryCommand(env, { action: "cache", payload, ts });
      return;
    } catch (error) {
      // Receiver-first compatibility only; a real storage failure remains loud.
      if (error.message !== "kv_directory_legacy_receiver" && error.message !== "kv_directory_invalid_request") throw error;
    }
  }
  const signature = currentStrategiesSignature(payload);
  // A damaged stored value must not wedge the cache; this is the only path that can
  // overwrite it, so the comparison reads through the same repair-aware helper.
  const cached = await readCurrentStrategiesCacheEntry(env);
  if (cached?.data && currentStrategiesSignature(cached.data) === signature
      && cached.ts && ts - cached.ts < CURRENT_STRATEGIES_KV_BUMP_MS) {
    return;
  }
  await writeConfigJson(env, CURRENT_STRATEGIES_CACHE_KEY, { ts, data: payload });
}

export function isDegradedCurrentStrategies(payload) {
  const accounts = Object.values(payload || {}).flatMap(options => Object.values(options || {}));
  if (!accounts.length) return false;
  return accounts.every(account => account && typeof account === "object"
    && Object.keys(account).length === 1
    && account.execution_evidence?.status === "read_failed");
}

export async function configPayload(request, env, ctx) {
  env = requestKvReads(env);
  const session = await readSession(request, env);
  const meta = await loadPlatformMeta(env);
  if (!session?.allowed) return { accountOptions: null, platformMeta: meta };
  const accountConfig = await loadAccountOptionsConfig(env);
  const strategyProfiles = await loadStrategyProfilesConfig(env);

  const currentStrategies = await readCurrentStrategies(accountConfig.options, env, ctx);

  return {
    accountOptions: accountConfig.options,
    accountOptionsRevision: accountConfig.revision ?? null,
    runtimeDailyBindings: runtimeDailyReadModelEnabled(env) ? await runtimeDailyPublicBindings(env, accountConfig.options) : [],
    platformRepositories: platformRepositories(env),
    platformMeta: meta,
    strategyProfiles,
    currentStrategies,
  };
}

export async function readCurrentStrategies(accountOptions, env, ctx) {
  let currentStrategies = null;
  let cacheFresh = false;

  // 1) In-memory cache
  if (_memCurrentStrategies) {
    const age = Date.now() - _memCurrentStrategiesTs;
    if (age < CURRENT_STRATEGIES_MEMO_TTL_MS && !isDegradedCurrentStrategies(_memCurrentStrategies)) {
      currentStrategies = _memCurrentStrategies;
      cacheFresh = true;
    } else if (age < CURRENT_STRATEGIES_STALE_TTL_MS) {
      currentStrategies = _memCurrentStrategies;
      // stale — trigger background refresh below
    }
  }

  // 2) KV cache
  if (!currentStrategies && hasConfigStore(env)) {
    const cached = await readCurrentStrategiesCacheEntry(env);
    if (cached?.ts && cached.data) {
      const age = Date.now() - cached.ts;
      // A degraded entry stays inside the freshness window but is never *fresh*:
      // the next request must revalidate instead of serving a read_failed payload
      // for the whole 30 minutes.
      if (age < CURRENT_STRATEGIES_KV_FRESH_MS && !isDegradedCurrentStrategies(cached.data)) {
        currentStrategies = cached.data;
        cacheFresh = true;
      } else if (age < CURRENT_STRATEGIES_STALE_TTL_MS) {
        currentStrategies = cached.data;
        // stale — trigger background refresh below
      }
      if (currentStrategies && !_memCurrentStrategies) {
        _memCurrentStrategies = currentStrategies;
        _memCurrentStrategiesTs = cached.ts;
      }
    }
  }

  // 3) Background refresh when stale (return old data immediately; memory only)
  if (currentStrategies && !cacheFresh && !_memRefreshing && hasConfigStore(env) && ctx) {
    _memRefreshing = true;
    ctx.waitUntil((async () => {
      try {
        const fresh = await loadCurrentStrategiesSafely(accountOptions, env);
        if (!isDegradedCurrentStrategies(fresh)) {
          _memCurrentStrategies = fresh;
          _memCurrentStrategiesTs = Date.now();
        }
      } catch { /* keep stale data */ }
      finally { _memRefreshing = false; }
    })());
  }

  // 4) Complete miss — must wait for GitHub, but GET never persists
  if (!currentStrategies) {
    currentStrategies = await loadCurrentStrategiesSafely(accountOptions, env);
    _memCurrentStrategies = currentStrategies;
    _memCurrentStrategiesTs = Date.now();
  }

  return currentStrategies;
}

export async function strategyProfilesPayload(env) {
  return {
    strategyProfiles: await loadStrategyProfilesConfig(env),
    platformMeta: await loadPlatformMeta(env),
  };
}

export async function runtimeCatalogResponse(request, env) {
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  // This is a generated gate catalog, not a deployment observation.  Keeping
  // the distinction in the response makes it unsuitable as an accidental
  // substitute for the independently refreshed control-plane/evidence views.
  return json(RUNTIME_CATALOG_PROJECTION);
}

export async function loadCurrentStrategies(accountOptions, env) {
  const token = env.RUNTIME_SETTINGS_DISPATCH_TOKEN;
  if (!token || !accountOptions) return executionEvidenceFallback(accountOptions, "not_connected");
  const repositories = platformRepositories(env);

  const variableCache = new Map();
  const readVariable = async (repository, scope, githubEnvironment, name) => {
    const cacheKey = [repository, scope, githubEnvironment || ""].join("|");
    if (!variableCache.has(cacheKey)) {
      variableCache.set(cacheKey, (async () => {
        let status = "ok";
        const values = await fetchGithubVariables(token, repository, scope, githubEnvironment, {
          reportReadErrors: true, onReadFailure: reason => { status = reason; },
        });
        return { values, status };
      })());
    }
    const result = await variableCache.get(cacheKey);
    return result.values?.get(name) || "";
  };

  readVariable.readStatus = async (repository, scope, githubEnvironment) =>
    (await variableCache.get([repository, scope, githubEnvironment || ""].join("|")))?.status || "ok";
  const currentStrategies = {};
  // Process platforms sequentially: each platform's account list is also
  // processed one at a time (not Promise.all). This keeps GitHub API
  // concurrency low enough to avoid secondary rate limiting.
  for (const platform of SUPPORTED_PLATFORMS) {
    const platformStrategies = await loadStrategiesForPlatform(platform, accountOptions, repositories, readVariable);
    if (Object.keys(platformStrategies).length) currentStrategies[platform] = platformStrategies;
    // 100ms gap between platforms to respect GitHub secondary rate limit
    await new Promise((r) => setTimeout(r, 100));
  }
  return currentStrategies;
}

export async function loadStrategiesForPlatform(platform, accountOptions, repositories, readVariable) {
  const options = Array.isArray(accountOptions[platform]) ? accountOptions[platform] : [];
  if (!options.length) return {};
  const repository = repositories[platform];
  if (!repository) return executionEvidenceFallback({ [platform]: options }, "not_connected")[platform];

  // Process accounts sequentially within each platform to stay within
  // GitHub's concurrent request budget per token (~30 burst limit).
  const platformStrategies = {};
  for (const option of options) {
    let status = "ok";
    const trackedRead = async (...args) => {
      const value = await readVariable(...args);
      const result = await readVariable.readStatus?.(...args.slice(0, 3));
      if (result && result !== "ok") status = result;
      return value;
    };
    const current = await resolveCurrentStrategyForAccount({
      platform,
      option,
      optionsCount: options.length,
      repository,
      readVariable: trackedRead,
    });
    platformStrategies[option.key] = { ...current,
      execution_evidence: accountExecutionEvidence(option, current || {}, { status, observedAt: new Date().toISOString() }) };
  }
  return platformStrategies;
}

export function executionEvidenceFallback(accountOptions, status) {
  return Object.fromEntries(Object.entries(accountOptions || {}).map(([platform, options]) => [platform,
    Object.fromEntries(options.map(option => [option.key, {
      execution_evidence: accountExecutionEvidence(option, {}, { status, observedAt: new Date().toISOString() }),
    }]))]));
}

export async function loadCurrentStrategiesSafely(accountOptions, env) {
  try {
    return await withTimeout(
      loadCurrentStrategies(accountOptions, env),
      CURRENT_STRATEGIES_TIMEOUT_MS,
      executionEvidenceFallback(accountOptions, "read_failed"),
    );
  } catch {
    return executionEvidenceFallback(accountOptions, "read_failed");
  }
}

export async function resolveCurrentStrategyForAccount({ platform, option, optionsCount, repository, readVariable }) {
  const serviceTargetsValue = usesServiceTargetsAsRuntimeSource(platform)
    ? await readVariable(repository, "repository", "", "CLOUD_RUN_SERVICE_TARGETS_JSON")
    : "";
  const serviceTarget = runtimeTargetFromServiceTargets(serviceTargetsValue, platform, option);
  const serviceTargetProfile = cleanCurrentStrategy(serviceTarget?.strategy_profile);
  const serviceTargetReservedCashPayload = reservedCashPayloadFromObject(platform, serviceTarget);
  const serviceTargetIncomeLayerPayload = incomeLayerPayloadFromObject(serviceTarget);
  const serviceTargetOptionOverlayPayload = optionOverlayPayloadFromObject(serviceTarget);
  let serviceTargetRuntimeTargetEnabledPayload = runtimeTargetEnabledPayloadFromObject(serviceTarget);
  if (serviceTarget && !Object.keys(serviceTargetRuntimeTargetEnabledPayload).length) {
    const variableScope = resolveVariableScope(platform, option);
    serviceTargetRuntimeTargetEnabledPayload = await readRuntimeTargetEnabledVariable({
      repository, variableScope,
      githubEnvironment: resolveGithubEnvironment(platform, option, variableScope), readVariable,
    });
  }
  const serviceTargetDcaPayload = dcaPayloadFromObject(serviceTarget);
  const serviceTargetCashOnlyPayload = cashOnlyPayloadFromObject(platform, serviceTarget);
  if (serviceTargetProfile) {
    return {
      strategy_profile: serviceTargetProfile,
      ...runtimeModePayload(serviceTarget),
      strategy_execution: strategyTargetExecution(serviceTarget),
      ...serviceTargetReservedCashPayload,
      ...serviceTargetIncomeLayerPayload,
      ...serviceTargetOptionOverlayPayload,
      ...serviceTargetRuntimeTargetEnabledPayload,
      ...serviceTargetCashOnlyPayload,
      ...dcaPayloadForProfile(serviceTargetProfile, serviceTargetDcaPayload),
      source: "CLOUD_RUN_SERVICE_TARGETS_JSON",
      variable_scope: "repository",
    };
  }
  if (
    Object.keys(serviceTargetReservedCashPayload).length ||
    Object.keys(serviceTargetIncomeLayerPayload).length ||
    Object.keys(serviceTargetOptionOverlayPayload).length ||
    Object.keys(serviceTargetCashOnlyPayload).length ||
    Object.keys(serviceTargetRuntimeTargetEnabledPayload).length
  ) {
    return {
      ...runtimeModePayload(serviceTarget),
      strategy_execution: strategyTargetExecution(serviceTarget),
      ...serviceTargetReservedCashPayload,
      ...serviceTargetIncomeLayerPayload,
      ...serviceTargetOptionOverlayPayload,
      ...serviceTargetCashOnlyPayload,
      ...serviceTargetRuntimeTargetEnabledPayload,
      source: "CLOUD_RUN_SERVICE_TARGETS_JSON",
      variable_scope: "repository",
    };
  }

  const variableScope = resolveVariableScope(platform, option);
  const githubEnvironment = resolveGithubEnvironment(platform, option, variableScope);
  const reservedCashPayloadPromise = readReservedCashVariables({
    platform,
    repository,
    variableScope,
    githubEnvironment,
    readVariable,
  });
  const incomeLayerPayloadPromise = readIncomeLayerVariables({
    repository,
    variableScope,
    githubEnvironment,
    readVariable,
  });
  const optionOverlayPayloadPromise = readOptionOverlayVariables({
    repository,
    variableScope,
    githubEnvironment,
    readVariable,
  });
  const runtimeTargetEnabledPayloadPromise = readRuntimeTargetEnabledVariable({
    repository,
    variableScope,
    githubEnvironment,
    readVariable,
  });
  const dcaPayloadPromise = readDcaVariables({
    repository,
    variableScope,
    githubEnvironment,
    readVariable,
  });
  const cashOnlyPayloadPromise = readCashOnlyVariables({
    platform,
    repository,
    variableScope,
    githubEnvironment,
    readVariable,
  });
  // All fields share one scoped variable-list read; missing fields are not retried.
  const runtimeTargetValue = await readVariable(repository, variableScope, githubEnvironment, "RUNTIME_TARGET_JSON");
  const [
    reservedCashPayload,
    incomeLayerPayload,
    optionOverlayPayload,
    runtimeTargetEnabledPayload,
    dcaPayload,
    cashOnlyPayload,
  ] = await Promise.all([
    reservedCashPayloadPromise,
    incomeLayerPayloadPromise,
    optionOverlayPayloadPromise,
    runtimeTargetEnabledPayloadPromise,
    dcaPayloadPromise,
    cashOnlyPayloadPromise,
  ]);
  const runtimeTarget = parseJsonObject(runtimeTargetValue);
  const runtimeTargetMatches = runtimeTarget && runtimeTargetMatchesAccount(runtimeTarget, platform, option);
  const runtimeTargetProfile = runtimeTargetMatches ? cleanCurrentStrategy(runtimeTarget.strategy_profile) : "";
  if (runtimeTargetProfile) {
    let resumeTarget = null;
    if (platform === "binance" && repository === "QuantStrategyLab/BinancePlatform" && variableScope === "repository") {
      const values = { RUNTIME_TARGET_JSON: runtimeTargetValue };
      for (const name of ["RUNTIME_TARGET_ENABLED", "BINANCE_RECOVERY_CONTROL_ENABLED", "BINANCE_DRY_RUN", "STRATEGY_PROFILE", "CLOUD_RUN_SERVICE_TARGETS_JSON"]) {
        values[name] = await readVariable(repository, variableScope, githubEnvironment, name);
      }
      resumeTarget = await binanceResumeTarget(values, option);
    }
    return {
      strategy_profile: runtimeTargetProfile,
      ...(resumeTarget ? { binance_resume_target_sha256: resumeTarget.runtime_target_sha256 } : {}),
      ...runtimeModePayload(runtimeTarget),
      strategy_execution: strategyTargetExecution(runtimeTarget),
      ...reservedCashPayload,
      ...incomeLayerPayload,
      ...optionOverlayPayload,
      ...runtimeTargetEnabledPayload,
      ...dcaPayloadForProfile(runtimeTargetProfile, dcaPayload),
      ...cashOnlyPayload,
      source: "RUNTIME_TARGET_JSON",
      variable_scope: variableScope,
      github_environment: githubEnvironment || "",
    };
  }

  if (variableScope === "environment" || optionsCount <= 1) {
    const profileValue = await readVariable(repository, variableScope, githubEnvironment, "STRATEGY_PROFILE");
    const profile = cleanCurrentStrategy(profileValue);
    if (profile) {
      const current = {
        strategy_profile: profile,
        ...reservedCashPayload,
        ...incomeLayerPayload,
        ...optionOverlayPayload,
        ...runtimeTargetEnabledPayload,
        ...dcaPayloadForProfile(profile, dcaPayload),
        ...cashOnlyPayload,
        source: "STRATEGY_PROFILE",
        variable_scope: variableScope,
        github_environment: githubEnvironment || "",
      };
      if (variableScope === "environment" && normalizeMatchValue(option?.target_name) === "paper") {
        current.execution_mode = "paper";
      }
      return current;
    }
  }

  if (
    Object.keys(reservedCashPayload).length ||
    Object.keys(incomeLayerPayload).length ||
    Object.keys(optionOverlayPayload).length ||
    Object.keys(runtimeTargetEnabledPayload).length ||
    Object.keys(cashOnlyPayload).length
  ) {
    return {
      ...reservedCashPayload,
      ...incomeLayerPayload,
      ...optionOverlayPayload,
      ...runtimeTargetEnabledPayload,
      ...cashOnlyPayload,
      source: Object.keys(reservedCashPayload).length
        ? "RESERVED_CASH_VARIABLES"
        : (Object.keys(incomeLayerPayload).length
          ? "INCOME_LAYER_VARIABLES"
          : (Object.keys(runtimeTargetEnabledPayload).length
            ? "RUNTIME_TARGET_ENABLED_VARIABLE"
            : (Object.keys(optionOverlayPayload).length
              ? "OPTION_OVERLAY_VARIABLES"
              : "CASH_ONLY_EXECUTION_VARIABLE"))),
      variable_scope: variableScope,
      github_environment: githubEnvironment || "",
    };
  }

  return null;
}

export function usesServiceTargetsAsRuntimeSource(platform) {
  return ["ibkr", "schwab", "firstrade"].includes(platform);
}

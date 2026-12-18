// Desk/Digest/Runtime-Control dependency builders extracted verbatim from
// worker.js. The module graph stays one-way: worker.js -> worker_deps.js ->
// existing sibling modules. Nothing here imports worker.js.
import { readSession } from "./application/auth/session.js";
import { readConfigJsonBatch } from "./application/config_kv.js";
import { readOwnerQueueSources12A } from "./application/console_api/inbox.js";
import { todaySummary } from "./application/console_api/operations.js";
import { accountsCredentialCalendarProjection } from "./application/desk/accounts.js";
import { loadStoredBinanceAccountFacts } from "./application/desk/binance_facts.js";
import { deskReadbackSessionOwner } from "./application/desk/readback.js";
import { parseOverviewFxToBase, readColdSafePortfolioSnapshot } from "./application/digest_portfolio_context/live_snapshot.js";
import { readColdSafeFlowDiagnostics } from "./application/digest_portfolio_context/diagnostics.js";
import { HttpError } from "./application/http_error.js";
import { readAccountCashFlows } from "./application/runtime_control_config/http.js";
import { fetchManagementReadback } from "./application/runtime_instances/account_management_readback.js";
import { runtimeInstanceCommand, runtimeInstanceDeskRead } from "./application/runtime_instances/command.js";
import {
  cleanLifecycleStage,
  isDcaProfile,
  isFrozenStrategyProfile,
  supportedDomainsForAccount,
  supportedExecutionModesForPlatform,
} from "./application/strategy_and_account_normalizers/helpers.js";
import { loadAccountFactsBindings, loadStoredAccountFactsMap } from "./application/worker/runtime_support/account_facts.js";
import { trustedBinanceFactsBinding } from "./application/worker/runtime_support/binance.js";
import {
  appendAuditLog,
  loadAccountOptionsConfig,
  loadRiskProfileBindings,
  loadStrategyProfilesConfig,
  readConfigJson,
  writeConfigJson,
} from "./application/worker/runtime_support/config_store.js";
import { ownerDecisionQueueResponse } from "./application/worker/runtime_support/human_decisions.js";
import { requireSameOrigin } from "./application/worker/runtime_support/http_utils.js";
import { runtimeDailyReadModelEnabled } from "./application/runtime_daily_projection/helpers.js";
import { overviewFxResponse } from "./application/worker/runtime_support/overview_fx.js";
import { runtimeDailyPublicBindings, runtimeDailyRegisteredBindings, runtimeDailyResponse } from "./application/worker/runtime_support/runtime_daily.js";
import { reconciliationRecoveryResponse } from "./application/worker/runtime_support/reconciliation_recovery.js";
import { researchPromotionTicketsResponse } from "./application/worker/runtime_support/research_promotion.js";
import { aggregateRuntimeTargetLifecycleSources } from "./application/worker/runtime_support/runtime_lifecycle.js";
import { deskAuth } from "./application/worker/runtime_support/session_auth.js";
import { isLiveSwitchAllowed } from "./catalog.js";
import { DCA_SUPPORTED_PLATFORMS } from "./config.js";

// N1 desk reads may call only these existing read-only RuntimeInstances commands
// (they use the DO's POST transport). Writes, dispatch, scheduler, readback
// creation and provider collection are not reachable through this wrapper.
export const DESK_N1_READ_COMMANDS = Object.freeze(["account_facts_list", "account_facts_history_read", "credential_maintenance_read", "desk_readback_latest", "runtime_control_pilot_read"]);

export async function deskN1ReadCommand(env, command) {
  if (!DESK_N1_READ_COMMANDS.includes(command?.action)) throw new HttpError("desk_read_command_not_allowed", 500);
  return runtimeInstanceDeskRead(env, command);
}

// N1 section 4.A eligibility: only what the saved configuration and the catalog
// prove. Configuration compatibility is not runtime switchability; anything the
// existing checks cannot classify stays unknown (null).
export function deskStrategyEligibility(platform, option, profile, profiles, domains) {
  void option; void profiles;
  if (typeof profile?.domain !== "string" || !domains.includes(profile.domain)) return { value: "blocked", reason: "domain_not_supported" };
  if (isFrozenStrategyProfile(profile)) return { value: "blocked", reason: "strategy_frozen" };
  if (isDcaProfile(profile.profile) && !DCA_SUPPORTED_PLATFORMS.has(platform)) return null;
  if (!supportedExecutionModesForPlatform(platform).includes("live")) return { value: "no_live", reason: "platform_live_not_supported" };
  const stage = cleanLifecycleStage(profile.lifecycle_stage || "research_active");
  const liveModes = Array.isArray(profile.allowed_execution_modes) && profile.allowed_execution_modes.includes("live");
  if (isLiveSwitchAllowed(profile) && ["live_enabled", "runtime_enabled"].includes(stage) && liveModes && !profile.blocked_live_reason) {
    return { value: "eligible", reason: null };
  }
  return { value: "no_live", reason: "catalog_not_live_enabled" };
}

export function buildDeskN1BaseDeps(options) {
  return {
    auth: deskAuth,
    now: () => Date.now(),
    options,
    profiles: loadStrategyProfilesConfig,
    domains: supportedDomainsForAccount,
    eligibility: deskStrategyEligibility,
    command: deskN1ReadCommand,
    factsBindings: e => loadAccountFactsBindings(e, { propagateReadErrors: true }),
    // The stored-facts loader issues only the allowlisted account_facts_list read.
    factsStored: (e, options, bindings) => loadStoredAccountFactsMap(e, options, bindings),
    // Unified Desk BFF bridge: reads the verified stored Binance snapshot via domain loader.
    binanceFacts: (e, now) => loadStoredBinanceAccountFacts(e, { trustedBinanceFactsBinding, readConfigJson }, { now }),
    runtimeLifecycle: e => aggregateRuntimeTargetLifecycleSources(e),
    ownerQueueSources: (req, e, { credential, now }) => readOwnerQueueSources12A(req, e, {
      owner: ownerDecisionQueueResponse,
      promotion: researchPromotionTicketsResponse,
      recovery: reconciliationRecoveryResponse,
      credential,
      now,
      accountsCredentialCalendarProjection,
    }),
    readbacks9a: async (req, e, session) => {
      const owner = await deskReadbackSessionOwner(req, session);
      const res = await deskN1ReadCommand(e, { action: "desk_readback_latest", owner, actor: session.login });
      return res?.readbacks || {};
    },
    cashFlows: (e, targetIds) => readAccountCashFlows(e, targetIds, readConfigJson, readConfigJsonBatch),
    readFxToBase: (e) => digestFxToBase(e),
  };
}

// Digest portfolio context is read-only over the cold-safe Desk read path
// (DESK_READ_DO_PATH, before storage initialization). Absent sources omit their
// fields cleanly; malformed env JSON or configured-DO errors emit sanitized
// warnings (never raw values) instead of silently pretending the source is empty.
export const DIGEST_CONTEXT_DAY_MS = 86400000;

export function digestEnvObject(env, name) {
  const raw = env?.[name];
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") {
    console.warn("digest_portfolio_context_env_invalid", name);
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // Fall through to sanitized warning below.
  }
  console.warn("digest_portfolio_context_env_invalid", name);
  return undefined;
}

export function digestExpiryDays(value, now) {
  if (typeof value !== "string") return undefined;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? `${value}T00:00:00Z`
    : /^\d{4}-\d{2}-\d{2}T/.test(value)
      ? value
      : null;
  if (!iso) return undefined;
  const instant = Date.parse(iso);
  if (!Number.isFinite(instant)) return undefined;
  return Math.max(0, Math.ceil((instant - now) / DIGEST_CONTEXT_DAY_MS));
}

export async function digestCredentialExpiryDays(env) {
  if (env?.STRATEGY_SWITCH_RUNTIME_INSTANCES === undefined || env?.STRATEGY_SWITCH_RUNTIME_INSTANCES === null) {
    return [];
  }
  try {
    const record = await runtimeInstanceDeskRead(env, { action: "credential_maintenance_read" });
    const entries = Array.isArray(record) ? record : [record];
    const now = Date.now();
    return entries.flatMap((entry) => entry && typeof entry === "object"
      ? ["expires_at", "token_expires_at"].flatMap((field) => {
          const days = digestExpiryDays(entry[field], now);
          return days === undefined ? [] : [days];
        })
      : []);
  } catch (error) {
    console.warn("digest_portfolio_context_credential_read_failed", error?.status || error?.name || "error");
    throw error;
  }
}

// Last successful digest FX in isolate memory. The digest read path stays zero-write (ADR 0002), so nothing
// is persisted: a cold isolate after an upstream outage simply has no fallback and the digest says so.
let lastGoodDigestFx;

export function resetDigestFxFallback() {
  lastGoodDigestFx = undefined;
}

async function fetchDigestFxOnce(fetcher) {
  try {
    // overviewFxResponse caches ECB USD reference rates in-worker and bounds upstream latency via fetchWithTimeout.
    const res = await overviewFxResponse(new Request("https://console.internal/api/overview-fx"), fetcher);
    if (!res?.ok) {
      console.warn("digest_portfolio_context_fx_fetch_failed", res?.status || "non_ok");
      return undefined;
    }
    const parsed = parseOverviewFxToBase(await res.json());
    if (!parsed) {
      console.warn("digest_portfolio_context_fx_fetch_failed", "invalid_payload");
    }
    return parsed;
  } catch (error) {
    console.warn("digest_portfolio_context_fx_fetch_failed", error?.name || "error");
    return undefined;
  }
}

export async function digestFxToBase(env, fetchImpl = fetch) {
  const hasExplicit = env?.DIGEST_FX_TO_BASE_JSON !== undefined
    && env?.DIGEST_FX_TO_BASE_JSON !== null
    && env?.DIGEST_FX_TO_BASE_JSON !== "";
  if (hasExplicit) return digestEnvObject(env, "DIGEST_FX_TO_BASE_JSON");
  if (!env?.STRATEGY_SWITCH_CONFIG) return undefined;
  const fetcher = typeof fetchImpl === "function" ? fetchImpl : fetch;
  const fresh = (await fetchDigestFxOnce(fetcher)) ?? (await fetchDigestFxOnce(fetcher));
  if (fresh) {
    lastGoodDigestFx = fresh;
    return fresh;
  }
  if (lastGoodDigestFx) console.warn("digest_portfolio_context_fx_fallback", "last_good_rate");
  return lastGoodDigestFx;
}

export function runtimeControlConfigDeps() {
  return {
    loadAccountOptions: (env) => loadAccountOptionsConfig(env),
    loadRiskBindings: (env) => loadRiskProfileBindings(env),
    readPilotControl: runtimeInstanceDeskRead,
    writePilotControl: runtimeInstanceCommand,
    requireSameOrigin,
    readSession,
    readConfigJson,
    writeConfigJson,
    appendAuditLog,
  };
}

export function digestPortfolioContextDeps(buildDeskDeps) {
  return {
    readRiskSummary: (env) => digestEnvObject(env, "DIGEST_PORTFOLIO_RISK_JSON"),
    readPerformanceSummary: () => undefined,
    readFxToBase: (env) => digestFxToBase(env),
    readLiveSnapshot: async (env, _day, fxToBase) => {
      try {
        return await readColdSafePortfolioSnapshot(env, buildDeskDeps(), { fxToBase });
      } catch (error) {
        console.warn("digest_portfolio_context_snapshot_read_failed", error?.name || "error");
        return undefined;
      }
    },
    readFlowDiagnostics: async (env, _day, fxToBase) => {
      try {
        return await readColdSafeFlowDiagnostics(env, buildDeskDeps(), { fxToBase });
      } catch (error) {
        console.warn("digest_portfolio_context_diagnostics_failed", error?.name || "error");
        return undefined;
      }
    },
    readCredentialExpiryDays: digestCredentialExpiryDays,
  };
}

// The runtime-daily reads behind the Desk summary. `botSession` runs them under the fixed Telegram bot
// identity instead of a console session.
function buildDailyDeps(options, botSession) {
  let registered, bindings;
  const readRegistered = e => registered ??= options(e).then(config => runtimeDailyRegisteredBindings(e, config.options));
  return {
    dailyBindings: async e => {
      if (!runtimeDailyReadModelEnabled(e)) return [];
      return bindings ??= options(e).then(config => runtimeDailyPublicBindings(e, config.options, () => readRegistered(e)));
    },
    daily: (req, e) => runtimeDailyResponse(req, e, new URL(req.url), {
      readSession: botSession ? async () => botSession : undefined,
      readOptions: () => options(e),
      readRegistered: () => readRegistered(e),
    }),
  };
}

export function buildDeskN1Deps(botSession) {
  let cachedOptionsPromise;
  const options = (e) => (cachedOptionsPromise ??= loadAccountOptionsConfig(e));
  const dailyDeps = buildDailyDeps(options, botSession);
  return {
    ...buildDeskN1BaseDeps(options), ...(botSession ? { auth: async () => botSession, ownerQueueSources: undefined, readbacks9a: undefined } : {}),
    // The shared management cohort of the totals (Q5).
    managementReadback: fetchManagementReadback,
    // One stored runtime-daily summary for a New York business date (16:00Z is inside it).
    // `options.schedule` is the ribbon's explicit opt-in; the same single read is made.
    // The runtime-daily reader behind runtimeDay, exposed so tests can drive the real chain.
    daily: dailyDeps.daily,
    runtimeDay: (req, e, accounts, date, options) => todaySummary(req, e, dailyDeps, accounts, Date.parse(`${date}T16:00:00Z`), options),
  };
}

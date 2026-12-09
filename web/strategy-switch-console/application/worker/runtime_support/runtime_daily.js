// Runtime daily read model response helpers extracted from runtime_support.js.
import { accountFactsOptionMatchesBinding, resolveTrustedAccountFactsBinding } from "../../../account_facts.js";
import { binanceFactsOptionMatches } from "../../../binance_account_facts.js";
import { parseRuntimeDailyTargetKey, RUNTIME_DAILY_TARGET, RUNTIME_DAILY_TARGETS, RUNTIME_DAILY_TIMEZONE, runtimeDailyBoundAccountKey, runtimeDailyTarget } from "../../../runtime_daily_contract.js";
import { readSession } from "../../auth/session.js";
import { HttpError } from "../../http_error.js";
import { canonicalResearchTaskJson, sha256Hex } from "../../research_task/helpers.js";
import { RUNTIME_DAILY_MAX_BODY_BYTES } from "../../runtime_daily_projection/constants.js";
import { normalizeRuntimeDailyProjection, runtimeDailyBoundedText, runtimeDailyCalendarDate, runtimeDailyExactKeys, runtimeDailyInstant, runtimeDailyKey, runtimeDailyReadModelEnabled, runtimeDailyReadStatus, runtimeDailyReadSummary, runtimeDailyStoredProjection, runtimeDailyToday } from "../../runtime_daily_projection/helpers.js";
import { runtimeDailyDisabledResponse, runtimeDailyHistory, runtimeDailyUnattributedResponse } from "../../runtime_daily_projection/http.js";
import { loadAccountFactsBindings } from "./account_facts.js";
import { trustedBinanceFactsBinding } from "./binance.js";
import { configStore, hasConfigStore, loadAccountOptionsConfig, readConfigJson, writeConfigJson } from "./config_store.js";
import { json, readBoundedJson } from "./http_utils.js";
import { requireDedicatedExecutionEvidenceSyncToken } from "./sync_guards.js";

export async function runtimeDailyTrustedBinding(env, target, accountOptions = null) {
  const config = accountOptions ? { options: accountOptions } : await loadAccountOptionsConfig(env);
  const accountKey = runtimeDailyBoundAccountKey(config?.options, target.platform);
  if (!accountKey) return null;
  if (target.platform === "longbridge") return { accountKey, fingerprint: null };
  // The payload never supplies this identity. Reuse the protected account-facts
  // contract rather than inferring a physical account from service/live labels.
  const bindings = await loadAccountFactsBindings(env, { propagateReadErrors: true });
  const matches = (bindings?.bindings || []).filter(item => item.platform === target.platform
    && item.service_name === target.service && item.account_scope === target.account_scope);
  const option = config.options.schwab.find(item => item.key === accountKey);
  if (matches.length !== 1 || !accountFactsOptionMatchesBinding(option, matches[0])) return null;
  return { accountKey, sourceBindingId: matches[0].source_binding.id,
    fingerprint: await sha256Hex(canonicalResearchTaskJson({ target, binding: matches[0] })) };
}

export async function runtimeDailyRegisteredBindings(env, accountOptions) {
  if (!hasConfigStore(env)) throw Error("runtime_daily_bindings_store_unavailable");
  const registry = await readConfigJson(env, "runtime_daily_bindings");
  if (registry === null) return [];
  if (!runtimeDailyExactKeys(registry, ["schema_version", "bindings"])
    || registry.schema_version !== "qsl_runtime_daily_bindings.v1" || !Array.isArray(registry.bindings) || registry.bindings.length > 64)
    throw Error("runtime_daily_bindings_invalid");
  if (!registry.bindings.length) return [];
  const facts = await loadAccountFactsBindings(env, { propagateReadErrors: true });
  const entries = registry.bindings.map(item => {
    const platform = item?.platform || "ibkr";
    const keys = ["account_key", "target_id", "source_binding_id", "strategy_profile", "target_key", ...(Object.hasOwn(item || {}, "platform") ? ["platform"] : [])];
    if (!runtimeDailyExactKeys(item, keys) || !["ibkr", "longbridge", "firstrade", "binance"].includes(platform)
      || !runtimeDailyBoundedText(item.account_key, 120) || !runtimeDailyBoundedText(item.target_id, 120)
      || typeof item.source_binding_id !== "string" || !/^[a-f0-9]{64}$/.test(item.source_binding_id)
      || !runtimeDailyBoundedText(item.strategy_profile, 120)) throw Error("runtime_daily_bindings_invalid");
    const target = parseRuntimeDailyTargetKey(item.target_key, platform);
    if (!target || (platform === "ibkr" && item.target_key.split("|").length !== 4)
      || target.strategy_profile !== item.strategy_profile
      || ![target.service, target.strategy_profile, target.account_scope].every(value => /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(value)))
      throw Error("runtime_daily_bindings_invalid");
    return { item, target, platform };
  });
  let binance = null, binanceReadFailed = false;
  if (entries.some(entry => entry.platform === "binance")) {
    try { binance = await trustedBinanceFactsBinding(env); }
    catch { binanceReadFailed = true; }
  }
  return Promise.all(entries.map(async ({ item, target, platform }) => {
    if (platform === "binance" && binanceReadFailed) return { platform, target_key: item.target_key, account_key: item.account_key, status: "read_failed" };
    const collision = entries.some(other => other.item !== item && (other.item.account_key === item.account_key && other.platform === platform
      || other.item.target_key === item.target_key || other.item.target_id === item.target_id
      || other.item.source_binding_id === item.source_binding_id));
    const resolved = platform === "binance" ? {ok: Boolean(binance), binding: binance}
      : resolveTrustedAccountFactsBinding(facts, item.target_id, item.source_binding_id);
    const options = (accountOptions?.[platform] || []).filter(option => option.key === item.account_key);
    const b = resolved.binding;
    const optionMatches = Boolean(b) && (platform === "binance" ? options.length === 1 && binanceFactsOptionMatches(options[0], b)
      : options.length === 1 && accountFactsOptionMatchesBinding(options[0], b));
    const binding = resolved.ok && b.platform === platform && b.account_key === item.account_key
      && b.target_id === item.target_id && b.source_binding.id === item.source_binding_id && optionMatches
      && (target.service === b.service_name || (platform === "binance" && b.service_name === ""))
      && (target.account_scope === b.account_scope || (platform === "longbridge" && target.account_scope === "hk" && b.account_scope === "HK")) ? b : null;
    const sharedPhysicalAccount = platform === "ibkr" && binding && entries.some(other => other.platform === "ibkr" && other.item !== item && other.item.account_key !== item.account_key
      && facts?.bindings.some(otherBinding => otherBinding.platform === "ibkr" && otherBinding.account_key === other.item.account_key
        && otherBinding.account_selector === binding.account_selector));
    if (collision || !binding || sharedPhysicalAccount) return { platform, target_key: item.target_key, account_key: item.account_key, status: "conflict" };
    return { platform, target_key: item.target_key, account_key: item.account_key, status: "bound", target,
      sourceBindingId: item.source_binding_id,
      fingerprint: await sha256Hex(canonicalResearchTaskJson({ target, registration: item, binding })) };
  }));
}

export async function runtimeDailyPublicBindings(env, accountOptions, readRegistered = () => runtimeDailyRegisteredBindings(env, accountOptions)) {
  const legacy = await Promise.all(Object.values(RUNTIME_DAILY_TARGETS).map(async target => {
    try {
      const binding = await runtimeDailyTrustedBinding(env, target, accountOptions);
      return { platform: target.platform, target_key: target.target_key, account_key: binding?.accountKey || null,
        status: binding ? "bound" : "unresolved" };
    } catch {
      return { platform: target.platform, target_key: target.target_key, account_key: null, status: "read_failed" };
    }
  }));
  try {
    const registered = await readRegistered();
    return [...legacy, ...registered.map(({ platform, target_key, account_key, status }) => ({ platform, target_key, account_key, status }))];
  } catch {
    return [...legacy, { platform: "ibkr", target_key: "", account_key: null, status: "read_failed" }];
  }
}

export async function syncRuntimeDailyResponse(request, env) {
  if (!runtimeDailyReadModelEnabled(env)) return runtimeDailyDisabledResponse();
  const ibkrToken = String(env.IBKR_RUNTIME_DAILY_SYNC_TOKEN || "");
  const supplied = (request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1] || "";
  const isIbkr = !!ibkrToken && supplied === ibkrToken && supplied !== String(env.EXECUTION_EVIDENCE_SYNC_TOKEN || "");
  if (isIbkr && [env.ACCOUNT_FACTS_SYNC_TOKEN,
    env.IBKR_ACCOUNT_FACTS_SYNC_TOKEN, env.SCHWAB_ACCOUNT_FACTS_SYNC_TOKEN,
    env.FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN, env.BINANCE_ACCOUNT_FACTS_SYNC_TOKEN,
    env.STRATEGY_SWITCH_SYNC_TOKEN, env.RECONCILIATION_RECOVERY_SYNC_TOKEN,
    env.RECONCILIATION_RECOVERY_CONTROLLER_TOKEN, env.CYCLE_HEALTH_PROVISIONER_TOKEN]
    .some(value => value && String(value) === ibkrToken)) {
    throw new HttpError("runtime_daily_token_ambiguous", 503);
  }
  if (!isIbkr) requireDedicatedExecutionEvidenceSyncToken(request, env);
  if (!hasConfigStore(env)) return json({ ok: false, error: "runtime daily KV is not configured" }, 503);
  let raw;
  try {
    raw = await readBoundedJson(request, RUNTIME_DAILY_MAX_BODY_BYTES);
  } catch (error) {
    return json({ ok: false, error: error.message || "invalid_runtime_daily_projection" }, error.status || 400);
  }
  let target, binding, projection;
  try {
    const configured = String(env.IBKR_RUNTIME_DAILY_TARGET_KEY || "");
    let authorized;
    try { authorized = configured.startsWith("[") || configured.startsWith("{") ? JSON.parse(configured) : [configured]; }
    catch { throw new HttpError("runtime_daily_target_unauthorized", 403); }
    const isGroups = authorized && !Array.isArray(authorized) && typeof authorized === "object";
    if (isGroups && !runtimeDailyExactKeys(authorized, ["ibkr", "execution"])) throw new HttpError("runtime_daily_target_unauthorized", 403);
    const allowed = isGroups ? authorized[isIbkr ? "ibkr" : "execution"] : isIbkr ? authorized : [];
    if (!Array.isArray(allowed) || allowed.length > 64 || new Set(allowed).size !== allowed.length
      || allowed.some(key => typeof key !== "string" || !parseRuntimeDailyTargetKey(key, isIbkr ? "ibkr" : "longbridge")
        || (isIbkr && key.split("|").length !== 4))) throw new HttpError("runtime_daily_target_unauthorized", 403);
    const registeredRequest = raw?.records?.length === 1 && allowed.includes(raw.records[0]?.target_key);
    if (isIbkr || registeredRequest) {
      if (!registeredRequest || (isIbkr ? raw?.platform !== "ibkr" : raw?.platform === "ibkr")) throw new HttpError("runtime_daily_target_unauthorized", 403);
      const options = (await loadAccountOptionsConfig(env)).options;
      const matches = (await runtimeDailyRegisteredBindings(env, options)).filter(item => item.target_key === raw.records[0].target_key && item.platform === raw.platform);
      if (matches.length !== 1 || matches[0].status !== "bound") return runtimeDailyUnattributedResponse();
      target = matches[0].target;
      binding = { accountKey: matches[0].account_key, fingerprint: matches[0].fingerprint, sourceBindingId: matches[0].sourceBindingId };
    } else {
      projection = normalizeRuntimeDailyProjection(raw);
      target = runtimeDailyTarget(projection.platform);
      binding = await runtimeDailyTrustedBinding(env, target);
    }
  }
  catch (error) {
    if (error instanceof HttpError) throw error;
    return json({ ok: false, error: "runtime_daily_read_failed" }, 503);
  }
  if (!binding) return runtimeDailyUnattributedResponse();
  if (!projection) projection = normalizeRuntimeDailyProjection(raw, Date.now(), target);
  if (target.platform === "schwab" || binding.sourceBindingId) {
    // Reuse the existing protected source_binding.id, not a new identity or a
    // body-supplied account. This also guards a new day with no cached fingerprint.
    const sourceBindingId = request.headers.get("X-QSL-Source-Binding-ID");
    if (typeof sourceBindingId !== "string" || !/^[0-9a-f]{64}$/.test(sourceBindingId)) {
      return json({ ok: false, error: "runtime_daily_source_binding_invalid" }, 400);
    }
    if (sourceBindingId !== binding.sourceBindingId) {
      return json({ ok: false, error: "runtime_daily_source_binding_mismatch" }, 409);
    }
  }
  const accountKey = binding.accountKey;
  const businessDate = projection.records[0].business_date;
  const store = configStore(env);
  const key = runtimeDailyKey(businessDate, target);
  const storedText = await store.get(key);
  if (storedText !== null && storedText !== undefined) {
    let storedRaw;
    let storedProjection;
    try {
      storedRaw = JSON.parse(storedText);
      storedProjection = normalizeRuntimeDailyProjection(runtimeDailyStoredProjection(storedRaw, target, binding), Date.now(), target);
    } catch (error) {
      if (error.message === "runtime_daily_binding_changed") return json({ ok: false, error: error.message }, 409);
      return json({ ok: false, error: "runtime_daily_existing_record_invalid" }, 409);
    }
    if (storedProjection.records[0].business_date !== businessDate || storedProjection.platform !== target.platform
      || storedProjection.records[0].target_key !== target.target_key) {
      return json({ ok: false, error: "runtime_daily_existing_record_invalid" }, 409);
    }
    const storedObservedAt = runtimeDailyInstant(storedProjection.observed_at);
    const incomingObservedAt = runtimeDailyInstant(projection.observed_at);
    if (storedObservedAt === null || incomingObservedAt === null) {
      return json({ ok: false, error: "runtime_daily_existing_record_invalid" }, 409);
    }
    if (incomingObservedAt < storedObservedAt) {
      return json({ ok: false, error: "runtime_daily_stale_observation" }, 409);
    }
    if (incomingObservedAt === storedObservedAt) {
      if (canonicalResearchTaskJson(projection) === canonicalResearchTaskJson(storedProjection)) {
        return json({
          ok: true,
          stored: true,
          business_date: businessDate,
          platform: target.platform,
          target_key: target.target_key,
          account_key: accountKey,
          ...(binding.fingerprint && target.platform !== "schwab" ? { observed_at: projection.observed_at } : {}),
        });
      }
      return json({ ok: false, error: "runtime_daily_observation_conflict" }, 409);
    }
  }
  await writeConfigJson(env, key, binding.fingerprint
    ? { binding_fingerprint: binding.fingerprint, projection } : projection);
  return json({
    ok: true,
    stored: true,
    business_date: businessDate,
    platform: target.platform,
    target_key: target.target_key,
    account_key: accountKey,
    ...(binding.fingerprint && target.platform !== "schwab" ? { observed_at: projection.observed_at } : {}),
  });
}

export async function runtimeDailyResponse(request, env, url, context = null) {
  if (!runtimeDailyReadModelEnabled(env)) return runtimeDailyDisabledResponse();
  const session = await (context ? context.readSession() : readSession(request, env));
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  if (!hasConfigStore(env)) return json({ ok: false, error: "runtime daily KV is not configured" }, 503);
  const platforms = url.searchParams.getAll("platform");
  const accounts = url.searchParams.getAll("account_key");
  if (platforms.length > 1 || accounts.length > 1 || url.searchParams.getAll("date").length !== 1
    || (platforms.length !== accounts.length)) return json({ ok: false, error: "invalid_runtime_daily_selection" }, 400);
  // Legacy date-only reads always mean PAPER, never the first configured target.
  let target = platforms.length ? runtimeDailyTarget(platforms[0]) : RUNTIME_DAILY_TARGET;
  if ((!target && !["ibkr", "firstrade", "binance"].includes(platforms[0])) || (accounts.length && !runtimeDailyBoundedText(accounts[0], 120))) return json({ ok: false, error: "invalid_runtime_daily_selection" }, 400);
  const historyOptions = url.searchParams.getAll("include_history");
  if (historyOptions.length > 1 || historyOptions.some(value => !["true", "false"].includes(value)))
    return json({ ok: false, error: "invalid_runtime_daily_selection" }, 400);
  const includeHistory = historyOptions[0] !== "false";
  const businessDate = runtimeDailyCalendarDate(url.searchParams.get("date"));
  if (!businessDate || businessDate > runtimeDailyToday()) return json({ ok: false, error: "invalid_runtime_daily_date" }, 400);
  let binding;
  try {
    const config = await (context ? context.readOptions() : loadAccountOptionsConfig(env));
    const matches = accounts.length ? (await (context ? context.readRegistered() : runtimeDailyRegisteredBindings(env, config.options)))
      .filter(item => item.platform === platforms[0] && item.account_key === accounts[0]) : [];
    if (matches.length) {
      if (matches.length !== 1 || matches[0].status !== "bound") return runtimeDailyUnattributedResponse();
      binding = { accountKey: matches[0].account_key, fingerprint: matches[0].fingerprint };
      target = matches[0].target;
    } else if (platforms[0] === "ibkr" || !target) return runtimeDailyUnattributedResponse();
    else binding = await runtimeDailyTrustedBinding(env, target, config.options);
  }
  catch { return json({ ok: false, error: "runtime_daily_read_failed" }, 503); }
  if (!binding || (accounts.length && accounts[0] !== binding.accountKey)) return runtimeDailyUnattributedResponse();
  const accountKey = binding.accountKey;
  let stored;
  try {
    stored = await readConfigJson(env, runtimeDailyKey(businessDate, target));
  } catch {
    return json({ ok: false, error: "runtime_daily_read_failed",
      read_summary: runtimeDailyReadSummary("read_failed", "runtime_daily_read_failed") }, 503);
  }
  const base = {
    ok: true,
    date: businessDate,
    timezone: RUNTIME_DAILY_TIMEZONE,
    account_key: accountKey,
    platform: target.platform,
    target_key: target.target_key,
    history: includeHistory ? await runtimeDailyHistory(env, target) : null,
  };
  if (stored === null || stored === undefined) {
    return json({ ...base, data_status: "unavailable", record: null, fills: null, read_error_count: 0, unmatched_count: 0,
      read_summary: runtimeDailyReadSummary("no_data", "runtime_daily_record_missing") });
  }
  let projection;
  try {
    projection = normalizeRuntimeDailyProjection(runtimeDailyStoredProjection(stored, target, binding), Date.now(), target);
  } catch (error) {
    if (error.message === "runtime_daily_binding_changed") return json({ ok: false, error: error.message }, 409);
    return json({ ok: false, error: "runtime_daily_record_invalid",
      read_summary: runtimeDailyReadSummary("read_failed", "runtime_daily_record_invalid") }, 503);
  }
  if (projection.records[0].business_date !== businessDate || projection.platform !== target.platform
    || projection.records[0].target_key !== target.target_key) {
    return json({ ok: false, error: "runtime_daily_record_invalid",
      read_summary: runtimeDailyReadSummary("read_failed", "runtime_daily_record_invalid") }, 503);
  }
  return json({ ...base, ...runtimeDailyReadStatus(projection, Date.now()) });
}

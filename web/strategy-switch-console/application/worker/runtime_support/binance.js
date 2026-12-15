// Binance private-scope, account-facts and wallet history response helpers extracted from runtime_support.js.
import { throwIfKvLimit } from "../../kv-read-error.js";
import { accountFactsReadModelEnabled } from "../../../account_facts.js";
import { assertBinanceFactsHistoryBindings, assertBinanceFactsSourceBinding, BINANCE_FACTS_KEY, BINANCE_FACTS_MAX_BYTES, BinanceFactsError, binanceFactsOptionMatches, binanceWalletHistoryEntry, binanceWalletHistoryStorageKey, filterBinanceDigestAssets, normalizeBinanceAccountFacts, normalizeBinanceFactsBinding, projectBinanceAccountFacts, projectBinanceWalletHistoryFromSources } from "../../../binance_account_facts.js";
import { canonicalJson } from "../../../ux1_research_contract.js";
import { readSession } from "../../auth/session.js";
import { binancePrivateScopeResponseImpl, syncBinancePrivateScopeResponseImpl } from "../../binance_private_scope/http.js";
import { requireDedicatedReconciliationRecoverySyncToken } from "../../reconciliation_recovery/helpers.js";
import { hasRuntimeInstanceStore, runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { accountFactsDisabledResponse } from "./account_facts.js";
import { configStore, hasConfigStore, loadAccountOptionsConfig, readConfigJson } from "./config_store.js";
import { json, readBoundedJson } from "./http_utils.js";

export async function syncBinancePrivateScopeResponse(request, env) {
  return syncBinancePrivateScopeResponseImpl(request, env, {
    requireDedicatedReconciliationRecoverySyncToken,
    configStore,
    json,
    readBoundedJson,
  });
}

export async function trustedBinanceFactsBinding(env, readiness = null) {
  const text = String(env.BINANCE_ACCOUNT_FACTS_BINDING_JSON || "");
  if (!text) return null;
  let binding;
  try { binding = normalizeBinanceFactsBinding(JSON.parse(text)); }
  catch { throw new BinanceFactsError("binance_account_facts_binding_invalid", 503); }
  await assertBinanceFactsSourceBinding(binding);
  if (readiness) readiness.binding_valid = true;
  let config;
  try { config = await loadAccountOptionsConfig(env); }
  catch (error) {
    throwIfKvLimit(error);
    throw new BinanceFactsError("binance_account_facts_account_options_unavailable", 503);
  }
  if (readiness) readiness.account_options_readable = true;
  const options = config.options?.binance || [];
  const matchCount = options.filter(option => binanceFactsOptionMatches(option, binding)).length;
  if (matchCount !== 1) {
    throw new BinanceFactsError("binance_account_facts_binding_unmatched", 409);
  }
  if (readiness) readiness.unique_match = true;
  return binding;
}

export function binanceFactsErrorResponse(error) {
  return json({ ok: false, error: error instanceof BinanceFactsError
    ? error.code : "binance_account_facts_unavailable" }, error instanceof BinanceFactsError ? error.status : 503);
}

export function binanceFactsSyncAuthorizationResponse(request, env) {
  const token = String(env.BINANCE_ACCOUNT_FACTS_SYNC_TOKEN || "");
  const otherTokens = ["ACCOUNT_FACTS_SYNC_TOKEN", "IBKR_ACCOUNT_FACTS_SYNC_TOKEN", "SCHWAB_ACCOUNT_FACTS_SYNC_TOKEN", "FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN",
    "RECONCILIATION_RECOVERY_SYNC_TOKEN", "RECONCILIATION_RECOVERY_CONTROLLER_TOKEN", "STRATEGY_SWITCH_SYNC_TOKEN"];
  if (!token || otherTokens.some(name => env[name] && env[name] === token)) {
    return json({ ok: false, error: "binance_account_facts_token_unavailable" }, 503);
  }
  if ((request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1] !== token) {
    return json({ ok: false, error: "binance_account_facts_token_invalid" }, 401);
  }
  return null;
}

export async function binanceDigestSnapshotResponse(request, env, url) {
  const token = env.BINANCE_DIGEST_READ_TOKEN;
  const otherTokens = ["BINANCE_ACCOUNT_FACTS_SYNC_TOKEN", "ACCOUNT_FACTS_SYNC_TOKEN", "IBKR_ACCOUNT_FACTS_SYNC_TOKEN",
    "SCHWAB_ACCOUNT_FACTS_SYNC_TOKEN", "FIRSTRADE_ACCOUNT_FACTS_SYNC_TOKEN", "RECONCILIATION_RECOVERY_SYNC_TOKEN",
    "RECONCILIATION_RECOVERY_CONTROLLER_TOKEN", "STRATEGY_SWITCH_SYNC_TOKEN", "SESSION_SECRET"];
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{32,256}$/.test(token)
      || otherTokens.some(name => env[name] === token)) {
    return json({ ok: false, error: "digest_snapshot_read_unavailable" }, 503);
  }
  if (request.headers.get("Authorization") !== `Bearer ${token}`) {
    return json({ ok: false, error: "digest_snapshot_read_unauthorized" }, 401);
  }
  const day = url.searchParams.get("business_day");
  const start = Date.parse(`${day}T06:00:00+08:00`);
  const end = start + 86400000;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || "") || !Number.isFinite(start)
      || new Date(start + 8 * 3600000).toISOString().slice(0, 10) !== day || end > Date.now()) {
    return json({ ok: false, error: "digest_snapshot_window_invalid" }, 400);
  }
  try {
    const binding = await trustedBinanceFactsBinding(env);
    if (!binding || !configStore(env)) throw new Error("digest_snapshot_read_unavailable");
    const retained = await runtimeInstanceCommand(env, {
      action: "binance_detail_read", binding, date: day, business_day: true,
    });
    if (retained?.ok !== true) throw new Error("digest_snapshot_read_unavailable");
    // The existing latest cache can supply a snapshot from before this
    // retention path was released, provided it still matches the window.
    const raw = retained.report ?? await readConfigJson(env, `${BINANCE_FACTS_KEY}:${binding.source_binding.id}`);
    if (!raw) return json({ ok: false, error: "digest_snapshot_missing" }, 404);
    const report = normalizeBinanceAccountFacts(raw, binding);
    const observedFrom = Date.parse(report.observed_started_at);
    const observedUntil = Date.parse(report.observed_finished_at);
    if (observedFrom < start || observedUntil >= end) {
      return json({ ok: false, error: "digest_snapshot_missing" }, 404);
    }
    const valuation = report.wallet_valuation;
    const wallet = url.searchParams.get("include_valuation") === "1" && valuation?.status === "available"
      ? { wallet_valuation: {
          amount: valuation.amount, currency: valuation.currency, as_of: valuation.observed_at,
        } }
      : {};
    return json({ ok: true, business_day: day, account_key: binding.account_key,
      target_id: binding.target_id, as_of: report.observed_finished_at,
      holdings: filterBinanceDigestAssets(report.assets).map(({ asset, quantity }) => ({ asset, quantity })), ...wallet });
  } catch {
    return json({ ok: false, error: "digest_snapshot_read_unavailable" }, 503);
  }
}

export async function binanceAccountFactsReadinessResponse(request, env) {
  const authError = binanceFactsSyncAuthorizationResponse(request, env);
  if (authError) return authError;
  const readiness = { binding_valid: false, account_options_readable: false, unique_match: false };
  try {
    const binding = await trustedBinanceFactsBinding(env, readiness);
    if (!binding) throw new BinanceFactsError("binance_account_facts_binding_missing", 503);
    return json({ ok: true, ready: true, ...readiness });
  } catch (error) {
    return json({ ok: false, ready: false, ...readiness,
      error: error instanceof BinanceFactsError ? error.code : "binance_account_facts_unavailable" },
    error instanceof BinanceFactsError ? error.status : 503);
  }
}

export async function syncBinanceAccountFactsResponse(request, env) {
  const authError = binanceFactsSyncAuthorizationResponse(request, env);
  if (authError) return authError;
  try {
    const binding = await trustedBinanceFactsBinding(env);
    if (!binding) throw new BinanceFactsError("binance_account_facts_binding_missing", 503);
    const raw = await readBoundedJson(request, BINANCE_FACTS_MAX_BYTES);
    const report = normalizeBinanceAccountFacts(raw, binding, { ingest: true });
    const store = configStore(env);
    if (!store) throw new BinanceFactsError("binance_account_facts_storage_unavailable", 503);
    if (!hasRuntimeInstanceStore(env)) throw new BinanceFactsError("binance_account_facts_history_storage_unavailable", 503);
    const storageKey = `${BINANCE_FACTS_KEY}:${binding.source_binding.id}`;
    const previous = await readConfigJson(env, storageKey);
    let unchanged = false;
    if (previous) {
      const validPrevious = normalizeBinanceAccountFacts(previous, binding);
      const incomingTime = Date.parse(report.observed_finished_at);
      const previousTime = Date.parse(validPrevious.observed_finished_at);
      if (incomingTime < previousTime || (incomingTime === previousTime
          && canonicalJson(report) !== canonicalJson(validPrevious))) {
        throw new BinanceFactsError("binance_account_facts_observation_conflict", 409);
      }
      unchanged = incomingTime === previousTime;
    }
    try {
      const detail = await runtimeInstanceCommand(env, {
        action: "binance_detail_put", binding, report, date: report.observed_finished_at.slice(0, 10),
      });
      if (detail.readback_verified !== true) throw new Error("binance_detail_readback_failed");
      const history = binanceWalletHistoryEntry(report, binding);
      await runtimeInstanceCommand(env, {
        action: "binance_wallet_history_put",
        account_key: binding.account_key,
        storage_account_key: binanceWalletHistoryStorageKey(binding),
        target_id: binding.target_id,
        account_scope: binding.account_scope,
        source_binding_id: binding.source_binding.id,
        history,
      });
    } catch {
      throw new BinanceFactsError("binance_account_facts_history_storage_unavailable", 503);
    }
    if (unchanged) return json({ ok: true, status: "unchanged" });
    await store.put(storageKey, JSON.stringify(report), { expirationTtl: 2 * 24 * 60 * 60 });
    return json({ ok: true, status: "published", observed_finished_at: report.observed_finished_at,
      asset_count: report.assets.length });
  } catch (error) {
    if (error?.status === 413) return json({ ok: false, error: "binance_account_facts_payload_too_large" }, 413);
    return binanceFactsErrorResponse(error);
  }
}

export async function binanceDetailArchiveResponse(request, env, url) {
  const authError = binanceFactsSyncAuthorizationResponse(request, env);
  if (authError) return authError;
  try {
    const binding = await trustedBinanceFactsBinding(env);
    if (!binding) throw new Error("binding_missing");
    const result = await runtimeInstanceCommand(env, {
      action: "binance_detail_read", binding, date: url.searchParams.get("date"),
    });
    return json(result, result.report ? 200 : 404);
  } catch {
    return json({ ok: false, error: "binance_detail_archive_unavailable" }, 503);
  }
}

export async function binanceWalletHistoryResponse(request, env, url) {
  if (!accountFactsReadModelEnabled(env)) return accountFactsDisabledResponse();
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  if (!hasRuntimeInstanceStore(env)) return json({ ok: false, error: "account_facts_store_unavailable" }, 503);
  try {
    const binding = await trustedBinanceFactsBinding(env);
    if (!binding) throw new BinanceFactsError("binance_account_facts_binding_missing", 503);
    if (url.searchParams.get("account_key") !== binding.account_key) {
      throw new BinanceFactsError("binance_account_facts_binding_unmatched", 409);
    }
    let historicalBindings;
    try {
      const encoded = String(env.BINANCE_ACCOUNT_FACTS_HISTORY_BINDINGS_JSON || "[]");
      historicalBindings = await assertBinanceFactsHistoryBindings(JSON.parse(encoded), binding);
    } catch {
      throw new BinanceFactsError("binance_account_facts_history_bindings_invalid", 503);
    }
    const buckets = [];
    for (const sourceBinding of [binding, ...historicalBindings]) {
      const stored = await runtimeInstanceCommand(env, {
        action: "binance_wallet_history_read",
        account_key: binding.account_key,
        storage_account_key: binanceWalletHistoryStorageKey(sourceBinding),
        target_id: binding.target_id,
        account_scope: binding.account_scope,
        source_binding_id: sourceBinding.source_binding.id,
      });
      buckets.push({ binding: sourceBinding, days: Array.isArray(stored.days) ? stored.days : [] });
    }
    return json(projectBinanceWalletHistoryFromSources(buckets, binding, historicalBindings));
  } catch (error) {
    const allowedErrors = new Set([
      "binance_account_facts_binding_invalid", "binance_account_facts_account_options_unavailable",
      "binance_account_facts_binding_unmatched", "binance_account_facts_binding_missing",
      "binance_wallet_history_identity_mismatch", "binance_wallet_history_stored_invalid",
      "binance_wallet_history_conflict", "binance_account_facts_history_bindings_invalid",
    ]);
    const code = allowedErrors.has(error?.code || error?.message)
      ? (error.code || error.message) : "binance_wallet_history_unavailable";
    return json({ ok: false, error: code }, error?.status || 503);
  }
}

export async function binanceAccountFactsResponse(request, env) {
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required" }, 401);
  try {
    const binding = await trustedBinanceFactsBinding(env);
    if (!binding) return json({ ok: true, report_status: "unavailable", report: null });
    const raw = await readConfigJson(env, `${BINANCE_FACTS_KEY}:${binding.source_binding.id}`);
    if (!raw) return json({ ok: true, report_status: "missing", report: null });
    const report = projectBinanceAccountFacts(raw, binding);
    if (!report) return json({ ok: true, report_status: "expired", report: null });
    return json({ ok: true, report_status: "available", report });
  } catch { return json({ ok: true, report_status: "unavailable", report: null }); }
}

export async function binancePrivateScopeResponse(request, env) {
  return binancePrivateScopeResponseImpl(request, env, {
    readSession,
    hasConfigStore,
    readConfigJson,
    json,
  });
}

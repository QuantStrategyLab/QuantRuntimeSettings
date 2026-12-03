// Domain loader for verified Binance account-facts snapshots used by Desk BFF routes.
// Runtime storage helpers are injected via `deps` to preserve the thin-worker boundary.
import { BINANCE_FACTS_KEY, normalizeBinanceAccountFacts } from "../../binance_account_facts.js";

export const BINANCE_DESK_STALE_MS = 36 * 60 * 60 * 1000;

/**
 * Load the verified stored Binance snapshot (fail-closed) into the canonical
 * Desk account-facts shape so `/api/desk/*` stays platform-agnostic and frontend
 * views never couple to raw Binance KV keys.
 */
export async function loadStoredBinanceAccountFacts(env, deps, { now = Date.now() } = {}) {
  try {
    const binding = await deps.trustedBinanceFactsBinding(env);
    if (!binding) return null;
    const raw = await deps.readConfigJson(env, `${BINANCE_FACTS_KEY}:${binding.source_binding.id}`);
    if (!raw) return null;
    const report = normalizeBinanceAccountFacts(raw, binding, { now });
    const observedMs = Date.parse(report.observed_finished_at);
    const dataStatus = Number.isFinite(observedMs) && (Number(now) - observedMs) <= BINANCE_DESK_STALE_MS
      ? "fresh" : "stale";
    const valuation = report.wallet_valuation;
    const hasValuation = valuation?.status === "available"
      && typeof valuation.amount === "string"
      && typeof valuation.currency === "string";
    return {
      platform: "binance",
      account_key: binding.account_key,
      target_id: binding.target_id,
      source_binding_id: binding.source_binding.id,
      account_scope: binding.account_scope,
      data_status: dataStatus,
      observed_started_at: report.observed_started_at,
      observed_finished_at: hasValuation && typeof valuation.observed_at === "string"
        ? valuation.observed_at
        : report.observed_finished_at,
      balances: hasValuation
        ? [{ currency: valuation.currency, net_assets: valuation.amount }]
        : [],
    };
  } catch {
    return null;
  }
}

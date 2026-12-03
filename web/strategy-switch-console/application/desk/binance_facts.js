// Domain loader for verified Binance account-facts snapshots used by Desk BFF routes.
// Runtime storage helpers are injected via `deps` to preserve the thin-worker boundary.
import { BINANCE_FACTS_KEY, normalizeBinanceAccountFacts } from "../../binance_account_facts.js";

export const BINANCE_DESK_STALE_MS = 36 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

function unavailableSnapshot(binding, reason = "binance_snapshot_unavailable") {
  return {
    platform: "binance",
    account_key: binding.account_key,
    target_id: binding.target_id,
    source_binding_id: binding.source_binding.id,
    account_scope: binding.account_scope,
    data_status: "unavailable",
    unavailable_reason: reason,
    observed_started_at: null,
    observed_finished_at: null,
    balances: [],
  };
}

/**
 * Load the verified stored Binance snapshot (fail-closed) into the canonical
 * Desk account-facts shape so `/api/desk/*` stays platform-agnostic and frontend
 * views never couple to raw Binance KV keys.
 */
export async function loadStoredBinanceAccountFacts(env, deps, { now = Date.now() } = {}) {
  let binding;
  try {
    binding = await deps.trustedBinanceFactsBinding(env);
  } catch {
    return null;
  }
  if (!binding) return null;
  try {
    const raw = await deps.readConfigJson(env, `${BINANCE_FACTS_KEY}:${binding.source_binding.id}`);
    if (!raw) return unavailableSnapshot(binding, "binance_snapshot_missing");
    const report = normalizeBinanceAccountFacts(raw, binding, { now });
    const valuation = report.wallet_valuation;
    const hasValuation = valuation?.status === "available"
      && typeof valuation.amount === "string"
      && typeof valuation.currency === "string"
      && report.completeness === "complete_for_scope";
    const observedFinishedAt = hasValuation && typeof valuation.observed_at === "string"
      ? valuation.observed_at
      : report.observed_finished_at;
    const observedMs = Date.parse(observedFinishedAt);
    const ageMs = Number(now) - observedMs;
    const dataStatus = !hasValuation
      ? "unavailable"
      : Number.isFinite(ageMs) && ageMs >= -MAX_FUTURE_SKEW_MS && ageMs <= BINANCE_DESK_STALE_MS
        ? "fresh"
        : "stale";
    return {
      platform: "binance",
      account_key: binding.account_key,
      target_id: binding.target_id,
      source_binding_id: binding.source_binding.id,
      account_scope: binding.account_scope,
      data_status: dataStatus,
      ...(hasValuation ? {} : { unavailable_reason: valuation?.reason_code || "wallet_valuation_unavailable" }),
      observed_started_at: report.observed_started_at,
      observed_finished_at: observedFinishedAt,
      balances: hasValuation
        ? [{ currency: valuation.currency, net_assets: valuation.amount }]
        : [],
    };
  } catch (error) {
    return unavailableSnapshot(binding, error?.code || "binance_snapshot_read_failed");
  }
}

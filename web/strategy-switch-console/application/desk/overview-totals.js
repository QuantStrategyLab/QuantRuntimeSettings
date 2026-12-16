import { isPlatformPaperAccountId } from "../../platform_adapters.js";
import { factsObservedAt, factsRowFor } from "./accounts.js";
import { coverage } from "./n1.js";

const legacyUnknown = (reason) => ({ status: "unknown", reason });
// Same decimal text as the v2 schema; anything else (exponent, padding) fails closed.
export const AMOUNT_TEXT = /^-?(0|[1-9]\d*)(\.\d+)?$/;
const nonPaper = (target, row) => target.config?.broker_environment !== "paper" && target.config?.account_scope !== "paper"
  && row?.broker_environment !== "paper" && row?.account_scope !== "paper";

/** v1 Nav from one stored snapshot; several balances or a missing one stay unknown. */
export function bookNav(row, facts, now) {
  if (!facts.ok) return legacyUnknown(facts.reason || "read_failed");
  if (row?.unavailable_reason === "kv_daily_limit") return legacyUnknown("kv_daily_limit");
  if (!row) return legacyUnknown("source_unavailable");
  if (row.binding_status !== "bound" || row.identity_mismatch) return legacyUnknown("identity_unverified");
  const at = factsObservedAt(row);
  if (at === null) return legacyUnknown("source_unavailable");
  const balances = Array.isArray(row.balances) ? row.balances : [];
  if (balances.length !== 1 || typeof balances[0].net_assets !== "string" || typeof balances[0].currency !== "string") {
    return legacyUnknown("not_supported");
  }
  const { currency, net_assets: amount } = balances[0];
  const base = { currency, amount, usd: currency === "USD" ? amount : null, observed_at: at };
  if (row.data_status === "stale") {
    return { status: "stale", ...base, age_seconds: Math.max(0, Math.floor((Number(now) - Date.parse(at)) / 1000)) };
  }
  return { status: "known", ...base };
}

const EXCLUDED = {
  physical_identity_unverified: "physical_identity_unverified",
  coverage_incomplete: "coverage_incomplete",
  duplicate_account_mapping: "coverage_incomplete",
  no_non_paper_accounts: "no_non_paper_accounts",
  // The management cohort reasons map onto the frozen Desk vocabulary.
  management_status_unknown: "coverage_incomplete",
  no_managed_non_paper_accounts: "no_non_paper_accounts",
};

// Under a management-aware model the live cohort is the known-managed
// non-paper accounts; a model built without a cohort keeps the older scope.
const managedLive = (model, target) => {
  const row = factsRowFor(model, target);
  return row?.management_disposition !== undefined
    ? row.management_disposition === "managed"
    : (row?.management_status === "managed" && row.evidence_state === "known");
};
const managementAware = facts => facts.ok && typeof facts.model?.asset_coverage?.management_scope === "string";

/** Non-paper cohort size and how many of its members carry a fresh, bound stored observation. */
function cohortObservations({ targets, facts }) {
  const cohort = targets.filter(target => nonPaper(target, facts.ok ? factsRowFor(facts.model, target) : null)
    && (!managementAware(facts) || managedLive(facts.model, target)));
  const included = facts.ok ? cohort.filter(target => {
    const row = factsRowFor(facts.model, target);
    return row?.binding_status === "bound" && row.data_status === "fresh" && factsObservedAt(row) !== null;
  }).length : 0;
  return { total: cohort.length, included };
}

/** Parse a validated decimal string to fixed-scale BigInt (6 fractional digits). */
function decimalToMicros(text) {
  const neg = text.startsWith("-");
  const body = neg ? text.slice(1) : text;
  const [whole, frac = ""] = body.split(".");
  const padded = (frac + "000000").slice(0, 6);
  const val = BigInt(whole) * 1000000n + BigInt(padded);
  return neg ? -val : val;
}

function microsToDecimal(val) {
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const whole = abs / 1000000n;
  const frac = String(abs % 1000000n).padStart(6, "0").replace(/0+$/, "");
  const formatted = frac.length >= 2 ? `${whole}.${frac}` : `${whole}.${frac.padEnd(2, "0")}`;
  return neg ? `-${formatted}` : formatted;
}

const SAFE_OBSERVED_LIVE_REASONS = new Set([
  "coverage_incomplete",
  "fx_unavailable",
  "mixed_currency",
  "management_status_unknown",
]);

function physicalIdentityKey(target, row) {
  if (typeof row?.physical_account_key === "string" && row.physical_account_key) return `${target.platform}:key:${row.physical_account_key}`;
  if (typeof row?.broker_account_hash === "string" && row.broker_account_hash) return `${target.platform}:hash:${row.broker_account_hash}`;
  if (typeof row?.broker_account_id === "string" && row.broker_account_id) return `${target.platform}:id:${row.broker_account_id}`;
  if (Array.isArray(row?.account_ids) && row.account_ids.length === 1 && typeof row.account_ids[0] === "string" && row.account_ids[0]) {
    return `${target.platform}:id:${row.account_ids[0]}`;
  }
  if (typeof row?.source_binding_id === "string" && row.source_binding_id) return `${target.platform}:binding:${row.source_binding_id}`;
  return target.id;
}

const isPaperAccountSelector = (target, row) => {
  const sel = String(target.config?.account_selector ?? "").trim();
  if (isPlatformPaperAccountId(target.platform, sel)) return true;
  return Array.isArray(row?.account_ids)
    && row.account_ids.some(id => isPlatformPaperAccountId(target.platform, String(id)));
};

const EXCLUDED_MANAGEMENT_DISPOSITIONS = new Set(["disabled", "not_under_management", "paper"]);
const EXCLUDED_MANAGEMENT_STATUSES = new Set(["management_disabled", "not_under_management", "paper"]);

/**
 * Authoritative partial/multi-currency observed live breakdown for the Hero when strict
 * full-cohort `totals.nav` is null. Fail-closed behind an explicit benign-reason allowlist;
 * enforces row-level `aggregation_status` (`conflict`/`unverified` fail closed, `duplicate`
 * skipped), excludes paper & disabled/not-under-management rows, and deduplicates by verified
 * physical account ID (known > stale > unknown) before summing.
 */
function observedLiveBreakdown({ targets, facts, now, aggregate }) {
  const isMixedCurrency = aggregate?.status === "by_currency" && Array.isArray(aggregate.by_currency) && aggregate.by_currency.length > 1;
  const reason = aggregate?.reason ?? null;
  if (!facts.ok) return null;
  if (reason !== null ? !SAFE_OBSERVED_LIVE_REASONS.has(reason) : !isMixedCurrency) return null;
  const cohort = observedCohort(targets, facts, reason);
  const deduped = uniqueObservations(cohort, facts, now);
  return deduped?.size ? sumObservations(deduped) : null;
}

function observedCohort(targets, facts, reason) {
  const explicitlyExcluded = row => EXCLUDED_MANAGEMENT_DISPOSITIONS.has(row?.management_disposition)
    || EXCLUDED_MANAGEMENT_STATUSES.has(row?.management_status);
  return targets.filter(target => {
    const row = factsRowFor(facts.model, target);
    if (!nonPaper(target, row) || isPaperAccountSelector(target, row)) return false;
    if (!managementAware(facts)) return !explicitlyExcluded(row);
    if (reason === "management_status_unknown") return !explicitlyExcluded(row);
    return managedLive(facts.model, target);
  });
}

function uniqueObservations(cohort, facts, now) {
  const navRank = nav => (nav.status === "known" ? 2 : nav.status === "stale" ? 1 : 0);
  const deduped = new Map();
  for (const target of cohort) {
    const row = factsRowFor(facts.model, target);
    if (row?.aggregation_status === "conflict") return null;
    if (row?.aggregation_status === "duplicate") continue;
    const nav = bookNav(row, facts, now);
    if ((nav.status === "known" || nav.status === "stale") && row?.aggregation_status === "unverified") return null;
    const key = physicalIdentityKey(target, row);
    const prev = deduped.get(key);
    if (!prev || navRank(nav) > navRank(prev.nav)) {
      deduped.set(key, { nav });
    }
  }
  return deduped;
}

function sumObservations(deduped) {
  const sumsByCurrency = new Map();
  let included = 0;
  let hasStale = false;
  for (const { nav } of deduped.values()) {
    if (nav.status !== "known" && nav.status !== "stale") continue;
    if (!AMOUNT_TEXT.test(nav.amount)) return null;
    const prev = sumsByCurrency.get(nav.currency) ?? 0n;
    sumsByCurrency.set(nav.currency, prev + decimalToMicros(nav.amount));
    included += 1;
    if (nav.status === "stale") hasStale = true;
  }
  if (included === 0) return null;
  const by_currency = [...sumsByCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, micros]) => ({ currency, amount: microsToDecimal(micros) }));
  return { by_currency, included, eligible: deduped.size, has_stale: hasStale };
}

/**
 * Strict full-cohort `totals.nav` (no server FX and no partial sums), plus an optional
 * fail-closed `totals.observed_live` per-currency breakdown for partial/multi-currency cohorts.
 */
export function overviewTotals({ targets, facts, now }) {
  const { total, included } = cohortObservations({ targets, facts });
  const base = {
    fx: { status: "unknown", reason: "not_supported" },
    nav: null, day_change: null, drawdown: null, gross_exposure_ratio: null, leveraged_etf_exposure_ratio: null,
  };
  if (!facts.ok) {
    return { reporting: "USD", totals: { ...base, status: "unavailable", excluded_reasons: ["coverage_incomplete"],
      coverage: coverage("unavailable", 0, total || null, [facts.reason || "read_failed"]) } };
  }
  const aggregate = facts.model.totals || { status: "unavailable", reason: "coverage_incomplete", by_currency: [] };
  // Unknown management membership keeps strict totals.nav null; observed_live still surfaces bound live rows.
  if (aggregate.reason === "management_status_unknown") {
    const observed_live = observedLiveBreakdown({ targets, facts, now, aggregate });
    return { reporting: "USD", totals: { ...base, ...(observed_live ? { observed_live } : {}), status: "unavailable",
      excluded_reasons: ["coverage_incomplete"],
      coverage: coverage("unavailable", 0, total || null, ["coverage_incomplete"]) } };
  }
  if (aggregate.status === "by_currency" && aggregate.by_currency.length === 1 && included === total && total > 0) {
    return { reporting: aggregate.by_currency[0].currency, totals: { ...base, status: "complete", excluded_reasons: [],
      nav: aggregate.by_currency[0].net_assets, coverage: coverage("complete", included, total) } };
  }
  return incompleteTotals({ targets, facts, now, aggregate, base, included, total });
}

function incompleteTotals({ targets, facts, now, aggregate, base, included, total }) {
  const observed_live = observedLiveBreakdown({ targets, facts, now, aggregate });
  const observedField = observed_live ? { observed_live } : {};
  if (aggregate.status === "by_currency" && aggregate.by_currency.length > 1) {
    // Display-only USD convention: no converted value is claimed.
    return { reporting: "USD", totals: { ...base, ...observedField, status: "unavailable", excluded_reasons: ["fx_unavailable"],
      coverage: coverage("unavailable", 0, total, ["mixed_currency"]) } };
  }
  if (total === 0) {
    return { reporting: "USD", totals: { ...base, status: "unavailable", excluded_reasons: ["no_non_paper_accounts"],
      coverage: coverage("verified_empty", 0, 0) } };
  }
  const excluded = EXCLUDED[aggregate.reason] || "coverage_incomplete";
  return { reporting: "USD", totals: { ...base, ...observedField, status: included > 0 ? "partial" : "unavailable", excluded_reasons: [excluded],
    coverage: coverage(included > 0 ? "partial" : "unavailable", included, total,
      [excluded === "physical_identity_unverified" ? "identity_unverified" : "coverage_incomplete"]) } };
}

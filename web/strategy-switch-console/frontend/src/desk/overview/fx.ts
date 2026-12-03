/**
 * Dynamic display-currency conversion for the unified Console Overview.
 * Supports USD, USDT, HKD, and SGD using live same-origin /api/overview-fx
 * (Frankfurter ECB reference rates) via overviewUsd.ts.
 * Fails closed: missing or malformed FX rates never invent hardcoded quotes.
 */
import type { Language } from "../../lib/prefs";

export const DISPLAY_CURRENCIES = ["USD", "USDT", "HKD", "SGD"] as const;
export type DisplayCurrency = (typeof DISPLAY_CURRENCIES)[number];

export type FxConversionStatus = "native" | "converted" | "reference_1_to_1" | "unavailable";

export interface ConvertedAmount {
  value: string | null;
  currency: DisplayCurrency;
  status: FxConversionStatus;
}

const SYMBOLS: Record<DisplayCurrency, string> = {
  USD: "$",
  USDT: "",
  HKD: "HK$",
  SGD: "S$",
};

const DECIMAL_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function finiteDecimal(raw: string | null | undefined): number | null {
  if (typeof raw !== "string" || !DECIMAL_RE.test(raw)) return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

/**
 * Convert an amount (with its source currency, plus optional backend-supplied USD equivalent)
 * into the selected DisplayCurrency using `usdRates` (foreign -> USD multipliers from overviewUsd.ts).
 */
export function convertOverviewAmount(
  amount: string | null | undefined,
  sourceCurrency: string,
  amountUsd: string | null | undefined,
  target: DisplayCurrency,
  usdRates: Readonly<Record<string, string>>,
): ConvertedAmount {
  const src = String(sourceCurrency || "").toUpperCase();
  const rawVal = finiteDecimal(amount);
  const usdVal = finiteDecimal(amountUsd);

  if (src === target && rawVal !== null) {
    return { value: rawVal.toFixed(2), currency: target, status: "native" };
  }

  // Resolve amount in USD first.
  let inUsd: number | null = usdVal;
  if (inUsd === null && rawVal !== null) {
    if (src === "USD" || src === "USDT") {
      inUsd = rawVal;
    } else {
      const toUsd = finiteDecimal(usdRates[src]);
      if (toUsd !== null && toUsd > 0) inUsd = rawVal * toUsd;
    }
  }
  if (inUsd === null) {
    return { value: null, currency: target, status: "unavailable" };
  }

  if (target === "USD") {
    const status: FxConversionStatus = src === "USD" ? "native" : src === "USDT" ? "reference_1_to_1" : "converted";
    return { value: inUsd.toFixed(2), currency: "USD", status };
  }
  if (target === "USDT") {
    return { value: inUsd.toFixed(2), currency: "USDT", status: src === "USDT" ? "native" : "reference_1_to_1" };
  }

  const targetToUsd = finiteDecimal(usdRates[target]);
  if (targetToUsd === null || targetToUsd <= 0) {
    return { value: null, currency: target, status: "unavailable" };
  }
  // usdRates stores foreign -> USD, so USD -> foreign is 1 / targetToUsd.
  return {
    value: (inUsd / targetToUsd).toFixed(2),
    currency: target,
    status: "converted",
  };
}

/** Format a converted decimal string with clean symbol/code and tabular grouping. */
export function formatDisplayMoney(
  amount: string | null | undefined,
  currency: DisplayCurrency,
  language: Language,
  decimals = 2,
): string | null {
  const value = finiteDecimal(amount);
  if (value === null) return null;
  const formatted = new Intl.NumberFormat(language === "zh" ? "zh-CN" : "en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Math.abs(value));
  const sign = value < 0 ? "\u2212" : "";
  if (currency === "USDT") return `${sign}${formatted} USDT`;
  return `${sign}${SYMBOLS[currency]}${formatted}`;
}

/** Format a signed delta amount in the selected display currency. */
export function formatDisplaySignedMoney(
  amount: string | null | undefined,
  currency: DisplayCurrency,
  language: Language,
  decimals = 0,
): string | null {
  const value = finiteDecimal(amount);
  if (value === null) return null;
  const rounded = Math.abs(value).toFixed(decimals);
  const formatted = formatDisplayMoney(rounded, currency, language, decimals);
  if (formatted === null) return null;
  if (Number(rounded) === 0) return formatted;
  return `${value > 0 ? "+" : "\u2212"}${formatted}`;
}

export interface ObservedLiveNavSummary {
  /** Sum of all converted live (non-paper) account NAVs in the selected currency, or null if none converted. */
  readonly total: string | null;
  /** Number of live accounts successfully included in `total`. */
  readonly included: number;
  /** Total number of eligible live (non-paper) accounts in the book. */
  readonly eligible: number;
  /** Count of live accounts with known/stale NAV whose FX conversion to `target` was unavailable. */
  readonly fxUnavailableCount: number;
  /** True when at least one included account NAV is stale. */
  readonly hasStale: boolean;
}

function isPaperAccount(row: { readonly target_id: string; readonly account_ref: string }): boolean {
  const ref = row.account_ref.trim();
  return /(?:^|[/_\s-])paper(?:$|[/_\s-])/i.test(row.target_id)
    || /^DU\d+$/i.test(ref)
    || /^paper$/i.test(ref);
}

/**
 * Sum all observed live (non-paper) account NAVs into the selected display currency
 * using the same fail-closed converter (`convertOverviewAmount`). Used when the server
 * aggregate is unavailable/partial so known balances still surface alongside explicit
 * partial-coverage counts rather than collapsing to `0/?`.
 */
export function observedLivePortfolioNav(
  rows: readonly {
    readonly target_id: string;
    readonly platform?: string;
    readonly account_ref: string;
    readonly account_suffix?: string;
    readonly nav:
      | { readonly status: "unknown" }
      | { readonly status: "known" | "stale"; readonly amount: string; readonly currency: string; readonly usd: string | null };
  }[],
  target: DisplayCurrency,
  usdRates: Readonly<Record<string, string>>,
): ObservedLiveNavSummary {
  const liveRows = rows.filter(row => !isPaperAccount(row));
  const rank = (nav: typeof liveRows[number]["nav"]) => (nav.status === "known" ? 2 : nav.status === "stale" ? 1 : 0);
  const bestByKey = new Map<string, typeof liveRows[number]>();
  for (const row of liveRows) {
    const ref = row.account_ref.trim();
    const suffix = (row.account_suffix ?? "").trim().toUpperCase();
    const currency = row.nav.status === "unknown" ? "" : row.nav.currency.trim().toUpperCase();
    const key = /^[A-Z]\d{4,}$/i.test(ref)
      ? `${row.platform ?? ""}:${ref.toUpperCase()}`
      : suffix && currency
        ? `${row.platform ?? ""}:suffix:${suffix}:${currency}`
        : row.target_id;
    const prev = bestByKey.get(key);
    if (!prev || rank(row.nav) > rank(prev.nav)) {
      bestByKey.set(key, row);
    }
  }
  const dedupedRows = [...bestByKey.values()];
  let sum = 0;
  let included = 0;
  let fxUnavailableCount = 0;
  let hasStale = false;
  for (const row of dedupedRows) {
    if (row.nav.status === "unknown") continue;
    const conv = convertOverviewAmount(row.nav.amount, row.nav.currency, row.nav.usd, target, usdRates);
    const num = finiteDecimal(conv.value);
    if (num !== null) {
      sum += num;
      included += 1;
      if (row.nav.status === "stale") hasStale = true;
    } else {
      fxUnavailableCount += 1;
    }
  }
  return {
    total: included > 0 ? sum.toFixed(2) : null,
    included,
    eligible: dedupedRows.length,
    fxUnavailableCount,
    hasStale,
  };
}

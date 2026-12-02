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

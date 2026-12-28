/**
 * Conversion into the configured base currency with the reference rates from /api/overview-fx
 * (foreign -> USD multipliers, see overviewUsd.ts). A missing or malformed rate never becomes a guess.
 */
const DECIMAL_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function finiteDecimal(raw: string | null | undefined): number | null {
  if (typeof raw !== "string" || !DECIMAL_RE.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** An amount in the base currency, or null when no rate proves it. Any currency the FX read carries converts. */
export function convertToBase(amount: string, currency: string, base: string, usdRates: Readonly<Record<string, string>>): number | null {
  const value = finiteDecimal(amount);
  if (value === null || currency === base) return value;
  const toUsd = (code: string) => code === "USD" || code === "USDT" ? 1 : finiteDecimal(usdRates[code]);
  const from = toUsd(currency), to = toUsd(base);
  return from && to && from > 0 && to > 0 ? value * from / to : null;
}

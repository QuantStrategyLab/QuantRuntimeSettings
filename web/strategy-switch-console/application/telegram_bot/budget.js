// Assistant budgets: configuration parsing, cost estimate and the admission rule.
// Pure functions. Storage is in budget_store.js; the Worker enforces every cap, never the model.
import { DEFAULT_TIME_ZONE } from "./constants.js";

// Estimated USD per million input/output units for cheap_text and quality_text.
// Override with the AI_PRICE_* vars when gateway pricing changes.
const DEFAULTS = Object.freeze({
  priceSmall: [0.1, 0.5], priceLarge: [3, 15], dailyCap: 30, monthlyCapUsd: 15,
});

const positive = (value, fallback, max) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= max ? parsed : fallback;
};
function price(value, fallback) {
  const match = /^\s*(\d{1,4}(?:\.\d{1,4})?)\s*\/\s*(\d{1,4}(?:\.\d{1,4})?)\s*$/.exec(typeof value === "string" ? value : "");
  return match ? [Number(match[1]), Number(match[2])] : fallback;
}

/** Reads the optional budget vars. Invalid values fall back to the defaults. */
export function parseAssistantConfig(env) {
  return {
    prices: { small: price(env.AI_PRICE_SMALL, DEFAULTS.priceSmall), large: price(env.AI_PRICE_LARGE, DEFAULTS.priceLarge) },
    dailyCap: Math.floor(positive(env.AI_DAILY_QUESTION_CAP, DEFAULTS.dailyCap, 1000)),
    monthlyCapMicros: Math.round(positive(env.AI_MONTHLY_COST_CAP_USD, DEFAULTS.monthlyCapUsd, 10_000) * 1_000_000),
  };
}

/** Rough size of a text in model units (about 3 characters each; deliberately on the high side). */
export const estimateUnits = (chars) => Math.ceil(Math.max(0, chars) / 3);

/** Cost in micro-USD: USD per million units equals micro-USD per unit. Rounded up. */
export function costMicros(prices, inputUnits, outputUnits) {
  return Math.ceil(inputUnits * prices[0] + outputUnits * prices[1]);
}

function zoned(ms, timeZone) {
  let zone = timeZone;
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { zone = DEFAULT_TIME_ZONE; }
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

/** Calendar keys in the console time zone: the day and the month the budgets roll over on. */
export function budgetKeys(ms, timeZone) {
  const day = zoned(ms, timeZone);
  return { day, month: day.slice(0, 7) };
}

/**
 * state: { count, micros } already spent today and this month.
 * Returns null when a question may start, else the fixed-message code.
 */
export function admit(state, config) {
  if (state.count >= config.dailyCap) return "budget_day";
  if (state.micros >= config.monthlyCapMicros) return "budget_month";
  return null;
}

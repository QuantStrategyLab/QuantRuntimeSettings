// Assistant budgets: configuration parsing, cost estimate and the admission rule.
// Pure functions. Storage is in budget_store.js; the Worker enforces every cap, never the model.
import { DEFAULT_TIME_ZONE } from "./constants.js";

// Models are gateway aliases (the unified AI gateway maps them to vendor models), so a model change
// needs no code change. Prices are an estimate, not a bill: USD per million input/output units.
// Defaults: text-small = claude-haiku-5-5 at 0.10/0.50 (Coordinator-provided); text-large =
// claude-sonnet-5-5 at 3/15 (verify against the current Anthropic pricing page; not verified here).
// Override with the AI_PRICE_* vars when the gateway mapping or the prices change.
const DEFAULTS = Object.freeze({
  smallModel: "text-small", largeModel: "text-large",
  priceSmall: [0.1, 0.5], priceLarge: [3, 15], dailyCap: 30, monthlyCapUsd: 15,
});

const positive = (value, fallback, max) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= max ? parsed : fallback;
};
const model = (value, fallback) => (typeof value === "string" && /^[A-Za-z0-9._:/-]{1,80}$/.test(value.trim()) ? value.trim() : fallback);
function price(value, fallback) {
  const match = /^\s*(\d{1,4}(?:\.\d{1,4})?)\s*\/\s*(\d{1,4}(?:\.\d{1,4})?)\s*$/.exec(typeof value === "string" ? value : "");
  return match ? [Number(match[1]), Number(match[2])] : fallback;
}

/** Reads the optional budget vars. Invalid values fall back to the defaults. */
export function parseAssistantConfig(env) {
  return {
    smallModel: model(env.AI_MODEL_SMALL, DEFAULTS.smallModel),
    largeModel: model(env.AI_MODEL_LARGE, DEFAULTS.largeModel),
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

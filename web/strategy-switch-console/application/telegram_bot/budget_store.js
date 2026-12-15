// The only bot module that writes storage: two counters under one fixed key prefix in the
// console config namespace (day question count, month cost estimate). It imports nothing and
// never touches any other key. A read-modify-write race can undercount by one question for a
// single Owner. Accepted as is (Owner/Coordinator decision): the caps are cost guards, not accounting.
import { BUDGET_KEY_PREFIX } from "./constants.js";
import { budgetKeys } from "./budget.js";

const DAY_TTL_SECONDS = 3 * 86_400;
const MONTH_TTL_SECONDS = 40 * 86_400;

const namespace = (env) => {
  const store = env.STRATEGY_SWITCH_CONFIG;
  return store && typeof store.get === "function" && typeof store.put === "function" ? store : null;
};

export const budgetStoreAvailable = (env) => namespace(env) !== null;

async function readCounter(store, key, field) {
  const text = await store.get(key);
  if (text === null || text === undefined) return 0;
  const value = JSON.parse(text)?.[field];
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("budget counter invalid");
  return value;
}

/** Current spend, or null when storage is missing or unreadable (the caller then fails closed). */
export async function loadBudget(env, now, timeZone) {
  const store = namespace(env);
  if (!store) return null;
  const keys = budgetKeys(now, timeZone);
  const dayKey = `${BUDGET_KEY_PREFIX}day:${keys.day}`;
  const monthKey = `${BUDGET_KEY_PREFIX}month:${keys.month}`;
  try {
    const [count, micros] = await Promise.all([readCounter(store, dayKey, "n"), readCounter(store, monthKey, "micros")]);
    return { dayKey, monthKey, count, micros };
  } catch { return null; }
}

/** Counts the question before the model is called, so a crash cannot make it free. */
export async function reserveQuestion(env, state) {
  state.count += 1;
  await namespace(env).put(state.dayKey, JSON.stringify({ n: state.count }), { expirationTtl: DAY_TTL_SECONDS });
}

export async function addCost(env, state, micros) {
  state.micros += Math.max(0, Math.ceil(micros));
  await namespace(env).put(state.monthKey, JSON.stringify({ micros: state.micros }), { expirationTtl: MONTH_TTL_SECONDS });
}

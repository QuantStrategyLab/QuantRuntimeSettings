// Official closing balances of a trading program, kept per service for the result report.
import { validDate } from "../desk/n1.js";
import { resolveSession } from "../market_sessions/xnys_calendar.js";

const PREFIX = "pilot_closes:v1:";
const MAX_DAYS = 400;
const KEYS = ["date", "flow", "held", "start", "value"];
const TICKER = /^[A-Z][A-Z0-9.]{0,14}$/;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);

/** Optional value per holding. */
function validPositions(positions) {
  return object(positions) && Object.keys(positions).length <= 64
    && Object.entries(positions).every(([symbol, value]) => TICKER.test(symbol) && Number.isFinite(value) && value >= 0);
}

function validClose(row) {
  const { positions = {}, ...rest } = object(row) ? row : {};
  return Object.keys(rest).sort().join() === KEYS.join()
    && validDate(row.date) && validDate(row.start) && Number.isFinite(row.flow)
    && Number.isFinite(row.value) && row.value > 0
    && Array.isArray(row.held) && row.held.length <= 64 && new Set(row.held).size === row.held.length
    && row.held.every(symbol => typeof symbol === "string" && TICKER.test(symbol))
    && validPositions(positions);
}

/** Take the closes out of the summary. The status record stays free of balances, and a bad close never costs the status. */
export function splitCloses(body) {
  if (!object(body) || !object(body.services)) return { body, closes: [] };
  const closes = [];
  const services = Object.fromEntries(Object.entries(body.services).map(([service, status]) => {
    if (!object(status) || !Object.hasOwn(status, "close")) return [service, status];
    const { close, ...rest } = status;
    if (validClose(close)) closes.push([service, close]);
    return [service, rest];
  }));
  return { body: { ...body, services }, closes };
}

function parse(text) {
  if (!text) return null;
  const days = JSON.parse(text);
  if (!Array.isArray(days) || !days.length || !days.every(validClose)) throw new Error("pilot_closes_invalid");
  return days;
}

/** The new history text, or null when nothing changed. A new run starts a new history. */
function append(text, close) {
  let days;
  try { days = parse(text) ?? []; }
  catch { days = []; }
  if (days.some(day => day.start > close.start)) return null;
  const kept = days.filter(day => day.start === close.start && day.date !== close.date);
  const next = JSON.stringify([...kept, close].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_DAYS));
  return next === text ? null : next;
}

export async function closeUpdates(store, closes) {
  const updates = [];
  for (const [service, close] of closes) {
    const text = append(await store.get(PREFIX + service), close);
    if (text) updates.push([PREFIX + service, text]);
  }
  return updates;
}

/** The program's history in the shape of one account. `flow` counts all money movements since the start of the run. */
export async function programMembers(store, service) {
  const days = parse(await store.get(PREFIX + service));
  if (!days) return [];
  const records = days.flatMap((day, i) => {
    const amount = i ? Number((day.flow - days[i - 1].flow).toFixed(2)) : 0;
    return amount ? [{ source_ref: day.date, effective_date: day.date, amount: String(amount) }] : [];
  });
  return [{
    series: [{ currency: "USD", points: days.map(({ date, value }) =>
      ({ date, value, observed_at: resolveSession("XNYS", date).close_utc })) }],
    windows: [{ currency: "USD", coverage: "final", time_precision: "date",
      period_start: days[0].date, period_end: days.at(-1).date, records }],
    positions: days.map(({ date, held, positions }) => ({ observation_date: date, positions_complete: true,
      positions: held.map(symbol => ({ symbol, quantity: "1", currency: "USD", market_value: positions?.[symbol] ?? null })) })),
  }];
}

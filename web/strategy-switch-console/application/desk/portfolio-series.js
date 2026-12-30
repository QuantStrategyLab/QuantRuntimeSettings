import { ACCOUNT_FACTS_HISTORY_MAX_DAYS } from "../../account_facts.js";
import { normalizeMarketBenchmarkPoint, REPORT_SERIES } from "../../infrastructure/market_benchmark/market_benchmark.js";
import { completeIntervalFlows } from "../console_api/cashflow_performance.js";
import { resolveNextTradingDate, resolvePreviousTradingDate, resolveSession } from "../market_sessions/xnys_calendar.js";
import { addDays } from "./n1.js";

// Compared next to QQQ. Only QQQ, SPY and SHY can restart a report; a missing DIA or IWM just has no line.
const COMPARED = [["spy", "SPY"], ["dia", "DIA"], ["iwm", "IWM"]];
// Share of QQQ per loss limit: a fall of QQQ by 83% (2000 to 2002) keeps the loss within the limit,
// rounded down to 5%. The rest is SHY.
export const MIX_WEIGHTS = new Map([[0.15, 0.15], [0.20, 0.20], [0.25, 0.30], [0.30, 0.35], [0.35, 0.40], [0.40, 0.45]]);

// Only dedicated raw prices with verified corporate actions can supply total returns.
export function marketDays(points) {
  const days = new Map();
  for (const point of points) {
    const match = REPORT_SERIES.exec(point.series_id);
    if (!match) continue;
    let value;
    try { value = Number(normalizeMarketBenchmarkPoint(point, { report: true }).close); }
    catch { continue; }
    const date = point.observation_date;
    const day = days.get(date) ?? {};
    const field = match[1] === "raw" ? "close" : match[1];
    (day[field] ??= {})[match[2]] = value;
    days.set(date, day);
  }
  // The review assumes no action when an optional key is absent.
  for (const day of days.values()) {
    for (const symbol of Object.keys(day.close ?? {})) {
      if (!day.split?.[symbol] || day.dividend?.[symbol] === undefined) delete day.close[symbol];
    }
  }
  return days;
}

function accountHistory(member, now) {
  const points = new Map();
  const usd = member.failure ? null : member.series.find(series => series.currency === "USD");
  for (const point of usd?.points ?? []) {
    points.set(point.date, points.has(point.date) ? null : point);
  }
  const windows = (member.windows ?? []).filter(w => w.currency === "USD");
  const covered = new Set();
  const records = new Map();
  for (const window of windows) {
    if (window.coverage === "final") {
      for (let d = window.period_start; d <= window.period_end; d = addDays(d, 1)) covered.add(d);
    }
    for (const r of window.records) records.set(r.source_ref, r);
  }
  return { now, points, covered, records: [...records.values()], windows };
}

// Date-only statements book at close. Exact events follow the broker's balance timestamp.
function boundary(account, date) {
  const point = account.points.get(date);
  const close = resolveSession("XNYS", date).close_utc;
  return verified(point, Date.parse(close), account.now) ? point.observed_at : close;
}

function bookings(account, previous, date) {
  const dated = account.records.filter(r => r.effective_date > previous && r.effective_date <= date);
  let final = true;
  for (let d = addDays(previous, 1); d <= date; d = addDays(d, 1)) final &&= account.covered.has(d);
  if (!account.windows.some(w => !w.time_precision)) return { records: dated, known: final };
  const before = boundary(account, previous);
  const after = boundary(account, date);
  const overlaps = account.windows.some(w => !w.time_precision
    && Date.parse(w.period_end) > Date.parse(before)
    && Date.parse(w.period_start) < Date.parse(after));
  if (!overlaps) return { records: dated, known: final };
  const exact = completeIntervalFlows(account.windows, "USD", before, after);
  const observed = exact ?? account.records.filter(r => Date.parse(r.effective_at) > Date.parse(before)
    && Date.parse(r.effective_at) <= Date.parse(after));
  return { records: [...dated, ...observed], known: exact !== null && !dated.length };
}

function sessionFlows(accounts, previous, date) {
  if (!previous || !accounts.length) return { flow: null, deposit: null, withdrawal: null };
  const legs = accounts.map(a => bookings(a, previous, date));
  const amounts = legs.flatMap(leg => leg.records.map(r => Number(r.amount)));
  const deposit = amounts.filter(n => n > 0).reduce((a, b) => a + b, 0);
  const withdrawal = -amounts.filter(n => n < 0).reduce((a, b) => a + b, 0);
  const known = legs.every(leg => leg.known);
  return { flow: known ? deposit - withdrawal : null,
    deposit: known || deposit ? deposit : null, withdrawal: known || withdrawal ? withdrawal : null };
}

// An unpriced sleeve can wait for its next quote only if no cash needs pricing.
function factor(state, day, symbol) {
  const price = day.close?.[symbol], shares = day.split?.[symbol], cash = day.dividend?.[symbol];
  const prior = state.prices[symbol];
  if (!price && shares && cash === 0 && day.flow === 0) {
    state.prices[symbol] = prior / shares;
    return 1;
  }
  state.prices[symbol] = price;
  const result = (price * shares + cash) / prior;
  return Number.isFinite(result) && result > 0 ? result : null;
}

function invest(prior, factor, flow) {
  if (!prior || !factor || flow === null) return null;
  const value = prior.value * factor + flow;
  return value > 0 && Number.isFinite(value) ? { value, index: prior.index * factor } : null;
}

// quarterly.history: reset after the month-end flow, add at target, redeem pro rata.
function mixStep(state, qqq, shy, day, weight) {
  const { mix, risk } = state;
  if (!mix || !qqq || !shy) return null;
  const end = risk * qqq + (mix.value - risk) * shy;
  const next = invest(mix, end / mix.value, day.flow);
  if (!next) return null;
  if (day.month_end) state.risk = next.value * weight;
  else if (day.flow < 0) state.risk *= qqq * next.value / end;
  else state.risk = risk * qqq + day.flow * weight;
  return next;
}

function advance(state, day, weight) {
  const qqq = factor(state, day, "QQQ"), shy = factor(state, day, "SHY");
  state.qqq = invest(state.qqq, qqq, day.flow);
  for (const [key, symbol] of COMPARED) state[key] = invest(state[key], factor(state, day, symbol), day.flow);
  state.mix = day.month_end && !(day.close?.QQQ && day.close?.SHY)
    ? null : mixStep(state, qqq, shy, day, weight);
  if (day.flow === null) return null;
  state.pending += day.flow;
  if (day.value === null) return state;
  if (!(day.value > state.pending && state.value > 0)) return null;
  state.index *= (day.value - state.pending) / state.value;
  state.peak = Math.max(state.peak, state.index);
  state.paid += state.pending;
  state.pending = 0;
  state.value = day.value;
  return Number.isFinite(state.index) ? state : null;
}

function initial(day, weight, start) {
  const base = symbol => day.close?.[symbol] ? { value: day.value, index: 1 } : null;
  if (!day || day.value <= 0 || (start && day.date !== start)) return null;
  return { start: day.date, value: day.value, pending: 0, prices: { ...day.close },
    index: 1, peak: 1, paid: day.value, qqq: base("QQQ"),
    ...Object.fromEntries(COMPARED.map(([key, symbol]) => [key, base(symbol)])),
    mix: weight && base("SHY") ? base("QQQ") : null, risk: day.value * weight };
}

function markFor(state, day, mix) {
  if (!mix || day.date === state.start) return null;
  const pp = Number(((state.index - mix.index) * 100).toFixed(10));
  return { dollars: day.value - mix.value, pp, verdict: pp >= 0 ? "ahead" : "behind" };
}

function pointFor(day, state, gap) {
  const { date, value, flow, deposit, withdrawal } = day;
  const { index = null, peak = null, paid } = state ?? {};
  const qqq = day.close?.QQQ && state?.qqq;
  const compared = Object.fromEntries(COMPARED.map(([key, symbol]) => [key, (day.close?.[symbol] && state?.[key]) || null]));
  const mix = day.close?.QQQ && day.close?.SHY && state?.mix;
  const linked_across_gap = Boolean(gap && state && date !== state.start);
  return { date, value, flow, deposit, withdrawal, linked_across_gap, index, peak,
    drawdown: state ? Number((1 - index / peak).toFixed(12)) : null, earned: state ? value - paid : null,
    qqq: qqq ?? null, ...compared, mix: mix ?? null, mark: markFor(state, day, mix) };
}

function verified(point, close, now) {
  const at = Date.parse(point?.observed_at);
  return at >= close && at <= now && Number.isFinite(point.value) && point.value >= 0;
}

function sessionDay(accounts, market, date, now) {
  const session = resolveSession("XNYS", date);
  if (!session.is_trading_day || session.blocks_eligibility) return null;
  const rows = accounts.map(a => a.points.get(date));
  const complete = rows.every(row => verified(row, Date.parse(session.close_utc), now));
  const prior = resolvePreviousTradingDate(date);
  const next = resolveNextTradingDate(date);
  return { date, prior, value: complete ? rows.reduce((sum, row) => sum + row.value, 0) : null,
    ...sessionFlows(accounts, prior, date), ...market.get(date),
    month_end: next?.slice(0, 7) > date.slice(0, 7),
    week_end: next && new Date(next).getUTCDay() <= new Date(date).getUTCDay() };
}

function history(accounts, market, now, end, start) {
  const sessions = [];
  if (!end || !accounts.length) return sessions;
  const from = start || addDays(end, 1 - ACCOUNT_FACTS_HISTORY_MAX_DAYS);
  const first = [...accounts[0].points.keys()].filter(d => d >= from).sort()[0];
  for (let date = first; date <= end; date = addDays(date, 1)) {
    const day = sessionDay(accounts, market, date, now);
    if (day && (sessions.length || day.value !== null)) sessions.push(day);
  }
  return sessions;
}

export function completeMarket(day, weight = true) {
  return day.close?.QQQ && day.close?.SPY && (!weight || day.close?.SHY);
}

function missingBenchmark(state, weight) {
  if (!state) return false;
  return !state.qqq || !state.spy || (weight && !state.mix);
}

// Rebuild on every read. Age a break against the requested session, then replay from the next close.
function canRestart(day, i, count, lost, state, weight) {
  return lost !== null && i > lost && count - 1 - lost >= 10 && day.value > 0
    && (!state || completeMarket(day, weight));
}

function linkedSeries(sessions, weight, start) {
  const points = [];
  let weekly = null, gaps = 0, restarts = 0, lost = null;
  let state = initial(sessions[0], weight, start);
  for (const [i, day] of sessions.entries()) {
    if (i && state) {
      state = advance(state, day, weight);
      if (!state) lost = i;
    }
    if (missingBenchmark(state, weight)) lost ??= i;
    if (day.value === null) continue;
    const gap = points.length > 0 && points.at(-1).date !== day.prior;
    if (gap) gaps++;
    if (canRestart(day, i, sessions.length, lost, state, weight)) {
      state = initial(day, weight);
      points.length = 0;
      weekly = null;
      lost = missingBenchmark(state, weight) ? i : null;
      restarts++;
    }
    const point = pointFor(day, state, gap);
    if (day.week_end) weekly = point.mark && { date: day.date, ...point.mark };
    points.push(point);
  }
  return { points, weekly, gaps, restarts };
}

export function portfolioSeries(members, market, { now, end, budget, start }) {
  const weight = MIX_WEIGHTS.get(budget) ?? null;
  const accounts = members.map(member => accountHistory(member, now));
  if (end && start < addDays(end, 1 - ACCOUNT_FACTS_HISTORY_MAX_DAYS)) start = null;
  const sessions = history(accounts, market, now, end, start);
  const series = linkedSeries(sessions, weight, start);
  const as_of = series.points.at(-1)?.date ?? null;
  const current = Boolean(as_of) && as_of === end;
  const booked = sessionFlows(accounts, resolvePreviousTradingDate(end), end);
  return { days: sessions.filter(day => day.value !== null), ...series, start: series.points[0]?.date ?? null,
    weight, as_of, current, booked };
}

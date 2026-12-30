import { ACCOUNT_FACTS_HISTORY_MAX_DAYS } from "../../account_facts.js";
import { pilotObservation } from "../../contracts/pilot-status.js";
import { resolveNextTradingDate, resolvePreviousTradingDate, resolvePriorCloseSession, resolveSession } from "../market_sessions/xnys_calendar.js";
import { programMembers } from "../pilot_status/closes.js";
import { PILOT_STATUS_PREFIX } from "../pilot_status/constants.js";
import { storedPilotStatus } from "../pilot_status/helpers.js";
import { portfolioReadDenied } from "../digest_portfolio_context/http.js";
import { accountHoldings, holdingGroups, holdingsOf, sumHoldings } from "./holdings.js";
import { factsRowFor, readConfig, readFactsModel } from "./accounts.js";
import { isPaperTarget, isPausedTarget, optionsForTargets, portfolioScope } from "./dormant.js";
import { DeskError, deskJson } from "./http.js";
import { addDays, n1Response, n1Route, readOnce, validDate } from "./n1.js";
import { readCohortHistories } from "./performance.js";
import { completeMarket, marketDays, MIX_WEIGHTS, portfolioSeries } from "./portfolio-series.js";

export function drawdownLevel({ stage, drawdown, dd_eff_current: budget }) {
  if (stage === "ended") return "ended";
  if (stage === "second") return "second stage (15% tier)";
  if (stage === "full" || drawdown >= budget) return "full";
  if (drawdown >= 2 * budget / 3) return "two thirds";
  if (drawdown >= budget / 3) return "one third";
  return "normal";
}

const STATEMENT_DELAY_MS = 90 * 60_000;

/** A program books a close from the official statement, shortly after the next session has opened. */
function officialEnd(end, now) {
  const next = resolveNextTradingDate(end);
  const open = next && Date.parse(resolveSession("XNYS", next).open_utc);
  return now < open + STATEMENT_DELAY_MS ? resolvePreviousTradingDate(end) : end;
}

async function pilotState(env, source, date, now) {
  const service = source.toLowerCase();
  const read = await readOnce(() => env.STRATEGY_SWITCH_CONFIG.get(PILOT_STATUS_PREFIX + service));
  const record = storedPilotStatus(service, read.value);
  const row = record?.status.portfolio;
  if (!row || !date || row.date > date || row.date < officialEnd(date, now) || !pilotObservation(record, null, new Date(now).toISOString()).available) {
    return { level: "unavailable", book: "unavailable", manual_trades: null };
  }
  return { level: drawdownLevel(row), book: row.book ?? "unavailable", manual_trades: row.date === date ? row.manual_trades : null };
}

/** The account of the live trading program, once that program has reported. */
export async function liveProgram(env, active) {
  const target = active.find(item => item.platform === "ibkr" && item.key === env.RUNTIME_CONTROL_PILOT_ACCOUNT_KEY);
  const read = target ? await readOnce(() => env.STRATEGY_SWITCH_CONFIG.get(PILOT_STATUS_PREFIX + "live")) : null;
  if (read && !read.ok) throw new Error("live program unread");
  return read?.value ? target : null;
}

function cohort(active, facts, { registry, program }) {
  const targets = [];
  for (const target of active) {
    const row = factsRowFor(facts.model, target);
    if (target.config.enabled === false || row?.aggregation_status === "duplicate") continue;
    if (["disabled", "not_under_management"].includes(row?.management_disposition)) continue;
    if (isPaperTarget(target, row) || row?.management_disposition === "paper") continue;
    // LIVE holds what the system trades. A pause of the live program keeps its account and its history.
    if (isPausedTarget(target, registry) && target !== program) continue;
    if (!row || row.aggregation_status !== "included") return null;
    targets.push(target);
  }
  return targets;
}

function fillsOn(executions, date) {
  if (!executions?.reports.some(r => r.period_status === "observed_report"
    && r.period.from <= date && date <= r.period.to)) return null;
  const rows = executions.records.filter(r => r.trade_date === date);
  if (rows.some(r => r.currency !== "USD" || Number(r.price) <= 0)) return null;
  return rows.map(r => ({ side: r.side, price: Number(r.price), qty: Math.abs(Number(r.quantity)),
    ...(r.commission_currency === "USD" && r.commission !== null ? { commission: Math.abs(Number(r.commission)) } : {}) }));
}

function reviewDay({ date, value, flow, month_end, close, volume, split, dividend }, members) {
  const day = { date, value, month_end, close, volume, split, dividend };
  if (flow !== null) day.flow = flow;
  const snapshots = members.map(m => m.positions.find(p => p.observation_date === date));
  if (snapshots.every(s => s?.positions_complete && Array.isArray(s.positions))) {
    day.held = [...new Set(snapshots.flatMap(s => s.positions.filter(p => Number(p.quantity) !== 0).map(p => p.symbol)))];
  }
  const fills = members.map(m => fillsOn(m.executions, date));
  if (fills.every(Array.isArray)) day.fills = fills.flat();
  return day;
}

function quarterly(source, budget, days, members) {
  let first = -1, last = -1, baseline = -1, candidate = -1;
  for (const [i, day] of days.entries()) {
    if (!completeMarket(day) || day.value <= 0) {
      candidate = -1;
      continue;
    }
    if (day.prior !== days[i - 1]?.date || day.flow === null) candidate = -1;
    if (!day.month_end) continue;
    baseline = i;
    if (candidate < 0) candidate = i;
    else { first = candidate; last = i; }
  }
  const closed = last < 0 ? days.slice(baseline, baseline + 1) : days.slice(first, last + 1);
  return { source, ...(budget ? { budget } : {}), days: closed.map(day => reviewDay(day, members)) };
}

function options(env, source, now, end) {
  const budget = Number(env[`PORTFOLIO_${source}_BUDGET`]);
  const start = env[`PORTFOLIO_${source}_START`];
  return { now, end, budget: MIX_WEIGHTS.has(budget) ? budget : null,
    start: !start || validDate(start) ? start : "invalid" };
}

async function liveMembers(env, deps, { active, registry, facts, end }, review) {
  const program = await readOnce(() => liveProgram(env, active));
  // An unread program may be a missing member, so the whole membership stays unknown.
  const targets = facts.ok && end && program.ok ? cohort(active, facts, { registry, program: program.value }) : null;
  const config = { value: { options: optionsForTargets(targets ?? []) } };
  const holdings = sumHoldings((targets ?? []).map(target => accountHoldings(factsRowFor(facts.model, target), holdingGroups(env))));
  return { count: targets?.length ?? null, holdings, members: await readCohortHistories(env, deps, { config, facts, report: true, review }) };
}

/** The program reports share counts, the stored closes of that day give the values. */
function programHoldings(member, market, groups) {
  const last = member?.positions.at(-1);
  if (!last?.shares) return null;
  const close = market.get(last.observation_date)?.close;
  const positions = Object.entries(last.shares).map(([symbol, quantity]) =>
    ({ symbol, quantity, currency: "USD", market_value: close?.[symbol] ? close[symbol] * quantity : null }));
  return holdingsOf({ positions, date: last.observation_date, currency: "USD", total: member.series[0].points.at(-1).value }, groups);
}

/** PAPER is the practice run of the trading program, not a sum over practice accounts with unrelated balances. */
async function paperMembers(env, { end, now, market }) {
  const read = await readOnce(() => programMembers(env.STRATEGY_SWITCH_CONFIG, "paper"));
  const members = read.ok ? read.value : [];
  const booked = members[0]?.series[0].points.some(point => point.date === end);
  return { count: read.ok ? members.length : null, holdings: programHoldings(members[0], market, holdingGroups(env)), members, end: end && !booked ? officialEnd(end, now) : end };
}

async function sourceReport(env, deps, inputs, source, review) {
  const { now, market } = inputs;
  const { count, members, holdings, end = inputs.end } = source === "PAPER"
    ? await paperMembers(env, inputs) : await liveMembers(env, deps, inputs, review);
  const params = options(env, source, now, end);
  const { days, ...series } = portfolioSeries(members, market, params);
  if (review) return quarterly(source, params.budget, days, members);
  const pilot = await pilotState(env, source, end, now);
  return { source, budget: params.budget, accounts: count, holdings, ...series, pilot };
}

async function reports(env, deps, { scope, facts, now, day, review, sources }) {
  const cutoff = day ? Math.min(now, Date.parse(day + "T22:00:00Z")) : now;
  const session = resolvePriorCloseSession(new Date(cutoff).toISOString());
  const end = session.is_trading_day ? session.trade_date : null;
  const from = end && addDays(end, 1 - ACCOUNT_FACTS_HISTORY_MAX_DAYS);
  const result = end && await readOnce(() => deps.reportMarket(env, from, end));
  const market = marketDays(result?.value?.ok === true ? result.value.points : []);
  const inputs = { active: scope.active, registry: scope.registry, facts: { ...facts, model: facts.fullActiveModel }, now, end, market };
  const data = await Promise.all(sources.map(source => sourceReport(env, deps, inputs, source, review)));
  return { session: end, currency: "USD", retention_days: ACCOUNT_FACTS_HISTORY_MAX_DAYS, portfolios: data };
}

export async function digestReport(env, deps, inputs) {
  const { session, portfolios: [live] } = await reports(env, deps, { ...inputs, sources: ["LIVE"] });
  const latest = live.points.at(-1);
  return { session, accounts: live.accounts, as_of: live.as_of, start: live.start, restarts: live.restarts,
    value: latest?.value ?? null, index: latest?.index ?? null, earned: latest?.earned ?? null,
    drawdown: latest?.drawdown ?? null, mix: latest?.mix?.index ?? null, weight: live.weight,
    ...live.pilot, deposit: live.booked?.deposit ?? null, withdrawal: live.booked?.withdrawal ?? null,
    weekly: live.weekly?.date === session ? live.weekly : null };
}

async function readReports(env, deps, sources, review = false) {
  const now = deps.now();
  const config = await readConfig(env, deps);
  const scope = portfolioScope(config, deps.runtimeTargets);
  const facts = await readFactsModel(env, deps, scope.activeConfig, now);
  return reports(env, deps, { scope, facts, now, sources, review });
}

export function deskPortfolioResponse(request, env, deps) {
  return n1Route(request, env, deps, async (url, _session, scope) => {
    if (url.search) throw new DeskError("invalid_query");
    return n1Response("portfolio", await readReports(scope, deps, ["LIVE", "PAPER"]), { now: deps.now() });
  });
}

export async function quarterlyResponse(request, env, deps) {
  if (request.method !== "GET") return deskJson({ error: "method_not_allowed" }, 405);
  const denied = portfolioReadDenied(request, env, "QUARTERLY_REVIEW_READ_TOKEN", "quarterly_review");
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const source = params.get("source");
  if (params.size !== 1 || !["LIVE", "PAPER"].includes(source)) return deskJson({ error: "invalid_source" }, 400);
  const result = await readOnce(() => readReports(env, deps, [source], true));
  if (!result.ok) return deskJson({ error: "review_unavailable" }, 503);
  return deskJson(result.value.portfolios[0]);
}

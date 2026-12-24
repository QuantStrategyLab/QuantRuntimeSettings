import { cashFlowInInterval } from "../desk/performance.js";
import { SUPPORTED_EXCHANGE, resolveSession } from "../market_sessions/xnys_calendar.js";

const DAY_MS = 86_400_000;

const dayMs = date => Date.parse(`${date}T00:00:00Z`);

function isSession(date) {
  const session = resolveSession(SUPPORTED_EXCHANGE, date);
  return session.session_state === "unknown" || session.is_trading_day === true;
}

function sortedPoints(member) {
  const byDate = new Map();
  for (const point of member.series[0].points) {
    if (typeof point?.date === "string" && Number.isFinite(point.value) && point.value > 0) byDate.set(point.date, point);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// The latest point at or before the date, within the account's own history.
function pointAt(points, date) {
  if (!points.length || date < points[0].date || date > points.at(-1).date) return null;
  return points.findLast(point => point.date <= date);
}

function flowBetween(flows, previous, current) {
  if (previous === current) return 0;
  let total = 0;
  for (const item of flows ?? []) {
    if (typeof item?.date !== "string" || !cashFlowInInterval(item, previous, current)) continue;
    total += item.type === "withdrawal" ? -Math.abs(item.amount) : Math.abs(item.amount);
  }
  return total;
}

/**
 * Index of the whole USD cohort, base 100. It ends on the last session that every current account
 * has reported, so one early account never stands in for the portfolio. An account that skips a
 * date keeps its previous value until its next observation. An account more than `maxGapDays`
 * behind the newest one no longer holds the others back.
 */
export function buildPortfolioCurve(members, flowsByTarget, maxGapDays) {
  const entries = members.map(member => ({ points: sortedPoints(member), flows: flowsByTarget[member.target_id] }))
    .filter(entry => entry.points.length);
  if (!entries.length) return null;
  const lastDates = entries.map(entry => entry.points.at(-1).date).sort();
  const newest = dayMs(lastDates.at(-1));
  const cutoff = lastDates.find(date => newest - dayMs(date) <= maxGapDays * DAY_MS);
  const allDates = [...new Set(entries.flatMap(entry => entry.points.map(point => point.date)))]
    .sort().filter((date, i) => date <= cutoff && (i === 0 || isSession(date)));

  const dates = [];
  const indexed = [];
  let level = 100;
  for (let i = 1; i < allDates.length; i += 1) {
    let start = 0;
    let end = 0;
    for (const { points, flows } of entries) {
      const previous = pointAt(points, allDates[i - 1]);
      const current = pointAt(points, allDates[i]);
      if (!previous || !current) continue;
      start += previous.value;
      end += current.value - flowBetween(flows, previous, current);
    }
    if (start <= 0) continue;
    if (!dates.length) {
      dates.push(allDates[i - 1]);
      indexed.push(level);
    }
    if (end > 0) level *= end / start;
    dates.push(allDates[i]);
    indexed.push(level);
  }
  return dates.length >= 2 ? { dates, indexed } : null;
}

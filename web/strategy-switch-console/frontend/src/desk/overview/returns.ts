/**
 * Pure return-period helpers for the Overview Hero (Daily, 30D/Monthly, YTD, Annualized).
 * Fail-closed: if the underlying series does not cover a period, returns null (shown as "—")
 * instead of extrapolating or fabricating a rate.
 */
import type { N1BookRow, N1Overview } from "../contract/n1";
import { toNumber } from "./model.ts";

export interface ReturnSummary {
  day: string | null;
  month30d: string | null;
  ytd: string | null;
  annualized: string | null;
  period: string | null;
}

const DAY_MS = 86_400_000;

function parseIsoDay(raw: string | null | undefined): number | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const ms = Date.parse(`${raw}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

function ratioFromIndexed(startVal: number, endVal: number): string | null {
  if (!(startVal > 0) || !Number.isFinite(endVal)) return null;
  return String((endVal - startVal) / startVal);
}

/**
 * Compute portfolio-level Daily / 30D / YTD / Annualized / Period returns from the
 * N1Overview payload without inventing missing windows.
 */
export function portfolioReturnSummary(data: N1Overview): ReturnSummary {
  const day = data.totals.day_change?.ratio ?? null;
  const curve = data.equity_curve.status === "unknown" ? null : data.equity_curve.value;
  if (!curve) {
    return { day, month30d: null, ytd: null, annualized: null, period: null };
  }

  const dates = curve.portfolio.dates;
  const values = curve.portfolio.indexed;
  const len = Math.min(dates.length, values.length);
  if (len < 2) {
    return { day, month30d: null, ytd: null, annualized: null, period: null };
  }

  const points: { date: string; ms: number; val: number }[] = [];
  for (let i = 0; i < len; i += 1) {
    const ms = parseIsoDay(dates[i]);
    const val = toNumber(values[i]);
    if (ms !== null && val !== null && val > 0) {
      points.push({ date: dates[i], ms, val });
    }
  }
  if (points.length < 2) {
    return { day, month30d: null, ytd: null, annualized: null, period: null };
  }

  const first = points[0];
  const last = points[points.length - 1];
  const period = ratioFromIndexed(first.val, last.val);

  // 30-day trailing return: only when stored history reaches at least 25 calendar days back.
  let month30d: string | null = null;
  const target30Ms = last.ms - 30 * DAY_MS;
  if (first.ms <= last.ms - 25 * DAY_MS) {
    let base = points[0];
    for (const pt of points) {
      if (pt.ms <= target30Ms) base = pt;
      else break;
    }
    month30d = ratioFromIndexed(base.val, last.val);
  }

  // Year-to-date return: only when history starts on or before Jan 10 of the latest year.
  let ytd: string | null = null;
  const latestYear = last.date.slice(0, 4);
  const yearStartMs = Date.parse(`${latestYear}-01-01T00:00:00Z`);
  if (first.ms <= yearStartMs + 10 * DAY_MS) {
    let base = points[0];
    for (const pt of points) {
      if (pt.ms <= yearStartMs) base = pt;
      else break;
    }
    if (base.ms < last.ms) {
      ytd = ratioFromIndexed(base.val, last.val);
    }
  }

  // Annualized return: only when stored history spans >= 90 calendar days.
  let annualized: string | null = null;
  const spanDays = (last.ms - first.ms) / DAY_MS;
  if (spanDays >= 90 && first.val > 0 && last.val > 0) {
    const cagr = Math.pow(last.val / first.val, 365.25 / spanDays) - 1;
    if (Number.isFinite(cagr)) annualized = String(cagr);
  }

  return { day, month30d, ytd, annualized, period };
}

/**
 * Compute single-account return summary from its day_change and 30-day sparkline.
 * YTD and Annualized stay null unless backed by full series (fail-closed).
 */
export function bookReturnSummary(row: N1BookRow): ReturnSummary {
  const day = row.day_change?.ratio ?? null;
  const vals = row.sparkline_30d.points
    .map(v => toNumber(v))
    .filter((v): v is number => v !== null && v > 0);
  const month30d = vals.length >= 2 ? ratioFromIndexed(vals[0], vals[vals.length - 1]) : null;
  return { day, month30d, ytd: null, annualized: null, period: month30d };
}

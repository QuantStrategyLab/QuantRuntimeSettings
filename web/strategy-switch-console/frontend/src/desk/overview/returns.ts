/**
 * Pure return-period helpers for the Overview Hero (Daily, 30D/Monthly, YTD, Annualized).
 * Fail-closed: raw NAV sparklines are never treated as cash-flow-qualified returns, and any
 * period without a qualified boundary observation returns null (rendered as "—").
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
const MAX_ANCHOR_GAP_DAYS = 5;
// Explicit allowlist of cash-flow-qualified portfolio return bases (fail closed on mixed/unadjusted/unknown).
const QUALIFIED_RETURN_BASES = new Set<string>(["native_ibkr_twr", "broker_native_twr"]);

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
 * N1Overview payload without inventing missing windows or substituting shorter spans.
 */
function validRatio(raw: string | null | undefined): string | null {
  if (raw == null || raw === "") return null;
  return toNumber(raw) !== null ? raw : null;
}

export function portfolioReturnSummary(data: N1Overview): ReturnSummary {
  const day = validRatio(data.totals?.day_change?.ratio);
  // Require an explicitly known, complete-coverage equity curve on a qualified TWR basis.
  if (
    data.equity_curve?.status !== "known"
    || data.equity_curve?.coverage?.state !== "complete"
  ) {
    return { day, month30d: null, ytd: null, annualized: null, period: null };
  }
  const curve = data.equity_curve.value;
  if (!curve || !QUALIFIED_RETURN_BASES.has(curve.return_basis)) {
    return { day, month30d: null, ytd: null, annualized: null, period: null };
  }

  const dates = curve.portfolio?.dates;
  const values = curve.portfolio?.indexed;
  if (!Array.isArray(dates) || !Array.isArray(values) || dates.length !== values.length || dates.length < 2) {
    return { day, month30d: null, ytd: null, annualized: null, period: null };
  }

  const points: { date: string; ms: number; val: number }[] = [];
  for (let i = 0; i < dates.length; i += 1) {
    const ms = parseIsoDay(dates[i]);
    const val = toNumber(values[i]);
    if (ms === null || val === null || val <= 0) {
      return { day, month30d: null, ytd: null, annualized: null, period: null };
    }
    // Fail closed on non-monotonic / unsorted observation dates rather than guessing anchors.
    if (points.length > 0 && ms <= points[points.length - 1].ms) {
      return { day, month30d: null, ytd: null, annualized: null, period: null };
    }
    points.push({ date: dates[i], ms, val });
  }

  const first = points[0];
  const last = points[points.length - 1];
  const period = ratioFromIndexed(first.val, last.val);

  // 30-day trailing return: require a real observation at or before T-30d,
  // anchored within MAX_ANCHOR_GAP_DAYS (5 calendar days) of the 30-day boundary.
  let month30d: string | null = null;
  const target30Ms = last.ms - 30 * DAY_MS;
  if (first.ms <= target30Ms) {
    let base: { ms: number; val: number } | null = null;
    for (const pt of points) {
      if (pt.ms <= target30Ms) base = pt;
      else break;
    }
    if (base && target30Ms - base.ms <= MAX_ANCHOR_GAP_DAYS * DAY_MS) {
      month30d = ratioFromIndexed(base.val, last.val);
    }
  }

  // Year-to-date return: require a boundary observation within MAX_ANCHOR_GAP_DAYS of Jan 1
  // (preferring the latest observation on/before Jan 1, or the first observation on/after Jan 1).
  let ytd: string | null = null;
  const latestYear = last.date.slice(0, 4);
  const yearStartMs = Date.parse(`${latestYear}-01-01T00:00:00Z`);
  if (first.ms <= yearStartMs + MAX_ANCHOR_GAP_DAYS * DAY_MS) {
    let base: { ms: number; val: number } | null = null;
    for (const pt of points) {
      if (pt.ms <= yearStartMs) {
        if (yearStartMs - pt.ms <= MAX_ANCHOR_GAP_DAYS * DAY_MS) base = pt;
      } else {
        if (!base && pt.ms - yearStartMs <= MAX_ANCHOR_GAP_DAYS * DAY_MS) base = pt;
        break;
      }
    }
    if (base && base.ms < last.ms) {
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
 * Single-account return summary: only surfaces the backend-qualified daily change ratio.
 * Raw 30-day NAV sparklines are not cash-flow-adjusted returns and therefore never populate
 * 30D, YTD, or annualized return figures (fail-closed).
 */
export function bookReturnSummary(row: N1BookRow): ReturnSummary {
  return {
    day: validRatio(row.day_change?.ratio),
    month30d: null,
    ytd: null,
    annualized: null,
    period: null,
  };
}

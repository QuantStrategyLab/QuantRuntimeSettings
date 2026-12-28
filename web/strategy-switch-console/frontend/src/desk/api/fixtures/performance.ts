import type { Performance } from "../../contract/types";
import { NOW, navPath } from "./shared.ts";

/** Synthetic weekly (Friday) observations, 2025-11-07 .. 2026-10-30. No real account or price data. */
export const PERF_DATES: string[] = Array.from({ length: 52 }, (_, i) =>
  new Date(Date.parse("2025-11-07T00:00:00Z") + i * 7 * 86400000).toISOString().slice(0, 10));

const portfolio = navPath(100, 131.4, PERF_DATES.length, 1.6, 0.3);
let peak = 0;
const drawdown = portfolio.map(value => {
  peak = Math.max(peak, Number(value));
  return (Number(value) / peak - 1).toFixed(4);
});
const ret = (Number(portfolio[portfolio.length - 1]) / Number(portfolio[0]) - 1).toFixed(4);
const mdd = String(Math.min(...drawdown.map(Number)).toFixed(4));
const known = <T,>(value: T) => ({ status: "known" as const, value, observed_at: "2026-11-02T14:26:00Z" });
const unknown = { status: "unknown" as const, reason: "never_read" as const };

export const ok = {
  ok: true,
  schema_version: "qsl.desk.performance.v1",
  generated_at: NOW,
  range: "1Y",
  scope: "all",
  history: { first_date: PERF_DATES[0], requested_from: PERF_DATES[0], truncated_by: null, retention_days: 3650 },
  return_basis: { kind: "mixed", per_target: {} },
  equity: {
    dates: PERF_DATES,
    portfolio_indexed: portfolio,
    benchmark: { id: null, label: null, indexed: [] },
    drawdown_ratio: drawdown,
    gap_dates: [],
  },
  risk: {
    return_ratio: known(ret), vs_benchmark_pts: unknown, volatility_ann_ratio: unknown, sharpe: unknown, sortino: unknown,
    max_drawdown_ratio: known(mdd), time_under_water_days: unknown, best_day_ratio: unknown, worst_day_ratio: unknown,
  },
  scorecard: [],
  contribution: { period: "1Y", unit: "pts_of_nav", rows: [] },
  monthly: { unit: "ratio", rows: [] },
} satisfies Performance;

/** Same data with the portfolio risk reads unknown, so the page computes its own stats. */
export const degraded = {
  ...ok,
  risk: { ...ok.risk, return_ratio: unknown, max_drawdown_ratio: unknown },
} satisfies Performance;

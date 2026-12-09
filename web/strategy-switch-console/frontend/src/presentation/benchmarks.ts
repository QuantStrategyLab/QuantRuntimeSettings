// Market benchmark series and geometry presentation helpers.
import { buildChartValueGeometry, DATE_RE, parseMoneyForChart, RETURN_INDEX_LEGEND } from "./charts.ts";
import type { AssetChartGeometry } from "./charts.ts";

export const MARKET_BENCHMARK_INCEPTION_DATE = "2026-10-09";

export const MARKET_BENCHMARK_TIMEZONE = "Asia/Shanghai";

export function shanghaiCalendarDate(instant: number | Date | string | null | undefined): string | null {
  const ms = typeof instant === "number" ? instant
    : instant instanceof Date ? instant.getTime()
      : typeof instant === "string" ? Date.parse(instant) : NaN;
  if (!Number.isFinite(ms)) return null;
  const formatted = new Intl.DateTimeFormat("en-CA", {
    timeZone: MARKET_BENCHMARK_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(ms);
  return DATE_RE.test(formatted) ? formatted : null;
}

export type MarketBenchmarkSeriesId = typeof RETURN_INDEX_LEGEND[number];

export type MarketBenchmarkPoint = {
  seriesId: MarketBenchmarkSeriesId;
  observationDate: string;
  close: string;
};

export function presentMarketBenchmarkSeries(
  stored: readonly MarketBenchmarkPoint[] | null | undefined,
  seriesId: MarketBenchmarkSeriesId,
) {
  const byDate = new Map<string, string | null>();
  const rows = Array.isArray(stored) ? stored : [];
  for (const point of rows) {
    if (!point || point.seriesId !== seriesId || !DATE_RE.test(point.observationDate)) continue;
    const value = parseMoneyForChart(point.close);
    if (value === null || value <= 0) continue;
    const previous = byDate.get(point.observationDate);
    if (previous === undefined) byDate.set(point.observationDate, point.close);
    else if (previous !== point.close) byDate.set(point.observationDate, null);
  }
  const points = [...byDate.entries()]
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([observationDate, close]) => ({ observationDate, close }));
  return {
    role: "market_benchmark" as const,
    seriesId,
    timezone: MARKET_BENCHMARK_TIMEZONE,
    inceptionDate: MARKET_BENCHMARK_INCEPTION_DATE,
    startDate: points[0]?.observationDate || MARKET_BENCHMARK_INCEPTION_DATE,
    storedHistory: points.length > 0,
    points,
  };
}

export function buildBenchmarkChartGeometry(
  points: Array<{ observationDate: string; close: string }>,
  width = 640,
  height = 220,
): AssetChartGeometry {
  return buildChartValueGeometry(points.map((point) => ({
    observation_date: point.observationDate,
    amount: point.close,
  })), width, height);
}

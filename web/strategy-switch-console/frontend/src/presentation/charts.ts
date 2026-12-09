// Chart ranges, asset history and chart geometry helpers.
import type { BinanceWalletHistoryPoint } from "../types";

export type ChartMode = "return" | "assets";

export type OverviewChartAccountCandidate = {
  id: string;
  brokerEnvironment: string | null;
  facts: {
    binding_status: string;
    identity_mismatch?: boolean;
    data_status: string;
    broker_environment?: string | null;
    account_scope?: string | null;
    balances: Array<{ currency: string; net_assets?: string | null }>;
  } | null;
};

export function defaultOverviewChartAccountId(accounts: OverviewChartAccountCandidate[]): string | null {
  return accounts.find((account) => {
    const facts = account.facts;
    if (account.brokerEnvironment === "paper" || !facts || facts.binding_status !== "bound"
        || facts.data_status !== "fresh" || facts.identity_mismatch === true
        || facts.broker_environment === "paper" || facts.account_scope === "paper") return false;
    return facts.balances.some((balance) => /^[A-Z0-9]{3,10}$/.test(balance.currency)
      && typeof balance.net_assets === "string" && balance.net_assets.length > 0);
  })?.id ?? null;
}

export function resolveOverviewChartAccount<T extends { id: string }>(
  accounts: T[],
  primaryAccountId: string,
  chartAccountId: string | null,
): T | null {
  if (primaryAccountId !== "all") return accounts.find((account) => account.id === primaryAccountId) ?? null;
  return accounts.find((account) => account.id === chartAccountId) ?? null;
}

export const RETURN_INDEX_LEGEND = ["标普500", "纳斯达克100", "道琼斯工业平均指数", "罗素2000"] as const;

export type OverviewFigures = {
  assets: null;
  cash: null;
  accountCount: number | null;
  annualReturn: null;
  maxDrawdown: null;
  riskPreference: string | null;
  series: null;
};

export function overviewFigures(accountCount: number | null, preferences: Array<string | null | undefined>): OverviewFigures {
  const known = preferences.filter((item): item is string => typeof item === "string" && item.length > 0);
  const unique = [...new Set(known)];
  const incomplete = preferences.some(item => typeof item !== "string" || item.length === 0);
  return {
    assets: null,
    cash: null,
    accountCount: typeof accountCount === "number" && Number.isFinite(accountCount) ? accountCount : null,
    annualReturn: null,
    maxDrawdown: null,
    riskPreference: !incomplete && unique.length === 1 ? unique[0] : null,
    series: null,
  };
}

export function chartUnavailable(mode: ChartMode): "暂无资产记录" | "暂不可用" {
  if (mode === "return") return "暂不可用";
  return "暂无资产记录";
}

export type ChartRange = "3m" | "6m" | "1y" | "3y" | "5y" | "10y" | "all";

export const CHART_RANGE_OPTIONS: Array<{ id: ChartRange; label: "3个月" | "半年" | "1年" | "3年" | "5年" | "10年" | "至今" }> = [
  { id: "3m", label: "3个月" },
  { id: "6m", label: "半年" },
  { id: "1y", label: "1年" },
  { id: "3y", label: "3年" },
  { id: "5y", label: "5年" },
  { id: "10y", label: "10年" },
  { id: "all", label: "至今" },
];

export const DEFAULT_CHART_RANGE: ChartRange = "1y";

const CHART_RANGE_DAYS: Record<Exclude<ChartRange, "all">, number> = {
  "3m": 92,
  "6m": 183,
  "1y": 366,
  "3y": 366 * 3,
  "5y": 366 * 5,
  "10y": 366 * 10,
};

export function chartRangeNote(range: ChartRange): { key: "暂无资产记录" | "{range}内暂无资产记录"; rangeLabel: "3个月" | "半年" | "1年" | "3年" | "5年" | "10年" | "至今" } {
  const option = CHART_RANGE_OPTIONS.find(item => item.id === range) || CHART_RANGE_OPTIONS[2];
  if (range === "all") return { key: "暂无资产记录", rangeLabel: option.label };
  return { key: "{range}内暂无资产记录", rangeLabel: option.label };
}

export function chartRangeEmptyNote(range: ChartRange): { key: "暂无资产记录" | "{range}内暂无资产记录"; rangeLabel: "3个月" | "半年" | "1年" | "3年" | "5年" | "10年" | "至今" } {
  return chartRangeNote(range);
}

export const RUNTIME_DAILY_TIMEZONE = "America/New_York";

export function runtimeBusinessDate(now: number | Date = Date.now()): string {
  const instant = typeof now === "number" ? now : now.getTime();
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: RUNTIME_DAILY_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

export type AssetHistoryPoint = {
  observation_date: string;
  observed_finished_at: string;
  currency: string;
  net_assets: string;
  total_cash: string | null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const MONEY_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

const CHART_VALUE_ABS_MAX = 1e12;

function utcDayMs(dateText: string): number | null {
  if (!DATE_RE.test(dateText)) return null;
  const ms = Date.parse(`${dateText}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === dateText ? ms : null;
}

function addUtcDays(dateText: string, delta: number): string | null {
  const ms = utcDayMs(dateText);
  if (ms === null) return null;
  return new Date(ms + delta * 86400000).toISOString().slice(0, 10);
}

export function runtimeDateBounds(now: number | Date = Date.now()): { min: string; max: string } {
  const max = runtimeBusinessDate(now);
  return { min: addUtcDays(max, -89)!, max };
}

export function runtimeDateSelectable(date: string, now: number | Date = Date.now()): boolean {
  const bounds = runtimeDateBounds(now);
  return utcDayMs(date) !== null && date >= bounds.min && date <= bounds.max;
}

export function parseMoneyForChart(value: string | null | undefined): number | null {
  if (typeof value !== "string" || !MONEY_RE.test(value)) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) > CHART_VALUE_ABS_MAX) return null;
  return n;
}

export function filterAssetHistoryByRange<T extends { observation_date: string }>(points: T[], range: ChartRange, now = Date.now()): T[] {
  if (!Array.isArray(points) || !points.length) return [];
  const sorted = [...points].filter((item) => item && DATE_RE.test(item.observation_date)).sort((a, b) => a.observation_date.localeCompare(b.observation_date));
  if (range === "all") return sorted;
  const days = CHART_RANGE_DAYS[range];
  const end = new Date(now).toISOString().slice(0, 10);
  const start = addUtcDays(end, -(days - 1));
  if (!start) return sorted;
  return sorted.filter((item) => item.observation_date >= start && item.observation_date <= end);
}

export type AssetHistoryCoverage = {
  firstDate: string;
  lastDate: string;
  days: number;
  shorterThanRange: boolean;
};

export function assetHistoryCoverage(points: ReadonlyArray<{ observation_date: string }>, range: ChartRange): AssetHistoryCoverage | null {
  if (!Array.isArray(points) || !points.length) return null;
  const dates = points.map((item) => item?.observation_date).filter((date): date is string => typeof date === "string" && utcDayMs(date) !== null).sort();
  if (!dates.length) return null;
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];
  const days = Math.round((utcDayMs(lastDate)! - utcDayMs(firstDate)!) / 86400000) + 1;
  const shorterThanRange = range === "all" ? true : days < CHART_RANGE_DAYS[range];
  return { firstDate, lastDate, days, shorterThanRange };
}

export type AssetChartGeometry = {
  width: number;
  height: number;
  segments: string[];
  dots: Array<{ x: number; y: number; date: string; amount: string }>;
  minLabel: string | null;
  maxLabel: string | null;
};

function buildChartValueGeometry(points: Array<{ observation_date: string; amount: string; break_before?: boolean }>, width = 640, height = 220): AssetChartGeometry {
  const usable: Array<{ observation_date: string; amount: string; value: number; day: number; break_before?: boolean }> = [];
  for (const point of points) {
    const value = parseMoneyForChart(point.amount);
    const day = utcDayMs(point.observation_date);
    if (value !== null && day !== null) usable.push({ ...point, value, day });
  }
  if (!usable.length) {
    return { width, height, segments: [], dots: [], minLabel: null, maxLabel: null };
  }
  const padX = 16;
  const padY = 18;
  const minX = usable[0].day;
  const maxX = usable[usable.length - 1].day;
  const values = usable.map((item) => item.value);
  let minY = Math.min(...values);
  let maxY = Math.max(...values);
  if (minY === maxY) {
    minY -= 1;
    maxY += 1;
  }
  const spanX = Math.max(maxX - minX, 86400000);
  const spanY = maxY - minY;
  const xAt = (day: number) => padX + ((day - minX) / spanX) * (width - padX * 2);
  const yAt = (value: number) => height - padY - ((value - minY) / spanY) * (height - padY * 2);
  const dots = usable.map((item) => ({
    x: xAt(item.day),
    y: yAt(item.value),
    date: item.observation_date,
    amount: item.amount,
  }));
  const segments: string[] = [];
  let current: string[] = [];
  for (let index = 0; index < usable.length; index += 1) {
    const point = usable[index];
    const command = `${current.length ? "L" : "M"}${xAt(point.day).toFixed(2)} ${yAt(point.value).toFixed(2)}`;
    if (!current.length) current.push(command);
    else {
      const prev = usable[index - 1];
      const expected = addUtcDays(prev.observation_date, 1);
      if (expected === point.observation_date && !point.break_before) current.push(command);
      else {
        if (current.length >= 2) segments.push(current.join(" "));
        current = [`M${xAt(point.day).toFixed(2)} ${yAt(point.value).toFixed(2)}`];
      }
    }
  }
  if (current.length >= 2) segments.push(current.join(" "));
  return {
    width,
    height,
    segments,
    dots,
    minLabel: usable.reduce((best, item) => item.value <= (parseMoneyForChart(best) ?? Infinity) ? item.amount : best, usable[0].amount),
    maxLabel: usable.reduce((best, item) => item.value >= (parseMoneyForChart(best) ?? -Infinity) ? item.amount : best, usable[0].amount),
  };
}

export function buildAssetChartGeometry(
  points: Array<AssetHistoryPoint & { break_before?: boolean }>,
  width = 640,
  height = 220,
): AssetChartGeometry {
  return buildChartValueGeometry(points.map((point) => ({
    observation_date: point.observation_date,
    amount: point.net_assets,
    break_before: point.break_before,
  })), width, height);
}

export function buildBinanceWalletHistoryChartGeometry(
  points: BinanceWalletHistoryPoint[], width = 640, height = 220,
): AssetChartGeometry {
  return buildChartValueGeometry(points, width, height);
}

export { DATE_RE, MONEY_RE, addUtcDays, buildChartValueGeometry };

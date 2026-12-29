/**
 * Strict guard for `GET /api/desk/portfolio` (qsl.desk.portfolio.v2). Objects are closed, unknown
 * values are null, and a level or book this console does not know is a contract mismatch. Fields that
 * an older server does not send are optional.
 */
import type { PortfolioReport } from "../contract/portfolio";

type Check = (value: unknown) => boolean;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isNumber: Check = value => typeof value === "number" && Number.isFinite(value);
const isBool: Check = value => typeof value === "boolean";
const isCount: Check = value => Number.isInteger(value) && (value as number) >= 0;
const isFraction: Check = value => isNumber(value) && (value as number) > 0 && (value as number) <= 1;
const isDate: Check = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
const isInstant: Check = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value)
  && Number.isFinite(Date.parse(value));
const isCurrency: Check = value => typeof value === "string" && /^[A-Z]{3,4}$/.test(value);
const isText: Check = value => typeof value === "string" && value.length > 0;
const nullable = (check: Check): Check => value => value === null || check(value);
const oneOf = (...values: string[]): Check => value => values.includes(value as string);
const arrayOf = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const closed = (shape: Record<string, Check>, optional: Record<string, Check> = {}): Check => value => isObject(value)
  && Object.keys(value).every(key => key in shape || key in optional)
  && Object.entries(shape).every(([key, check]) => key in value && check(value[key]))
  && Object.entries(optional).every(([key, check]) => !(key in value) || check(value[key]));

export const isHoldings = nullable(closed({
  date: isDate, currency: isCurrency,
  groups: arrayOf(closed({ id: isText, label: isText, tone: oneOf("a", "b", "c", "open", "hatched"), value: isNumber })),
}));

const amount = nullable(isNumber);
const comparison = nullable(closed({ value: isNumber, index: isNumber }));
const mark = { dollars: isNumber, pp: isNumber, verdict: oneOf("ahead", "behind") };
const point = closed({
  date: isDate, value: isNumber, linked_across_gap: isBool, flow: amount, deposit: amount, withdrawal: amount,
  index: amount, peak: amount, drawdown: amount, earned: amount, qqq: comparison, spy: comparison, mix: comparison,
  mark: nullable(closed(mark)),
}, { dia: comparison, iwm: comparison });
const series = closed({
  source: oneOf("LIVE", "PAPER"), accounts: nullable(isCount), budget: nullable(isFraction), weight: nullable(isFraction),
  points: arrayOf(point), booked: nullable(closed({ flow: amount, deposit: amount, withdrawal: amount })),
  as_of: nullable(isDate), current: isBool, start: nullable(isDate), restarts: isCount, gaps: isCount,
  weekly: nullable(closed({ date: isDate, ...mark })),
  pilot: closed({
    level: oneOf("normal", "one third", "two thirds", "full", "second stage (15% tier)", "ended", "unavailable"),
    book: oneOf("full", "simplified", "unavailable"), manual_trades: nullable(isCount),
  }),
}, { holdings: isHoldings });
const report = closed({
  ok: value => value === true, schema_version: value => value === "qsl.desk.portfolio.v2", generated_at: isInstant,
  session: nullable(isDate), currency: isCurrency, retention_days: isCount, portfolios: arrayOf(series),
});

export function isPortfolio(value: unknown): value is PortfolioReport {
  if (!report(value)) return false;
  const sources = (value as PortfolioReport).portfolios.map(item => item.source);
  return new Set(sources).size === sources.length;
}

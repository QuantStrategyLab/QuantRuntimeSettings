// Currency conversion, aggregate asset series and return presentation helpers.
import { MARKET_BENCHMARK_INCEPTION_DATE } from "./benchmarks.ts";
import { addUtcDays, DATE_RE, MONEY_RE, parseMoneyForChart } from "./charts.ts";

function sumDecimalTexts(amounts: string[]): string {
  let scale = 0;
  const parsed = amounts.map((amount) => {
    const negative = amount.startsWith("-");
    const [integer, fraction = ""] = amount.replace(/^-/, "").split(".");
    scale = Math.max(scale, fraction.length);
    return { negative, integer, fraction };
  });
  const total = parsed.reduce((sum, value) => {
    const magnitude = BigInt(value.integer + value.fraction.padEnd(scale, "0"));
    return sum + (value.negative ? -magnitude : magnitude);
  }, 0n);
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(scale + 1, "0");
  const amount = scale
    ? `${negative ? "-" : ""}${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/\.?0+$/, "")
    : `${negative ? "-" : ""}${digits}`;
  return amount === "-" ? "0" : amount;
}

function multiplyDecimalTexts(left: string, right: string): string {
  const leftNegative = left.startsWith("-");
  const rightNegative = right.startsWith("-");
  const [leftInteger, leftFraction = ""] = left.replace(/^-/, "").split(".");
  const [rightInteger, rightFraction = ""] = right.replace(/^-/, "").split(".");
  const scale = leftFraction.length + rightFraction.length;
  const product = BigInt(leftInteger + leftFraction) * BigInt(rightInteger + rightFraction);
  const negative = leftNegative !== rightNegative;
  const digits = product.toString().padStart(scale + 1, "0");
  const amount = scale
    ? `${negative ? "-" : ""}${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/\.?0+$/, "")
    : `${negative ? "-" : ""}${digits}`;
  if (amount === "-" || amount === "" || amount === "-0") return "0";
  return amount;
}

export const BUILTIN_USD_RATES: Readonly<Record<string, string>> = Object.freeze({
  USD: "1",
  USDT: "1",
});

export const OVERVIEW_USD_RATES: Readonly<Record<string, string>> = Object.freeze({});

export function overviewReportingCurrency(currency: string): string {
  if (currency === "USDT") return "USD";
  return currency;
}

export function amountToUsd(
  currency: string,
  amount: string,
  rates: Readonly<Record<string, string>> = {},
): string | null {
  if (typeof currency !== "string" || !/^[A-Z0-9]{3,10}$/.test(currency)) return null;
  if (typeof amount !== "string" || amount.length > 128 || !MONEY_RE.test(amount)) return null;
  const rate = Object.prototype.hasOwnProperty.call(rates, currency)
    ? rates[currency]
    : BUILTIN_USD_RATES[currency as keyof typeof BUILTIN_USD_RATES];
  if (typeof rate !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(rate)) return null;
  if (/^0+(?:\.0+)?$/.test(rate)) return null;
  return multiplyDecimalTexts(amount, rate);
}

export function sumAmountsToUsd(
  rows: Array<{ currency: string; amount: string }>,
  rates: Readonly<Record<string, string>> = {},
): { amount: string | null; omittedCurrencies: string[] } {
  const converted: string[] = [];
  const omitted = new Set<string>();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.currency !== "string" || typeof row.amount !== "string") continue;
    const usd = amountToUsd(row.currency, row.amount, rates);
    if (usd === null) {
      if (/^[A-Z0-9]{3,10}$/.test(row.currency) && MONEY_RE.test(row.amount) && row.amount.length <= 128) {
        omitted.add(row.currency);
      }
      continue;
    }
    converted.push(usd);
  }
  const omittedCurrencies = [...omitted].sort((a, b) => a.localeCompare(b));
  if (!converted.length) return { amount: null, omittedCurrencies };
  return { amount: sumDecimalTexts(converted), omittedCurrencies };
}

export type AggregateAssetPoint = {
  observation_date: string;
  net_assets: string;
  currency?: string;
  break_before?: boolean;
};

type AggregateAssetInputPoint = {
  observation_date: string;
  net_assets: string;
  currency?: string;
};

function aggregateCurrencyKey(accountCurrency: string | undefined, point: AggregateAssetInputPoint): string {
  if (typeof point.currency === "string" && /^[A-Z0-9]{3,10}$/.test(point.currency)) return point.currency;
  if (typeof accountCurrency === "string" && /^[A-Z0-9]{3,10}$/.test(accountCurrency)) return accountCurrency;
  return "";
}

export function buildAggregateAssetSeries(
  accounts: Array<{ id: string; currency?: string; points: AggregateAssetInputPoint[] }>,
  inceptionDate = MARKET_BENCHMARK_INCEPTION_DATE,
): {
  inceptionDate: string;
  points: AggregateAssetPoint[];
  byCurrency: Array<{ currency: string; points: AggregateAssetPoint[]; omittedPartialDateCount: number }>;
  omittedPartialDateCount: number;
  memberCount: number;
} {
  const members = (Array.isArray(accounts) ? accounts : []).map((account) => {
    const byCurrencyDate = new Map<string, Map<string, string | null>>();
    for (const point of account?.points || []) {
      if (!point || !DATE_RE.test(point.observation_date) || point.observation_date < inceptionDate) continue;
      if (parseMoneyForChart(point.net_assets) === null) continue;
      const currency = aggregateCurrencyKey(account?.currency, point);
      let byDate = byCurrencyDate.get(currency);
      if (!byDate) {
        byDate = new Map();
        byCurrencyDate.set(currency, byDate);
      }
      const previous = byDate.get(point.observation_date);
      if (previous === undefined) byDate.set(point.observation_date, point.net_assets);
      else if (previous !== point.net_assets) byDate.set(point.observation_date, null);
    }
    return { id: String(account?.id || ""), byCurrencyDate };
  }).filter((member) => [...member.byCurrencyDate.values()].some((byDate) => byDate.size > 0));
  const currencies = new Set<string>();
  for (const member of members) for (const currency of member.byCurrencyDate.keys()) currencies.add(currency);
  const byCurrency = [...currencies].sort().map((currency) => {
    const currencyMembers = members.filter((member) => (member.byCurrencyDate.get(currency)?.size || 0) > 0);
    const dates = new Set<string>();
    for (const member of currencyMembers) {
      for (const date of member.byCurrencyDate.get(currency)!.keys()) dates.add(date);
    }
    const points: AggregateAssetPoint[] = [];
    let omittedPartialDateCount = 0;
    let previousDate = "";
    let previousContributors = "";
    for (const observationDate of [...dates].sort()) {
      const amounts: string[] = [];
      const contributors: string[] = [];
      let omittedAccount = false;
      for (const member of currencyMembers) {
        const amount = member.byCurrencyDate.get(currency)!.get(observationDate);
        if (typeof amount !== "string") {
          omittedAccount = true;
          continue;
        }
        amounts.push(amount);
        contributors.push(member.id);
      }
      if (!amounts.length) continue;
      if (omittedAccount) omittedPartialDateCount += 1;
      const contributorKey = contributors.join("\n");
      const consecutive = previousDate !== "" && addUtcDays(previousDate, 1) === observationDate;
      const break_before = previousDate !== "" && (!consecutive || contributorKey !== previousContributors);
      points.push({
        observation_date: observationDate,
        net_assets: sumDecimalTexts(amounts),
        break_before,
        ...(currency ? { currency } : {}),
      });
      previousDate = observationDate;
      previousContributors = contributorKey;
    }
    return { currency, points, omittedPartialDateCount };
  });
  const single = byCurrency.length === 1 ? byCurrency[0] : null;
  return {
    inceptionDate,
    points: single ? single.points : [],
    byCurrency,
    omittedPartialDateCount: single
      ? single.omittedPartialDateCount
      : byCurrency.reduce((sum, item) => sum + item.omittedPartialDateCount, 0),
    memberCount: members.length,
  };
}

export type QualifiedPeriodReturn = {
  currency: string;
  periodFrom: string;
  periodTo: string;
  sourceValue: string;
};

export function readQualifiedPeriodReturn(
  platform: string,
  periodReturn: { status?: string; currency?: string; period?: { from?: string; to?: string }; source_value?: string; source_unit?: string } | null | undefined,
  revisionMatches: boolean,
): QualifiedPeriodReturn | null {
  if (!revisionMatches || platform !== "ibkr" || periodReturn?.status !== "available" || periodReturn.source_unit !== "percent") return null;
  const currency = periodReturn.currency;
  const sourceValue = periodReturn.source_value;
  const periodFrom = periodReturn.period?.from;
  const periodTo = periodReturn.period?.to;
  if (typeof currency !== "string" || typeof sourceValue !== "string" || typeof periodFrom !== "string" || typeof periodTo !== "string") return null;
  if (!/^[A-Z]{3}$/.test(currency) || !DATE_RE.test(periodFrom) || !DATE_RE.test(periodTo) || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(sourceValue)) return null;
  return { currency, periodFrom, periodTo, sourceValue };
}

export function presentAggregateReturn(entries: Array<{ included: boolean; qualified: QualifiedPeriodReturn | null }>): {
  status: "available";
  currency: string;
  periodFrom: string;
  periodTo: string;
  sourceValue: string;
  basis: "single_eligible_account";
} | { status: "unavailable"; reason: "no_qualified_record" | "incomplete" | "weighting_unqualified" } {
  const included = (entries || []).filter((entry) => entry?.included);
  const qualified = included.map((entry) => entry.qualified).filter((entry): entry is QualifiedPeriodReturn => Boolean(entry));
  if (!included.length || !qualified.length) return { status: "unavailable", reason: "no_qualified_record" };
  if (qualified.length < included.length) return { status: "unavailable", reason: "incomplete" };
  if (qualified.length === 1) return { status: "available", ...qualified[0], basis: "single_eligible_account" };
  return { status: "unavailable", reason: "weighting_unqualified" };
}

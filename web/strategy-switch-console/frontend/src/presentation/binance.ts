// Binance private-scope and wallet presentation helpers.
import type { BinancePrivateScopeAsset, BinancePrivateScopeDisplay } from "../types";

const BINANCE_SCOPE_MAX_ASSETS = 5000;

const BINANCE_SCOPE_MAX_DECIMAL_LENGTH = 128;

const BINANCE_SCOPE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const BINANCE_WALLET_VALUATION_MAX_AGE_MS = 36 * 60 * 60 * 1000;

const BINANCE_SCOPE_FUTURE_SKEW_MS = 60 * 1000;

function validBinanceScopeInstant(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , , offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return false;
  if (Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59) return false;
  if (offsetHourText && (Number(offsetHourText) > 23 || Number(offsetMinuteText) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}

function isZeroFixedDecimal(value: string): boolean {
  return /^0+(?:\.0+)?$/.test(value);
}

function validBinanceScopeAsset(value: unknown): value is BinancePrivateScopeAsset {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).sort().join(",") !== "asset,free,locked") return false;
  if (typeof row.asset !== "string" || !/^[\p{L}\p{N}]{1,20}$/u.test(row.asset)) return false;
  for (const field of ["free", "locked"] as const) {
    const amount = row[field];
    if (typeof amount !== "string" || amount.length > BINANCE_SCOPE_MAX_DECIMAL_LENGTH || !/^\d+(?:\.\d+)?$/.test(amount)) return false;
  }
  return !isZeroFixedDecimal(row.free as string) || !isZeroFixedDecimal(row.locked as string);
}

export function presentBinancePrivateScope(
  value: unknown,
  options: { admin: boolean; allAccounts: boolean; now?: number },
): BinancePrivateScopeDisplay | null {
  if (!options.admin || !options.allAccounts || !value || typeof value !== "object" || Array.isArray(value)) return null;
  const response = value as Record<string, unknown>;
  if (response.ok !== true || !response.report || typeof response.report !== "object" || Array.isArray(response.report)) return null;
  const report = response.report as Record<string, unknown>;
  if (report.platform !== "binance" || report.historical_difference_unresolved !== true || report.no_order !== true || report.execution_authority_granted !== false) return null;
  if (!validBinanceScopeInstant(report.observed_at) || !Array.isArray(report.assets) || report.assets.length > BINANCE_SCOPE_MAX_ASSETS) return null;
  const age = (options.now ?? Date.now()) - Date.parse(report.observed_at);
  if (age > BINANCE_SCOPE_MAX_AGE_MS || age < -BINANCE_SCOPE_FUTURE_SKEW_MS) return null;
  const seen = new Set<string>();
  const assets: BinancePrivateScopeAsset[] = [];
  for (const value of report.assets) {
    if (!validBinanceScopeAsset(value) || seen.has(value.asset)) return null;
    seen.add(value.asset);
    assets.push({ asset: value.asset, free: value.free, locked: value.locked });
  }
  return { observed_at: report.observed_at, assets };
}

export function presentBinanceWalletValuation(report: unknown, now = Date.now()): {
  amount: string;
  currency: "USDT";
  observed_at: string;
} | null {
  if (!report || typeof report !== "object" || Array.isArray(report)) return null;
  const facts = report as Record<string, unknown>;
  const valuation = facts.wallet_valuation;
  if (!valuation || typeof valuation !== "object" || Array.isArray(valuation)) return null;
  const summary = valuation as Record<string, unknown>;
  if (summary.status !== "available"
      || summary.currency !== "USDT"
      || summary.source !== "GET /sapi/v1/asset/wallet/balance"
      || summary.scope !== "provider_returned_wallet_rows"
      || typeof summary.amount !== "string"
      || !/^(?:0|[1-9]\d{0,29})(?:\.\d{0,29}[1-9])?(?![\s\S])/.test(summary.amount)
      || !Number.isInteger(summary.wallet_count) || (summary.wallet_count as number) < 1
      || (summary.wallet_count as number) > 32
      || typeof summary.observed_at !== "string" || !summary.observed_at.endsWith("Z")
      || !validBinanceScopeInstant(summary.observed_at)
      || !validBinanceScopeInstant(facts.observed_finished_at)) return null;
  const observed = Date.parse(summary.observed_at);
  const reportFinished = Date.parse(facts.observed_finished_at as string);
  const age = now - observed;
  if (observed > reportFinished || age > BINANCE_WALLET_VALUATION_MAX_AGE_MS
      || age < -BINANCE_SCOPE_FUTURE_SKEW_MS) return null;
  return { amount: summary.amount, currency: "USDT", observed_at: summary.observed_at };
}

export function presentBinanceWalletValuationForAccount(
  accountId: string,
  walletAccountId: string | null | undefined,
  report: unknown,
  now = Date.now(),
): { amount: string; currency: "USDT"; observed_at: string } | null {
  if (!walletAccountId || accountId !== walletAccountId) return null;
  return presentBinanceWalletValuation(report, now);
}

const BINANCE_WALLET_FAILURE_DETAILS: Record<string, string> = {
  wallet_read_failed: "钱包余额读取失败",
  wallet_response_invalid: "钱包返回资料无效",
  wallet_row_invalid: "钱包行资料未确认",
  wallet_duplicate_name: "钱包名称重复，估值无法确认",
  wallet_inactive_nonzero: "未启用钱包存在余额，估值待确认",
  wallet_balance_invalid: "钱包余额格式未确认",
};

export function binanceWalletStatusDetail(
  response: unknown,
  now = Date.now(),
): string {
  if (!response || typeof response !== "object" || Array.isArray(response)) return "钱包报告读取失败";
  const result = response as Record<string, unknown>;
  if (result.error) return "钱包报告读取失败";
  const reportStatus = result.report_status;
  const report = result.report;
  if (reportStatus === "missing") return "尚未取得钱包报告";
  if (reportStatus === "expired") return "钱包报告已过期";
  if (reportStatus === "unavailable") return "钱包报告读取失败";
  if (reportStatus !== "available" || !report || typeof report !== "object" || Array.isArray(report)) {
    return "钱包报告读取失败";
  }
  const facts = report as Record<string, unknown>;
  const valuation = facts.wallet_valuation;
  if (valuation && typeof valuation === "object" && !Array.isArray(valuation)) {
    const summary = valuation as Record<string, unknown>;
    if (summary.status === "unavailable") {
      return BINANCE_WALLET_FAILURE_DETAILS[String(summary.reason_code)] || "钱包估值原因待确认";
    }
    if (summary.status === "available") {
      const observedAt = typeof summary.observed_at === "string" && validBinanceScopeInstant(summary.observed_at)
        ? Date.parse(summary.observed_at) : NaN;
      if (Number.isFinite(observedAt) && now - observedAt > BINANCE_WALLET_VALUATION_MAX_AGE_MS) {
        return "钱包估值已过期";
      }
      return presentBinanceWalletValuation(report, now) ? "钱包估值已取得" : "钱包估值资料未确认";
    }
  }
  return "报告未包含钱包估值";
}

function roundedDecimalString(value: string, places: number): { display: string; nonzero: boolean } | null {
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
  if (!match) return null;
  const [, sign, integer, fraction = ""] = match;
  const nonzero = /[1-9]/.test(integer + fraction);
  const kept = fraction.padEnd(places, "0").slice(0, places);
  const shouldRoundUp = fraction.length > places && fraction[places] >= "5";
  const digits = `${integer}${kept}`.split("").map(Number);
  if (shouldRoundUp) {
    for (let index = digits.length - 1; index >= 0; index -= 1) {
      digits[index] += 1;
      if (digits[index] < 10) break;
      digits[index] = 0;
      if (index === 0) digits.unshift(1);
    }
  }
  const padded = digits.join("").padStart(places + 1, "0");
  const whole = padded.slice(0, -places);
  const decimal = places ? `.${padded.slice(-places)}` : "";
  const roundedToZero = !/[1-9]/.test(whole + decimal);
  return { display: `${sign === "-" && nonzero ? "-" : ""}${whole}${decimal}`, nonzero: nonzero && !roundedToZero };
}

export function formatBinanceWalletAmount(value: string): string {
  const rounded = roundedDecimalString(value, 2);
  if (!rounded) return value;
  if (rounded.nonzero) return rounded.display;
  if (/^-?0(?:\.0*)?$/.test(value)) return rounded.display;
  return value.startsWith("-") ? ">-0.01" : "<0.01";
}

export function formatBinanceNativeQuantity(value: string): string {
  const rounded = roundedDecimalString(value, 8);
  if (!rounded) return value;
  if (rounded.nonzero) return rounded.display.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  if (/^-?0(?:\.0*)?$/.test(value)) return rounded.display.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return value.startsWith("-") ? ">-0.00000001" : "<0.00000001";
}

export function scheduleBinancePrivateScopeExpiry(
  observedAt: unknown,
  onExpiry: () => void,
  now = Date.now(),
  timers: Pick<Window, "setTimeout" | "clearTimeout"> = window,
  maxAgeMs = BINANCE_SCOPE_MAX_AGE_MS,
): () => void {
  if (!validBinanceScopeInstant(observedAt)) return () => {};
  const expiresAfter = Date.parse(observedAt) + maxAgeMs + 1;
  const timer = timers.setTimeout(onExpiry, Math.max(0, expiresAfter - now));
  return () => timers.clearTimeout(timer);
}

export { BINANCE_SCOPE_FUTURE_SKEW_MS, BINANCE_WALLET_VALUATION_MAX_AGE_MS, validBinanceScopeInstant };

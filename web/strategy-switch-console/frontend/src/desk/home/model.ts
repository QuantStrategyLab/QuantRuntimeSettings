import { accountName as configuredAccountName } from "../../lib/displayNames";
/** Pure helpers for the single-page desk: names, ranges, curve slicing and tier mapping. */
import type { Language } from "../../lib/prefs";
import type { N1BookRow, N1EquitySeries, N1Overview } from "../contract/n1";
import type { CredentialItem } from "../contract/types";
import { displayName } from "../../../../display_names.js";
import {
  getPlatformDescriptor,
  isPlatformPaperAccountId,
  platformLabel as canonicalPlatformLabel,
  platformShortCode,
} from "../../../../platform_adapters.js";
import { bookGroup } from "../overview/BookGrid.tsx";

export type RiskTierId = "CAPITAL_PRESERVATION" | "BALANCED_COMPOUNDING" | "GROWTH_COMPOUNDING";

export const RISK_TIERS: readonly {
  id: RiskTierId;
  zh: string;
  en: string;
  budget: string;
  descZh: string;
  descEn: string;
}[] = [
  { id: "CAPITAL_PRESERVATION", zh: "保守", en: "Conservative", budget: "15%", descZh: "大部分放短债", descEn: "Mostly short Treasuries" },
  { id: "BALANCED_COMPOUNDING", zh: "平衡", en: "Balanced", budget: "30%", descZh: "默认档", descEn: "The default" },
  { id: "GROWTH_COMPOUNDING", zh: "进取", en: "Growth", budget: "50%", descZh: "全部投入组合", descEn: "Fully invested" },
];

export function tierById(id: string | null | undefined) {
  return RISK_TIERS.find(tier => tier.id === id) ?? null;
}


const LONGBRIDGE_SCOPES: Record<string, string> = {
  sg: "SG",
  hk: "HK",
  paper: "Paper",
  live: "Live",
};

const EXPLICIT_LIVE_SCOPES = new Set(["live", "main", "default", "spot"]);

/**
 * Single canonical account identifier for both card titles and the Account drawer,
 * dispatched by each platform's `identityStyle` from `platform_adapters.js`:
 * - account_id (IBKR): validated U/DU numeric broker ID (uppercase), "Paper", or explicit unavailable;
 *   raw slugs ("live-u...") and strategy aliases ("soxl", "tqqq") never pass through.
 * - region_or_env (LongBridge): normalized scope token ("SG" | "HK" | "Paper" | "Live"); unrecognized
 *   scopes stay empty rather than defaulting to "Live".
 * - live_or_paper / dormant (Schwab, Firstrade, Binance): explicit "Paper" or explicit live scopes
 *   ("Live"); unrecognized/masked inputs never default to "Live".
 */
export function accountIdentifier(
  row: Pick<N1BookRow, "platform" | "target_id" | "account_suffix" | "account_ref">,
  language: Language = "en",
): string {
  const descriptor = getPlatformDescriptor(row.platform);
  const ref = String(row.account_ref ?? "").trim();
  const suffix = String(row.account_suffix ?? "").trim();
  const alias = String(row.target_id ?? "").split("/")[1]?.trim() ?? "";

  if (descriptor?.identityStyle === "account_id") {
    if (/^(?:DU|U)\d+$/i.test(ref)) return ref.toUpperCase();
    if (/^paper$/i.test(ref)) return "Paper";
    if (ref.includes("不可用") || ref.toLowerCase().includes("unavailable")) return ref;
    if (ref.includes("•") && /^\d{4}$/.test(suffix)) return suffix;
    return "";
  }

  if (descriptor?.identityStyle === "region_or_env") {
    for (const candidate of [ref, alias]) {
      const normalized = LONGBRIDGE_SCOPES[candidate.toLowerCase()];
      if (normalized) return normalized;
    }
    if (ref.includes("•") && /^\d{4}$/.test(suffix)) return suffix;
    return "";
  }

  if (descriptor?.identityStyle === "live_or_paper" || descriptor?.identityStyle === "dormant") {
    if (/^paper$/i.test(ref) || /^paper$/i.test(alias)) return "Paper";
    if (EXPLICIT_LIVE_SCOPES.has(ref.toLowerCase()) || EXPLICIT_LIVE_SCOPES.has(alias.toLowerCase())) return "Live";
    if (ref.includes("•") && /^\d{4}$/.test(suffix)) return suffix;
    return "";
  }

  const configured = alias ? configuredAccountName(alias, row.platform, language === "zh" ? "zh-CN" : "en", "") : "";
  if (configured) return configured;
  if (ref && !ref.includes("•")) return ref;
  return "";
}

/**
 * Full canonical account display name:
 * - IBKR: `IBKR U18308207` (validated U/DU numeric ID)
 * - LongBridge: `LongBridge SG`, `LongBridge HK`, `LongBridge Paper`
 * - Other brokers: `Schwab Live`, `Firstrade Live`, `Binance Live`
 */
export function accountName(
  row: Pick<N1BookRow, "platform" | "target_id" | "platform_label" | "account_suffix" | "account_ref">,
  language: Language = "en",
): string {
  const descriptor = getPlatformDescriptor(row.platform);
  const label = descriptor ? descriptor.label : (String(row.platform_label ?? "").trim() || canonicalPlatformLabel(row.platform));
  const id = accountIdentifier(row, language);
  if (!id) return label;
  if (id.toLowerCase().startsWith(label.toLowerCase())) return id;
  if (id.includes("不可用") || id.toLowerCase().includes("unavailable")) return `${label} (${id})`;
  return `${label} ${id}`;
}

/** Strategy name in the UI language; the display-name map wins when it has an entry. */
export function strategyDisplayName(profile: string | null | undefined, fallback: string, language: Language): string {
  const key = String(profile ?? "").trim();
  if (!key) return fallback;
  const mapped = displayName("strategies", key, language === "zh" ? "zh" : "en", "", "");
  return mapped && mapped !== key ? mapped : fallback;
}

export function accountShort(row: Pick<N1BookRow, "platform">): string {
  return platformShortCode(row.platform);
}

export function isTrading(row: N1BookRow): boolean {
  return bookGroup(row) === "trading";
}

// A stale or fallback KV role cannot establish that a pilot is stopped.
export function switchRole(row: N1BookRow) {
  const stop = row.pilot_stop;
  if (stop === undefined || row.observation_role === "archived") return row.observation_role;
  if (!stop) return null;
  const expected = stop.reason === "resume" ? "active" : stop.reason;
  return row.observation_role === expected ? row.observation_role : null;
}

export function isAccountPaused(row: N1BookRow): boolean {
  return row.observation_role === "paused"
    || String(row.scheduler_state ?? "").toLowerCase() === "paused";
}

export function accountRunStateLabel(row: N1BookRow, zh: boolean): string {
  const stop = row.pilot_stop;
  if (stop === null) return zh ? "暂停未确认" : "Stop unconfirmed";
  if (stop) {
    const status = zh ? `持久化停止${stop.halted ? "已生效" : "已解除"} · 版本 ${stop.stop_revision}`
      : `Durable stop ${stop.halted ? "active" : "cleared"} · revision ${stop.stop_revision}`;
    return switchRole(row) ? status : `${zh ? "暂停未确认" : "Stop unconfirmed"} · ${status}`;
  }
  if (isTrading(row)) return zh ? "实盘运行" : "Live";
  return isAccountPaused(row) ? (zh ? "已暂停" : "Paused") : (zh ? "只读快照" : "Snapshot only");
}

export type RangeId = "1W" | "1M" | "3M" | "6M" | "1Y" | "3Y" | "5Y" | "10Y" | "ALL";

export const RANGES: readonly { id: RangeId; zh: string; en: string }[] = [
  { id: "1W", zh: "1 周", en: "1W" },
  { id: "1M", zh: "1 月", en: "1M" },
  { id: "3M", zh: "3 月", en: "3M" },
  { id: "6M", zh: "半年", en: "6M" },
  { id: "1Y", zh: "1 年", en: "1Y" },
  { id: "3Y", zh: "3 年", en: "3Y" },
  { id: "5Y", zh: "5 年", en: "5Y" },
  { id: "10Y", zh: "10 年", en: "10Y" },
  { id: "ALL", zh: "全部", en: "All" },
];

/** The performance read supports every range the client shows; 1W uses 1M then clips; 3Y/5Y/10Y use ALL then clip. */
export function requestRange(range: RangeId): "1M" | "3M" | "6M" | "YTD" | "1Y" | "ALL" {
  if (range === "1W") return "1M";
  if (range === "3Y" || range === "5Y" || range === "10Y") return "ALL";
  return range;
}

/** Calendar offset from the last observation; null keeps every point. */
export function rangeStart(range: RangeId, end: string): string | null {
  const endDate = new Date(`${end}T00:00:00Z`);
  if (!Number.isFinite(endDate.getTime())) return null;
  if (range === "ALL") return null;
  if (range === "1W") endDate.setUTCDate(endDate.getUTCDate() - 7);
  else if (range === "1Y") endDate.setUTCFullYear(endDate.getUTCFullYear() - 1);
  else if (range === "3Y") endDate.setUTCFullYear(endDate.getUTCFullYear() - 3);
  else if (range === "5Y") endDate.setUTCFullYear(endDate.getUTCFullYear() - 5);
  else if (range === "10Y") endDate.setUTCFullYear(endDate.getUTCFullYear() - 10);
  else if (range === "1M") endDate.setUTCMonth(endDate.getUTCMonth() - 1);
  else if (range === "3M") endDate.setUTCMonth(endDate.getUTCMonth() - 3);
  else if (range === "6M") endDate.setUTCMonth(endDate.getUTCMonth() - 6);
  return endDate.toISOString().slice(0, 10);
}

/** Observed peak-to-latest drawdown percentage (>= 0) from an indexed curve, or null when unavailable. */
export function observedDrawdownPercent(indexedValues: readonly (string | number)[] | null | undefined): number | null {
  if (!indexedValues || indexedValues.length < 2) return null;
  let peak = 0;
  let latest = NaN;
  for (const raw of indexedValues) {
    const val = Number(raw);
    if (!Number.isFinite(val) || val <= 0) continue;
    if (val > peak) peak = val;
    latest = val;
  }
  if (peak <= 0 || !Number.isFinite(latest)) return null;
  return Math.max(0, ((peak - latest) / peak) * 100);
}

/** Shared reference-FX tooltip copy for accounts converted into USD. */
export function fxConversionTitle(nativeText: string, zh: boolean): string {
  return zh
    ? `按实时参考汇率折算为美元 · 原币种 ${nativeText}`
    : `Converted to USD at reference FX · Native ${nativeText}`;
}

function isPaperAccountIdentity(row: N1BookRow): boolean {
  const ref = row.account_ref.trim();
  return /^paper$/i.test(ref)
    || isPlatformPaperAccountId(row.platform, ref)
    || row.target_id.trim().toLowerCase().endsWith("/paper");
}

export type AccountRoleKind = "managed" | "paper" | "observe";

/** Account classification used for fleet summaries (RunDrawer role counts). */
export function accountRoleBadge(row: N1BookRow, zh: boolean): { kind: AccountRoleKind; label: string } {
  if (isPaperAccountIdentity(row)) return { kind: "paper", label: zh ? "模拟账户" : "Paper" };
  if (isTrading(row)) return { kind: "managed", label: zh ? "量化托管" : "Managed" };
  return { kind: "observe", label: zh ? "只读观测" : "Observe-only" };
}

export type AccountDisplayBadgeKind = "paper" | "cash" | "margin";

/**
 * Concise row badge for AccountsList / AccountDrawer:
 * - Highlights paper accounts (`模拟账户`), and otherwise displays only
 *   broker API-verified cash/margin account types (`现金` / `保证金`) when reported.
 */
export function accountDisplayBadge(row: N1BookRow, zh: boolean): { kind: AccountDisplayBadgeKind; label: string } | null {
  if (isPaperAccountIdentity(row)) return { kind: "paper", label: zh ? "模拟账户" : "Paper" };
  if (row.broker_account_type === "cash") return { kind: "cash", label: zh ? "现金" : "Cash" };
  if (row.broker_account_type === "margin") return { kind: "margin", label: zh ? "保证金" : "Margin" };
  return null;
}

/**
 * Exclude retired unobserved live rows from the displayed Hero account denominator
 * without altering the underlying BFF totals contract. Relies on the BFF N1 overview
 * contract where rawBook contains the full cohort counted by coverage.total /
 * observed_live.eligible, so guarding against > activeBookCount / > activeLiveCount
 * prevents double-subtraction if the backend later excludes retired rows itself.
 */
export function adjustTotalsForRetiredUnobserved(
  totals: N1Overview["totals"],
  rawBook: readonly N1BookRow[],
  isRetired: (platform: string) => boolean,
): N1Overview["totals"] {
  const retiredUnobservedLive = rawBook.filter(
    row => isRetired(row.platform) && !isPaperAccountIdentity(row) && row.nav.status === "unknown",
  ).length;
  if (retiredUnobservedLive <= 0) return totals;
  const activeBookCount = rawBook.length - retiredUnobservedLive;
  const liveBookCount = rawBook.filter(row => !isPaperAccountIdentity(row)).length;
  const activeLiveCount = liveBookCount - retiredUnobservedLive;
  const obs = totals.observed_live;
  return {
    ...totals,
    coverage: {
      ...totals.coverage,
      total: totals.coverage.total !== null && totals.coverage.total > activeBookCount
        ? Math.max(totals.coverage.included, totals.coverage.total - retiredUnobservedLive)
        : totals.coverage.total,
    },
    ...(obs ? {
      observed_live: {
        ...obs,
        eligible: obs.eligible > activeLiveCount
          ? Math.max(obs.included, obs.eligible - retiredUnobservedLive)
          : obs.eligible,
      },
    } : {}),
  };
}

export interface CurveWindow {
  dates: string[];
  values: number[];
  /** True when the stored history starts after the requested window. */
  clippedByHistory: boolean;
  historyStart: string;
}

/** Slice an indexed curve to the window; never extrapolate before the first observation. */
export function windowCurve(series: Pick<N1EquitySeries, "dates" | "portfolio_indexed">, range: RangeId): CurveWindow | null {
  const dates = series.dates ?? [];
  const values = (series.portfolio_indexed ?? []).map(Number);
  if (dates.length < 2 || dates.length !== values.length) return null;
  const historyStart = dates[0];
  const end = dates[dates.length - 1];
  const start = rangeStart(range, end) ?? historyStart;
  const firstIndex = Math.max(0, dates.findIndex(date => date >= start));
  const clippedByHistory = dates[firstIndex] > start;
  const base = values[firstIndex];
  if (!Number.isFinite(base) || base === 0) return null;
  return {
    dates: dates.slice(firstIndex),
    values: values.slice(firstIndex).map(value => (value / base) * 100),
    clippedByHistory,
    historyStart,
  };
}

/** "数据从 2026 年 5 月开始" from the first observation. */
export function historyStartText(iso: string, zh: boolean): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return iso;
  return zh
    ? `${date.getUTCFullYear()} 年 ${date.getUTCMonth() + 1} 月开始`
    : `${date.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })} ${date.getUTCFullYear()}`;
}

/** Credentials the home card lists: only those that need attention now. */
export function attentionCredentials(items: readonly CredentialItem[], generatedAt: string): CredentialItem[] {
  return items.filter(item => {
    if (!item.requires_action) return false;
    if (item.renewal?.mode === "auto" && !item.renewal.last_error) return false;
    if (item.phase === "expired") return true;
    if (item.phase !== "7" && item.phase !== "1") return false;
    const at = item.expiry.status === "known" ? Date.parse(item.expiry.at) : NaN;
    const read = Date.parse(generatedAt);
    if (!Number.isFinite(at) || !Number.isFinite(read)) return true;
    return Math.floor((at - read) / 86_400_000) <= 30;
  });
}

/** Applicable credentials whose expiry has never been read yet (never presented as healthy). */
export function unreadCredentials(items: readonly CredentialItem[]): CredentialItem[] {
  return items.filter(item => {
    const app = item.calendar?.applicability;
    if (app === "not_applicable" || app === "unsupported") return false;
    return item.phase === "unknown";
  });
}

/**
 * Shared fleet-mode fallback for TopBar and RunDrawer: only promotes `fleet_mode_summary`
 * when every cohort target is freshly observed in a single mode with a valid observation timestamp.
 */
export function resolvedFleetMode(
  ribbon: Pick<import("../contract/n1").N1Ribbon, "console_state" | "fleet_mode_summary"> | null | undefined,
): import("../contract/n1").N1Read<import("../contract/types").Mode> | null {
  if (!ribbon) return null;
  if (ribbon.console_state.mode.status === "known") return ribbon.console_state.mode;
  const fleet = ribbon.fleet_mode_summary;
  if (
    fleet?.status === "single_mode"
    && fleet.mode
    && fleet.observed_at
    && fleet.cohort_count > 0
    && fleet.observed_count === fleet.cohort_count
  ) {
    return {
      status: "known",
      value: fleet.mode,
      observed_at: fleet.observed_at,
      coverage: { state: "complete", included: fleet.observed_count, total: fleet.cohort_count, reasons: [] },
    };
  }
  return ribbon.console_state.mode;
}

/** The one sample-data marker text, shared by every surface that shows fixture-sourced data. */
export function sampleLabel(zh: boolean): string {
  return zh ? "示例数据 / Sample data" : "Sample data";
}

/** Shown wherever the credentials read failed or is not back yet: unknown is never "none" or zero. */
export function credentialsUnknownLabel(zh: boolean): string {
  return zh ? "凭据状态未知" : "Credential status unknown";
}

export type KnownSetting<T> = { status: "known"; value: T } | { status: "unknown" };

export interface AccountAdvancedSettings {
  reservedCashRatio: KnownSetting<string>;
  reservedCashFloor: KnownSetting<string>;
  brokerEnvironment: KnownSetting<string>;
  strategyProfile: KnownSetting<string>;
}

function readKnownSettingString(field: unknown): KnownSetting<string> {
  if (!field || typeof field !== "object" || Array.isArray(field)) return { status: "unknown" };
  const record = field as Record<string, unknown>;
  if (record.status !== "known") return { status: "unknown" };
  const raw = record.value;
  if (raw === null || raw === undefined) return { status: "unknown" };
  const text = String(raw).trim();
  return text ? { status: "known", value: text } : { status: "unknown" };
}

/** What each account's own settings say about its risk preference; an unreadable account allows nothing. */
export function readRiskSettings(results: ReadonlyArray<readonly [string, Record<string, any> | null]>) {
  const saved: Record<string, string> = {};
  const revision: Record<string, number> = {};
  const allowed: Record<string, boolean> = {};
  const identity: Record<string, Record<string, unknown>> = {};
  const settings: Record<string, AccountAdvancedSettings> = {};
  for (const [target, payload] of results) {
    if (!payload) continue;
    allowed[target] = payload.operations?.save_risk_preference === true;
    if (typeof payload.risk?.preference === "string") saved[target] = payload.risk.preference;
    if (Number.isSafeInteger(payload.risk?.revision)) revision[target] = payload.risk.revision;
    if (payload.identity && typeof payload.identity === "object") identity[target] = payload.identity;
    if (payload.effective && typeof payload.effective === "object" && !Array.isArray(payload.effective)) {
      settings[target] = {
        reservedCashRatio: readKnownSettingString(payload.effective.reserved_cash_ratio),
        reservedCashFloor: readKnownSettingString(payload.effective.reserved_cash_floor),
        brokerEnvironment: readKnownSettingString(payload.effective.broker_environment),
        strategyProfile: readKnownSettingString(payload.effective.strategy_profile),
      };
    }
  }
  return { saved, revision, allowed, identity, settings };
}

/** Approvals still pending on this page: unknown stays null, hidden-for-now items are not counted. */
export function pendingApprovals(needs: ReadonlyArray<{ id: string }> | null | undefined, hidden: ReadonlySet<string>): number | null {
  return needs === null || needs === undefined ? null : needs.filter(item => !hidden.has(item.id)).length;
}

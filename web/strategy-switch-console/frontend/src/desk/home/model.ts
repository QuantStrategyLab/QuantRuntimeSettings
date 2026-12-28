import { accountName as configuredAccountName } from "../../lib/displayNames";
/** Pure helpers shared by the areas: account names, roles, login tokens and saved settings. */
import type { N1BookRow } from "../contract/n1";
import type { CredentialItem } from "../contract/types";
import { displayName } from "../../../../display_names.js";
import {
  getPlatformDescriptor,
  isPlatformPaperAccountId,
  platformLabel as canonicalPlatformLabel,
} from "../../../../platform_adapters.js";

export type RiskTierId = "CAPITAL_PRESERVATION" | "BALANCED_COMPOUNDING" | "GROWTH_COMPOUNDING";

export const RISK_TIERS: readonly {
  id: RiskTierId;
  en: string;
  budget: string;
  /** Shown as a research level: the current strategy does not use it. */
  research?: boolean;
}[] = [
  { id: "CAPITAL_PRESERVATION", en: "Conservative", budget: "15%" },
  { id: "BALANCED_COMPOUNDING", en: "Balanced", budget: "30%" },
  { id: "GROWTH_COMPOUNDING", en: "Growth", budget: "50%", research: true },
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
 * - live_or_paper / dormant (Schwab, Firstrade): explicit "Paper" or explicit live scopes
 *   ("Live"); unrecognized/masked inputs never default to "Live".
 */
export function accountIdentifier(
  row: Pick<N1BookRow, "platform" | "target_id" | "account_suffix" | "account_ref">,
): string {
  const descriptor = getPlatformDescriptor(row.platform);
  const ref = String(row.account_ref ?? "").trim();
  const suffix = String(row.account_suffix ?? "").trim();
  const alias = String(row.target_id ?? "").split("/")[1]?.trim() ?? "";

  if (descriptor?.identityStyle === "account_id") {
    if (/^(?:DU|U)\d+$/i.test(ref)) return ref.toUpperCase();
    if (/^paper$/i.test(ref)) return "Paper";
    if (ref.toLowerCase().includes("unavailable")) return ref;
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

  const configured = alias ? configuredAccountName(alias, row.platform, "") : "";
  if (configured) return configured;
  if (ref && !ref.includes("•")) return ref;
  return "";
}

/**
 * Full canonical account display name:
 * - IBKR: `IBKR U18308207` (validated U/DU numeric ID)
 * - LongBridge: `LongBridge SG`, `LongBridge HK`, `LongBridge Paper`
 * - Other brokers: `Schwab Live`, `Firstrade Live`
 */
export function accountName(
  row: Pick<N1BookRow, "platform" | "target_id" | "platform_label" | "account_suffix" | "account_ref">,
): string {
  const descriptor = getPlatformDescriptor(row.platform);
  const label = descriptor ? descriptor.label : (String(row.platform_label ?? "").trim() || canonicalPlatformLabel(row.platform));
  const id = accountIdentifier(row);
  if (!id) return label;
  if (id.toLowerCase().startsWith(label.toLowerCase())) return id;
  if (id.toLowerCase().includes("unavailable")) return `${label} (${id})`;
  return `${label} ${id}`;
}

/** Strategy name in the UI language; the display-name map wins when it has an entry. */
export function strategyDisplayName(profile: string | null | undefined, fallback: string): string {
  const key = String(profile ?? "").trim();
  if (!key) return fallback;
  const mapped = displayName("strategies", key, "en", "", "");
  return mapped && mapped !== key ? mapped : fallback;
}

export type BookGroup = "trading" | "observe";

/** Explicit N1 evidence of observe-only or paused. Unknown values are never guessed into this group. */
export function bookGroup(row: N1BookRow): BookGroup {
  if (row.observation_role === "paused" || row.observation_role === "snapshot_only" || row.observation_role === "archived") return "observe";
  if (row.runtime_enabled === false) return "observe";
  const scheduler = String(row.scheduler_state ?? "").toLowerCase();
  if (scheduler === "paused" || scheduler === "not_applicable" || scheduler === "missing") return "observe";
  const extra = row as N1BookRow & { management_state?: string | null; observation_state?: string | null };
  const state = String(extra.management_state ?? extra.observation_state ?? "").toLowerCase();
  if (state === "snapshot_only" || state === "observe_only" || state === "paused" || state === "display_only") return "observe";
  return "trading";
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

export function accountRunStateLabel(row: N1BookRow): string {
  const stop = row.pilot_stop;
  if (stop === null) return "Stop unconfirmed";
  if (stop) {
    const status = `Durable stop ${stop.halted ? "active" : "cleared"} · revision ${stop.stop_revision}`;
    return switchRole(row) ? status : `Stop unconfirmed · ${status}`;
  }
  if (isTrading(row)) return "Live";
  return isAccountPaused(row) ? "Paused" : "Snapshot only";
}

function isPaperAccountIdentity(row: N1BookRow): boolean {
  const ref = row.account_ref.trim();
  return /^paper$/i.test(ref)
    || isPlatformPaperAccountId(row.platform, ref)
    || row.target_id.trim().toLowerCase().endsWith("/paper");
}

export type AccountRoleKind = "managed" | "paper" | "observe";

/** Account classification used for fleet summaries (RunDrawer role counts). */
export function accountRoleBadge(row: N1BookRow): { kind: AccountRoleKind; label: string } {
  if (isPaperAccountIdentity(row)) return { kind: "paper", label: "Paper" };
  if (isTrading(row)) return { kind: "managed", label: "Managed" };
  return { kind: "observe", label: "Observe-only" };
}

/** Credentials that raise a to-do: only those that need attention now. */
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
export function sampleLabel(): string {
  return "Sample data";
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

/**
 * Maps the Worker's `qsl.credential_calendar.v1` projection onto the single
 * page's credential cards. The calendar is an additive field on the same
 * credentials read; when it is absent, empty or malformed the legacy `items`
 * list stays authoritative.
 */
import type { Language } from "../../lib/prefs";
import type {
  CredentialCalendar, CredentialCalendarRecord, CredentialItem, CredentialPhase,
  Credentials,
} from "../contract/types";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { deskTranslate } from "../i18n/index.ts";
import { formatCredentialAt } from "../credentials/model.ts";
import { platformLabel } from "../../../../platform_adapters.js";

/** The desk has no 14-day bucket: a due_14d record stays visible in the 30-day band. */
const CALENDAR_TO_DESK_PHASE: Record<CredentialCalendarRecord["phase"], CredentialPhase> = {
  expired: "expired",
  due_7d: "7",
  due_14d: "30",
  due_30d: "30",
  not_due: "not_due",
  unknown: "unknown",
  not_applicable: "not_due",
  unsupported: "not_due",
};

const CALENDAR_PHASES = new Set<CredentialCalendarRecord["phase"]>([
  "expired", "due_7d", "due_14d", "due_30d", "not_due", "unknown", "not_applicable", "unsupported",
]);
const APPLICABILITIES = new Set(["applicable", "not_applicable", "unsupported", "undetermined"]);
const EVIDENCE_SOURCES = new Set(["operator_declared", "platform_metadata", "unobserved"]);

/** A dev-only breadcrumb: a bad additive block is dropped, never fatal. */
function devWarn(message: string): void {
  const meta = import.meta as ImportMeta & { env?: { DEV?: boolean } };
  if (meta.env?.DEV) console.warn(`[desk credentials] ${message}`);
}

function isRecord(value: unknown): value is CredentialCalendarRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.credential_id === "string" && record.credential_id.length > 0
    && typeof record.platform === "string"
    && typeof record.credential_type === "string"
    && APPLICABILITIES.has(String(record.applicability))
    && EVIDENCE_SOURCES.has(String(record.evidence_source))
    && CALENDAR_PHASES.has(record.phase as CredentialCalendarRecord["phase"])
    && (record.days_remaining === null || record.days_remaining === undefined
      || (Number.isInteger(record.days_remaining) && (record.days_remaining as number) >= 0));
}

/** The calendar when it is safe to render, otherwise null (the legacy read wins). */
export function usableCalendar(data: Credentials): CredentialCalendar | null {
  const calendar = data.credential_calendar;
  if (calendar === undefined || calendar === null) return null;
  if (typeof calendar !== "object" || !Array.isArray(calendar.records)) {
    devWarn("credential_calendar is not an object with records; falling back to items");
    return null;
  }
  if (calendar.records.length === 0) return null;
  if (!calendar.records.every(isRecord)) {
    devWarn("credential_calendar has a malformed record; falling back to items");
    return null;
  }
  return calendar;
}

/** A calendar record never invents an expiry it did not receive. */
function recordExpiry(record: CredentialCalendarRecord): CredentialItem["expiry"] {
  if (record.applicability === "not_applicable" || record.applicability === "unsupported") {
    return { status: "none" };
  }
  if (typeof record.expires_at === "string" && Number.isFinite(Date.parse(record.expires_at))) {
    return { status: "known", at: record.expires_at, source: "platform" };
  }
  return { status: "unknown", reason: record.evidence_source === "unobserved" ? "never_read" : "source_unavailable" };
}

/**
 * Healthy platform-verified OAuth refresh tokens (e.g., 7-day Schwab tokens rotated automatically
 * every ~3 days) stay calm only while:
 *   1. platform_verified === true and evidence_source === "platform_metadata"
 *   2. both record.observed_at and calendar.evaluated_at (when present) are fresh (<= 72h relative
 *      to the caller's server-clock nowIso, falling back to calendar.evaluated_at; never anchored
 *      to per-record record.evaluated_at)
 *   3. remaining lifetime exceeds half of limit_days (for a 7-day token: >= 4 days left, proving
 *      the token is still inside the fresh half of its rotation cycle; missing even one 3-day
 *      rotation drops it to <= 3 days and immediately surfaces operator alerts with 3+ days runway).
 * Never fabricates last_success_at without explicit backend rotation evidence.
 */
const AUTO_RENEWAL_MAX_OBSERVATION_AGE_MS = 72 * 60 * 60 * 1000;

/**
 * The legacy row and the calendar row carry different ids today. Match on the
 * stable credential id first, then on the one legacy row for that platform, so
 * runbook / links / renewal are never dropped just because ids differ.
 */
function baseItemFor(record: CredentialCalendarRecord, baseItems: readonly CredentialItem[]): CredentialItem | undefined {
  const stable = baseItems.find(item => item.credential_id === record.credential_id || item.id === record.credential_id);
  if (stable) return stable;
  const samePlatform = baseItems.filter(item => item.platform === record.platform);
  if (samePlatform.length === 1) return samePlatform[0];
  const kind = record.kind;
  return kind ? samePlatform.find(item => item.kind === kind) : undefined;
}

/** The registered credentials, as cards with their calendar facts attached. */
export function credentialItemsFromCalendar(
  calendar: CredentialCalendar,
  baseItems: readonly CredentialItem[] = [],
  nowIso?: string,
): CredentialItem[] {
  const calendarEvalIso = typeof calendar.evaluated_at === "string" ? calendar.evaluated_at : "";
  const refMs = Date.parse(nowIso ?? calendarEvalIso);
  const calendarEvalMs = calendarEvalIso ? Date.parse(calendarEvalIso) : NaN;
  const calendarFresh = Number.isFinite(refMs)
    && (!calendarEvalIso || (Number.isFinite(calendarEvalMs)
      && calendarEvalMs <= refMs + 60_000
      && refMs - calendarEvalMs <= AUTO_RENEWAL_MAX_OBSERVATION_AGE_MS));
  return calendar.records.map(record => {
    const base = baseItemFor(record, baseItems);
    const suppressed = record.applicability === "not_applicable" || record.applicability === "unsupported";
    const phase = CALENDAR_TO_DESK_PHASE[record.phase] ?? "unknown";
    const observedAtMs = typeof record.observed_at === "string" ? Date.parse(record.observed_at) : NaN;
    const observationFresh = calendarFresh
      && Number.isFinite(observedAtMs)
      && observedAtMs <= refMs + 60_000
      && refMs - observedAtMs <= AUTO_RENEWAL_MAX_OBSERVATION_AGE_MS;
    const halfLifeFloor = typeof record.limit_days === "number" && record.limit_days > 0
      ? Math.floor(record.limit_days / 2)
      : null;
    const autoRenewal = !base?.renewal
      && !suppressed
      && (record.kind === "oauth_refresh" || record.kind === "session")
      && record.platform_verified === true
      && record.evidence_source === "platform_metadata"
      && observationFresh
      && !record.investigation_required
      && (record.phase === "not_due" || record.phase === "due_30d" || record.phase === "due_14d" || record.phase === "due_7d")
      && halfLifeFloor !== null
      && typeof record.days_remaining === "number"
      && record.days_remaining > halfLifeFloor
      ? { mode: "auto" as const, last_success_at: null, last_error: null }
      : undefined;
    const renewal = base?.renewal ?? autoRenewal;
    return {
      id: record.credential_id,
      credential_id: record.credential_id,
      platform: record.platform,
      // Server-projected labels/kinds/limits are authoritative; the fallback is
      // a public platform name, never the internal type id.
      label: base?.label ?? record.label ?? (platformLabel(record.platform) || "Login token"),
      kind: base?.kind ?? record.kind ?? "other",
      expiry: recordExpiry(record),
      // An explicit null from the server (never expires) is a fact, not a gap.
      limit_days: record.limit_days !== undefined ? record.limit_days : (base?.limit_days ?? null),
      phase,
      requires_action: !suppressed && (phase === "30" || phase === "7" || phase === "1" || phase === "expired"),
      rotation: suppressed ? { supported: false, route: null } : (base?.rotation ?? { supported: false, route: null }),
      runbook: base?.runbook ?? null,
      last_rotated_at: base?.last_rotated_at ?? null,
      ...(base?.links ? { links: base.links } : {}),
      ...(renewal ? { renewal } : {}),
      calendar: {
        phase: record.phase,
        applicability: record.applicability,
        evidence_source: record.evidence_source,
        days_remaining: record.days_remaining,
        ...(record.suppression_reason !== undefined ? { suppression_reason: record.suppression_reason } : {}),
        ...(record.status_reason !== undefined ? { status_reason: record.status_reason } : {}),
      },
    };
  });
}

/** Cards to render: the multi-platform calendar when usable, otherwise the legacy items. */
export function effectiveCredentialItems(data: Credentials, nowIso?: string): CredentialItem[] {
  const calendar = usableCalendar(data);
  if (calendar) return credentialItemsFromCalendar(calendar, data.items, nowIso ?? data.generated_at);
  return data.items;
}

export type SuppressionReasonKey =
  | "credentials.calendar.reason.platform_dormant_under_v2"
  | "credentials.calendar.reason.no_automated_credential_api"
  | "credentials.calendar.reason.environment_disabled"
  | "credentials.calendar.reason.feature_not_provisioned"
  | "credentials.calendar.reason.other";

/** Plain words for a suppression reason; unknown reasons never render raw. */
export function suppressionReasonKey(reason: string | null | undefined): SuppressionReasonKey {
  switch (reason) {
    case "platform_dormant_under_v2": return "credentials.calendar.reason.platform_dormant_under_v2";
    case "no_automated_credential_api": return "credentials.calendar.reason.no_automated_credential_api";
    case "environment_disabled": return "credentials.calendar.reason.environment_disabled";
    case "feature_not_provisioned": return "credentials.calendar.reason.feature_not_provisioned";
    default: return "credentials.calendar.reason.other";
  }
}

export interface CalendarState {
  /** Quiet status line shown instead of expiry facts (no action needed / not readable). */
  note: string | null;
  /** Badge text replacing the day count. */
  label: string | null;
  tone: "none" | "unknown";
}

/** `not_applicable`, `unsupported` and unobserved records never look like a day count. */
export function calendarState(item: CredentialItem, t: DeskTranslate, language: Language): CalendarState | null {
  const calendar = item.calendar;
  if (!calendar) return null;
  if (calendar.applicability === "not_applicable") {
    const reason = suppressionReasonKey(calendar.suppression_reason);
    return { label: t("credentials.calendar.no_action"), note: t(reason as DeskKey), tone: "none" };
  }
  if (calendar.applicability === "unsupported") {
    const reason = suppressionReasonKey(calendar.suppression_reason);
    return { label: t("credentials.calendar.expiry_unavailable"), note: t(reason as DeskKey), tone: "unknown" };
  }
  if (calendar.evidence_source === "unobserved") {
    const at = item.expiry.status === "known" ? formatCredentialAt(item.expiry.at, language) : null;
    return { label: t("credentials.calendar.not_read"), note: at, tone: "unknown" };
  }
  return null;
}

export interface RenewalLine {
  tone: "ok" | "error";
  text: string;
  /** True when a failed automatic renewal should fall back to the manual links. */
  manual: boolean;
}

/** Automatic renewal is one quiet line; a failure is plain copy, never the raw server text. */
export function renewalLine(item: CredentialItem, t: DeskTranslate, language: Language, format?: (iso: string) => string): RenewalLine | null {
  const renewal = item.renewal;
  if (!renewal || renewal.mode !== "auto") return null;
  if (renewal.last_error) return { tone: "error", text: t("credentials.renewal.failed"), manual: true };
  const at = renewal.last_success_at ? (format ? format(renewal.last_success_at) : formatCredentialAt(renewal.last_success_at, language)) : null;
  return { tone: "ok", text: at ? t("credentials.renewal.auto", { at }) : t("credentials.renewal.auto_unknown"), manual: false };
}

/** True when the card must not offer a bar or any action. */
export function renewalHidesControls(item: CredentialItem, nowMs: number = Date.now()): boolean {
  const expired = item.phase === "expired"
    || (item.expiry.status === "known" && Date.parse(item.expiry.at) <= nowMs);
  return item.renewal?.mode === "auto" && !item.renewal.last_error && !expired;
}

/** Convenience for components that only hold a language. */
export function calendarText(language: Language, key: DeskKey, params?: Record<string, string | number>): string {
  return deskTranslate(language, key, params);
}

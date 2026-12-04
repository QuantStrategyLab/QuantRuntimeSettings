/**
 * Maps the Worker's `qsl.credential_calendar.v1` projection onto the round-1
 * credential cards. The calendar is an additive field on the same credentials
 * read; when it is absent the legacy `items` list stays authoritative.
 */
import type { Language } from "../../lib/prefs";
import type {
  CredentialCalendar, CredentialCalendarRecord, CredentialItem, CredentialKind, CredentialPhase,
  Credentials,
} from "../contract/types";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { formatCredentialAt } from "./model.ts";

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

const TYPE_LABEL: Record<string, string> = {
  ibkr_flex_token: "IBKR Flex",
  longbridge_live_access_token: "LongBridge SG",
  longbridge_paper_access_token_90d: "LongBridge HK",
  schwab_oauth_refresh_token: "Schwab",
  binance_api_key_dormant: "Binance",
  firstrade_session_credential: "Firstrade",
};

const TYPE_KIND: Record<string, CredentialKind> = {
  ibkr_flex_token: "flex_token",
  longbridge_live_access_token: "access_token",
  longbridge_paper_access_token_90d: "access_token",
  schwab_oauth_refresh_token: "oauth_refresh",
  binance_api_key_dormant: "api_key",
  firstrade_session_credential: "session",
};

const TYPE_LIMIT_DAYS: Record<string, number | null> = {
  ibkr_flex_token: 365,
  longbridge_live_access_token: 90,
  longbridge_paper_access_token_90d: 90,
  schwab_oauth_refresh_token: 7,
  binance_api_key_dormant: null,
  firstrade_session_credential: null,
};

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

/** The six registered credential types, as cards with their calendar facts attached. */
export function credentialItemsFromCalendar(
  calendar: CredentialCalendar,
  baseItems: readonly CredentialItem[] = [],
): CredentialItem[] {
  const baseById = new Map(baseItems.map(item => [item.id, item]));
  return calendar.records.map(record => {
    const base = baseById.get(record.credential_id);
    const suppressed = record.applicability === "not_applicable" || record.applicability === "unsupported";
    const phase = CALENDAR_TO_DESK_PHASE[record.phase] ?? "unknown";
    return {
      id: record.credential_id,
      platform: record.platform,
      label: base?.label ?? TYPE_LABEL[record.credential_type] ?? record.credential_type,
      kind: base?.kind ?? TYPE_KIND[record.credential_type] ?? "other",
      expiry: recordExpiry(record),
      limit_days: base?.limit_days ?? TYPE_LIMIT_DAYS[record.credential_type] ?? null,
      phase,
      requires_action: !suppressed && (phase === "30" || phase === "7" || phase === "1" || phase === "expired"),
      rotation: suppressed ? { supported: false, route: null } : (base?.rotation ?? { supported: false, route: null }),
      runbook: base?.runbook ?? null,
      last_rotated_at: base?.last_rotated_at ?? null,
      ...(base?.links ? { links: base.links } : {}),
      ...(base?.renewal ? { renewal: base.renewal } : {}),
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

/** Cards to render: the multi-platform calendar when present, otherwise the legacy items. */
export function effectiveCredentialItems(data: Credentials): CredentialItem[] {
  const calendar = data.credential_calendar;
  if (calendar && Array.isArray(calendar.records) && calendar.records.length > 0) {
    return credentialItemsFromCalendar(calendar, data.items);
  }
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

/** Automatic renewal is one quiet line; a failure is red and keeps the manual links. */
export function renewalLine(item: CredentialItem, t: DeskTranslate, language: Language): RenewalLine | null {
  const renewal = item.renewal;
  if (!renewal || renewal.mode !== "auto") return null;
  if (renewal.last_error) return { tone: "error", text: t("credentials.renewal.failed", { error: renewal.last_error }), manual: true };
  const at = renewal.last_success_at ? formatCredentialAt(renewal.last_success_at, language) : null;
  return { tone: "ok", text: at ? t("credentials.renewal.auto", { at }) : t("credentials.renewal.auto_unknown"), manual: false };
}

/** True when the card must not offer a bar or any action. */
export function renewalHidesControls(item: CredentialItem): boolean {
  return item.renewal?.mode === "auto" && !item.renewal.last_error;
}

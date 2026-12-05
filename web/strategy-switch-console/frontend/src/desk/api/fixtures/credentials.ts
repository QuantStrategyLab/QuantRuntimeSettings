import type { CredentialCalendar, CredentialCalendarRecord, CredentialItem, Credentials } from "../../contract/types";
import { NOW } from "./shared.ts";

const item = (value: CredentialItem): CredentialItem => value;

const RUNBOOK_IBKR = "https://github.com/QuantStrategyLab/QuantRuntimeSettings/blob/main/docs/credential-maintenance.zh-CN.md";

/** The six registered credential types, with the fixture renewal policy beside each card. */
const ITEMS: CredentialItem[] = [
  item({
    id: "cred_ibkr_flex_live_a1",
    platform: "ibkr",
    label: "IBKR Flex",
    kind: "flex_token",
    expiry: { status: "known", at: "2026-11-09T14:00:00Z", source: "platform" },
    limit_days: 365,
    phase: "7",
    requires_action: true,
    rotation: { supported: true, route: "/?page=health#credential-rotation" },
    runbook: RUNBOOK_IBKR,
    last_rotated_at: "2026-09-09T17:30:00Z",
    links: { broker_portal: "https://portal.interactivebrokers.com/" },
    renewal: { mode: "manual" },
  }),
  item({
    id: "cred_longbridge_paper_pilot_90d",
    platform: "longbridge",
    label: "LongBridge HK",
    kind: "access_token",
    expiry: { status: "known", at: "2026-11-05T00:00:00Z", source: "platform" },
    limit_days: 90,
    phase: "7",
    requires_action: true,
    rotation: { supported: false, route: null },
    runbook: null,
    last_rotated_at: "2026-10-20T00:00:00Z",
    links: { broker_portal: "https://open.longportapp.com/" },
    renewal: { mode: "auto", last_success_at: "2026-11-01T08:00:00Z", last_error: "token refresh failed" },
  }),
  item({
    id: "cred_longbridge_live_sg",
    platform: "longbridge",
    label: "LongBridge SG",
    kind: "access_token",
    expiry: { status: "known", at: "2026-12-02T00:00:00Z", source: "platform" },
    limit_days: 90,
    phase: "30",
    requires_action: true,
    rotation: { supported: false, route: null },
    runbook: null,
    last_rotated_at: "2026-11-02T00:00:00Z",
    links: { broker_portal: "https://open.longportapp.com/" },
    renewal: { mode: "auto", last_success_at: "2026-11-02T09:00:00Z", last_error: null },
  }),
  item({
    id: "cred_schwab_live_main",
    platform: "schwab",
    label: "Schwab",
    kind: "oauth_refresh",
    expiry: { status: "known", at: "2026-11-08T17:30:00Z", source: "platform" },
    limit_days: 7,
    phase: "7",
    requires_action: true,
    rotation: { supported: false, route: null },
    runbook: null,
    last_rotated_at: null,
    renewal: { mode: "auto", last_success_at: "2026-11-02T06:00:00Z", last_error: null },
  }),
  item({
    id: "cred_binance_live_dormant",
    platform: "binance",
    label: "Binance",
    kind: "api_key",
    expiry: { status: "none" },
    limit_days: null,
    phase: "not_due",
    requires_action: false,
    rotation: { supported: false, route: null },
    runbook: null,
    last_rotated_at: null,
    renewal: { mode: "none" },
  }),
  item({
    id: "cred_firstrade_live_main",
    platform: "firstrade",
    label: "Firstrade",
    kind: "session",
    expiry: { status: "none" },
    limit_days: null,
    phase: "not_due",
    requires_action: false,
    rotation: { supported: false, route: null },
    runbook: null,
    last_rotated_at: null,
    renewal: { mode: "manual" },
  }),
];

const record = (value: CredentialCalendarRecord): CredentialCalendarRecord => value;

const RECORDS: CredentialCalendarRecord[] = [
  record({
    credential_id: "cred_ibkr_flex_live_a1", platform: "ibkr", credential_type: "ibkr_flex_token",
    environment: "read_only", account_slot: "ibkr:live:a1", renewal_runbook_ref: "runbook:cred:ibkr-flex-token:v1",
    applicability: "applicable", evidence_source: "operator_declared", phase: "due_7d", days_remaining: 7,
    requires_action: true, reminder_suppressed: false, suppression_reason: null, status_reason: "credential_due_7d",
    expires_at: "2026-11-09T14:00:00Z", observed_at: "2026-11-02T14:32:07Z", evaluated_at: NOW,
  }),
  record({
    credential_id: "cred_longbridge_paper_pilot_90d", platform: "longbridge", credential_type: "longbridge_paper_access_token_90d",
    environment: "paper", account_slot: "longbridge:paper:pilot", renewal_runbook_ref: "runbook:cred:longbridge-paper-token-90d:v1",
    applicability: "applicable", evidence_source: "platform_metadata", phase: "due_7d", days_remaining: 3,
    requires_action: true, reminder_suppressed: false, suppression_reason: null, status_reason: "credential_due_7d",
    expires_at: "2026-11-05T00:00:00Z", observed_at: "2026-11-02T14:32:07Z", evaluated_at: NOW,
  }),
  record({
    credential_id: "cred_longbridge_live_sg", platform: "longbridge", credential_type: "longbridge_live_access_token",
    environment: "live", account_slot: "longbridge:live:sg", renewal_runbook_ref: "runbook:cred:longbridge-live-token:v1",
    applicability: "applicable", evidence_source: "platform_metadata", phase: "due_30d", days_remaining: 30,
    requires_action: true, reminder_suppressed: false, suppression_reason: null, status_reason: "credential_due_30d",
    expires_at: "2026-12-02T00:00:00Z", observed_at: "2026-11-02T14:32:07Z", evaluated_at: NOW,
  }),
  record({
    credential_id: "cred_schwab_live_main", platform: "schwab", credential_type: "schwab_oauth_refresh_token",
    environment: "live", account_slot: "schwab:live:main", renewal_runbook_ref: "runbook:cred:schwab-oauth-refresh:v1",
    applicability: "applicable", evidence_source: "platform_metadata", phase: "due_7d", days_remaining: 7,
    requires_action: true, reminder_suppressed: false, suppression_reason: null, status_reason: "credential_due_7d",
    expires_at: "2026-11-08T17:30:00Z", observed_at: "2026-11-02T14:32:07Z", evaluated_at: NOW,
  }),
  record({
    credential_id: "cred_binance_live_dormant", platform: "binance", credential_type: "binance_api_key_dormant",
    environment: "live", account_slot: "binance:live:dormant", renewal_runbook_ref: "runbook:cred:binance-dormant-review:v1",
    applicability: "not_applicable", evidence_source: "operator_declared", phase: "not_applicable", days_remaining: null,
    requires_action: false, reminder_suppressed: true, suppression_reason: "platform_dormant_under_v2",
    status_reason: "platform_dormant_under_v2", expires_at: null, observed_at: "2026-11-02T14:32:07Z", evaluated_at: NOW,
  }),
  record({
    credential_id: "cred_firstrade_live_main", platform: "firstrade", credential_type: "firstrade_session_credential",
    environment: "live", account_slot: "firstrade:live:main", renewal_runbook_ref: "runbook:cred:firstrade-manual-review:v1",
    applicability: "unsupported", evidence_source: "operator_declared", phase: "unsupported", days_remaining: null,
    requires_action: false, reminder_suppressed: true, suppression_reason: "no_automated_credential_api",
    status_reason: "no_automated_credential_api", expires_at: null, observed_at: "2026-11-02T14:32:07Z", evaluated_at: NOW,
  }),
];

const CALENDAR: CredentialCalendar = {
  schema_version: "qsl.credential_calendar.v1",
  projection_version: "c-sa-26-v1",
  evaluated_at: NOW,
  platforms_supported: ["schwab", "firstrade", "ibkr", "longbridge", "binance"],
  platforms_present: ["schwab", "firstrade", "ibkr", "longbridge", "binance"],
  counts: {
    total: 6, expired: 0, due_7d: 3, due_14d: 0, due_30d: 1, not_due: 0, unknown: 0,
    not_applicable: 1, unsupported: 1, action_required: 4, investigation_required: 0,
  },
  records: RECORDS,
};

export const ok = {
  ok: true,
  schema_version: "qsl.desk.credentials.v1",
  generated_at: NOW,
  items: ITEMS,
  credential_calendar: CALENDAR,
} satisfies Credentials;

const degradedItems = ITEMS.map(entry => {
  if (entry.id === "cred_schwab_live_main") {
    return { ...entry, expiry: { status: "unknown", reason: "read_failed" }, phase: "unknown", requires_action: false } as CredentialItem;
  }
  if (entry.id === "cred_longbridge_live_sg") {
    return { ...entry, expiry: { status: "unknown", reason: "source_unavailable" }, phase: "unknown", requires_action: false } as CredentialItem;
  }
  return entry;
});

const degradedRecords: CredentialCalendarRecord[] = RECORDS.map(entry => {
  if (entry.credential_id === "cred_schwab_live_main") {
    return { ...entry, evidence_source: "unobserved", phase: "unknown", days_remaining: null, requires_action: true, status_reason: "unobserved_credential", expires_at: null } as CredentialCalendarRecord;
  }
  if (entry.credential_id === "cred_longbridge_live_sg") {
    return { ...entry, phase: "unknown", days_remaining: null, requires_action: true, status_reason: "missing_expiry", expires_at: null } as CredentialCalendarRecord;
  }
  return entry;
});

export const degraded = {
  ...ok,
  items: degradedItems,
  credential_calendar: { ...CALENDAR, records: degradedRecords },
} satisfies Credentials;

export const empty = {
  ...ok,
  items: [],
  credential_calendar: {
    ...CALENDAR,
    platforms_present: [],
    counts: {
      total: 0, expired: 0, due_7d: 0, due_14d: 0, due_30d: 0, not_due: 0, unknown: 0,
      not_applicable: 0, unsupported: 0, action_required: 0, investigation_required: 0,
    },
    records: [],
  },
} satisfies Credentials;

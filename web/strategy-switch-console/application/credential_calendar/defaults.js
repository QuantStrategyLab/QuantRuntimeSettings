/**
 * Default C-SA-26 multi-platform projection used by the desk reads.
 *
 * Pure leaf module: it composes the registered credential universe with the one
 * stored IBKR record the desk can read today. It never reads a broker and never
 * turns an unobserved credential into a known expiry.
 */
import {
  CREDENTIAL_TYPE_KINDS,
  CREDENTIAL_TYPE_LABELS,
  REGISTERED_CREDENTIALS,
} from "./registry.js";
import { projectCredentialCalendar } from "./projector.js";

export function defaultCredentialCalendarProjection({ ibkrRecord = null, overrides = [], evaluatedAt } = {}) {
  const evalIso = evaluatedAt ?? new Date().toISOString();
  const byId = new Map((overrides || []).map((entry) => [entry.credential_id, entry]));
  const pickBase = (reg) => ({
    credential_id: reg.credential_id,
    platform: reg.platform,
    credential_type: reg.credential_type,
    account_slot: reg.account_slot,
    renewal_runbook_ref: reg.renewal_runbook_ref,
  });
  const ibkrOverride = ibkrRecord?.expires_at ? null : byId.get("cred_ibkr_flex_live_a1");
  const defaults = [
    ibkrOverride || {
      ...pickBase(REGISTERED_CREDENTIALS.cred_ibkr_flex_live_a1),
      environment: "read_only",
      applicability: "applicable",
      expires_at: ibkrRecord?.expires_at ?? null,
      observed_at: ibkrRecord?.expires_at ? evalIso : null,
      evaluated_at: evalIso,
      evidence_source: ibkrRecord?.expires_at ? "operator_declared" : "unobserved",
      metadata_revision: ibkrRecord?.metadata_revision ?? 0,
    },
    byId.get("cred_longbridge_paper_pilot_90d") || {
      ...pickBase(REGISTERED_CREDENTIALS.cred_longbridge_paper_pilot_90d),
      environment: "paper",
      applicability: "applicable",
      expires_at: null,
      observed_at: null,
      evaluated_at: evalIso,
      evidence_source: "unobserved",
      typed_metadata: { token_ttl_days: 90 },
    },
    byId.get("cred_longbridge_live_sg") || {
      ...pickBase(REGISTERED_CREDENTIALS.cred_longbridge_live_sg),
      environment: "live",
      applicability: "applicable",
      expires_at: null,
      observed_at: null,
      evaluated_at: evalIso,
      evidence_source: "unobserved",
      typed_metadata: { token_ttl_days: 14, supports_auto_refresh: true },
    },
    byId.get("cred_longbridge_live_hk") || {
      ...pickBase(REGISTERED_CREDENTIALS.cred_longbridge_live_hk),
      environment: "live",
      applicability: "applicable",
      expires_at: null,
      observed_at: null,
      evaluated_at: evalIso,
      evidence_source: "unobserved",
      typed_metadata: { token_ttl_days: 14, supports_auto_refresh: true },
    },
    byId.get("cred_schwab_live_main") || {
      ...pickBase(REGISTERED_CREDENTIALS.cred_schwab_live_main),
      environment: "live",
      applicability: "applicable",
      expires_at: null,
      observed_at: null,
      evaluated_at: evalIso,
      evidence_source: "unobserved",
    },
    byId.get("cred_binance_live_dormant") || {
      ...pickBase(REGISTERED_CREDENTIALS.cred_binance_live_dormant),
      environment: "live",
      applicability: "not_applicable",
      suppression_reason: "platform_dormant_under_v2",
      expires_at: null,
      observed_at: evalIso,
      evaluated_at: evalIso,
      evidence_source: "operator_declared",
      typed_metadata: { dormant: true },
    },
    byId.get("cred_firstrade_live_main") || {
      ...pickBase(REGISTERED_CREDENTIALS.cred_firstrade_live_main),
      environment: "live",
      applicability: "unsupported",
      suppression_reason: "no_automated_credential_api",
      expires_at: null,
      observed_at: evalIso,
      evaluated_at: evalIso,
      evidence_source: "operator_declared",
      typed_metadata: { supports_auto_refresh: false },
    },
  ];
  const calendar = projectCredentialCalendar(defaults, { evaluated_at: evalIso });
  // Additive desk facts: the UI renders server labels/kinds/limits instead of
  // re-encoding the registry. The canonical calendar schema allows them too.
  return {
    ...calendar,
    records: calendar.records.map((record) => ({
      ...record,
      label: CREDENTIAL_TYPE_LABELS[record.credential_type],
      kind: CREDENTIAL_TYPE_KINDS[record.credential_type],
      limit_days: REGISTERED_CREDENTIALS[record.credential_id]?.expected_ttl_days ?? null,
    })),
  };
}

// §3.20 credentials read model.
//
// This is a projection, not a new source of truth: the expiry record already
// lives in the RuntimeInstance SQLite database and is served to the console by
// credentialMaintenanceCommand(). Nothing here reads a broker, and nothing here
// upgrades operator-supplied metadata into a validated credential: `source`
// stays "operator_provided" because that is what the record actually is.
//
// The desk vocabulary is the contract vocabulary, which is coarser than the
// maintenance one: schemas/desk/common.json#/$defs/Phase has no 14, and the desk
// UI already folds it (frontend/src/desk/credentials/model.ts
// normalizeCredentialPhase: "14" -> "30"). Mirror that rule here so the two
// layers cannot disagree, and report anything outside both as unknown rather
// than coercing it into a neighbouring bucket.
import { throwIfKvLimit } from "../kv-read-error.js";
import { DeskError, deskResponse, deskErrorResponse } from "./http.js";
import { readConfigJson } from "../config_kv.js";
import { projectCredentialCalendar } from "../credential_calendar/projector.js";
import { defaultCredentialCalendarProjection } from "../credential_calendar/defaults.js";
import {
  CREDENTIAL_TYPE_KINDS,
  CREDENTIAL_TYPE_LABELS,
  REGISTERED_CREDENTIALS,
} from "../credential_calendar/registry.js";

const PLATFORM = "ibkr";
const LABEL = "IBKR Flex";
const KIND = "flex_token";
const LIMIT_DAYS = 30;
// The console already exposes rotation for this credential; point at the page
// that owns it instead of inventing a new route.
const ROTATION_ROUTE = "/?page=health#credential-rotation";
// The stable calendar id for the one stored IBKR row, taken from the registry.
const IBKR_CREDENTIAL_ID = REGISTERED_CREDENTIALS.cred_ibkr_flex_live_a1.credential_id;
const PHASES = new Set(["unknown", "not_due", "30", "7", "1", "expired"]);
const DUE = new Set(["30", "7", "1", "expired"]);

export function credentialPhase(value) {
  if (value === "14") return "30";
  return typeof value === "string" && PHASES.has(value) ? value : "unknown";
}

/** An expiry we cannot read is `unknown`, never `none`: absence is not a fact. */
export function credentialExpiry(record) {
  const raw = typeof record.expires_at === "string" ? record.expires_at : null;
  const at = raw === null ? NaN : Date.parse(raw);
  if (!Number.isFinite(at)) return { status: "unknown", reason: "never_read" };
  return { status: "known", at: new Date(at).toISOString(), source: "operator_provided" };
}

/** A rotation timestamp is recorded only by a completed rotation; otherwise null. */
export function credentialRotatedAt(record) {
  const raw = typeof record.last_rotated_at === "string" ? record.last_rotated_at : null;
  const at = raw === null ? NaN : Date.parse(raw);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

export function credentialItems(record) {
  if (!record || typeof record !== "object" || Array.isArray(record) || typeof record.id !== "string" || !record.id) {
    throw new DeskError("read_failed", 502);
  }
  const phase = credentialPhase(record.phase);
  return [{
    id: record.id,
    // Stable identity for the calendar merge; the legacy `id` stays the row id.
    credential_id: IBKR_CREDENTIAL_ID,
    platform: PLATFORM,
    label: LABEL,
    kind: KIND,
    expiry: credentialExpiry(record),
    limit_days: LIMIT_DAYS,
    phase,
    // §3.20: action follows the phase vocabulary; unknown is not proven due.
    requires_action: DUE.has(phase),
    rotation: { supported: true, route: ROTATION_ROUTE },
    runbook: null,
    // A completed rotation is recorded in the same row; never overwrite it with null.
    last_rotated_at: credentialRotatedAt(record),
  }];
}

export async function deskCredentialsResponse(request, env, deps) {
  try {
    if (request.method !== "GET") throw new DeskError("not_found", 404);
    await deps.auth(request, env);
    let record;
    try { record = await deps.command(env, { action: "credential_maintenance_read" }); }
    catch { throw new DeskError("read_failed", 502); }
    const now = typeof deps.now === "function" ? deps.now() : Date.now();
    const evalIso = new Date(now).toISOString();
    const overrideLoader = typeof deps.loadOverrides === "function"
      ? deps.loadOverrides
      : (e => readConfigJson(e, "credential_calendar_overrides"));
    const overrides = await loadSafeCredentialOverrides(overrideLoader, env, evalIso);
    // Additive C-SA-26 read on the same route: all registered platforms, no new endpoint.
    const credentialCalendar = deskCredentialCalendar(defaultCredentialCalendarProjection({
      ibkrRecord: record,
      overrides,
      evaluatedAt: evalIso,
    }));
    return deskResponse("credentials", { items: credentialItems(record), credential_calendar: credentialCalendar }, { now });
  } catch (error) { return deskErrorResponse(error); }
}

/**
 * Normalize optional operator/sync-supplied credential calendar overrides from KV.
 * Fails closed per record: malformed entries are dropped instead of breaking the read.
 */
export async function loadSafeCredentialOverrides(loader, env, evaluatedAt) {
  try {
    const raw = await loader(env);
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.records) ? raw.records : []);
    const out = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const reg = typeof item.credential_id === "string" && Object.hasOwn(REGISTERED_CREDENTIALS, item.credential_id)
        ? REGISTERED_CREDENTIALS[item.credential_id]
        : null;
      if (!reg) continue;
      const expiresAt = typeof item.expires_at === "string" && Number.isFinite(Date.parse(item.expires_at))
        ? new Date(Date.parse(item.expires_at)).toISOString()
        : null;
      const observedAt = typeof item.observed_at === "string" && Number.isFinite(Date.parse(item.observed_at))
        ? new Date(Date.parse(item.observed_at)).toISOString()
        : evaluatedAt;
      const evidenceSource = item.evidence_source === "platform_metadata" || item.evidence_source === "operator_declared"
        ? item.evidence_source
        : (expiresAt ? "operator_declared" : "unobserved");
      const applicability = ["applicable", "not_applicable", "unsupported", "undetermined"].includes(item.applicability)
        ? item.applicability
        : "applicable";
      out.push({
        credential_id: reg.credential_id,
        platform: reg.platform,
        credential_type: reg.credential_type,
        account_slot: reg.account_slot,
        renewal_runbook_ref: reg.renewal_runbook_ref,
        environment: reg.default_environment,
        applicability,
        ...(typeof item.suppression_reason === "string" ? { suppression_reason: item.suppression_reason } : {}),
        expires_at: expiresAt,
        observed_at: evidenceSource === "unobserved" ? null : observedAt,
        evaluated_at: evaluatedAt,
        evidence_source: evidenceSource,
      });
    }
    return out;
  } catch (error) {
    throwIfKvLimit(error);
    return [];
  }
}

/**
 * Desk projection of the calendar: keeps the facts the UI renders, drops the
 * database bookkeeping. The read promise is that no database revision (or other
 * storage metadata) reaches the console payload.
 */
export function deskCredentialCalendar(calendar) {
  if (!calendar || typeof calendar !== "object" || !Array.isArray(calendar.records)) return calendar;
  return {
    ...calendar,
    records: calendar.records.map((record) => {
      const {
        metadata_revision: _metadataRevision,
        attestation_version: _attestationVersion,
        typed_metadata: _typedMetadata,
        remaining_ms: _remainingMs,
        ...rest
      } = record;
      return {
        ...rest,
        label: record.label ?? CREDENTIAL_TYPE_LABELS[record.credential_type],
        kind: record.kind ?? CREDENTIAL_TYPE_KINDS[record.credential_type],
        limit_days: record.limit_days ?? REGISTERED_CREDENTIALS[record.credential_id]?.expected_ttl_days ?? null,
      };
    }),
  };
}

/**
 * Projects multi-platform C-SA-26 credential records into versioned qsl.credential_calendar.v1
 * without altering legacy qsl.desk.credentials.v1 (which preserves ibkr_flex-only Phase rules).
 */
export function multiPlatformCredentialProjection(records, options = {}) {
  return projectCredentialCalendar(records, options);
}

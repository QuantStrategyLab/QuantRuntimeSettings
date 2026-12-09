// Decision inbox, review/action and audit event helpers extracted from runtime_support.js.
import { cycleHealthSha256 } from "../../../runtime_cycle_health.js";
import { readSession } from "../../auth/session.js";
import { auditEventInPage, auditEventOrder, auditNextCursor, auditPageQuery } from "../../console_api/audit_pagination.js";
import { DECISION_ACTIONS, DECISION_REVIEW_SCHEMA_VERSION, decisionCategoryPart, decisionCurrentEligibility, decisionExpiryState, decisionKind, decisionOperationId, decisionOperationReference, decisionOperationSha256, decisionRevision, operationStatusFromApplication } from "../../console_api/decision_contract.js";
import { inbox } from "../../console_api/inbox.js";
import { actorAlias, shortId } from "../../console_api/presentation.js";
import { riskTierPolicyCatalog } from "../../console_api/risk_tiers.js";
import { HttpError } from "../../http_error.js";
import { humanDecisionAuthorityView } from "../../human_decisions/helpers.js";
import { canonicalResearchTaskJson } from "../../research_task/helpers.js";
import { hasRuntimeInstanceStore, runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { hasConfigStore, readConfigJson } from "./config_store.js";
import { AUDIT_EVENTS_SCHEMA_VERSION, AUDIT_LOG_KEY, DECISION_ACTION_MAX_BODY_BYTES, DECISION_ACTION_SCHEMA_VERSION, OPERATION_SCHEMA_VERSION } from "./constants.js";
import { json, readBoundedJson, requireSameOrigin } from "./http_utils.js";
import { humanDecisionReceipt, ownerDecisionQueueResponse, readHumanDecisionAuthority, recordOwnerDecisionResponse } from "./human_decisions.js";
import { reconciliationRecoveryResponse, recordReconciliationRecoveryConfirmationResponse } from "./reconciliation_recovery.js";
import { loadStoredResearchPromotionTicket, publicResearchPromotionApplication, recordResearchPromotionDecisionResponse, researchPromotionTicketsResponse } from "./research_promotion.js";
import { credentialMaintenanceResponse } from "./session_auth.js";

const DECISION_POLICY = Object.freeze({
  no_order: true,
  execution_authority_granted: false,
  current_evidence_required: true,
  human_confirmation_required: true,
  notice: "只记录人工决定意图；不会下单、变更资金或启用实盘。",
});

export function decisionInboxSources() {
  return {
    owner: ownerDecisionQueueResponse,
    promotion: researchPromotionTicketsResponse,
    recovery: reconciliationRecoveryResponse,
    credential: (request, env) => credentialMaintenanceResponse(
      request, env, new URL("/api/credential-maintenance", request.url),
    ),
  };
}

export function decodeDecisionApiId(raw) {
  let id;
  try {
    id = decodeURIComponent(String(raw || ""));
  } catch {
    return null;
  }
  const parts = decisionCategoryPart(id);
  if (parts) return { id, category: parts.category, subject_id: parts.subject_id };
  const legacyCredential = /^credential:(.+)$/.exec(id);
  if (!legacyCredential || legacyCredential[1].length > 256 || /[\u0000-\u001f\u007f]/.test(legacyCredential[1])) return null;
  return { id, category: "credential_maintenance", subject_id: legacyCredential[1] };
}

export function decodeOperationApiId(raw) {
  let id;
  try {
    id = decodeURIComponent(String(raw || ""));
  } catch {
    return null;
  }
  const match = /^operation:(owner_decision|strategy_promotion|paper_account_application|reconciliation_recovery|credential_maintenance):(.+)$/.exec(id);
  if (!match || match[2].length > 256 || /[\u0000-\u001f\u007f]/.test(match[2])) return null;
  return { id, category: match[1], subject_id: match[2] };
}

const DECISION_SOURCE_BY_CATEGORY = Object.freeze({
  owner_decision: "owner",
  strategy_promotion: "promotion",
  paper_account_application: "promotion",
  reconciliation_recovery: "recovery",
  credential_maintenance: "credential",
});

export function decisionSourceUnreadable(queue, category) {
  const name = DECISION_SOURCE_BY_CATEGORY[category];
  const source = (queue?.sources || []).find((entry) => entry.source === name);
  if (!source) return true;
  return ["read_failed", "unavailable"].includes(source.status);
}

export function recordedDecisionOperationId(record) {
  const match = /^id:(?:owner|promotion|recovery):(.+)$/.exec(
    typeof record?.request_key === "string" ? record.request_key : "",
  );
  return match ? match[1] : null;
}

export function decisionIntentTargetJson(category, action, selection) {
  if (category === "strategy_promotion" || category === "paper_account_application") {
    const accepted = action === "accept" ? selection : null;
    return canonicalResearchTaskJson({
      selected_account: accepted?.selected_account ?? null,
      confirmation: accepted?.confirmation ?? null,
    });
  }
  return canonicalResearchTaskJson({ decision: action });
}

export function durableDecisionItem(record, parsed, kind, aliasItem = null) {
  const material = /^[0-9a-f]{64}$/.test(record.material_key || "") ? record.material_key : null;
  const reviewSha = /^[0-9a-f]{64}$/.test(record.payload?.review_binding?.review_sha256 || "")
    ? record.payload.review_binding.review_sha256 : null;
  const binding = {
    kind,
    subject_id: record.subject_id,
    material_sha256: material,
    ...(reviewSha ? { review_binding: { schema_version: "qsl_promotion_review_binding.v2", review_sha256: reviewSha } } : {}),
  };
  return {
    id: parsed.id,
    short_id: shortId(parsed.id),
    decision_id: parsed.id,
    category: parsed.category,
    title_key: `decisions.${parsed.category}`,
    revision: decisionRevision(binding, parsed.id),
    actionable: false,
    blocking_reason_codes: ["decision_already_decided"],
    allowed_actions: [],
    request_id_required: false,
    action_endpoint: null,
    decision_state: {
      status: "decided",
      action: record.action,
      decided_at: typeof record.decided_at === "string" ? record.decided_at : null,
    },
    decision_binding: binding,
    operation_reference: aliasItem?.operation_reference
      || decisionOperationReference({}, parsed.category, parsed.subject_id),
    source: "durable_human_decision_record",
  };
}

export async function loadDecisionById(request, env, parsed) {
  // Detail and action routes address one decision by id. Reading the unpaged
  // projection keeps them independent of the presentation page a client last saw.
  const queue = await inbox(request, env, decisionInboxSources(), { paginate: false });
  const item = queue.items.find((entry) => entry.id === parsed.id) || null;
  if (item) return { queue, item, authorityRaw: undefined };
  // A terminal record outlives the pending projection: accepted paper tickets are
  // recategorized and rejected tickets leave the queue, so resolve them durably.
  const kind = decisionKind(parsed.category);
  if (!kind || !hasRuntimeInstanceStore(env)) return { queue, item: null, authorityRaw: undefined };
  let authorityRaw;
  try {
    authorityRaw = await readHumanDecisionAuthority(env, kind, parsed.subject_id);
  } catch {
    throw new HttpError("decision_authority_unavailable", 503);
  }
  const record = authorityRaw?.migrated === false ? null : authorityRaw?.decision;
  if (!record || record.kind !== kind || record.subject_id !== parsed.subject_id)
    return { queue, item: null, authorityRaw };
  const alias = queue.items.find((entry) => entry.decision_binding?.subject_id === parsed.subject_id
    && entry.decision_binding?.kind === kind);
  return { queue, item: durableDecisionItem(record, parsed, kind, alias || null), authorityRaw };
}

export async function readDecisionAuthorityOrNull(env, kind, subjectId) {
  if (!kind) return null;
  if (!hasRuntimeInstanceStore(env)) throw new HttpError("runtime_instances_not_bound", 503);
  return readHumanDecisionAuthority(env, kind, subjectId);
}

export async function decisionReviewResponse(request, env, rawId) {
  if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required", error_state: "unauthorized" }, 401);
  const parsed = decodeDecisionApiId(rawId);
  if (!parsed) return json({ ok: false, error: "decision_id_invalid" }, 400);
  const { queue, item, authorityRaw: loadedAuthority } = await loadDecisionById(request, env, parsed);
  if (!item) {
    if (decisionSourceUnreadable(queue, parsed.category))
      return json({ ok: false, error: "decision_source_unavailable", error_state: queue.error_state || null }, 503);
    return json({ ok: false, error: "decision_not_found" }, 404);
  }
  const kind = decisionKind(parsed.category);
  let authorityRaw;
  try {
    authorityRaw = loadedAuthority !== undefined
      ? loadedAuthority
      : await readDecisionAuthorityOrNull(env, kind, parsed.subject_id);
  } catch {
    return json({ ok: false, error: "decision_authority_unavailable" }, 503);
  }
  const authority = authorityRaw ? humanDecisionAuthorityView(authorityRaw) : null;
  const now = Date.now();
  let receipt = null;
  const errors = [];
  if (authorityRaw?.decision) {
    try {
      receipt = await humanDecisionReceipt(authorityRaw.decision, {
        kind,
        subject_id: parsed.subject_id,
        material_sha256: authorityRaw.decision.material_key,
      });
    } catch {
      errors.push("decision_receipt_unavailable");
    }
  }
  if (authorityRaw?.migrated === false) errors.push("decision_authority_unavailable");
  if (queue.status !== "ok") errors.push("decision_source_partial");
  return json({
    schema_version: DECISION_REVIEW_SCHEMA_VERSION,
    server_time: new Date(now).toISOString(),
    data_status: errors.length ? "partial" : "ready",
    decision_id: item.id,
    decision: item,
    current_eligibility: decisionCurrentEligibility(item, authority, now),
    decision_authority: authority,
    decision_receipt: receipt,
    operation: item.operation_reference,
    policy: DECISION_POLICY,
    tier_policies: riskTierPolicyCatalog(),
    errors: [...new Set(errors)],
  });
}

export function decisionSelection(raw) {
  const selection = raw?.selection;
  if (!selection || Array.isArray(selection) || typeof selection !== "object") return null;
  return {
    confirmation: selection.confirmation && typeof selection.confirmation === "object" && !Array.isArray(selection.confirmation)
      ? selection.confirmation : null,
    selected_account: selection.selected_account && typeof selection.selected_account === "object" && !Array.isArray(selection.selected_account)
      ? selection.selected_account : null,
  };
}

export async function decisionActionResponse(request, env, rawId) {
  requireSameOrigin(request, { requireOrigin: true });
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required", error_state: "unauthorized" }, 401);
  if (!session.admin) return json({ ok: false, error: "admin required" }, 403);
  const parsed = decodeDecisionApiId(rawId);
  if (!parsed) return json({ ok: false, error: "decision_id_invalid" }, 400);
  const supported = DECISION_ACTIONS[parsed.category] || [];
  const kind = decisionKind(parsed.category);
  if (!kind || !supported.length) return json({ ok: false, error: "decision_not_actionable" }, 409);

  let raw;
  try {
    raw = await readBoundedJson(request, DECISION_ACTION_MAX_BODY_BYTES);
  } catch (error) {
    return json({ ok: false, error: error.message || "invalid decision action" }, error.status || 400);
  }
  if (!raw || Array.isArray(raw) || typeof raw !== "object")
    return json({ ok: false, error: "decision_action_request_invalid" }, 400);
  if (Object.keys(raw).some((key) => !["action", "expected_revision", "expected_expires_at", "request_id", "operation_id", "selection"].includes(key)))
    return json({ ok: false, error: "decision_action_request_invalid" }, 400);
  const action = typeof raw.action === "string" ? raw.action.trim() : "";
  if (!supported.includes(action))
    return json({ ok: false, error: "decision_action_invalid" }, 400);
  if (typeof raw.expected_revision !== "string" || !/^rev[0-9]-[0-9a-z-]{1,64}$/.test(raw.expected_revision))
    return json({ ok: false, error: "decision_revision_required" }, 400);
  const requestId = typeof raw.request_id === "string" ? raw.request_id.trim() : "";
  // The operation id names the intent. It is the durable idempotency key, so a
  // retry with the same id replays and a new intent needs a new id.
  const operationId = decisionOperationId(raw);
  if (!operationId) {
    if (requestId && !/^[A-Za-z0-9._:-]{1,128}$/.test(requestId))
      return json({ ok: false, error: "invalid request_id" }, 400);
    return json({ ok: false, error: "decision_operation_id_invalid" }, 400);
  }
  const operationSha256 = await decisionOperationSha256(parsed.id, raw);
  const selection = decisionSelection(raw);
  if ((parsed.category === "strategy_promotion" || parsed.category === "paper_account_application")
    && action === "accept" && (!selection?.confirmation || !selection?.selected_account))
    return json({ ok: false, error: "decision_selection_required" }, 400);

  const { queue, item } = await loadDecisionById(request, env, parsed);
  if (!item) {
    if (decisionSourceUnreadable(queue, parsed.category))
      return json({ ok: false, error: "decision_source_unavailable", error_state: queue.error_state || null }, 503);
    return json({ ok: false, error: "decision_not_found" }, 404);
  }
  const now = Date.now();
  const serverTime = new Date(now).toISOString();
  let authorityRaw;
  try {
    authorityRaw = await readHumanDecisionAuthority(env, kind, parsed.subject_id);
  } catch {
    return json({ ok: false, error: "decision_authority_unavailable", server_time: serverTime }, 503);
  }
  const authority = humanDecisionAuthorityView(authorityRaw);
  const materialKey = item.decision_binding?.material_sha256 || null;
  const existing = authorityRaw?.decision;
  if (existing && materialKey && existing.material_key === materialKey) {
    // The durable request key keeps the operation id that produced the record.
    const recordedOperationId = recordedDecisionOperationId(existing);
    // A retry replays only when the recorded operation id and the complete
    // canonical intent match. Any other intent on the same material conflicts,
    // whether it reuses the id or presents a new one with the same action.
    let recordedTarget = null;
    try {
      recordedTarget = canonicalResearchTaskJson(JSON.parse(existing.target_json || "{}"));
    } catch {
      recordedTarget = null;
    }
    const intentMatches = recordedOperationId !== null && recordedOperationId === operationId
      && recordedTarget !== null
      && recordedTarget === decisionIntentTargetJson(parsed.category, action, selection);
    if (existing.kind !== kind || existing.subject_id !== parsed.subject_id || existing.action !== action
      || !intentMatches) {
      return json({
        ok: false,
        error: "decision_operation_conflict",
        decision_id: item.id,
        operation_id: operationId,
        recorded_operation_id: recordedOperationId,
        server_time: serverTime,
      }, 409);
    }
    const receipt = await humanDecisionReceipt(existing, {
      kind, subject_id: parsed.subject_id, material_sha256: materialKey,
    });
    return json({
      schema_version: DECISION_ACTION_SCHEMA_VERSION,
      ok: true,
      replayed: true,
      decision_id: item.id,
      revision: item.revision,
      action,
      operation_id: operationId,
      operation_sha256: operationSha256,
      decision_receipt: receipt,
      decided_at: existing.decided_at,
      decision_state: { status: "decided", action, decided_at: existing.decided_at },
      operation: item.operation_reference,
      policy: DECISION_POLICY,
      server_time: serverTime,
    });
  }
  if (raw.expected_revision !== item.revision)
    return json({ ok: false, error: "decision_revision_conflict", decision_id: item.id, server_time: serverTime }, 409);
  if (raw.expected_expires_at !== undefined && raw.expected_expires_at !== item.expires_at)
    return json({ ok: false, error: "decision_expiry_changed", decision_id: item.id, server_time: serverTime }, 409);
  if (decisionExpiryState(item.expires_at, now) !== "active")
    return json({ ok: false, error: "decision_expired", decision_id: item.id, server_time: serverTime }, 409);
  if (decisionExpiryState(authority?.expires_at, now) !== "active")
    return json({ ok: false, error: "decision_expired", decision_id: item.id, server_time: serverTime }, 409);
  if (authority?.blocked === true)
    return json({ ok: false, error: "decision_legacy_blocked", decision_id: item.id, server_time: serverTime }, 409);
  if (authority?.eligible === false)
    return json({ ok: false, error: "decision_material_ineligible", decision_id: item.id, server_time: serverTime }, 409);
  if (item.actionable !== true)
    return json({
      ok: false, error: "decision_not_actionable", decision_id: item.id,
      blocking_reason_codes: item.blocking_reason_codes || [], server_time: serverTime,
    }, 409);
  if (!(item.allowed_actions || []).some((entry) => entry.action === action))
    return json({ ok: false, error: "decision_action_not_allowed", decision_id: item.id, server_time: serverTime }, 409);
  if (!materialKey)
    return json({ ok: false, error: "decision_evidence_unavailable", decision_id: item.id, server_time: serverTime }, 409);

  let targetPath;
  let innerBody;
  if (parsed.category === "owner_decision") {
    targetPath = "/api/owner-decisions";
    innerBody = {
      candidate_id: parsed.subject_id,
      decision: action,
      candidate_evidence_sha256: materialKey,
      request_id: operationId,
    };
  } else if (parsed.category === "reconciliation_recovery") {
    targetPath = "/api/reconciliation-recovery-confirmations";
    if (item.initial_enrollment) {
      innerBody = {
        mode: "initial_enrollment",
        recovery_id: parsed.subject_id,
        candidate_sha256: item.initial_enrollment.candidate_sha256,
        facts_sha256: item.initial_enrollment.facts_sha256,
        decision: action,
        request_id: operationId,
      };
    } else {
      innerBody = {
        recovery_id: parsed.subject_id,
        candidate_sha256: item.evidence_summary?.candidate_sha256,
        dual_review_binding_sha256: item.evidence_summary?.dual_review_binding_sha256,
        decision: action,
        request_id: operationId,
      };
    }
  } else {
    targetPath = "/api/research-promotion-decisions";
    let ticket;
    try {
      ticket = await loadStoredResearchPromotionTicket(env, parsed.subject_id);
    } catch (error) {
      return json({
        ok: false, error: error.message || "research promotion ticket unavailable",
        decision_id: item.id, server_time: serverTime,
      }, error.status || 503);
    }
    innerBody = {
      ticket_id: parsed.subject_id,
      decision: action,
      expected_proposed_params: ticket.proposed_params,
      expected_material_sha256: materialKey,
      ...(item.decision_binding?.review_binding?.review_sha256
        ? { expected_review_sha256: item.decision_binding.review_binding.review_sha256 } : {}),
      ...(action === "accept" && selection ? {
        confirmation: selection.confirmation,
        selected_account: selection.selected_account,
      } : {}),
      request_id: operationId,
    };
  }

  const innerResponse = await ({
    "/api/owner-decisions": recordOwnerDecisionResponse,
    "/api/reconciliation-recovery-confirmations": recordReconciliationRecoveryConfirmationResponse,
    "/api/research-promotion-decisions": recordResearchPromotionDecisionResponse,
  })[targetPath](new Request(new URL(targetPath, request.url), {
    method: "POST",
    headers: new Headers(request.headers),
    body: JSON.stringify(innerBody),
  }), env);
  let payload = null;
  try {
    payload = await innerResponse.json();
  } catch {
    payload = null;
  }
  if (!innerResponse.ok || payload?.ok !== true) {
    return json({
      ...(payload && typeof payload === "object" ? payload : { ok: false, error: "decision_action_unavailable" }),
      schema_version: DECISION_ACTION_SCHEMA_VERSION,
      decision_id: item.id,
      action,
      server_time: serverTime,
    }, innerResponse.status || 503);
  }
  const decidedAt = payload.intent?.decided_at
    || payload.confirmation?.confirmed_at
    || payload.ticket?.human_decided_at
    || null;
  return json({
    schema_version: DECISION_ACTION_SCHEMA_VERSION,
    ok: true,
    replayed: payload.replayed === true,
    decision_id: item.id,
    revision: item.revision,
    action,
    operation_id: operationId,
    operation_sha256: operationSha256,
    decision_receipt: payload.decision_receipt || null,
    decided_at: decidedAt,
    decision_state: { status: "decided", action, decided_at: decidedAt },
    operation: item.operation_reference,
    policy: DECISION_POLICY,
    server_time: serverTime,
  });
}

export function operationDecisionStatus(category, decision, application) {
  const promoted = category === "strategy_promotion" || category === "paper_account_application";
  if (promoted && application) {
    return { status: operationStatusFromApplication(application), reason_code: application.reason_code || null };
  }
  if (!decision) return { status: "unaccepted", reason_code: "decision_pending" };
  // The operation records the human decision; it never implies activation.
  if (promoted) return decision.action === "accept"
    ? { status: "accepted", reason_code: "application_not_created" }
    : { status: "failed", reason_code: "decision_rejected" };
  return { status: "accepted", reason_code: "operation_not_connected" };
}

export async function operationResponse(request, env, rawId) {
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required", error_state: "unauthorized" }, 401);
  const parsed = decodeOperationApiId(rawId);
  if (!parsed) return json({ ok: false, error: "operation_not_found" }, 404);
  const now = Date.now();
  const serverTime = new Date(now).toISOString();
  const kind = decisionKind(parsed.category);
  if (kind && !hasRuntimeInstanceStore(env))
    return json({ ok: false, error: "runtime_instances_not_bound", server_time: serverTime }, 503);

  let authorityRaw = null;
  let ticket = null;
  if (kind) {
    try {
      if (parsed.category === "strategy_promotion" || parsed.category === "paper_account_application") {
        ticket = await loadStoredResearchPromotionTicket(env, parsed.subject_id);
      }
      authorityRaw = await readHumanDecisionAuthority(env, kind, parsed.subject_id);
    } catch (error) {
      return json({
        ok: false, error: error.message || "operation_unavailable",
        operation_id: parsed.id, server_time: serverTime,
      }, error.status || 503);
    }
  }
  let application = null;
  if (kind === "promotion") {
    try {
      const stored = await runtimeInstanceCommand(env, {
        action: "application_latest", actor: session.login, ticket_id: parsed.subject_id,
      });
      application = stored.application || null;
    } catch {
      return json({ ok: false, error: "operation_unavailable", operation_id: parsed.id, server_time: serverTime }, 503);
    }
  }
  const decision = authorityRaw?.decision || null;
  const status = operationDecisionStatus(parsed.category, decision, application);
  const publicApplication = application ? publicResearchPromotionApplication(application) : null;
  return json({
    schema_version: OPERATION_SCHEMA_VERSION,
    server_time: serverTime,
    data_status: "ready",
    operation: {
      id: parsed.id,
      decision_id: `${parsed.category}:${parsed.subject_id}`,
      kind: kind || parsed.category,
      subject_id: parsed.subject_id,
      status: status.status,
      reason_code: status.reason_code,
      activation_status: "not_connected",
      updated_at: publicApplication?.updated_at || decision?.decided_at || ticket?.updated_at || null,
      dispatch: publicApplication ? {
        status: publicApplication.dispatch_state || "unknown",
        workflow_run_id: publicApplication.workflow_run_id || null,
        updated_at: publicApplication.updated_at || null,
      } : null,
      application: publicApplication,
    },
    decision: decision ? {
      material_sha256: /^[0-9a-f]{64}$/.test(decision.material_key || "") ? decision.material_key : null,
      action: decision.action,
      decided_at: decision.decided_at,
    } : null,
    policy: DECISION_POLICY,
    errors: [],
  });
}

export function auditEventAction(source, kind) {
  if (source === "durable_human_decision") return `record_${kind}_decision`;
  if (source === "research_promotion_application") return "research_promotion_application";
  if (source === "account_settings_application") return "account_settings_approval";
  if (source === "account_management_change") return "account_management_change";
  return null;
}

export function auditEventSubjectId(row) {
  if (typeof row.ticket_id === "string" && row.ticket_id) return { kind: "strategy_promotion", id: row.ticket_id };
  if (typeof row.recovery_id === "string" && row.recovery_id) return { kind: "reconciliation_recovery", id: row.recovery_id };
  if (typeof row.candidate_id === "string" && row.candidate_id) return { kind: "owner_decision", id: row.candidate_id };
  if (typeof row.platform === "string" && typeof row.key === "string") return { kind: "account_settings", id: `${row.platform}:${row.key}` };
  return null;
}

export async function auditEventsResponse(request, env, url) {
  const session = await readSession(request, env);
  if (!session?.allowed) return json({ ok: false, error: "login required", error_state: "unauthorized" }, 401);
  let page;
  try {
    page = auditPageQuery(url);
  } catch {
    return json({ ok: false, error: "invalid_pagination" }, 400);
  }
  const now = Date.now();
  const serverTime = new Date(now).toISOString();
  if (!hasRuntimeInstanceStore(env))
    return json({ ok: false, error: "runtime_instances_not_bound", server_time: serverTime }, 503);
  let rows;
  try {
    const result = await runtimeInstanceCommand(env, {
      action: "console_audit_events", actor: session.login, limit: page.limit + 1, snapshot: page.snapshot, before: page.before,
    });
    if (!Array.isArray(result.rows)) throw Error("invalid_audit_rows");
    rows = result.rows;
  } catch {
    return json({ ok: false, error: "audit_projection_unavailable", server_time: serverTime }, 503);
  }
  const events = [];
  for (const row of rows) {
    const occurredAt = typeof row.occurred_at === "string" && Number.isFinite(Date.parse(row.occurred_at))
      ? row.occurred_at : null;
    if (!occurredAt) return json({ ok: false, error: "audit_projection_invalid" }, 503);
    if (row.source === "credential_rotation") {
      events.push({ id: row.event_id, event_id: row.event_id, occurred_at: occurredAt,
        actor_alias: await actorAlias(row.actor || null), action: row.action,
        subject: { kind: "credential", id: "ibkr_flex" }, operation_id: row.ref ?? null, outcome: row.status });
      continue;
    }
    const source = row.source === "decision" ? "durable_human_decision"
      : row.source === "promotion_application" ? "research_promotion_application"
        : row.source === "account_settings_application" ? "account_settings_application"
          : row.source === "account_management_change" ? "account_management_change"
            : null;
    if (!source) return json({ ok: false, error: "audit_projection_invalid" }, 503);
    const subject = source === "durable_human_decision"
      ? { kind: `${row.kind}_decision`, id: row.subject_id }
      : source === "research_promotion_application"
        ? { kind: "strategy_promotion", id: row.subject_id }
        : source === "account_management_change"
          ? { kind: "account_management", id: row.subject_id }
          : { kind: "account_settings", id: row.subject_id };
    if (typeof subject.id !== "string" || !subject.id || subject.id.length > 256) return json({ ok: false, error: "audit_projection_invalid" }, 503);
    const revision = /^[0-9a-f]{64}$/.test(row.revision || "") ? row.revision : null;
    events.push({
      id: `${source}:${row.ref}`,
      source,
      occurred_at: occurredAt,
      action: auditEventAction(source, row.kind),
      actor_alias: await actorAlias(row.actor || null),
      subject,
      revision,
      outcome: typeof row.status === "string" && row.status.length <= 40 ? row.status : null,
      ref: source === "durable_human_decision"
        ? `/api/decisions/${encodeURIComponent(`${row.kind === "promotion" ? "strategy_promotion" : row.kind === "owner" ? "owner_decision" : "reconciliation_recovery"}:${row.subject_id}`)}`
        : source === "research_promotion_application"
          ? `/api/operations/${encodeURIComponent(`operation:strategy_promotion:${row.subject_id}`)}`
          : null,
    });
  }
  try {
    if (!hasConfigStore(env)) throw Error("audit_log_unavailable");
    const storedLog = await readConfigJson(env, AUDIT_LOG_KEY);
    if (storedLog !== null && !Array.isArray(storedLog)) throw Error("audit_log_invalid");
    const log = storedLog || [];
    const ids = await Promise.all(log.map(row => cycleHealthSha256(row)));
    const occurrences = new Map();
    const aliases = await Promise.all(log.map((row) =>
      actorAlias(typeof row?.login === "string" ? row.login : null)));
    log.forEach((row, index) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw Error("audit_log_invalid");
      const occurredAt = typeof row.ts === "string" && Number.isFinite(Date.parse(row.ts)) ? row.ts : null;
      const action = typeof row.action === "string" && row.action.length <= 64 ? row.action : null;
      if (!occurredAt || !action) throw Error("audit_log_invalid");
      const subject = auditEventSubjectId(row);
      const occurrence = occurrences.get(ids[index]) || 0;
      occurrences.set(ids[index], occurrence + 1);
      events.push({
        id: `bounded_audit_log:${ids[index]}:${occurrence}`,
        source: "bounded_audit_log",
        occurred_at: new Date(occurredAt).toISOString(),
        action,
        actor_alias: aliases[index] || null,
        subject,
        revision: null,
        outcome: "recorded",
        ref: null,
      });
    });
  } catch {
    return json({ ok: false, error: "audit_log_unavailable", server_time: serverTime }, 503);
  }
  const seen = new Set();
  const unique = events
    .filter((event) => {
      if (seen.has(event.id)) return false;
      seen.add(event.id);
      return true;
    })
    .filter(event => auditEventInPage(event, page))
    .sort(auditEventOrder);
  const pageEvents = unique.slice(0, page.limit);
  return json({
    schema_version: AUDIT_EVENTS_SCHEMA_VERSION,
    server_time: serverTime,
    data_status: "ready",
    events: pageEvents.map(event => { if (!event.event_id) return event; const { id, ...safe } = event; return safe; }),
    next_cursor: unique.length > page.limit ? auditNextCursor(pageEvents.at(-1), page) : null,
    coverage: "durable_human_decisions_and_application_records_and_bounded_audit_log",
    policy: DECISION_POLICY,
    errors: [],
  });
}

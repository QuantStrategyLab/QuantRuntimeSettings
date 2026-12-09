// Human decision material, owner decision and control-plane response helpers extracted from runtime_support.js.
import { OWNER_DECISION_MAX_CANDIDATES, OWNER_DECISION_QUEUE_SCHEMA_VERSION } from "../../approval/constants.js";
import { buildOwnerDecisionIntent, currentOwnerDecisionCandidate, emptyOwnerDecisionQueue, normalizeOwnerDecisionIntent as normalizeOwnerDecisionIntentImpl, normalizeOwnerDecisionRequest, ownerDecisionArchiveKey, ownerDecisionCandidateEvidenceSha256, ownerDecisionCurrentKey, readOwnerDecisionIntent as readOwnerDecisionIntentImpl } from "../../approval/helpers.js";
import { ownerDecisionQueueResponse as ownerDecisionQueueResponseImpl, recordOwnerDecisionResponse as recordOwnerDecisionResponseImpl } from "../../approval/http.js";
import { uniqueStrings } from "../../auth/identity_lists.js";
import { readSession } from "../../auth/session.js";
import { isOwnerDecisionCandidate } from "../../control_plane/helpers.js";
import { controlPlaneResponse as controlPlaneResponseImpl, currentControlPlanePayload as currentControlPlanePayloadImpl, syncControlPlaneResponse as syncControlPlaneResponseImpl, syncControlPlaneSourceResponse as syncControlPlaneSourceResponseImpl } from "../../control_plane/http.js";
import { humanDecisionAuthorityView, humanDecisionReceipt as humanDecisionReceiptImpl, humanDecisionRequestKey, humanDecisionTimestamp, overlayPromotionDecision as overlayPromotionDecisionImpl } from "../../human_decisions/helpers.js";
import { exactHumanDecisionResponse as exactHumanDecisionResponseImpl, promotionTicketWithAuthority as promotionTicketWithAuthorityImpl, publishHumanOwnerMaterials as publishHumanOwnerMaterialsImpl, publishHumanPromotionMaterial as publishHumanPromotionMaterialImpl, publishHumanRecoveryMaterials as publishHumanRecoveryMaterialsImpl, readHumanDecisionAuthority as readHumanDecisionAuthorityImpl } from "../../human_decisions/materials.js";
import { calculateReconciliationRecoveryConfirmationSha256, normalizeReconciliationRecoveryConfirmation, reconciliationRecoveryConfirmationCurrentKey, reconciliationRecoveryDecisionExpiryAt, reconciliationRecoveryEvidenceFreshness, reconciliationRecoveryStaleTtlSeconds } from "../../reconciliation_recovery/helpers.js";
import { normalizeResearchPromotionTicket } from "../../research_promotion/tickets.js";
import { canonicalResearchTaskJson } from "../../research_task/helpers.js";
import { runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { appendAuditLog, hasConfigStore } from "./config_store.js";
import { json, readBoundedJson, requireSameOrigin } from "./http_utils.js";
import { mirrorConfigJson, readLegacyConfig } from "./strategy_sync.js";

function humanDecisionReceiptDeps() {
  return {
    calculateReconciliationRecoveryConfirmationSha256,
  };
}

function humanDecisionPromotionDeps() {
  return {
    normalizeResearchPromotionTicket,
  };
}

function humanDecisionOwnerMaterialDeps() {
  return {
    ownerDecisionCandidateEvidenceSha256,
    readLegacyConfig,
    ownerDecisionCurrentKey,
    normalizeOwnerDecisionIntent,
  };
}

function humanDecisionRecoveryMaterialDeps() {
  return {
    reconciliationRecoveryStaleTtlSeconds,
    reconciliationRecoveryEvidenceFreshness,
    readLegacyConfig,
    reconciliationRecoveryConfirmationCurrentKey,
    normalizeReconciliationRecoveryConfirmation,
    reconciliationRecoveryDecisionExpiryAt,
  };
}

export async function publishHumanOwnerMaterials(env, snapshot, sourceId) {
  return publishHumanOwnerMaterialsImpl(env, snapshot, sourceId, humanDecisionOwnerMaterialDeps());
}

export async function publishHumanRecoveryMaterials(env, source) {
  return publishHumanRecoveryMaterialsImpl(env, source, humanDecisionRecoveryMaterialDeps());
}

export async function publishHumanPromotionMaterial(env, ticket, existing) {
  return publishHumanPromotionMaterialImpl(env, ticket, existing);
}

export async function humanDecisionReceipt(record, expected) {
  return humanDecisionReceiptImpl(record, expected, humanDecisionReceiptDeps());
}

export async function exactHumanDecisionResponse(request, env, session, kind) {
  return exactHumanDecisionResponseImpl(request, env, session, kind, humanDecisionReceiptDeps());
}

export async function readHumanDecisionAuthority(env, kind, subjectId) {
  return readHumanDecisionAuthorityImpl(env, kind, subjectId);
}

export function overlayPromotionDecision(ticket, authority) {
  return overlayPromotionDecisionImpl(ticket, authority, humanDecisionPromotionDeps());
}

export async function promotionTicketWithAuthority(env, ticket) {
  return promotionTicketWithAuthorityImpl(env, ticket, humanDecisionPromotionDeps());
}

function controlPlaneRuntimeDeps() {
  return {
    readBoundedJson,
    publishHumanOwnerMaterials,
    appendAuditLog,
  };
}

export async function syncControlPlaneResponse(request, env) {
  return syncControlPlaneResponseImpl(request, env, controlPlaneRuntimeDeps());
}

export async function syncControlPlaneSourceResponse(request, env) {
  return syncControlPlaneSourceResponseImpl(request, env, controlPlaneRuntimeDeps());
}

export async function controlPlaneResponse(request, env) {
  return controlPlaneResponseImpl(request, env);
}

export async function currentControlPlanePayload(env) {
  return currentControlPlanePayloadImpl(env);
}

export async function normalizeOwnerDecisionIntent(payload, fieldName) {
  return normalizeOwnerDecisionIntentImpl(payload, fieldName);
}

export async function readOwnerDecisionIntent(env, candidateId, materialKey) {
  return readOwnerDecisionIntentImpl(env, candidateId, materialKey, {
    readHumanDecisionAuthority,
    humanDecisionAuthorityView,
  });
}

export async function ownerDecisionQueueResponse(request, env) {
  return ownerDecisionQueueResponseImpl(request, env, {
    json,
    readSession,
    exactHumanDecisionResponse,
    hasConfigStore,
    currentControlPlanePayload,
    isOwnerDecisionCandidate,
    ownerDecisionCandidateEvidenceSha256,
    readOwnerDecisionIntent,
    emptyOwnerDecisionQueue,
    uniqueStrings,
    OWNER_DECISION_MAX_CANDIDATES,
    OWNER_DECISION_QUEUE_SCHEMA_VERSION,
  });
}

export async function recordOwnerDecisionResponse(request, env) {
  return recordOwnerDecisionResponseImpl(request, env, {
    json,
    requireSameOrigin,
    readSession,
    hasConfigStore,
    readBoundedJson,
    normalizeOwnerDecisionRequest,
    currentControlPlanePayload,
    currentOwnerDecisionCandidate,
    ownerDecisionCandidateEvidenceSha256,
    humanDecisionTimestamp,
    buildOwnerDecisionIntent,
    canonicalResearchTaskJson,
    humanDecisionRequestKey,
    runtimeInstanceCommand,
    humanDecisionReceipt,
    mirrorConfigJson,
    ownerDecisionArchiveKey,
    ownerDecisionCurrentKey,
    appendAuditLog,
  });
}

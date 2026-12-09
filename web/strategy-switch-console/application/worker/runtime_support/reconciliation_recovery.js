// Reconciliation recovery read model and confirmation helpers extracted from runtime_support.js.
import { accountFactsOptionMatchesBinding } from "../../../account_facts.js";
import { initialEnrollmentBindingsMatch, initialEnrollmentDigest } from "../../console_api/initial_enrollment.js";
import { controlPlaneSnapshotFreshness, earliestControlPlaneTimestamp } from "../../control_plane/helpers.js";
import { HttpError } from "../../http_error.js";
import { humanDecisionAuthorityView, humanDecisionRequestKey, humanDecisionTimestamp, recoveryDecisionMaterialKey } from "../../human_decisions/helpers.js";
import { aggregateReconciliationRecoverySources as aggregateReconciliationRecoverySourcesImpl, readReconciliationRecoveryConfirmation as readReconciliationRecoveryConfirmationImpl, readReconciliationRecoverySources as readReconciliationRecoverySourcesImpl, reconciliationRecoveryControllerReadResponse as reconciliationRecoveryControllerReadResponseImpl, reconciliationRecoveryResponse as reconciliationRecoveryResponseImpl, recordReconciliationRecoveryConfirmationResponse as recordReconciliationRecoveryConfirmationResponseImpl, syncReconciliationRecoverySourceResponse as syncReconciliationRecoverySourceResponseImpl } from "../../reconciliation_recovery/http.js";
import { runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { loadAccountFactsBindings } from "./account_facts.js";
import { appendAuditLog, loadAccountOptionsConfig } from "./config_store.js";
import { readBoundedJson } from "./http_utils.js";
import { exactHumanDecisionResponse, humanDecisionReceipt, publishHumanRecoveryMaterials, readHumanDecisionAuthority } from "./human_decisions.js";
import { mirrorConfigJson } from "./strategy_sync.js";

export async function initialEnrollmentAccountOption(env, item) {
  if (!await initialEnrollmentBindingsMatch(item.candidate, item.facts)
      || item.candidate.platform_id.toLowerCase() !== "ibkr"
      || item.facts.observed_at !== item.candidate.first_observed_at
      || item.facts.observed_at !== item.candidate.last_observed_at) throw new HttpError("initial_enrollment_invalid", 409);
  const config = await loadAccountOptionsConfig(env);
  const configured = await loadAccountFactsBindings(env, { propagateReadErrors: true });
  const bindings = (configured?.bindings || []).filter(binding => binding.platform === "ibkr" && binding.target_id === item.target_id);
  const options = (config.options?.ibkr || []).filter(option => bindings.length === 1 && option.key === bindings[0].account_key);
  if (options.length !== 1 || bindings.length !== 1 || !accountFactsOptionMatchesBinding(options[0], bindings[0])
      || await initialEnrollmentDigest({ account_ids: [bindings[0].account_selector] }, true) !== item.candidate.account_scope_sha256) {
    throw new HttpError("initial_enrollment_identity_mismatch", 409);
  }
  return options[0];
}

function reconciliationRecoveryRuntimeDeps() {
  return {
    readBoundedJson,
    publishHumanRecoveryMaterials,
    appendAuditLog,
    initialEnrollmentAccountOption,
    exactHumanDecisionResponse,
    recoveryDecisionMaterialKey,
    humanDecisionTimestamp,
    humanDecisionRequestKey,
    humanDecisionReceipt,
    runtimeInstanceCommand,
    mirrorConfigJson,
    readHumanDecisionAuthority,
    humanDecisionAuthorityView,
    controlPlaneSnapshotFreshness,
    earliestControlPlaneTimestamp,
  };
}

export async function syncReconciliationRecoverySourceResponse(request, env) {
  return syncReconciliationRecoverySourceResponseImpl(request, env, reconciliationRecoveryRuntimeDeps());
}

export async function reconciliationRecoveryResponse(request, env) {
  return reconciliationRecoveryResponseImpl(request, env, {
    exactHumanDecisionResponse,
    aggregateReconciliationRecoverySources,
  });
}

export async function reconciliationRecoveryControllerReadResponse(request, env, url) {
  return reconciliationRecoveryControllerReadResponseImpl(request, env, url, {
    aggregateReconciliationRecoverySources,
  });
}

export async function readReconciliationRecoveryConfirmation(env, recoveryId) {
  return readReconciliationRecoveryConfirmationImpl(env, recoveryId, {
    readHumanDecisionAuthority,
    humanDecisionAuthorityView,
  });
}

export async function recordReconciliationRecoveryConfirmationResponse(request, env) {
  return recordReconciliationRecoveryConfirmationResponseImpl(request, env, {
    ...reconciliationRecoveryRuntimeDeps(),
    aggregateReconciliationRecoverySources,
  });
}

export async function aggregateReconciliationRecoverySources(env) {
  return aggregateReconciliationRecoverySourcesImpl(env, {
    readReconciliationRecoverySources,
    controlPlaneSnapshotFreshness,
    earliestControlPlaneTimestamp,
    readReconciliationRecoveryConfirmation,
    recoveryDecisionMaterialKey,
    initialEnrollmentAccountOption,
  });
}

export async function readReconciliationRecoverySources(env) {
  return readReconciliationRecoverySourcesImpl(env, {
    initialEnrollmentAccountOption,
  });
}

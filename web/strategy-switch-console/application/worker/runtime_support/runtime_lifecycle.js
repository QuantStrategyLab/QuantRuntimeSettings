// Execution evidence, runtime target lifecycle and account diagnosis response helpers extracted from runtime_support.js.
import { directoryList } from "../../../kv_directory.js";
import { accountDiagnosisAccount as accountDiagnosisAccountImpl, accountDiagnosisContext as accountDiagnosisContextImpl, accountDiagnosisIdentityForTarget as accountDiagnosisIdentityForTargetImpl, accountDiagnosisRecheckStatus as accountDiagnosisRecheckStatusImpl } from "../../account_diagnosis/context.js";
import { accountDiagnosisInternalResponse as accountDiagnosisInternalResponseImpl, accountDiagnosisResponse as accountDiagnosisResponseImpl } from "../../account_diagnosis/http.js";
import { accountDiagnosisNativeReadback as accountDiagnosisNativeReadbackImpl, accountDiagnosisNativeStop as accountDiagnosisNativeStopImpl, dispatchAccountDiagnosis as dispatchAccountDiagnosisImpl, dispatchAccountDiagnosisRecheck as dispatchAccountDiagnosisRecheckImpl, maybeAutoDispatchAccountDiagnosis as maybeAutoDispatchAccountDiagnosisImpl, reconcileAccountDiagnosis as reconcileAccountDiagnosisImpl } from "../../account_diagnosis/native.js";
import { readSession } from "../../auth/session.js";
import { controlPlaneSnapshotFreshness } from "../../control_plane/helpers.js";
import { executionEvidenceStaleTtlSeconds } from "../../execution_evidence_snapshot/helpers.js";
import { aggregateExecutionEvidenceSourcesImpl, executionEvidenceResponseImpl, readExecutionEvidenceSourcesImpl, syncExecutionEvidenceSourceResponseImpl } from "../../execution_evidence_snapshot/http.js";
import { canonicalResearchTaskJson, sha256Hex } from "../../research_task/helpers.js";
import { hasRuntimeInstanceStore, runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { aggregateRuntimeTargetLifecycleSourcesImpl, readRuntimeTargetLifecycleSourcesImpl, runtimeReadbackResponseImpl, runtimeTargetLifecycleResponseImpl, syncRuntimeTargetLifecycleSourceResponseImpl } from "../../runtime_target_lifecycle/http.js";
import { appendAuditLog, configStore, hasConfigStore, loadAccountOptionsConfig, loadAuditLog, readConfigJson, writeConfigJson } from "./config_store.js";
import { githubHeaders } from "./github_variables.js";
import { json, readBoundedJson, requireSameOrigin } from "./http_utils.js";
import { fetchWithTimeout } from "./net_utils.js";
import { requireDedicatedExecutionEvidenceSyncToken } from "./sync_guards.js";

function executionEvidenceRuntimeDeps() {
  return {
    requireDedicatedExecutionEvidenceSyncToken,
    hasConfigStore,
    configStore,
    directoryList,
    json,
    readBoundedJson,
    readConfigJson,
    writeConfigJson,
    loadAuditLog,
    appendAuditLog,
    readSession,
  };
}

export async function syncExecutionEvidenceSourceResponse(request, env) {
  return syncExecutionEvidenceSourceResponseImpl(request, env, executionEvidenceRuntimeDeps());
}

export async function executionEvidenceResponse(request, env) {
  return executionEvidenceResponseImpl(request, env, executionEvidenceRuntimeDeps());
}

export async function aggregateExecutionEvidenceSources(env) {
  return aggregateExecutionEvidenceSourcesImpl(env, executionEvidenceRuntimeDeps());
}

export async function readExecutionEvidenceSources(env) {
  return readExecutionEvidenceSourcesImpl(env, executionEvidenceRuntimeDeps());
}

function runtimeTargetLifecycleRuntimeDeps() {
  return {
    requireDedicatedExecutionEvidenceSyncToken,
    hasConfigStore,
    configStore,
    directoryList,
    json,
    readBoundedJson,
    readConfigJson,
    writeConfigJson,
    appendAuditLog,
    readSession,
    loadAccountOptionsConfig,
    maybeAutoDispatchAccountDiagnosis,
  };
}

export async function syncRuntimeTargetLifecycleSourceResponse(request, env) {
  return syncRuntimeTargetLifecycleSourceResponseImpl(request, env, runtimeTargetLifecycleRuntimeDeps());
}

export async function runtimeReadbackResponse(request, env, url) {
  return runtimeReadbackResponseImpl(request, env, url, runtimeTargetLifecycleRuntimeDeps());
}

export async function runtimeTargetLifecycleResponse(request, env) {
  return runtimeTargetLifecycleResponseImpl(request, env, runtimeTargetLifecycleRuntimeDeps());
}

function accountDiagnosisRuntimeDeps() {
  return {
    json,
    readSession,
    requireSameOrigin,
    readBoundedJson,
    hasConfigStore,
    hasRuntimeInstanceStore,
    loadAccountOptionsConfig,
    readRuntimeTargetLifecycleSources,
    executionEvidenceStaleTtlSeconds,
    controlPlaneSnapshotFreshness,
    runtimeInstanceCommand,
    canonicalResearchTaskJson,
    sha256Hex,
    fetchWithTimeout,
    githubHeaders,
  };
}

export async function accountDiagnosisAccount(env, platform, key) {
  return accountDiagnosisAccountImpl(env, platform, key, accountDiagnosisRuntimeDeps());
}

export async function accountDiagnosisContext(env, platform, key) {
  return accountDiagnosisContextImpl(env, platform, key, accountDiagnosisRuntimeDeps());
}

export async function accountDiagnosisRecheckStatus(env, task) {
  return accountDiagnosisRecheckStatusImpl(env, task, accountDiagnosisRuntimeDeps());
}

export async function accountDiagnosisIdentityForTarget(env, targetId) {
  return accountDiagnosisIdentityForTargetImpl(env, targetId, accountDiagnosisRuntimeDeps());
}

export async function accountDiagnosisNativeStop(env, context, task) {
  return accountDiagnosisNativeStopImpl(env, context, task, accountDiagnosisRuntimeDeps());
}

export async function accountDiagnosisNativeReadback(env, context, task, record, cancelRequested = false) {
  return accountDiagnosisNativeReadbackImpl(env, context, task, record, cancelRequested, accountDiagnosisRuntimeDeps());
}

export async function reconcileAccountDiagnosis(env, requestId, cancel = false) {
  return reconcileAccountDiagnosisImpl(env, requestId, cancel, accountDiagnosisRuntimeDeps());
}

export async function dispatchAccountDiagnosis(env, requestId) {
  return dispatchAccountDiagnosisImpl(env, requestId, accountDiagnosisRuntimeDeps());
}

export async function dispatchAccountDiagnosisRecheck(env, task) {
  return dispatchAccountDiagnosisRecheckImpl(env, task, accountDiagnosisRuntimeDeps());
}

export async function maybeAutoDispatchAccountDiagnosis(env, source) {
  return maybeAutoDispatchAccountDiagnosisImpl(env, source, accountDiagnosisRuntimeDeps());
}

export async function accountDiagnosisResponse(request, env, url) {
  return accountDiagnosisResponseImpl(request, env, url, accountDiagnosisRuntimeDeps());
}

export async function accountDiagnosisInternalResponse(request, env, url) {
  return accountDiagnosisInternalResponseImpl(request, env, url, accountDiagnosisRuntimeDeps());
}

export async function aggregateRuntimeTargetLifecycleSources(env) {
  return aggregateRuntimeTargetLifecycleSourcesImpl(env, runtimeTargetLifecycleRuntimeDeps());
}

export async function readRuntimeTargetLifecycleSources(env) {
  return readRuntimeTargetLifecycleSourcesImpl(env, runtimeTargetLifecycleRuntimeDeps());
}

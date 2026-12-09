// Research task, control-plane, adaptive-selection and M0 source aggregate helpers extracted from runtime_support.js.
import { directoryList } from "../../../kv_directory.js";
import { adaptiveSelectionResponseImpl, aggregateAdaptiveSelectionSourcesImpl, readAdaptiveSelectionSourcesImpl, syncAdaptiveSelectionSourceResponseImpl } from "../../adaptive_selection_snapshot/http.js";
import { readSession } from "../../auth/session.js";
import { controlPlaneSnapshotFreshness, earliestControlPlaneTimestamp } from "../../control_plane/helpers.js";
import { aggregateControlPlaneSources as aggregateControlPlaneSourcesImpl, readControlPlaneSources as readControlPlaneSourcesImpl } from "../../control_plane/http.js";
import { m0ResearchLedgerResponse as m0ResearchLedgerResponseImpl, syncM0ResearchLedgerResponse as syncM0ResearchLedgerResponseImpl } from "../../m0_research/http.js";
import { aggregateResearchTaskSources as aggregateResearchTaskSourcesImpl, readResearchTaskSources as readResearchTaskSourcesImpl, researchTaskResponse as researchTaskResponseImpl, syncResearchTaskSourceResponse as syncResearchTaskSourceResponseImpl } from "../../research_task/http.js";
import { appendAuditLog, configStore, hasConfigStore, readConfigJson, writeConfigJson } from "./config_store.js";
import { json, readBoundedJson } from "./http_utils.js";
import { normalizeResearchTaskSourceSnapshot } from "./research_task.js";
import { requireDedicatedAdaptiveSelectionSyncToken } from "./sync_guards.js";

export async function syncResearchTaskSourceResponse(request, env) {
  return syncResearchTaskSourceResponseImpl(request, env, {
    readBoundedJson,
    appendAuditLog,
    normalizeResearchTaskSourceSnapshot,
  });
}

export async function researchTaskResponse(request, env) {
  return researchTaskResponseImpl(request, env, {
    aggregateResearchTaskSources,
  });
}

export async function aggregateResearchTaskSources(env) {
  return aggregateResearchTaskSourcesImpl(env, {
    readResearchTaskSources,
    controlPlaneSnapshotFreshness,
    earliestControlPlaneTimestamp,
  });
}

export async function readResearchTaskSources(env) {
  return readResearchTaskSourcesImpl(env, {
    normalizeResearchTaskSourceSnapshot,
  });
}

export async function aggregateControlPlaneSources(env) {
  return aggregateControlPlaneSourcesImpl(env);
}

export async function readControlPlaneSources(env) {
  return readControlPlaneSourcesImpl(env);
}

function adaptiveSelectionRuntimeDeps() {
  return {
    requireDedicatedAdaptiveSelectionSyncToken,
    hasConfigStore,
    configStore,
    directoryList,
    json,
    readBoundedJson,
    readConfigJson,
    writeConfigJson,
    appendAuditLog,
    readSession,
  };
}

export async function syncAdaptiveSelectionSourceResponse(request, env) {
  return syncAdaptiveSelectionSourceResponseImpl(request, env, adaptiveSelectionRuntimeDeps());
}

function m0ResearchRuntimeDeps() {
  return { readBoundedJson, appendAuditLog };
}

export async function syncM0ResearchLedgerResponse(request, env) {
  return syncM0ResearchLedgerResponseImpl(request, env, m0ResearchRuntimeDeps());
}

export async function m0ResearchLedgerResponse(request, env) {
  return m0ResearchLedgerResponseImpl(request, env, m0ResearchRuntimeDeps());
}

export async function adaptiveSelectionResponse(request, env) {
  return adaptiveSelectionResponseImpl(request, env, adaptiveSelectionRuntimeDeps());
}

export async function aggregateAdaptiveSelectionSources(env) {
  return aggregateAdaptiveSelectionSourcesImpl(env, adaptiveSelectionRuntimeDeps());
}

export async function readAdaptiveSelectionSources(env) {
  return readAdaptiveSelectionSourcesImpl(env, adaptiveSelectionRuntimeDeps());
}

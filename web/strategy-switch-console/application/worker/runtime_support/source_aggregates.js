import { aggregateControlPlaneSources as aggregateControlPlaneSourcesImpl, readControlPlaneSources as readControlPlaneSourcesImpl } from "../../control_plane/http.js";
import { m0ResearchLedgerResponse as m0ResearchLedgerResponseImpl, syncM0ResearchLedgerResponse as syncM0ResearchLedgerResponseImpl } from "../../m0_research/http.js";
import { appendAuditLog } from "./config_store.js";
import { readBoundedJson } from "./http_utils.js";

export async function aggregateControlPlaneSources(env) {
  return aggregateControlPlaneSourcesImpl(env);
}

export async function readControlPlaneSources(env) {
  return readControlPlaneSourcesImpl(env);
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

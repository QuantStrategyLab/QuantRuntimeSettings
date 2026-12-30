import { dormantAccount } from "../runtime_control_config/helpers.js";
import { RUNTIME_TARGETS } from "../../config.js";
import { OBSERVATION_FIELDS, RUNTIME_OBSERVATION_TTL_SECONDS } from "../runtime_target_lifecycle/constants.js";

const unknown = observed_reason => ({ observed_state: "unknown", observed_reason });
const drift = observed_reason => ({ observed_state: "drift", observed_reason });

function dormantEvidence(deployment) {
  const { execution_jobs: jobs } = deployment;
  if (deployment.effective_runtime_enabled === true) return drift("runtime_enabled");
  if (deployment.effective_dry_run_only === false) return drift("dry_run_disabled");
  if (jobs?.some(job => job.state === "enabled")) return drift("execution_job_enabled");
  if (deployment.scheduler_state === "enabled") return drift("scheduler_enabled");
  return completeEvidence(deployment);
}

function completeEvidence(deployment) {
  const { coverage, execution_jobs: jobs, read_only_jobs: reads, gate_sources: gates } = deployment;
  const required = coverage.required_execution_roles;
  if (!coverage.jobs_complete || !jobs || !required?.length) return unknown("execution_coverage_incomplete");
  if (required.some(role => !jobs.some(job => job.role === role))) return drift("required_execution_job_missing");
  if (!reads || [...jobs, ...reads].some(job => job.state === "unknown")) return unknown("job_state_unknown");
  if (deployment.runtime_enabled === true || deployment.scheduler_state === "mixed") {
    return unknown("inconsistent_deployment_evidence");
  }
  if (!gates || deployment.effective_runtime_enabled !== false || deployment.effective_dry_run_only !== true) {
    return unknown("effective_gates_incomplete");
  }
  return { observed_state: "dormant", observed_reason: "stop_unconfirmed" };
}

function compareDeployment(deployment, intent, mode) {
  const { coverage } = deployment;
  if (coverage?.identity_verified === false) return unknown("runtime_binding_conflict");
  if (coverage?.serving_revision_confirmed !== true) return unknown("serving_revision_unconfirmed");
  if (coverage.identity_verified !== true) return unknown("runtime_identity_unverified");
  if (deployment.gate_sources === "both_conflicting") return drift("conflicting_gate_sources");
  if (intent?.desired_state === "dormant") return dormantEvidence(deployment);
  if (!mode || deployment.effective_runtime_enabled !== true || !deployment.gate_sources
    || typeof deployment.effective_dry_run_only !== "boolean") return unknown("runtime_mode_unavailable");
  return { observed_state: mode, observed_reason: null };
}

function observation(entry, readback, now, intent) {
  if (readback.reason === "runtime_binding_conflict" || readback.reason === "runtime_source_read_failed") {
    return unknown(readback.reason);
  }
  if (intent?.no_runtime && !entry) {
    return { observed_state: "no_runtime", observed_reason: "observation_not_applicable" };
  }
  if (readback.reason && readback.reason !== "runtime_observation_incomplete") return unknown(readback.reason);
  const deployment = entry.target.deployment;
  const oldest = Math.min(Date.parse(entry.observed_at), Date.parse(deployment.observed_at));
  if (now - oldest > RUNTIME_OBSERVATION_TTL_SECONDS * 1000) return unknown("runtime_observation_stale");
  const evidence = Object.fromEntries(OBSERVATION_FIELDS.filter(key => Object.hasOwn(deployment, key))
    .map(key => [key, deployment[key]]));
  return { ...evidence, ...compareDeployment(deployment, intent, readback.execution_mode) };
}

export function runtimeObservation(account, entry, readback, now, registry = RUNTIME_TARGETS) {
  if (readback.reason === "runtime_target_retired") {
    return { desired_state: null, observation_ttl_seconds: RUNTIME_OBSERVATION_TTL_SECONDS,
      observed_state: "no_runtime", observed_reason: readback.reason };
  }
  const id = account.runtime_status_target_id;
  const intent = id?.startsWith(account.platform + ".") ? registry[id] : undefined;
  const dormant = dormantAccount(account.platform, account.key, registry);
  return {
    desired_state: dormant ? "dormant" : null,
    observation_ttl_seconds: RUNTIME_OBSERVATION_TTL_SECONDS,
    ...(!intent && id && account.platform !== "ibkr"
      ? unknown("runtime_binding_missing")
      : observation(entry, readback, now, intent)),
    ...(dormant && account.observation_role?.trim().toLowerCase() === "active" ? drift("stored_role_active") : {}),
  };
}

// Research task normalisation helpers extracted from runtime_support.js.
import { CONTROL_PLANE_CANDIDATE_KINDS } from "../../control_plane/constants.js";
import { normalizeControlPlaneIdentifier } from "../../control_plane/helpers.js";
import { normalizeResearchTask as normalizeResearchTaskImpl, normalizeResearchTaskSourceSnapshot as normalizeResearchTaskSourceSnapshotImpl } from "../../research_task/helpers.js";
import { cleanChoice } from "../../schema_validators.js";
import { STRATEGY_HEALTH_DATA_STATUSES, STRATEGY_HEALTH_DOMAINS } from "../../strategy_health_snapshot/constants.js";
import { normalizeStrategyHealthErrors, normalizeStrategyHealthTimestamp } from "../../strategy_health_snapshot/helpers.js";

export async function normalizeResearchTask(payload, fieldName) {
  return normalizeResearchTaskImpl(payload, fieldName, {
    cleanChoice,
    CONTROL_PLANE_CANDIDATE_KINDS,
    STRATEGY_HEALTH_DOMAINS,
  });
}

export async function normalizeResearchTaskSourceSnapshot(payload, fieldName = "research task source snapshot") {
  return normalizeResearchTaskSourceSnapshotImpl(payload, fieldName, {
    cleanChoice,
    CONTROL_PLANE_CANDIDATE_KINDS,
    STRATEGY_HEALTH_DOMAINS,
    STRATEGY_HEALTH_DATA_STATUSES,
    normalizeControlPlaneIdentifier,
    normalizeStrategyHealthTimestamp,
    normalizeStrategyHealthErrors,
  });
}

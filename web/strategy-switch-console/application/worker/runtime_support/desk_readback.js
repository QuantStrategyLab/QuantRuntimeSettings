// Desk target readback composition helper extracted from runtime_support.js.
import { createDeskTargetReadback } from "../../desk/readback.js";
import { runtimeInstanceCommand } from "../../runtime_instances/command.js";
import { platformRepositories } from "../../strategy_and_account_normalizers/helpers.js";
import { readRiskProfileLegacy } from "./config_store.js";
import { resolveCurrentStrategyForAccount } from "./current_strategies.js";
import { fetchGithubVariables, resolveGithubEnvironment, resolveVariableScope } from "./github_variables.js";
import { aggregateRuntimeTargetLifecycleSources } from "./runtime_lifecycle.js";
import { cleanCurrentRatio, parseJsonObject, runtimeTargetFromServiceTargets, runtimeTargetMatchesAccount, splitSelectorValues } from "./runtime_target_variables.js";

function deskTargetReadbackDeps() {
  return {
    runtimeInstanceCommand,
    readRiskProfileLegacy,
    platformRepositories,
    fetchGithubVariables,
    resolveCurrentStrategyForAccount,
    resolveVariableScope,
    resolveGithubEnvironment,
    runtimeTargetFromServiceTargets,
    parseJsonObject,
    runtimeTargetMatchesAccount,
    cleanCurrentRatio,
    splitSelectorValues,
    readLifecycleSnapshot: aggregateRuntimeTargetLifecycleSources,
  };
}

const deskTargetReadbackImpl = createDeskTargetReadback(deskTargetReadbackDeps());

export async function deskTargetReadback(env, target, actor, suppliedObserved = undefined, suppliedAccountOptions = undefined) {
  return deskTargetReadbackImpl(env, target, actor, suppliedObserved, suppliedAccountOptions);
}

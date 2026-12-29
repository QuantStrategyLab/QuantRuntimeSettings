import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as constants from "../web/strategy-switch-console/application/strategy_health_snapshot/constants.js";
import * as helpers from "../web/strategy-switch-console/application/strategy_health_snapshot/helpers.js";
import { loadWorkerSurface, stripComments, surfaceImportsModule } from "./helpers/worker_surface.mjs";

const surface = await loadWorkerSurface({ applicationModules: ["application/execution_evidence_snapshot/helpers.js"] });
assert.ok(surfaceImportsModule(surface, "execution_evidence_snapshot/helpers.js"));
for (const layer of ["constants.js", "helpers.js"]) {
  assert.equal(
    surface.extraSource.includes(`../strategy_health_snapshot/${layer}`),
    true,
    `Worker stack imports strategy_health_snapshot/${layer}`,
  );
  const src = stripComments(
    await readFile(new URL(`../web/strategy-switch-console/application/strategy_health_snapshot/${layer}`, import.meta.url), "utf8"),
  );
  assert.doesNotMatch(src, /from\s+["'][^"']*(?:runtime_support|worker|application\/worker\/)[^"']*["']/, `${layer} must not import worker modules`);
}
assert.deepEqual(Object.keys(helpers).sort(), ["normalizeStrategyHealthErrors", "normalizeStrategyHealthTimestamp"]);
assert.deepEqual(constants.STRATEGY_HEALTH_DATA_STATUSES, ["ready", "unavailable", "stale"]);
assert.equal(helpers.normalizeStrategyHealthTimestamp("", "x", true), null);
assert.deepEqual(helpers.normalizeStrategyHealthErrors(["snapshot_invalid", "Bad Code", 3]), ["snapshot_invalid"]);
console.log("strategy_health_snapshot_extract_validation: PASS");

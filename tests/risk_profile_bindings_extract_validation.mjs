import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as constants from "../web/strategy-switch-console/application/risk_profile_bindings/constants.js";
import * as helpers from "../web/strategy-switch-console/application/risk_profile_bindings/helpers.js";
import * as runtimeSupport from "../web/strategy-switch-console/application/worker/runtime_support.js";
import { namedTierBinding } from "./helpers/named_tier_binding.mjs";
import { loadWorkerSurface, stripComments, surfaceImportsModule } from "./helpers/worker_surface.mjs";

const surface = await loadWorkerSurface();
for (const layer of ["constants.js", "helpers.js"]) {
  assert.equal(
    surfaceImportsModule(surface, `risk_profile_bindings/${layer}`),
    true,
    `Worker stack imports risk_profile_bindings/${layer}`,
  );
  const src = stripComments(
    await readFile(new URL(`../web/strategy-switch-console/application/risk_profile_bindings/${layer}`, import.meta.url), "utf8"),
  );
  assert.doesNotMatch(src, /from\s+["'][^"']*(?:runtime_support|worker|application\/worker\/)[^"']*["']/, `${layer} must not import worker modules`);
}

for (const key of [
  "RISK_PROFILE_BINDINGS_KEY",
  "RISK_PROFILE_BINDING_REGISTRY_SCHEMA_VERSION",
  "RISK_PROFILE_BINDING_SCHEMA_VERSION",
  "RISK_PROFILE_SELECTION_SCHEMA_VERSION",
  "RISK_PROFILE_PREFERENCES",
]) {
  assert.equal(runtimeSupport[key], constants[key], `runtime_support re-exports ${key}`);
}
for (const key of Object.keys(helpers)) {
  assert.equal(runtimeSupport[key], helpers[key], `runtime_support re-exports ${key}`);
}

const built = await helpers.buildRiskProfileBindings(
  { bindings: [{ platform: "ibkr", target_name: "paper", risk_preference: "LOSS_LIMIT_25" }] },
  { ibkr: [{ target_name: "paper" }] },
  "octocat",
);
assert.equal(built.length, 1);
assert.equal(built[0].no_order, true);
assert.equal(built[0].execution_authority_granted, false);
const registry = await helpers.normalizeRiskProfileBindingRegistry({
  schema_version: constants.RISK_PROFILE_BINDING_REGISTRY_SCHEMA_VERSION,
  bindings: built,
});
assert.equal(registry[0].scope_id, "ibkr--paper");
await assert.rejects(
  () => helpers.buildRiskProfileBindings(
    { bindings: [{ platform: "ibkr", target_name: "missing", risk_preference: "LOSS_LIMIT_25" }] },
    { ibkr: [{ target_name: "paper" }] },
    "octocat",
  ),
  /not configured/,
);

// Six loss limits can be saved; each names its own profile.
const options = { ibkr: [{ target_name: "paper" }, { target_name: "second" }] };
const LIMITS = [15, 20, 25, 30, 35, 40].map((percent) => `LOSS_LIMIT_${percent}`);
for (const risk_preference of LIMITS) {
  const [binding] = await helpers.buildRiskProfileBindings({ bindings: [{ platform: "ibkr", target_name: "paper", risk_preference }] }, options, "octocat");
  assert.equal(binding.profile_selection.risk_preference, risk_preference);
  assert.equal(binding.profile_selection.profile_id, `${risk_preference.toLowerCase()}_v1`);
}
// A named tier is refused as a new choice, but a stored one stays valid and is carried over unchanged.
const NAMED = { CAPITAL_PRESERVATION: "capital_preservation_v1", BALANCED_COMPOUNDING: "balanced_compounding_v1", GROWTH_COMPOUNDING: "growth_compounding_v1" };
assert.deepEqual(constants.RISK_PROFILE_PREFERENCES, [...Object.keys(NAMED), ...LIMITS]);
for (const [risk_preference, profile_id] of Object.entries(NAMED)) {
  const stored = [await namedTierBinding({ platform: "ibkr", target_name: "paper", risk_preference, profile_id }, options, "octocat")];
  assert.deepEqual(await helpers.normalizeRiskProfileBindingRegistry({
    schema_version: constants.RISK_PROFILE_BINDING_REGISTRY_SCHEMA_VERSION, bindings: stored,
  }), stored);
  const request = (paper, second) => ({ bindings: [
    { platform: "ibkr", target_name: "paper", risk_preference: paper },
    { platform: "ibkr", target_name: "second", risk_preference: second },
  ] });
  const kept = await helpers.buildRiskProfileBindings(request(risk_preference, "LOSS_LIMIT_25"), options, "someone-else", stored);
  assert.deepEqual(kept[0], stored[0]);
  assert.equal(kept[1].profile_selection.risk_preference, "LOSS_LIMIT_25");
  const other = Object.keys(NAMED).find((name) => name !== risk_preference);
  for (const [body, known] of [
    [request(risk_preference, "LOSS_LIMIT_25"), []],
    [request(other, "LOSS_LIMIT_25"), stored],
    [request("LOSS_LIMIT_25", risk_preference), stored],
  ]) {
    await assert.rejects(() => helpers.buildRiskProfileBindings(body, options, "octocat", known), /risk_preference is invalid/);
  }
}

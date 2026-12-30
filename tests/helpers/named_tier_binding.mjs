import assert from "node:assert/strict";
import {
  buildRiskProfileBindings,
  calculateRiskProfileBindingSha256,
  calculateRiskProfileSelectionSha256,
} from "../../web/strategy-switch-console/application/risk_profile_bindings/helpers.js";

/** A stored binding from before the loss limits: valid digests around a named tier that can no longer be saved. */
export async function namedTierBinding({ platform, target_name, risk_preference, profile_id }, accountOptions, login) {
  const [binding] = await buildRiskProfileBindings(
    { bindings: [{ platform, target_name, risk_preference: "LOSS_LIMIT_25" }] }, accountOptions, login,
  );
  const selection = { ...binding.profile_selection, risk_preference, profile_id };
  selection.selection_sha256 = await calculateRiskProfileSelectionSha256(selection);
  const named = { ...binding, profile_selection: selection };
  named.binding_sha256 = await calculateRiskProfileBindingSha256(named);
  return named;
}

// A named tier stays readable but cannot be saved, not even again on the account that has it.
export async function namedTierIsNotSavable(call, stored) {
  for (const risk_preference of ["CAPITAL_PRESERVATION", "BALANCED_COMPOUNDING", "GROWTH_COMPOUNDING", "LOSS_LIMIT_50"]) {
    const refused = await call("/api/account-settings", {
      method: "POST",
      body: { platform: "longbridge", key: "hk", identity: stored.identity, expected_risk_revision: stored.risk.revision, risk_preference },
    });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /risk_preference is invalid/);
  }
  assert.deepEqual((await call("/api/account-settings?platform=longbridge&key=hk")).body.risk, stored.risk);
}

// A full replacement carries a stored named tier over unchanged, and one save replaces it with a loss limit.
export async function namedTierIsReplaced(call) {
  const before = (await call("/api/risk-profiles")).body;
  const named = before.bindings.find((item) => item.scope_id === "longbridge--hk");
  assert.equal(named.profile_selection.risk_preference, "BALANCED_COMPOUNDING");
  const replaced = await call("/api/risk-profiles", { method: "POST", body: {
    expected_revision: before.revision,
    bindings: before.bindings.map((item) => ({ platform: item.platform, target_name: item.target_name, risk_preference: item.profile_selection.risk_preference })),
  } });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  assert.deepEqual(replaced.body.bindings.find((item) => item.scope_id === "longbridge--hk"), named);
  const hk = (await call("/api/account-settings?platform=longbridge&key=hk")).body;
  const chosen = await call("/api/account-settings", { method: "POST", body: {
    platform: "longbridge", key: "hk", identity: hk.identity, expected_risk_revision: hk.risk.revision, risk_preference: "LOSS_LIMIT_25",
  } });
  assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
  assert.equal(chosen.body.risk.preference, "LOSS_LIMIT_25");
  assert.equal(chosen.body.risk.revision, hk.risk.revision + 1);
  assert.equal(chosen.body.execution_authority_granted, false);
}

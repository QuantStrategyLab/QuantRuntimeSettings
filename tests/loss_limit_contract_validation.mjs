// The six loss limits in the console's policy catalogue and in the answer to the trading programs.
import assert from "node:assert/strict";
import { validate } from "./console_api_contract_validation.mjs";
import { normalizeAccountOptionsPayload } from "../web/strategy-switch-console/account_options_schema.js";
import { decisionRiskImpact } from "../web/strategy-switch-console/application/console_api/decision_contract.js";
import { riskTierPolicyCatalog } from "../web/strategy-switch-console/application/console_api/risk_tiers.js";
import { resolveRuntimeControlConfig } from "../web/strategy-switch-console/application/runtime_control_config/http.js";

assert.deepEqual(riskTierPolicyCatalog().map(({ tier, composer_mdd_multiple, promotion_size_scale }) => [tier, composer_mdd_multiple, promotion_size_scale]), [
  ["CAPITAL_PRESERVATION", 1, 0.5], ["BALANCED_COMPOUNDING", 1.25, 0.75], ["GROWTH_COMPOUNDING", 1.5, 1],
  ["LOSS_LIMIT_15", 1, 0.5], ["LOSS_LIMIT_20", 1, 0.5], ["LOSS_LIMIT_25", 1, 0.5],
  ["LOSS_LIMIT_30", 1.25, 0.75], ["LOSS_LIMIT_35", 1.25, 0.75], ["LOSS_LIMIT_40", 1.25, 0.75],
]);
for (const policy of riskTierPolicyCatalog()) {
  validate("risk_tier_policy", policy);
  const impact = decisionRiskImpact("strategy_promotion", {}, false, policy.tier);
  assert.deepEqual([impact.tier, impact.policy.policy_id, impact.execution_authority_granted], [policy.tier, policy.policy_id, false]);
}
for (const unknown of ["LOSS_LIMIT_50", "constructor", null]) assert.equal(decisionRiskImpact("strategy_promotion", {}, false, unknown).tier, null);

// Every loss limit is answered as saved; an unknown value is never answered.
const accountOptions = normalizeAccountOptionsPayload({ ibkr: [{
  key: "example-ibkr-1", label: "Example IBKR 1", target_name: "example-ibkr-1", observation_role: "active",
  default_execution_mode: "live", default_strategy_profile: "core_portfolio",
}] });
for (const risk_preference of [15, 20, 25, 30, 35, 40].map(percent => `LOSS_LIMIT_${percent}`).concat("LOSS_LIMIT_50")) {
  const answer = resolveRuntimeControlConfig({
    platform: "ibkr", account: "example-ibkr-1", accountOptions, revision: 7,
    riskBindings: [{ platform: "ibkr", target_name: "example-ibkr-1", scope_id: "ibkr:example-ibkr-1", profile_selection: { risk_preference } }],
  });
  assert.deepEqual([answer.found, answer.trading_enabled, answer.risk_tier],
    [true, true, risk_preference === "LOSS_LIMIT_50" ? null : risk_preference]);
}
console.log("loss_limit_contract_validation: OK");

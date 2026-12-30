import { RISK_TIER_POLICY_BINDINGS } from "../console_api/risk_tiers.js";

export const RISK_PROFILE_BINDINGS_KEY = "risk_profile_bindings";
export const RISK_PROFILE_BINDING_REGISTRY_SCHEMA_VERSION = "qsl.risk_profile_binding_registry.v1";
export const RISK_PROFILE_BINDING_SCHEMA_VERSION = "qsl.risk_profile_binding.v1";
export const RISK_PROFILE_SELECTION_SCHEMA_VERSION = "qsl.risk_profile_selection.v1";
export const RISK_PROFILE_IDS = Object.fromEntries(
  Object.entries(RISK_TIER_POLICY_BINDINGS).map(([tier, policy]) => [tier, policy.profile_id]),
);
export const RISK_PROFILE_PREFERENCES = Object.keys(RISK_PROFILE_IDS);

import { RUNTIME_TARGETS } from "../../config.js";

export function dormantAccount(platform, key, registry = RUNTIME_TARGETS) {
  const target = registry[`${platform}.${key?.trim().toLowerCase()}`];
  if (target) return target.desired_state === "dormant";
  // Private keys and legacy aliases (e.g. live for primary) share the platform floor.
  const entries = Object.keys(registry).filter(id => id.startsWith(platform + "."));
  return entries.length > 0 && entries.every(id => registry[id].desired_state === "dormant");
}

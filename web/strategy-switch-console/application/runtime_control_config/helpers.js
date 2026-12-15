import { RUNTIME_TARGETS } from "../../config.js";

export function dormantAccount(platform, key) {
  const target = RUNTIME_TARGETS[`${platform}.${key?.trim().toLowerCase()}`];
  if (target) return target.desired_state === "dormant";
  // Private keys and legacy aliases (e.g. live for primary) share the platform floor.
  const entries = Object.keys(RUNTIME_TARGETS).filter(id => id.startsWith(platform + "."));
  return entries.length > 0 && entries.every(id => RUNTIME_TARGETS[id].desired_state === "dormant");
}

// Platform metadata projection helper extracted from runtime_support.js.
import { PLATFORM_META } from "../../../config.js";

export async function loadPlatformMeta(env = {}) {
  // Use the same bundled configuration as routing and capability validation.
  // Fetching GitHub main here could mix a newer catalog with an older Worker.
  const merged = Object.fromEntries(Object.entries(PLATFORM_META)
    .map(([platform, meta]) => [platform, { ...meta }]));
  const hidden = new Set(String(env.STRATEGY_SWITCH_HIDDEN_PLATFORMS || "")
    .split(",").map((value) => value.trim().toLowerCase()).filter(Boolean));
  for (const [platform, meta] of Object.entries(merged)) {
    meta.console_visible = !hidden.has(platform);
  }
  return merged;
}

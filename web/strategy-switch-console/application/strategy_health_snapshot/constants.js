import { PLATFORM_CONFIG } from "../../config.js";

export const SUPPORTED_STRATEGY_DOMAINS = Object.freeze([
  ...new Set(Object.values(PLATFORM_CONFIG).flatMap((platform) => platform.supported_domains || [])),
]);
export const STRATEGY_HEALTH_DOMAINS = SUPPORTED_STRATEGY_DOMAINS;
export const STRATEGY_HEALTH_DATA_STATUSES = ["ready", "unavailable", "stale"];

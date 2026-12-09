// Shared constants extracted from runtime_support.js.
import { DCA_PROFILE_DEFAULTS, DEFAULT_ACCOUNT_OPTIONS, DOMAIN_LABELS, FALLBACK_INCOME_LAYER_DEFAULTS, FALLBACK_OPTION_OVERLAY_DEFAULTS, PLATFORM_CONFIG, PLATFORM_META, PLATFORM_MIN_RESERVED_CASH_VARIABLES, PLATFORM_REPOSITORIES, PLATFORM_RESERVED_CASH_RATIO_VARIABLES } from "../../../config.js";
import { DEFAULT_STRATEGY_PROFILES } from "../../../strategy_profiles_asset.js";

import {
  ACCOUNT_OPTIONS_KEY,
  AUDIT_EVENTS_MAX_ROWS,
  CYCLE_HEALTH_HISTORY_PAGE_SIZE,
  CYCLE_HEALTH_SUMMARY_SCHEMA_VERSION,
} from "../../runtime_instances/shared_constants.js";
export {
  ACCOUNT_OPTIONS_KEY,
  AUDIT_EVENTS_MAX_ROWS,
  CYCLE_HEALTH_HISTORY_PAGE_SIZE,
  CYCLE_HEALTH_SUMMARY_SCHEMA_VERSION,
};

export const DEFAULT_REPOSITORY = "QuantStrategyLab/QuantRuntimeSettings";

export const DEFAULT_WORKFLOW = "manual-strategy-switch.yml";

export const STRATEGY_PROFILES_KEY = "strategy_profiles";

export const DECISION_ACTION_SCHEMA_VERSION = "qsl.decision_action_result.v1";

export const OPERATION_SCHEMA_VERSION = "qsl.operation.v1";

export const AUDIT_EVENTS_SCHEMA_VERSION = "qsl.audit_events.v1";

export const DECISION_ACTION_MAX_BODY_BYTES = 8 * 1024;

export const AUDIT_LOG_KEY = "audit_log";

export const AUDIT_LOG_LIMIT = 50;

export const CURRENT_STRATEGIES_TIMEOUT_MS = 25000;

export const CURRENT_STRATEGIES_CACHE_KEY = "current_strategies_cache";

export const CURRENT_STRATEGIES_MEMO_TTL_MS = 60_000;      // 60 sec — a warm isolate re-checks GitHub after this

export const CURRENT_STRATEGIES_KV_FRESH_MS = 5_400_000;   // 90 min — a cold isolate serves the KV entry without any GitHub fan-out

export const CURRENT_STRATEGIES_STALE_TTL_MS = 7_200_000;  // 120 min — return stale plus background refresh before blocking on GitHub

export const CURRENT_STRATEGIES_KV_BUMP_MS = 3_600_000;    // 60 min — ceiling for ts-only rewrites when the content did not change

export const GITHUB_API_TIMEOUT_MS = 8000;

export const GITHUB_LOGIN_REQUEST_TIMEOUT_MS = 20000;

export const V7_PAPER_PREVIEW_PROFILE = "soxl_soxx_core_only_p2_v7_longterm_compounding_cash_reserve";

export const V7_PAPER_APPLICATION_WORKFLOW_REPOSITORY = "QuantStrategyLab/LongBridgePlatform";

export const V7_PAPER_APPLICATION_WORKFLOW = "apply-paper-candidate.yml";

export const V7_PAPER_APPLICATION_UES_REVISION = "b83ef4b3ae67c47d132ddd660ba3ccc60d474c85";

export const V7_PAPER_APPLICATION_SOURCE_COMMIT = "dcdcb579001e0be5579810121fc7894206e06445";

export const V7_PAPER_APPLICATION_TICKET_RE = /^rpt_[0-9a-f]{64}$/;

export const V7_PAPER_APPLICATION_ACCOUNT_KEY = "paper";

export const V7_PAPER_APPLICATION_ACCOUNT_SCOPE = "PAPER";

export const V7_PAPER_APPLICATION_SERVICE = "longbridge-quant-paper-service";

export const V7_PAPER_APPLICATION_MAX_BODY_BYTES = 16 * 1024;

export const V7_PAPER_APPLICATION_STATUSES = ["approved", "claimed", "applied_paused", "rejected", "uncertain"];

export const V7_PAPER_APPLICATION_DISPATCH_STATES = ["pending", "sent", "unknown"];

export const V7_PAPER_APPLICATION_REASON_CODES = ["", "readback_mismatch", "workflow_rejected", "workflow_uncertain", "dispatch_unverified", "account_changed", "qualification_failed"];

export const V7_PAPER_APPLICATION_DO_ACTIONS = new Set([
  "application_create", "application_latest", "application_read", "application_mark_dispatch", "application_claim", "application_result",
]);

export const SWITCH_ACTIVATION_CONNECTED = false;

const LIVE_CONTINUITY_STATES = [
  "NONE",
  "ACTIVE_LKG",
  "ACTIVE_REDUCED",
  "RECONCILE_ONLY",
  "RISK_REDUCTION_ONLY",
  "PAUSED",
  "ROLLBACK_LKG",
];

const SECURITY_HEADERS = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "frame-src https://fred.stlouisfed.org/graph/graph-landing.php",
    "form-action 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
  ].join("; "),
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

export const BOOTSTRAP_CONFIG_JS = [
  "// Generated from non-secret console configuration. Do not edit by hand.",
  `window.__PLATFORM_META__ = ${JSON.stringify(PLATFORM_META)};`,
  `window.__PLATFORM_REPOSITORIES__ = ${JSON.stringify(PLATFORM_REPOSITORIES)};`,
  `window.__PLATFORM_CONFIG__ = ${JSON.stringify(PLATFORM_CONFIG)};`,
  `window.__DEFAULT_ACCOUNT_OPTIONS__ = ${JSON.stringify(DEFAULT_ACCOUNT_OPTIONS)};`,
  `window.__DOMAIN_LABELS__ = ${JSON.stringify(DOMAIN_LABELS)};`,
  `window.__DEFAULT_STRATEGY_PROFILES__ = ${JSON.stringify(DEFAULT_STRATEGY_PROFILES)};`,
  `window.__DCA_PROFILE_DEFAULTS__ = ${JSON.stringify(DCA_PROFILE_DEFAULTS)};`,
  `window.__INCOME_LAYER_DEFAULTS__ = ${JSON.stringify(FALLBACK_INCOME_LAYER_DEFAULTS)};`,
  `window.__OPTION_OVERLAY_DEFAULTS__ = ${JSON.stringify(FALLBACK_OPTION_OVERLAY_DEFAULTS)};`,
  `window.__PLATFORM_MIN_RESERVED_CASH_VARIABLES__ = ${JSON.stringify(PLATFORM_MIN_RESERVED_CASH_VARIABLES)};`,
  `window.__PLATFORM_RESERVED_CASH_RATIO_VARIABLES__ = ${JSON.stringify(PLATFORM_RESERVED_CASH_RATIO_VARIABLES)};`,
].join("\n");

export const BOOT_RECOVERY_JS = [
  "(() => {",
  "  const delayMs = 20_000;",
  "  window.setTimeout(() => {",
  "    if (!document.body?.classList.contains('app-loading')) return;",
  "    document.body.classList.remove('app-loading');",
  "    const login = document.getElementById('login-link');",
  "    if (login) login.hidden = false;",
  "  }, delayMs);",
  "})();",
].join("\n");

export const ACCOUNT_FACTS_DO_ACTIONS = new Set([
  "account_external_flow_put",
  "account_executions_put", "account_executions_read",
  "account_period_return_put", "account_period_return_read", "account_daily_native_return_research_read",
  "account_facts_put", "account_facts_read", "account_facts_list", "account_facts_history_read", "account_facts_history_put",
  "binance_wallet_history_put", "binance_wallet_history_read",
  "binance_detail_put", "binance_detail_read",
]);

export {
  LIVE_CONTINUITY_STATES,
  SECURITY_HEADERS,
};

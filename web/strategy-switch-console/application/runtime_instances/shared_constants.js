// Pure shared storage/page-size constants consumed by both Durable Object
// handlers and Worker runtime_support without coupling runtime_instances -> worker.
export const CYCLE_HEALTH_HISTORY_PAGE_SIZE = 50;
export const CYCLE_HEALTH_SUMMARY_SCHEMA_VERSION = "qsl_runtime_cycle_health_state_summary.v1";
export const ACCOUNT_OPTIONS_KEY = "account_options";
export const AUDIT_EVENTS_MAX_ROWS = 101;

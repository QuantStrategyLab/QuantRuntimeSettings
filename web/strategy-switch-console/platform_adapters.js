/**
 * Unified platform adapter descriptor registry (single source of truth).
 *
 * Pure leaf module with zero dependencies so both Worker application code and
 * browser frontend code share one canonical definition of platform labels,
 * short codes, identity rules, external cash-flow sources, capabilities, and
 * default control-plane observation roles.
 */

const DEFAULT_DAILY_PROJECTION_POLICY = Object.freeze({
  strictReceiptValidation: false,
  allowUnboundLegacyRecord: false,
});

export const PLATFORM_DESCRIPTORS = Object.freeze({
  ibkr: Object.freeze({
    id: "ibkr",
    label: "IBKR",
    shortCode: "IB",
    identityStyle: "account_id",
    accountIdPattern: /^(?:U|DU)[0-9]+$/,
    paperAccountIdPattern: /^DU\d+$/i,
    sourceKinds: Object.freeze(["deployment_runtime_account"]),
    externalFlowSource: "ibkr_flex",
    capabilities: Object.freeze({
      history: true,
      externalFlow: true,
      runtimeControl: true,
      storedCredentialMaintenance: true,
    }),
    dailyProjection: DEFAULT_DAILY_PROJECTION_POLICY,
    defaultObservationRole: "active",
    retired: false,
  }),
  longbridge: Object.freeze({
    id: "longbridge",
    label: "LongBridge",
    shortCode: "LB",
    identityStyle: "region_or_env",
    accountIdPattern: null,
    paperAccountIdPattern: null,
    sourceKinds: Object.freeze(["deployment_scope_token_version", "deployment_scope_stable"]),
    externalFlowSource: "longbridge_cashflow",
    capabilities: Object.freeze({
      history: true,
      externalFlow: true,
      runtimeControl: true,
      storedCredentialMaintenance: false,
    }),
    dailyProjection: Object.freeze({
      strictReceiptValidation: false,
      allowUnboundLegacyRecord: true,
    }),
    defaultObservationRole: "active",
    retired: false,
  }),
  schwab: Object.freeze({
    id: "schwab",
    label: "Schwab",
    shortCode: "SC",
    identityStyle: "live_or_paper",
    accountIdPattern: null,
    paperAccountIdPattern: null,
    sourceKinds: Object.freeze(["deployment_runtime_account"]),
    externalFlowSource: "schwab_transactions",
    capabilities: Object.freeze({
      history: true,
      externalFlow: true,
      runtimeControl: true,
      storedCredentialMaintenance: false,
    }),
    dailyProjection: Object.freeze({
      strictReceiptValidation: true,
      allowUnboundLegacyRecord: false,
    }),
    defaultObservationRole: "active",
    retired: false,
  }),
  firstrade: Object.freeze({
    id: "firstrade",
    label: "Firstrade",
    shortCode: "FT",
    identityStyle: "live_or_paper",
    accountIdPattern: null,
    paperAccountIdPattern: null,
    sourceKinds: Object.freeze(["deployment_runtime_account"]),
    externalFlowSource: "firstrade_history",
    capabilities: Object.freeze({
      history: true,
      externalFlow: true,
      runtimeControl: true,
      storedCredentialMaintenance: false,
    }),
    dailyProjection: DEFAULT_DAILY_PROJECTION_POLICY,
    defaultObservationRole: "active",
    retired: false,
  }),
  binance: Object.freeze({
    id: "binance",
    label: "Binance",
    shortCode: "BN",
    identityStyle: "dormant",
    accountIdPattern: null,
    paperAccountIdPattern: null,
    sourceKinds: Object.freeze([]),
    externalFlowSource: null,
    capabilities: Object.freeze({
      history: false,
      externalFlow: false,
      runtimeControl: false,
      storedCredentialMaintenance: false,
    }),
    dailyProjection: DEFAULT_DAILY_PROJECTION_POLICY,
    defaultObservationRole: "snapshot_only",
    retired: true,
  }),
});

export const SUPPORTED_PLATFORM_IDS = Object.freeze(Object.keys(PLATFORM_DESCRIPTORS));

function normalizePlatformKey(platform) {
  return typeof platform === "string" ? platform.trim().toLowerCase() : "";
}

/** Return the canonical descriptor for a known platform, or null if unrecognized. */
export function getPlatformDescriptor(platform) {
  const key = normalizePlatformKey(platform);
  return Object.hasOwn(PLATFORM_DESCRIPTORS, key) ? PLATFORM_DESCRIPTORS[key] : null;
}

/** Canonical human-facing display label (e.g. "IBKR", "LongBridge", "Schwab"). */
export function platformLabel(platform) {
  const descriptor = getPlatformDescriptor(platform);
  if (descriptor) return descriptor.label;
  const raw = typeof platform === "string" ? platform.trim() : "";
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : "";
}

/** Canonical 2-letter avatar badge code (e.g. "IB", "LB", "SC", "FT", "BN"). */
export function platformShortCode(platform) {
  const descriptor = getPlatformDescriptor(platform);
  if (descriptor) return descriptor.shortCode;
  const key = normalizePlatformKey(platform);
  for (const item of Object.values(PLATFORM_DESCRIPTORS)) {
    if (key.includes(item.id)) return item.shortCode;
  }
  return key.slice(0, 2).toUpperCase() || "AC";
}

/** Qualified external cash-flow source name for a platform, or null if unsupported. */
export function platformExternalFlowSource(platform) {
  return getPlatformDescriptor(platform)?.externalFlowSource ?? null;
}

/** Allowed account-facts source_binding.kind values for a platform. */
export function platformSourceKinds(platform) {
  return getPlatformDescriptor(platform)?.sourceKinds ?? [];
}

/** Whether daily account-facts history series are supported for this platform. */
export function platformSupportsHistory(platform) {
  return getPlatformDescriptor(platform)?.capabilities.history ?? true;
}

/** Default control-plane observation role when config omits an explicit role. */
export function platformDefaultObservationRole(platform) {
  return getPlatformDescriptor(platform)?.defaultObservationRole ?? "active";
}

/** True when a platform has been retired and should be excluded from active Desk views. */
export function isPlatformRetired(platform) {
  return getPlatformDescriptor(platform)?.retired === true;
}

/** True when a platform names accounts by validated broker account IDs (e.g., IBKR U/DU IDs). */
export function platformUsesBrokerAccountId(platform) {
  return getPlatformDescriptor(platform)?.identityStyle === "account_id";
}

/** Return the validated broker account ID for platforms that use one, or null. */
export function validatePlatformAccountId(platform, value) {
  const pattern = getPlatformDescriptor(platform)?.accountIdPattern ?? null;
  if (!pattern || typeof value !== "string") return null;
  const raw = value.trim();
  return pattern.test(raw) ? raw : null;
}

/** True when a broker account ID matches a platform's paper-account pattern (e.g., IBKR DU*). */
export function isPlatformPaperAccountId(platform, value) {
  const pattern = getPlatformDescriptor(platform)?.paperAccountIdPattern ?? null;
  if (!pattern || typeof value !== "string") return false;
  return pattern.test(value.trim());
}

/** True when the console reads a stored credential-maintenance record for this platform. */
export function platformHasStoredCredentialMaintenance(platform) {
  return getPlatformDescriptor(platform)?.capabilities.storedCredentialMaintenance === true;
}

/** Declarative runtime-daily projection validation & storage policy for a platform. */
export function platformDailyProjectionPolicy(platform) {
  return getPlatformDescriptor(platform)?.dailyProjection ?? DEFAULT_DAILY_PROJECTION_POLICY;
}

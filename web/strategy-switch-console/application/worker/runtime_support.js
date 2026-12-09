// deploy: 2026-06-30 — config driven by platform-config.json
import {
  MARKET_BENCHMARK_DO_ACTIONS,
  requireMarketBenchmarkSyncToken,
  marketBenchmarkResponse,
  requireMarketBenchmarkRevisionToken,
  reviseMarketBenchmarkResponse,
  syncMarketBenchmarkResponse,
} from "../market_benchmark/http.js";
import {
  OWNER_DECISION_INTENT_PREFIX,
  OWNER_DECISION_CURRENT_PREFIX,
  OWNER_DECISION_INTENT_SCHEMA_VERSION,
  OWNER_DECISION_QUEUE_SCHEMA_VERSION,
  OWNER_DECISION_CHOICES,
  OWNER_DECISION_MAX_CANDIDATES,
} from "../approval/constants.js";
import { currentOwnerDecisionCandidate, normalizeOwnerDecisionRequest, ownerDecisionCandidateEvidenceSha256, buildOwnerDecisionIntent, calculateOwnerDecisionSha256, ownerDecisionArchiveKey, ownerDecisionCurrentKey, emptyOwnerDecisionQueue } from "../approval/helpers.js";
import { RESEARCH_PROMOTION_TICKET_PREFIX, RESEARCH_PROMOTION_TICKET_SCHEMA, RESEARCH_PROMOTION_QUEUE_SCHEMA, RESEARCH_PROMOTION_MAX_TICKETS, RESEARCH_PROMOTION_MAX_BODY_BYTES, RESEARCH_PROMOTION_EXECUTION_MODES, DEFAULT_RESEARCH_PROMOTION_RISK_PROFILE } from "../research_promotion/constants.js";
import { requireDedicatedResearchPromotionSyncToken, researchPromotionTicketKey, platformSupportsBrokerPaperMode, supportedBrokerEnvironmentsForPlatform, normalizeResearchPromotionRiskProfile, normalizePromotionConfirmation, RESEARCH_SUMMARY_HAN, RESEARCH_SUMMARY_LATIN, RESEARCH_SUMMARY_DIGIT, RESEARCH_SUMMARY_LOCALE_FIELDS, RESEARCH_SUMMARY_NEW_KEYS, RESEARCH_SUMMARY_OLD_KEYS, RESEARCH_SUMMARY_HIDDEN, researchSummaryExactKeys, researchSummaryCodePointLength, researchSummarySegment, sameResearchSummaryMaterial, readBilingualResearchPromotionExplanation, readLegacyResearchPromotionExplanation, normalizeSavedResearchPromotionExplanation, normalizeResearchPromotionSummary, normalizeResearchPromotionTicket, attachPromotionQueueReadMetadata } from "../research_promotion/tickets.js";
import {
  RESEARCH_TASK_SOURCE_PREFIX,
  RESEARCH_TASK_SOURCE_SCHEMA_VERSION,
  RESEARCH_TASK_SCHEMA_VERSION,
  RESEARCH_TASK_DASHBOARD_SCHEMA_VERSION,
  RESEARCH_TASK_MAX_SOURCES,
  RESEARCH_TASK_MAX_BODY_BYTES,
  RESEARCH_TASK_DEFAULT_STALE_TTL_SECONDS,
  RESEARCH_TASK_OBJECTIVES,
} from "../research_task/constants.js";
import { requireDedicatedResearchTaskSyncToken, researchTaskSourceKey, assertExactFields, assertRequiredAndOptionalFields, normalizeResearchTaskIdentity, normalizeResearchTaskDigest, normalizeResearchTaskRevision, normalizeResearchTaskTimestamp, normalizeResearchTaskText, assertResearchTaskHasNoUnsafeMaterial, canonicalResearchTaskJson, sha256Hex, calculateResearchTaskSha256, normalizeResearchTaskRepository, normalizeResearchTaskBound, emptyResearchTaskSourceSnapshot, emptyResearchTaskPayload, researchTaskStaleTtlSeconds } from "../research_task/helpers.js";

import {
  ACCOUNT_DIAGNOSIS_REQUEST_PATH,
  ACCOUNT_DIAGNOSIS_INTERNAL_PREFIX,
  ACCOUNT_DIAGNOSIS_TARGET_ID,
  ACCOUNT_DIAGNOSIS_TARGETS,
  ACCOUNT_DIAGNOSIS_TRIGGERS,
  ACCOUNT_DIAGNOSIS_STATUSES,
  ACCOUNT_DIAGNOSIS_REASON_CODES,
  ACCOUNT_DIAGNOSIS_MAX_BODY_BYTES,
  ACCOUNT_DIAGNOSIS_SUMMARY_MAX_CHARS,
  ACCOUNT_DIAGNOSIS_DEDUPE_WINDOW_MS,
  ACCOUNT_DIAGNOSIS_AUTO_ENABLED_ENV,
  ACCOUNT_DIAGNOSIS_DO_ACTIONS,
  ACCOUNT_DIAGNOSIS_CONFLICT_REASON_TEXT,
} from "../account_diagnosis/constants.js";
import {
  accountDiagnosisConflict,
  accountDiagnosisErrorPayload,
  accountDiagnosisTaskFromRow,
} from "../account_diagnosis/helpers.js";
import {
  requireAccountDiagnosisToken,
  accountDiagnosisRequestId,
  accountDiagnosisChecks,
  accountDiagnosisHasConfirmedAttention,
  accountDiagnosisStateFingerprint,
  accountDiagnosisTargetSpec,
  accountDiagnosisPublicTask,
  accountDiagnosisInternalTask,
  accountDiagnosisNativeContext,
  accountDiagnosisNativeRequest,
  accountDiagnosisAutoEnabled,
} from "../account_diagnosis/checks.js";
import { accountDiagnosisNativeIO } from "../account_diagnosis/native.js";
import {
  HK_STOP_DO_ACTIONS,
  HK_STOP_REQUEST_ID,
  HK_STOP_TARGET_ID,
} from "../hk_stop/constants.js";
import {
  hkStopDigestOrEmpty,
  hkStopExactObject,
  hkStopIdentityComplete,
  hkStopObservation,
  hkStopSourceIdentity,
  normalizeHkStopResult,
  presentHkStop,
} from "../hk_stop/helpers.js";
import { RUNTIME_CONTROL_DO_ACTIONS } from "../runtime_control/constants.js";
import { presentRuntimeControl, runtimeControlIdentityIsComplete } from "../runtime_control/helpers.js";
import {
  CONTROL_PLANE_SNAPSHOT_KEY,
  CONTROL_PLANE_SOURCE_PREFIX,
  CONTROL_PLANE_SOURCE_SCHEMA_VERSION,
  CONTROL_PLANE_SOURCE_RETIREMENTS_KEY,
  CONTROL_PLANE_ATTENTION_STATUSES,
  CONTROL_PLANE_MAX_SOURCES,
  CONTROL_PLANE_MAX_BODY_BYTES,
  CONTROL_PLANE_DEFAULT_STALE_TTL_SECONDS,
  CONTROL_PLANE_RESEARCH_SCHEDULE_UTC_DAYS,
  CONTROL_PLANE_RESEARCH_SCHEDULE_UTC_HOUR,
  CONTROL_PLANE_RESEARCH_DELIVERY_GRACE_MS,
  CONTROL_PLANE_CANDIDATE_KINDS,
  CONTROL_PLANE_STAGES,
  CONTROL_PLANE_AUTOMATION_STATES,
  FORWARD_OBSERVATION_RESEARCH_STAGES,
} from "../control_plane/constants.js";
import {
  controlPlaneDecisionExpiryAt,
  isOwnerDecisionCandidate,
  normalizeControlPlaneSourceRetirements,
  controlPlaneSourceKey,
  controlPlaneSnapshotFreshness,
  controlPlaneResearchSnapshotFreshness,
  nextControlPlaneResearchScheduleAfter,
  mergeControlPlaneFreshness,
  earliestControlPlaneTimestamp,
  requireDedicatedControlPlaneSyncToken,
  requireControlPlaneSourceSyncToken,
  normalizeControlPlaneSnapshot,
  normalizeControlPlaneSourceSnapshot,
  emptyControlPlaneSourceSnapshot,
  normalizeControlPlaneCandidates,
  normalizeForwardObservation,
  normalizeForwardObservationDate,
  normalizeControlPlaneIdentifier,
  normalizeControlPlaneLifecycle,
  normalizeControlPlaneEvidence,
  normalizeControlPlaneRecommendation,
  normalizeControlPlaneSummary,
  normalizeControlPlaneAttention,
  normalizeControlPlanePolicy,
  emptyControlPlanePayload,
  controlPlaneStaleTtlSeconds,
} from "../control_plane/helpers.js";
import {
  HUMAN_DECISION_DO_ACTIONS,
  RESEARCH_PROMOTION_REVIEW_INVALID,
} from "../human_decisions/constants.js";
import { ResearchPromotionReviewMaterialError, humanDecisionRequestKey, researchPromotionMaterialKey, researchPromotionReviewMaterial, researchPromotionReviewBinding, promotionReviewBindingsMatch, promotionMaterialReviewBinding, recoveryDecisionMaterialKey, humanDecisionTimestamp, recoveryMaterialEligible, humanDecisionAuthorityView } from "../human_decisions/helpers.js";
import {
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_PATH,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_AUDIENCE,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_REPOSITORY,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_REF,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_WORKFLOW_REF,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_JWKS_URL,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_MAX_TOKEN_BYTES,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_MAX_JWKS_BYTES,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_TIMEOUT_MS,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_REQUEST_TIMEOUT_MS,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_MAX_BODY_BYTES,
  ACCOUNT_SETTINGS_DO_ACTIONS,
  ACCOUNT_SETTING_OVERRIDE_FIELDS,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_REQUEST_KEY,
} from "../account_settings/constants.js";
import { accountSettingsIdentity, accountSettingsIdentityIsComplete, accountSettingsProfileName, accountSettingPositiveAmount, accountSettingRatio, applyAccountSettingOverrides, accountSettingsOperations, accountSettingsPayload, accountSettingsAuditChanges, profileDefinesOptionOverlay, optionOverlayDraftAllowed, accountSettingsProfileApplicationIsFixedHk, decodeProfileApplicationJwtPart } from "../account_settings/helpers.js";
import {
  readGitHubProfileApplicationJwks,
  verifyGitHubProfileApplicationToken,
  readGitHubProfileApplicationRequestBody,
} from "../account_settings/oidc.js";
import {
  RECONCILIATION_RECOVERY_SOURCE_PREFIX,
  RECONCILIATION_RECOVERY_CONFIRMATION_PREFIX,
  RECONCILIATION_RECOVERY_CURRENT_PREFIX,
  RECONCILIATION_RECOVERY_SOURCE_SCHEMA_VERSION,
  RECONCILIATION_RECOVERY_DASHBOARD_SCHEMA_VERSION,
  RECONCILIATION_RECOVERY_CONFIRMATION_SCHEMA_VERSION,
  RECONCILIATION_RECOVERY_CONTROLLER_READ_SCHEMA_VERSION,
  RECONCILIATION_RECOVERY_MAX_SOURCES,
  RECONCILIATION_RECOVERY_MAX_BODY_BYTES,
  RECONCILIATION_RECOVERY_DEFAULT_STALE_TTL_SECONDS,
  RECONCILIATION_RECOVERY_MAX_SAMPLE_WINDOW_MS,
  RECONCILIATION_RECOVERY_PLATFORMS,
  RECONCILIATION_RECOVERY_ENVIRONMENTS,
  RECONCILIATION_RECOVERY_STATES,
  RECONCILIATION_RECOVERY_READINESS,
  RECONCILIATION_RECOVERY_DUAL_REVIEW_OUTCOMES,
  RECONCILIATION_RECOVERY_MAX_REQUESTS,
} from "../reconciliation_recovery/constants.js";
import {
  requireDedicatedReconciliationRecoverySyncToken,
  requireDedicatedReconciliationRecoveryControllerToken,
  reconciliationRecoverySourceKey,
  reconciliationRecoveryConfirmationArchiveKey,
  reconciliationRecoveryConfirmationCurrentKey,
  reconciliationRecoveryStaleTtlSeconds,
  reconciliationRecoveryEvidenceFreshness,
  reconciliationRecoveryDecisionExpiryAt,
  currentReconciliationRecoveryRequest,
  normalizeReconciliationRecoveryConfirmationRequest,
  calculateReconciliationRecoveryConfirmationSha256,
  buildReconciliationRecoveryConfirmation,
  normalizeReconciliationRecoveryConfirmation,
  normalizeReconciliationRecoverySourceSnapshot,
  normalizeReconciliationRecoveryRequest,
  emptyReconciliationRecoverySourceSnapshot,
  emptyReconciliationRecoveryPayload,
} from "../reconciliation_recovery/helpers.js";
import {
  M0_RESEARCH_TRANSPORT_SCHEMA_VERSION,
  M0_RESEARCH_LEDGER_SCHEMA_VERSION,
  M0_RESEARCH_DASHBOARD_SCHEMA_VERSION,
  M0_RESEARCH_STORAGE_SCHEMA_VERSION,
  M0_RESEARCH_CURRENT_KEY,
  M0_RESEARCH_ARCHIVE_PREFIX,
  M0_RESEARCH_MAX_BODY_BYTES,
  M0_RESEARCH_RETENTION_SECONDS,
  M0_RESEARCH_ALLOWED_SOURCE_REPOSITORY,
  M0_RESEARCH_ALLOWED_PRODUCER_REPOSITORY,
  M0_RESEARCH_SUBJECT_KINDS,
  M0_RESEARCH_HORIZONS,
  M0_RESEARCH_STATES,
  M0_RESEARCH_CONFIDENCE,
  M0_RESEARCH_STYLES,
  M0_RESEARCH_SUMMARY_FIELDS,
} from "../m0_research/constants.js";
import {
  requireDedicatedM0ResearchSyncToken,
  normalizeM0ResearchLedgerTransport,
  normalizeM0ResearchLedgerStorageRecord,
  normalizeM0ResearchLedger,
  normalizeM0ResearchLedgerSummary,
  m0ResearchSummariesEqual,
  normalizeM0ResearchLedgerPolicy,
  normalizeM0ResearchSubject,
  normalizeM0ResearchObservation,
  normalizeM0ResearchContext,
  normalizeM0ResearchFreshness,
  calculateM0ResearchHorizonViews,
  projectM0ResearchDashboardForRead,
  projectM0ResearchObservationFreshness,
  normalizeM0ResearchHorizonView,
  summarizeM0ResearchSubjects,
  normalizeM0ResearchErrorCodes,
  normalizeM0ResearchRepository,
  normalizeM0ResearchRevision,
  normalizeM0ResearchProducer,
  normalizeM0ResearchSourceArtifact,
  normalizeM0ResearchArtifactId,
  normalizeM0ResearchIdentifier,
  normalizeM0ResearchTimestamp,
  normalizeM0ResearchDate,
  normalizeM0ResearchCount,
  normalizeM0ResearchText,
  assertM0ResearchUnique,
  assertM0ResearchSortedUnique,
  canonicalM0ResearchLedgerJson,
  calculateM0ResearchLedgerSha256,
  emptyM0ResearchDashboardPayload,
} from "../m0_research/helpers.js";
import { m0ResearchLedgerReplayError, m0ResearchLedgerArchiveKey, writeM0ResearchLedgerRecord, readCurrentM0ResearchLedgerRecord } from "../m0_research/http.js";
import {
  AUTH_CONFIG_KEY,
  OAUTH_STATE_COOKIE,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
} from "../auth/constants.js";
import {
  authorizedOrgLogins,
  hasOrgMatch,
  isAdminLogin,
  isAdminPrincipal,
  isAllowedPrincipal,
  loadAuthConfig,
  normalizeAuthConfigPayload,
} from "../auth/principals.js";
import {
  cleanGithubLogin,
  cleanGithubOrg,
  normalizeLoginList,
  normalizeOrgList,
  parseLoginList,
  parseOrgList,
  uniqueStrings,
} from "../auth/identity_lists.js";
import { requireEnv } from "../auth/require_env.js";
import {
  base64UrlDecode,
  base64UrlEncodeBytes,
  base64UrlEncodeJson,
  clearCookie,
  clearOAuthCookie,
  cookie,
  parseCookies,
  randomToken,
} from "../auth/cookies.js";
import {
  cleanBoolean,
  cleanChoice,
  cleanLabel,
  cleanNonNegativeNumber,
  cleanNumberText,
  cleanOptionalBoolean,
  cleanPositiveNumber,
  cleanRatio,
  cleanRepositoryName,
  cleanSlug,
} from "../schema_validators.js";
import {
  STRATEGY_HEALTH_SNAPSHOT_KEY,
  STRATEGY_HEALTH_MAX_BODY_BYTES,
  STRATEGY_HEALTH_DEFAULT_STALE_TTL_SECONDS,
  STRATEGY_HEALTH_STATUSES,
  STRATEGY_HEALTH_DOMAINS,
  STRATEGY_HEALTH_DATA_STATUSES,
} from "../strategy_health_snapshot/constants.js";
import {
  normalizeStrategyHealthSnapshot,
  normalizeStrategyHealthStrategies,
  normalizeStrategyHealthSummary,
  normalizeStrategyHealthComponents,
  normalizeStrategyHealthDecision,
  normalizeStrategyHealthReview,
  normalizeStrategyHealthSummaryObject,
  normalizeStrategyHealthFreshness,
  normalizeStrategyHealthAge,
  normalizeStrategyHealthScore,
  normalizeStrategyHealthTimestamp,
  normalizeStrategyHealthText,
  sanitizeStrategyHealthText,
  normalizeStrategyHealthErrors,
  normalizeStrategyHealthPolicy,
  emptyStrategyHealthPayload,
  strategyHealthStaleTtlSeconds,
} from "../strategy_health_snapshot/helpers.js";
import {
  ADAPTIVE_SELECTION_SOURCE_PREFIX,
  ADAPTIVE_SELECTION_SOURCE_SCHEMA_VERSION,
  ADAPTIVE_SELECTION_DASHBOARD_SCHEMA_VERSION,
  ADAPTIVE_SELECTION_DECISION_SCHEMA_VERSION,
  ADAPTIVE_SELECTION_MAX_SOURCES,
  ADAPTIVE_SELECTION_MAX_BODY_BYTES,
  ADAPTIVE_SELECTION_DEFAULT_STALE_TTL_SECONDS,
  ADAPTIVE_SELECTION_AUTHORITY,
} from "../adaptive_selection_snapshot/constants.js";
import {
  adaptiveSelectionSourceKey,
  normalizeAdaptiveSelectionSourceSnapshot,
  normalizeAdaptiveSelectionDecision,
  normalizeAdaptiveSelectionMarketContext,
  normalizeAdaptiveSelectionCandidate,
  normalizeAdaptiveSelectionReleaseDigest,
  normalizeAdaptiveSelectionDigest,
  isAdaptiveSelectionFloatPath,
  canonicalAdaptiveSelectionNumber,
  canonicalAdaptiveSelectionDecisionJson,
  calculateAdaptiveSelectionDecisionDigest,
  normalizeAdaptiveSelectionSummary,
  emptyAdaptiveSelectionSourceSnapshot,
  emptyAdaptiveSelectionPayload,
  adaptiveSelectionStaleTtlSeconds,
} from "../adaptive_selection_snapshot/helpers.js";
import {
  BINANCE_PRIVATE_SCOPE_KEY,
  BINANCE_PRIVATE_SCOPE_MAX_BODY_BYTES,
  BINANCE_PRIVATE_SCOPE_MAX_ASSETS,
  BINANCE_PRIVATE_SCOPE_WRITE_TTL_SECONDS,
  BINANCE_PRIVATE_SCOPE_INGEST_MAX_AGE_MS,
  BINANCE_PRIVATE_SCOPE_FUTURE_SKEW_MS,
  BINANCE_PRIVATE_SCOPE_READ_MAX_AGE_MS,
} from "../binance_private_scope/constants.js";
import {
  normalizeBinancePrivateScopeReport,
  normalizeBinancePrivateScopeDecimal,
  binancePrivateScopeDecimalIsZero,
} from "../binance_private_scope/helpers.js";
import {
  EXECUTION_EVIDENCE_SOURCE_PREFIX,
  EXECUTION_EVIDENCE_SOURCE_SCHEMA_VERSION,
  EXECUTION_EVIDENCE_DASHBOARD_SCHEMA_VERSION,
  EXECUTION_EVIDENCE_MAX_SOURCES,
  EXECUTION_EVIDENCE_MAX_BODY_BYTES,
  EXECUTION_EVIDENCE_DEFAULT_STALE_TTL_SECONDS,
  EXECUTION_EVIDENCE_PLATFORMS,
  EXECUTION_EVIDENCE_ENVIRONMENTS,
  EXECUTION_EVIDENCE_CAPABILITIES,
  EXECUTION_EVIDENCE_STATUSES,
} from "../execution_evidence_snapshot/constants.js";
import {
  executionEvidenceSourceKey,
  normalizeExecutionEvidenceSourceSnapshot,
  normalizeExecutionEvidenceDeployment,
  normalizeExecutionEvidenceReceipt,
  normalizeExecutionEvidenceSummary,
  emptyExecutionEvidenceSourceSnapshot,
  emptyExecutionEvidencePayload,
  executionEvidenceStaleTtlSeconds,
} from "../execution_evidence_snapshot/helpers.js";
import {
  RUNTIME_TARGET_LIFECYCLE_SOURCE_PREFIX,
  RUNTIME_TARGET_LIFECYCLE_SOURCE_SCHEMA_VERSION,
  RUNTIME_TARGET_LIFECYCLE_DASHBOARD_SCHEMA_VERSION,
  RUNTIME_TARGET_LIFECYCLE_MAX_SOURCES,
  RUNTIME_TARGET_LIFECYCLE_MAX_BODY_BYTES,
  RUNTIME_TARGET_LIFECYCLE_CONFIGURED_STATES,
  RUNTIME_TARGET_LIFECYCLE_EXECUTION_MODES,
  RUNTIME_TARGET_LIFECYCLE_CHECK_STATUSES,
  RUNTIME_TARGET_LIFECYCLE_DISPOSITIONS,
  RUNTIME_TARGET_LIFECYCLE_EXECUTION_OBSERVATIONS,
} from "../runtime_target_lifecycle/constants.js";
import {
  runtimeTargetLifecycleAuditState,
  projectRuntimeAccountState,
  runtimeTargetLifecycleExecutionObservation,
  runtimeTargetLifecycleSourceKey,
  normalizeRuntimeTargetLifecycleSourceSnapshot,
  normalizeRuntimeTargetLifecycleTarget,
  emptyRuntimeTargetLifecycleSourceSnapshot,
  emptyRuntimeTargetLifecyclePayload,
} from "../runtime_target_lifecycle/helpers.js";
import {
  RUNTIME_DAILY_KEY_PREFIX,
  RUNTIME_DAILY_MAX_BODY_BYTES,
  RUNTIME_DAILY_MAX_RUNS,
  RUNTIME_DAILY_MAX_LIST,
  RUNTIME_DAILY_HISTORY_PAGE,
  RUNTIME_DAILY_HISTORY_MAX_PAGES,
  RUNTIME_DAILY_STALE_MS,
  RUNTIME_DAILY_FUTURE_SKEW_MS,
  RUNTIME_DAILY_SCHEDULE_ONLY,
  RUNTIME_DAILY_LANES,
  RUNTIME_DAILY_SCHEDULE_STATES,
  RUNTIME_DAILY_KINDS,
} from "../runtime_daily_projection/constants.js";
import {
  runtimeDailyReadModelEnabled,
  runtimeDailyKey,
  runtimeDailyToday,
  runtimeDailyCalendarDate,
  runtimeDailyInstant,
  runtimeDailyExactKeys,
  runtimeDailyBoundedText,
  runtimeDailyChoice,
  runtimeDailyReject,
  runtimeDailyOptionalInstant,
  runtimeDailyScheduleInstants,
  validateSchwabRuntimeDailyRun,
  validateSchwabRuntimeDailySummary,
  validateSchwabRuntimeDailySchedule,
  normalizeRuntimeDailyRun,
  normalizeRuntimeDailyProjection,
  runtimeDailyStoredProjection,
  runtimeDailyPublicRecord,
  runtimeDailyReadSummary,
  runtimeDailyReadStatus,
} from "../runtime_daily_projection/helpers.js";
import {
  runtimeDailyDisabledResponse,
  runtimeDailyUnattributedResponse,
  runtimeDailyHistory,
} from "../runtime_daily_projection/http.js";
import {
  RISK_PROFILE_BINDINGS_KEY,
  RISK_PROFILE_BINDING_REGISTRY_SCHEMA_VERSION,
  RISK_PROFILE_BINDING_SCHEMA_VERSION,
  RISK_PROFILE_SELECTION_SCHEMA_VERSION,
  RISK_PROFILE_PREFERENCES,
} from "../risk_profile_bindings/constants.js";
import {
  riskProfileScopeId,
  riskProfileBindingTargets,
  utcTimestampSeconds,
  calculateRiskProfileSelectionSha256,
  normalizeRiskProfileSelection,
  calculateRiskProfileBindingSha256,
  normalizeRiskProfileBinding,
  normalizeRiskProfileBindingRegistry,
  buildRiskProfileBindings,
} from "../risk_profile_bindings/helpers.js";
import {
  SUPPORTED_PLATFORMS,
  LEGACY_CASH_ONLY_EXECUTION_VARIABLE,
  CASH_ONLY_EXECUTION_MODES,
  INCOME_LAYER_ENABLED_VARIABLE,
  INCOME_LAYER_START_USD_VARIABLE,
  INCOME_LAYER_MAX_RATIO_VARIABLE,
  OPTION_OVERLAY_ENABLED_VARIABLE,
  RUNTIME_TARGET_ENABLED_VARIABLE,
  DCA_MODE_VARIABLE,
  DCA_BASE_INVESTMENT_VARIABLE,
  IBIT_ZSCORE_EXIT_MODE_VARIABLE,
  IBIT_ZSCORE_EXIT_ENABLED_VARIABLE,
  IBIT_ZSCORE_EXIT_PARKING_SYMBOL_VARIABLE,
  OPTION_OVERLAY_VARIABLES,
  OPTION_OVERLAY_MODES,
} from "../strategy_and_account_normalizers/constants.js";
import {
  validateAccountOptionsSchemaOrThrow,
  normalizeBrokerEnvironment,
  parseAccountOptions,
  normalizeAccountOptionsInput,
  parseStrategyProfiles,
  isFrozenStrategyProfile,
  normalizeStrategyProfilesPayload,
  normalizeResearchCandidateIdentity,
  normalizeLiveContinuityPolicy,
  rejectResearchOnlyExtraVariables,
  incomeLayerConfigFromProfileItem,
  optionOverlayConfigFromProfileItem,
  addOptionalOptionFamilyConfig,
  cleanIncomeLayerAllocations,
  cleanProfileBoolean,
  normalizeAccountOptionsPayload,
  cleanAccountOption,
  shouldInferSupportedDomains,
  supportedDomainsForAccount,
  inferAccountSupportedDomains,
  platformRepositories,
  normalizeSupportedDomains,
  cleanStrategyDomain,
  cleanCashCurrency,
  addConfigOptional,
  addOptional,
  isDcaProfile,
  assertDcaPlatform,
  cleanDcaMode,
  cleanLifecycleStage,
  canonicalLifecycleStage,
  cleanAllowedExecutionModes,
  cleanExecutionMode,
  supportedExecutionModesForPlatform,
  cleanCurrentStrategy,
  cleanCsv,
} from "../strategy_and_account_normalizers/helpers.js";
export { CYCLE_HEALTH_HISTORY_PAGE_SIZE, CYCLE_HEALTH_SUMMARY_SCHEMA_VERSION, ACCOUNT_OPTIONS_KEY, ACCOUNT_FACTS_DO_ACTIONS, AUDIT_EVENTS_MAX_ROWS, DEFAULT_REPOSITORY, DEFAULT_WORKFLOW, STRATEGY_PROFILES_KEY, DECISION_ACTION_SCHEMA_VERSION, OPERATION_SCHEMA_VERSION, AUDIT_EVENTS_SCHEMA_VERSION, DECISION_ACTION_MAX_BODY_BYTES, AUDIT_LOG_KEY, AUDIT_LOG_LIMIT, CURRENT_STRATEGIES_TIMEOUT_MS, CURRENT_STRATEGIES_CACHE_KEY, CURRENT_STRATEGIES_MEMO_TTL_MS, CURRENT_STRATEGIES_KV_FRESH_MS, CURRENT_STRATEGIES_STALE_TTL_MS, CURRENT_STRATEGIES_KV_BUMP_MS, GITHUB_API_TIMEOUT_MS, GITHUB_LOGIN_REQUEST_TIMEOUT_MS, V7_PAPER_PREVIEW_PROFILE, V7_PAPER_APPLICATION_WORKFLOW_REPOSITORY, V7_PAPER_APPLICATION_WORKFLOW, V7_PAPER_APPLICATION_UES_REVISION, V7_PAPER_APPLICATION_SOURCE_COMMIT, V7_PAPER_APPLICATION_TICKET_RE, V7_PAPER_APPLICATION_ACCOUNT_KEY, V7_PAPER_APPLICATION_ACCOUNT_SCOPE, V7_PAPER_APPLICATION_SERVICE, V7_PAPER_APPLICATION_MAX_BODY_BYTES, V7_PAPER_APPLICATION_STATUSES, V7_PAPER_APPLICATION_DISPATCH_STATES, V7_PAPER_APPLICATION_REASON_CODES, V7_PAPER_APPLICATION_DO_ACTIONS, SWITCH_ACTIVATION_CONNECTED, BOOTSTRAP_CONFIG_JS, BOOT_RECOVERY_JS } from "./runtime_support/constants.js";
export { loadPlatformMeta } from "./runtime_support/platform_meta.js";
export { withTimeout, fetchWithTimeout } from "./runtime_support/net_utils.js";
export { readBoundedJson, requireSameOrigin, json, html, redirect, responseHeaders, appendHeaderEntries, renderMessage, escapeHtml } from "./runtime_support/http_utils.js";
export { fetchGithubVariables, githubVariablesUrl, resolveVariableScope, resolveGithubEnvironment, githubHeaders, fetchGithubOrgLogins } from "./runtime_support/github_variables.js";
export { overviewFxResponse } from "./runtime_support/overview_fx.js";
export { runtimeTargetFromServiceTargets, readCashOnlyVariables, cashOnlyPayloadFromObject, cashOnlyPayloadFromValues, readReservedCashVariables, readIncomeLayerVariables, readOptionOverlayVariables, readRuntimeTargetEnabledVariable, readDcaVariables, reservedCashPayloadFromObject, reservedCashPayloadFromValues, incomeLayerPayloadFromObject, incomeLayerPayloadFromValues, optionOverlayPayloadFromObject, optionOverlayPayloadFromValue, runtimeTargetEnabledPayloadFromObject, runtimeTargetEnabledPayloadFromValue, dcaPayloadFromObject, stripLegacyIbitZscoreExitControls, dcaPayloadFromValues, dcaControlsFromInputs, cashOnlyExecutionModeFromInputs, dcaPayloadForProfile, runtimeModePayload, normalizeRuntimeExecutionMode, cleanCurrentNonNegativeNumber, cleanCurrentRatio, cleanCurrentPositiveNumber, cleanCurrentDcaMode, runtimeTargetMatchesAccount, defaultCurrentServiceName, hasCandidate, splitSelectorValues, normalizeMatchValue, parseJsonObject, parseJsonValue, cleanJson, cleanOptionalJsonObject, looksLikeSecretName } from "./runtime_support/runtime_target_variables.js";
export { loadAccountOptionsConfig, loadLegacyAccountOptionsConfig, loadStrategyProfilesConfig, readRiskProfileLegacy, loadRiskProfileBindings, hasConfigStore, configStore, readConfigJson, writeConfigJson, loadAuditLog, appendAuditLog, accountCounts } from "./runtime_support/config_store.js";
export { requireDedicatedAccountFactsSyncToken, accountFactsDisabledResponse, accountFactsErrorResponse, loadAccountFactsBindings, loadStoredAccountFactsMap, periodReturnCommand, readBoundAccountExecutions, syncAccountExternalFlowResponse, syncAccountExecutionsResponse, syncAccountPeriodReturnResponse, syncAccountFactsResponse, accountFactsResponse, accountFactsHistoryResponse } from "./runtime_support/account_facts.js";
export { requireDedicatedStrategyHealthSyncToken, requireDedicatedAdaptiveSelectionSyncToken, requireDedicatedExecutionEvidenceSyncToken, requireCycleHealthProvisionToken, resolveCycleHealthBindingFingerprint, runtimeCycleHealthAdmissionResponse, runtimeCycleHealthSourceResponse } from "./runtime_support/sync_guards.js";
export { syncBinancePrivateScopeResponse, trustedBinanceFactsBinding, binanceFactsErrorResponse, binanceFactsSyncAuthorizationResponse, binanceDigestSnapshotResponse, binanceAccountFactsReadinessResponse, syncBinanceAccountFactsResponse, binanceDetailArchiveResponse, binanceWalletHistoryResponse, binanceAccountFactsResponse, binancePrivateScopeResponse } from "./runtime_support/binance.js";
export { accountOptionMatchesInputs, defaultInputValue, resolvedVariableScope, normalizeSwitchInputs, normalizeLiveContinuityInputs, assertSwitchIntent, assertConfiguredAccount, configuredAccountForInputs, registerLegacyContinuityAccount, assertStrategyAllowedForAccount, isEligibleLegacyContinuityInput } from "./runtime_support/switch_inputs.js";
export { requireInternalSyncToken, syncStrategyProfilesResponse, syncStrategyHealthResponse, strategyHealthResponse, mirrorConfigJson, readLegacyConfig, syncStrategyProfilesConfig, updateAccountOptionsDefaultStrategy } from "./runtime_support/strategy_sync.js";

export {
  AUTH_CONFIG_KEY,
  OAUTH_STATE_COOKIE,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  authorizedOrgLogins,
  hasOrgMatch,
  isAdminLogin,
  isAdminPrincipal,
  isAllowedPrincipal,
  loadAuthConfig,
  normalizeAuthConfigPayload,
  cleanGithubLogin,
  cleanGithubOrg,
  normalizeLoginList,
  normalizeOrgList,
  parseLoginList,
  parseOrgList,
  uniqueStrings,
  requireEnv,
  base64UrlDecode,
  base64UrlEncodeBytes,
  base64UrlEncodeJson,
  clearCookie,
  clearOAuthCookie,
  cookie,
  parseCookies,
  randomToken,
  HK_STOP_DO_ACTIONS,
  HK_STOP_REQUEST_ID,
  HK_STOP_TARGET_ID,
  hkStopDigestOrEmpty,
  hkStopExactObject,
  hkStopIdentityComplete,
  hkStopObservation,
  hkStopSourceIdentity,
  normalizeHkStopResult,
  presentHkStop,
  MARKET_BENCHMARK_DO_ACTIONS,
  requireMarketBenchmarkSyncToken,
  marketBenchmarkResponse,
  requireMarketBenchmarkRevisionToken,
  reviseMarketBenchmarkResponse,
  syncMarketBenchmarkResponse,
  RUNTIME_CONTROL_DO_ACTIONS,
  presentRuntimeControl,
  runtimeControlIdentityIsComplete,
  RESEARCH_PROMOTION_TICKET_PREFIX,
  RESEARCH_PROMOTION_TICKET_SCHEMA,
  RESEARCH_PROMOTION_QUEUE_SCHEMA,
  RESEARCH_PROMOTION_MAX_TICKETS,
  RESEARCH_PROMOTION_MAX_BODY_BYTES,
  RESEARCH_PROMOTION_EXECUTION_MODES,
  DEFAULT_RESEARCH_PROMOTION_RISK_PROFILE,
  requireDedicatedResearchPromotionSyncToken,
  researchPromotionTicketKey,
  platformSupportsBrokerPaperMode,
  supportedBrokerEnvironmentsForPlatform,
  normalizeResearchPromotionRiskProfile,
  normalizePromotionConfirmation,
  RESEARCH_SUMMARY_HAN,
  RESEARCH_SUMMARY_LATIN,
  RESEARCH_SUMMARY_DIGIT,
  RESEARCH_SUMMARY_LOCALE_FIELDS,
  RESEARCH_SUMMARY_NEW_KEYS,
  RESEARCH_SUMMARY_OLD_KEYS,
  RESEARCH_SUMMARY_HIDDEN,
  researchSummaryExactKeys,
  researchSummaryCodePointLength,
  researchSummarySegment,
  sameResearchSummaryMaterial,
  readBilingualResearchPromotionExplanation,
  readLegacyResearchPromotionExplanation,
  normalizeSavedResearchPromotionExplanation,
  normalizeResearchPromotionSummary,
  normalizeResearchPromotionTicket,
  attachPromotionQueueReadMetadata,
  RESEARCH_TASK_SOURCE_PREFIX,
  RESEARCH_TASK_SOURCE_SCHEMA_VERSION,
  RESEARCH_TASK_SCHEMA_VERSION,
  RESEARCH_TASK_DASHBOARD_SCHEMA_VERSION,
  RESEARCH_TASK_MAX_SOURCES,
  RESEARCH_TASK_MAX_BODY_BYTES,
  RESEARCH_TASK_DEFAULT_STALE_TTL_SECONDS,
  RESEARCH_TASK_OBJECTIVES,
  requireDedicatedResearchTaskSyncToken,
  researchTaskSourceKey,
  assertExactFields,
  assertRequiredAndOptionalFields,
  normalizeResearchTaskIdentity,
  normalizeResearchTaskDigest,
  normalizeResearchTaskRevision,
  normalizeResearchTaskTimestamp,
  normalizeResearchTaskText,
  assertResearchTaskHasNoUnsafeMaterial,
  canonicalResearchTaskJson,
  sha256Hex,
  calculateResearchTaskSha256,
  normalizeResearchTaskRepository,
  normalizeResearchTaskBound,
  emptyResearchTaskSourceSnapshot,
  emptyResearchTaskPayload,
  researchTaskStaleTtlSeconds,
};
export {
  ACCOUNT_DIAGNOSIS_REQUEST_PATH,
  ACCOUNT_DIAGNOSIS_INTERNAL_PREFIX,
  ACCOUNT_DIAGNOSIS_TARGET_ID,
  ACCOUNT_DIAGNOSIS_TARGETS,
  ACCOUNT_DIAGNOSIS_TRIGGERS,
  ACCOUNT_DIAGNOSIS_STATUSES,
  ACCOUNT_DIAGNOSIS_REASON_CODES,
  ACCOUNT_DIAGNOSIS_MAX_BODY_BYTES,
  ACCOUNT_DIAGNOSIS_SUMMARY_MAX_CHARS,
  ACCOUNT_DIAGNOSIS_DEDUPE_WINDOW_MS,
  ACCOUNT_DIAGNOSIS_AUTO_ENABLED_ENV,
  ACCOUNT_DIAGNOSIS_DO_ACTIONS,
  ACCOUNT_DIAGNOSIS_CONFLICT_REASON_TEXT,
  accountDiagnosisConflict,
  accountDiagnosisErrorPayload,
  accountDiagnosisTaskFromRow,
  requireAccountDiagnosisToken,
  accountDiagnosisRequestId,
  accountDiagnosisChecks,
  accountDiagnosisHasConfirmedAttention,
  accountDiagnosisStateFingerprint,
  accountDiagnosisTargetSpec,
  accountDiagnosisPublicTask,
  accountDiagnosisInternalTask,
  accountDiagnosisNativeContext,
  accountDiagnosisNativeRequest,
  accountDiagnosisAutoEnabled,
  accountDiagnosisNativeIO,
};

export {
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_PATH,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_AUDIENCE,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_REPOSITORY,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_REF,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_WORKFLOW_REF,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_JWKS_URL,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_MAX_TOKEN_BYTES,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_MAX_JWKS_BYTES,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_TIMEOUT_MS,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_REQUEST_TIMEOUT_MS,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_MAX_BODY_BYTES,
  ACCOUNT_SETTINGS_DO_ACTIONS,
  ACCOUNT_SETTING_OVERRIDE_FIELDS,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_REQUEST_KEY,
  accountSettingsIdentity,
  accountSettingsIdentityIsComplete,
  accountSettingsProfileName,
  accountSettingPositiveAmount,
  accountSettingRatio,
  applyAccountSettingOverrides,
  accountSettingsOperations,
  accountSettingsPayload,
  accountSettingsAuditChanges,
  profileDefinesOptionOverlay,
  optionOverlayDraftAllowed,
  accountSettingsProfileApplicationIsFixedHk,
  decodeProfileApplicationJwtPart,
  readGitHubProfileApplicationJwks,
  verifyGitHubProfileApplicationToken,
  readGitHubProfileApplicationRequestBody,
};
// Risk preferences are a separate, low-frequency owner-intent record.  They
// must never be merged into a strategy switch input, runtime target, or any
// execution credential/policy path.
export {
  RISK_PROFILE_BINDINGS_KEY,
  RISK_PROFILE_BINDING_REGISTRY_SCHEMA_VERSION,
  RISK_PROFILE_BINDING_SCHEMA_VERSION,
  RISK_PROFILE_SELECTION_SCHEMA_VERSION,
  RISK_PROFILE_PREFERENCES,
};
export {
  STRATEGY_HEALTH_SNAPSHOT_KEY,
  STRATEGY_HEALTH_MAX_BODY_BYTES,
  STRATEGY_HEALTH_DEFAULT_STALE_TTL_SECONDS,
  STRATEGY_HEALTH_STATUSES,
  STRATEGY_HEALTH_DOMAINS,
  STRATEGY_HEALTH_DATA_STATUSES,
};
export {
  CONTROL_PLANE_SNAPSHOT_KEY,
  CONTROL_PLANE_SOURCE_PREFIX,
  CONTROL_PLANE_SOURCE_SCHEMA_VERSION,
  CONTROL_PLANE_SOURCE_RETIREMENTS_KEY,
  CONTROL_PLANE_ATTENTION_STATUSES,
  CONTROL_PLANE_MAX_SOURCES,
  CONTROL_PLANE_MAX_BODY_BYTES,
  CONTROL_PLANE_DEFAULT_STALE_TTL_SECONDS,
  CONTROL_PLANE_RESEARCH_SCHEDULE_UTC_DAYS,
  CONTROL_PLANE_RESEARCH_SCHEDULE_UTC_HOUR,
  CONTROL_PLANE_RESEARCH_DELIVERY_GRACE_MS,
  CONTROL_PLANE_CANDIDATE_KINDS,
  CONTROL_PLANE_STAGES,
  CONTROL_PLANE_AUTOMATION_STATES,
  FORWARD_OBSERVATION_RESEARCH_STAGES,
};

// M1 adaptive selections are a separate read-only projection. They are not
// lifecycle evidence, an account instruction, or an execution permission.
export {
  ADAPTIVE_SELECTION_SOURCE_PREFIX,
  ADAPTIVE_SELECTION_SOURCE_SCHEMA_VERSION,
  ADAPTIVE_SELECTION_DASHBOARD_SCHEMA_VERSION,
  ADAPTIVE_SELECTION_DECISION_SCHEMA_VERSION,
  ADAPTIVE_SELECTION_MAX_SOURCES,
  ADAPTIVE_SELECTION_MAX_BODY_BYTES,
  ADAPTIVE_SELECTION_DEFAULT_STALE_TTL_SECONDS,
  ADAPTIVE_SELECTION_AUTHORITY,
};
// M0 research arrives through a separate, signed-at-transport-boundary
// snapshot.  It is deliberately neither an M1 selection input nor a research
// task: this Worker only retains a closed, no-order ledger for authenticated
// readers.  No strategy/platform/runtime/broker helper may consume it here.
export {
  M0_RESEARCH_TRANSPORT_SCHEMA_VERSION,
  M0_RESEARCH_LEDGER_SCHEMA_VERSION,
  M0_RESEARCH_DASHBOARD_SCHEMA_VERSION,
  M0_RESEARCH_STORAGE_SCHEMA_VERSION,
  M0_RESEARCH_CURRENT_KEY,
  M0_RESEARCH_ARCHIVE_PREFIX,
  M0_RESEARCH_MAX_BODY_BYTES,
  M0_RESEARCH_RETENTION_SECONDS,
  M0_RESEARCH_ALLOWED_SOURCE_REPOSITORY,
  M0_RESEARCH_ALLOWED_PRODUCER_REPOSITORY,
  M0_RESEARCH_SUBJECT_KINDS,
  M0_RESEARCH_HORIZONS,
  M0_RESEARCH_STATES,
  M0_RESEARCH_CONFIDENCE,
  M0_RESEARCH_STYLES,
  M0_RESEARCH_SUMMARY_FIELDS,
};
// A console decision is intentionally an auditable owner intent, not an
// execution permit.  It remains separate from workflow dispatch credentials,
// broker credentials, and any future deterministic execution gateway.
export {
  OWNER_DECISION_INTENT_PREFIX,
  OWNER_DECISION_CURRENT_PREFIX,
  OWNER_DECISION_INTENT_SCHEMA_VERSION,
  OWNER_DECISION_QUEUE_SCHEMA_VERSION,
  OWNER_DECISION_CHOICES,
  OWNER_DECISION_MAX_CANDIDATES,
};
// Reconciliation recovery has a different authority boundary from P6
// strategy promotion.  It can only describe an already-authorised legacy
// target that is currently RECONCILE_ONLY; it can never create a new strategy
// release, order, broker credential, or runtime mutation from this Worker.
export {
  RECONCILIATION_RECOVERY_SOURCE_PREFIX,
  RECONCILIATION_RECOVERY_CONFIRMATION_PREFIX,
  RECONCILIATION_RECOVERY_CURRENT_PREFIX,
  RECONCILIATION_RECOVERY_SOURCE_SCHEMA_VERSION,
  RECONCILIATION_RECOVERY_DASHBOARD_SCHEMA_VERSION,
  RECONCILIATION_RECOVERY_CONFIRMATION_SCHEMA_VERSION,
  RECONCILIATION_RECOVERY_CONTROLLER_READ_SCHEMA_VERSION,
  RECONCILIATION_RECOVERY_MAX_SOURCES,
  RECONCILIATION_RECOVERY_MAX_BODY_BYTES,
  RECONCILIATION_RECOVERY_DEFAULT_STALE_TTL_SECONDS,
  RECONCILIATION_RECOVERY_MAX_SAMPLE_WINDOW_MS,
  RECONCILIATION_RECOVERY_PLATFORMS,
  RECONCILIATION_RECOVERY_ENVIRONMENTS,
  RECONCILIATION_RECOVERY_STATES,
  RECONCILIATION_RECOVERY_READINESS,
  RECONCILIATION_RECOVERY_DUAL_REVIEW_OUTCOMES,
  RECONCILIATION_RECOVERY_MAX_REQUESTS,
};
// Private Binance holdings use one isolated KV record. They are never folded
// into public health, recovery, control-plane, or admin aggregates.
export {
  BINANCE_PRIVATE_SCOPE_KEY,
  BINANCE_PRIVATE_SCOPE_MAX_BODY_BYTES,
  BINANCE_PRIVATE_SCOPE_MAX_ASSETS,
  BINANCE_PRIVATE_SCOPE_WRITE_TTL_SECONDS,
  BINANCE_PRIVATE_SCOPE_INGEST_MAX_AGE_MS,
  BINANCE_PRIVATE_SCOPE_FUTURE_SKEW_MS,
  BINANCE_PRIVATE_SCOPE_READ_MAX_AGE_MS,
};
export {
  RUNTIME_DAILY_KEY_PREFIX,
  RUNTIME_DAILY_MAX_BODY_BYTES,
  RUNTIME_DAILY_MAX_RUNS,
  RUNTIME_DAILY_MAX_LIST,
  RUNTIME_DAILY_HISTORY_PAGE,
  RUNTIME_DAILY_HISTORY_MAX_PAGES,
  RUNTIME_DAILY_STALE_MS,
  RUNTIME_DAILY_FUTURE_SKEW_MS,
  RUNTIME_DAILY_SCHEDULE_ONLY,
  RUNTIME_DAILY_LANES,
  RUNTIME_DAILY_SCHEDULE_STATES,
  RUNTIME_DAILY_KINDS,
};
export {
  EXECUTION_EVIDENCE_SOURCE_PREFIX,
  EXECUTION_EVIDENCE_SOURCE_SCHEMA_VERSION,
  EXECUTION_EVIDENCE_DASHBOARD_SCHEMA_VERSION,
  EXECUTION_EVIDENCE_MAX_SOURCES,
  EXECUTION_EVIDENCE_MAX_BODY_BYTES,
  EXECUTION_EVIDENCE_DEFAULT_STALE_TTL_SECONDS,
  EXECUTION_EVIDENCE_PLATFORMS,
  EXECUTION_EVIDENCE_ENVIRONMENTS,
  EXECUTION_EVIDENCE_CAPABILITIES,
  EXECUTION_EVIDENCE_STATUSES,
};
export {
  RUNTIME_TARGET_LIFECYCLE_SOURCE_PREFIX,
  RUNTIME_TARGET_LIFECYCLE_SOURCE_SCHEMA_VERSION,
  RUNTIME_TARGET_LIFECYCLE_DASHBOARD_SCHEMA_VERSION,
  RUNTIME_TARGET_LIFECYCLE_MAX_SOURCES,
  RUNTIME_TARGET_LIFECYCLE_MAX_BODY_BYTES,
  RUNTIME_TARGET_LIFECYCLE_CONFIGURED_STATES,
  RUNTIME_TARGET_LIFECYCLE_EXECUTION_MODES,
  RUNTIME_TARGET_LIFECYCLE_CHECK_STATUSES,
  RUNTIME_TARGET_LIFECYCLE_DISPOSITIONS,
  RUNTIME_TARGET_LIFECYCLE_EXECUTION_OBSERVATIONS,
};
export { HUMAN_DECISION_DO_ACTIONS, RESEARCH_PROMOTION_REVIEW_INVALID };
export {
  ResearchPromotionReviewMaterialError,
  humanDecisionRequestKey,
  researchPromotionMaterialKey,
  researchPromotionReviewMaterial,
  researchPromotionReviewBinding,
  promotionReviewBindingsMatch,
  promotionMaterialReviewBinding,
  recoveryDecisionMaterialKey,
  humanDecisionTimestamp,
  recoveryMaterialEligible,
  humanDecisionAuthorityView,
};

export {
  SUPPORTED_PLATFORMS,
  validateAccountOptionsSchemaOrThrow,
  LEGACY_CASH_ONLY_EXECUTION_VARIABLE,
  CASH_ONLY_EXECUTION_MODES,
  INCOME_LAYER_ENABLED_VARIABLE,
  INCOME_LAYER_START_USD_VARIABLE,
  INCOME_LAYER_MAX_RATIO_VARIABLE,
  OPTION_OVERLAY_ENABLED_VARIABLE,
  RUNTIME_TARGET_ENABLED_VARIABLE,
  DCA_MODE_VARIABLE,
  DCA_BASE_INVESTMENT_VARIABLE,
  IBIT_ZSCORE_EXIT_MODE_VARIABLE,
  IBIT_ZSCORE_EXIT_ENABLED_VARIABLE,
  IBIT_ZSCORE_EXIT_PARKING_SYMBOL_VARIABLE,
  OPTION_OVERLAY_VARIABLES,
  OPTION_OVERLAY_MODES,
};

/**
 * The console's display zone: an IANA name from CONSOLE_TIME_ZONE, validated with
 * Intl so a typo cannot reach the UI. Unset, blank or invalid uses the documented
 * default rather than the device zone.
 */

// Actionable material expires when the evidence that produced it would itself be
// stale. A missing or future-dated anchor yields null, which callers treat as
// "not actionable" rather than inventing authority.
export { controlPlaneDecisionExpiryAt };

export { reconciliationRecoveryDecisionExpiryAt };

export { isOwnerDecisionCandidate };

export {
  currentOwnerDecisionCandidate,
  normalizeOwnerDecisionRequest,
  ownerDecisionCandidateEvidenceSha256,
  buildOwnerDecisionIntent,
  calculateOwnerDecisionSha256,
  ownerDecisionArchiveKey,
  ownerDecisionCurrentKey,
  emptyOwnerDecisionQueue,
};

// Recovery snapshots contain digest-bound review metadata. Initial enrollment
// additionally carries bounded broker facts for the authenticated review;
// raw receipts remain in the platform's protected source, and confirmation
// records intent without granting execution authority.

// This is a least-privilege service-to-service read for a platform-owned
// controller.  It deliberately returns only the current, redacted digest
// binding and immutable human receipt; broker state remains in the platform.

export { currentReconciliationRecoveryRequest };
export { normalizeReconciliationRecoveryConfirmationRequest };
export { calculateReconciliationRecoveryConfirmationSha256 };
export { buildReconciliationRecoveryConfirmation };
export { normalizeReconciliationRecoveryConfirmation };
export { reconciliationRecoveryConfirmationArchiveKey };
export { reconciliationRecoveryConfirmationCurrentKey };

export { reconciliationRecoverySourceKey };

// A protected registration opts an account into this read model; account-facts
// bindings alone do not register a daily source or authorize a publisher.

export {
  runtimeDailyReadModelEnabled,
  runtimeDailyDisabledResponse,
  runtimeDailyKey,
  runtimeDailyToday,
  runtimeDailyCalendarDate,
  runtimeDailyInstant,
  runtimeDailyExactKeys,
  runtimeDailyBoundedText,
  runtimeDailyChoice,
  runtimeDailyReject,
  runtimeDailyOptionalInstant,
  runtimeDailyScheduleInstants,
  validateSchwabRuntimeDailyRun,
  validateSchwabRuntimeDailySummary,
  validateSchwabRuntimeDailySchedule,
  normalizeRuntimeDailyRun,
  normalizeRuntimeDailyProjection,
  runtimeDailyStoredProjection,
  runtimeDailyUnattributedResponse,
  runtimeDailyPublicRecord,
  runtimeDailyHistory,
  runtimeDailyReadSummary,
  runtimeDailyReadStatus,
};

export { executionEvidenceSourceKey, runtimeTargetLifecycleAuditState };

export {
  projectRuntimeAccountState,
  runtimeTargetLifecycleExecutionObservation,
  runtimeTargetLifecycleSourceKey,
};

export { normalizeControlPlaneSourceRetirements };

export { controlPlaneSourceKey };

export {
  m0ResearchLedgerReplayError,
  m0ResearchLedgerArchiveKey,
  writeM0ResearchLedgerRecord,
  readCurrentM0ResearchLedgerRecord,
};

export { adaptiveSelectionSourceKey };

export {
  controlPlaneSnapshotFreshness,
  controlPlaneResearchSnapshotFreshness,
  nextControlPlaneResearchScheduleAfter,
};

export { reconciliationRecoveryEvidenceFreshness };

export {
  mergeControlPlaneFreshness,
  earliestControlPlaneTimestamp,
};

export {
  requireDedicatedControlPlaneSyncToken,
  requireControlPlaneSourceSyncToken,
};

export {
  requireDedicatedReconciliationRecoverySyncToken,
  requireDedicatedReconciliationRecoveryControllerToken,
};

export { normalizeBrokerEnvironment };

/**
 * Absence is only proven when the owning source was read. A failed or
 * unavailable source stays a 503 so a missing id never masks a broken read.
 */

// The durable record keeps the operation id in its request key. The id names the
// recorded intent; a legacy fingerprint key carries no client operation id.

// The recorded intent's canonical target: accepted selection for promotion, action elsewhere.

// A terminal item synthesized from the durable record. It keeps the original
// decision id resolvable after the pending projection drops or recategorizes it.

// Event type by normalized projection source. Comparing the normalized source
// keeps a promotion application from being reported as an account-settings approval.

export {
  normalizeStrategyHealthSnapshot,
  normalizeStrategyHealthStrategies,
  normalizeStrategyHealthSummary,
  normalizeStrategyHealthComponents,
  normalizeStrategyHealthDecision,
  normalizeStrategyHealthReview,
  normalizeStrategyHealthSummaryObject,
  normalizeStrategyHealthFreshness,
  normalizeStrategyHealthAge,
  normalizeStrategyHealthScore,
  normalizeStrategyHealthTimestamp,
  normalizeStrategyHealthText,
  sanitizeStrategyHealthText,
  normalizeStrategyHealthErrors,
  normalizeStrategyHealthPolicy,
  emptyStrategyHealthPayload,
  strategyHealthStaleTtlSeconds,
};

export {
  normalizeControlPlaneSnapshot,
  normalizeControlPlaneSourceSnapshot,
  emptyControlPlaneSourceSnapshot,
};

export {
  requireDedicatedM0ResearchSyncToken,
  normalizeM0ResearchLedgerTransport,
  normalizeM0ResearchLedgerStorageRecord,
  normalizeM0ResearchLedger,
  normalizeM0ResearchLedgerSummary,
  m0ResearchSummariesEqual,
  normalizeM0ResearchLedgerPolicy,
  normalizeM0ResearchSubject,
  normalizeM0ResearchObservation,
  normalizeM0ResearchContext,
  normalizeM0ResearchFreshness,
  calculateM0ResearchHorizonViews,
  projectM0ResearchDashboardForRead,
  projectM0ResearchObservationFreshness,
  normalizeM0ResearchHorizonView,
  summarizeM0ResearchSubjects,
  normalizeM0ResearchErrorCodes,
  normalizeM0ResearchRepository,
  normalizeM0ResearchRevision,
  normalizeM0ResearchProducer,
  normalizeM0ResearchSourceArtifact,
  normalizeM0ResearchArtifactId,
  normalizeM0ResearchIdentifier,
  normalizeM0ResearchTimestamp,
  normalizeM0ResearchDate,
  normalizeM0ResearchCount,
  normalizeM0ResearchText,
  assertM0ResearchUnique,
  assertM0ResearchSortedUnique,
  canonicalM0ResearchLedgerJson,
  calculateM0ResearchLedgerSha256,
  emptyM0ResearchDashboardPayload,
};

export {
  normalizeAdaptiveSelectionSourceSnapshot,
  normalizeAdaptiveSelectionDecision,
  normalizeAdaptiveSelectionMarketContext,
  normalizeAdaptiveSelectionCandidate,
  normalizeAdaptiveSelectionReleaseDigest,
  normalizeAdaptiveSelectionDigest,
  isAdaptiveSelectionFloatPath,
  canonicalAdaptiveSelectionNumber,
  canonicalAdaptiveSelectionDecisionJson,
  calculateAdaptiveSelectionDecisionDigest,
  normalizeAdaptiveSelectionSummary,
  emptyAdaptiveSelectionSourceSnapshot,
  emptyAdaptiveSelectionPayload,
  adaptiveSelectionStaleTtlSeconds,
};

export {
  normalizeControlPlaneCandidates,
  normalizeForwardObservation,
  normalizeForwardObservationDate,
  normalizeControlPlaneIdentifier,
  normalizeControlPlaneLifecycle,
  normalizeControlPlaneEvidence,
  normalizeControlPlaneRecommendation,
  normalizeControlPlaneSummary,
  normalizeControlPlaneAttention,
  normalizeControlPlanePolicy,
};

export {
  normalizeBinancePrivateScopeReport,
  normalizeBinancePrivateScopeDecimal,
  binancePrivateScopeDecimalIsZero,
};

export { normalizeReconciliationRecoverySourceSnapshot };
export { normalizeReconciliationRecoveryRequest };

export {
  normalizeExecutionEvidenceSourceSnapshot,
  normalizeExecutionEvidenceDeployment,
  normalizeExecutionEvidenceReceipt,
  normalizeRuntimeTargetLifecycleSourceSnapshot,
  normalizeRuntimeTargetLifecycleTarget,
  normalizeExecutionEvidenceSummary,
  emptyExecutionEvidenceSourceSnapshot,
  emptyRuntimeTargetLifecycleSourceSnapshot,
  emptyRuntimeTargetLifecyclePayload,
  emptyExecutionEvidencePayload,
};

export { emptyReconciliationRecoverySourceSnapshot };
export { emptyReconciliationRecoveryPayload };
export { reconciliationRecoveryStaleTtlSeconds };

export { executionEvidenceStaleTtlSeconds };

export {
  emptyControlPlanePayload,
  controlPlaneStaleTtlSeconds,
};

export {
  parseAccountOptions,
  normalizeAccountOptionsInput,
  parseStrategyProfiles,
  isFrozenStrategyProfile,
  normalizeStrategyProfilesPayload,
  normalizeResearchCandidateIdentity,
  normalizeLiveContinuityPolicy,
  rejectResearchOnlyExtraVariables,
  incomeLayerConfigFromProfileItem,
  optionOverlayConfigFromProfileItem,
  addOptionalOptionFamilyConfig,
  cleanIncomeLayerAllocations,
  cleanProfileBoolean,
  normalizeAccountOptionsPayload,
  cleanAccountOption,
  shouldInferSupportedDomains,
  supportedDomainsForAccount,
  inferAccountSupportedDomains,
  platformRepositories,
  normalizeSupportedDomains,
  cleanStrategyDomain,
  cleanCashCurrency,
  addConfigOptional,
  addOptional,
  cleanChoice,
  isDcaProfile,
  assertDcaPlatform,
  cleanDcaMode,
  cleanBoolean,
  cleanRatio,
  cleanNonNegativeNumber,
  cleanPositiveNumber,
  cleanNumberText,
  cleanSlug,
  cleanRepositoryName,
  cleanLabel,
  cleanLifecycleStage,
  canonicalLifecycleStage,
  cleanAllowedExecutionModes,
  cleanExecutionMode,
  supportedExecutionModesForPlatform,
};

export { cleanOptionalBoolean };

export { cleanCurrentStrategy, cleanCsv };

export {
  riskProfileScopeId,
  riskProfileBindingTargets,
  utcTimestampSeconds,
  calculateRiskProfileSelectionSha256,
  normalizeRiskProfileSelection,
  calculateRiskProfileBindingSha256,
  normalizeRiskProfileBinding,
  normalizeRiskProfileBindingRegistry,
  buildRiskProfileBindings,
};

export { accountDiagnosisAccount, accountDiagnosisContext, accountDiagnosisIdentityForTarget, accountDiagnosisInternalResponse, accountDiagnosisNativeReadback, accountDiagnosisNativeStop, accountDiagnosisRecheckStatus, accountDiagnosisResponse, aggregateExecutionEvidenceSources, aggregateRuntimeTargetLifecycleSources, dispatchAccountDiagnosis, dispatchAccountDiagnosisRecheck, executionEvidenceResponse, maybeAutoDispatchAccountDiagnosis, readExecutionEvidenceSources, readRuntimeTargetLifecycleSources, reconcileAccountDiagnosis, runtimeReadbackResponse, runtimeTargetLifecycleResponse, syncExecutionEvidenceSourceResponse, syncRuntimeTargetLifecycleSourceResponse } from "./runtime_support/runtime_lifecycle.js";
export { adaptiveSelectionResponse, aggregateAdaptiveSelectionSources, aggregateControlPlaneSources, aggregateResearchTaskSources, m0ResearchLedgerResponse, readAdaptiveSelectionSources, readControlPlaneSources, readResearchTaskSources, researchTaskResponse, syncAdaptiveSelectionSourceResponse, syncM0ResearchLedgerResponse, syncResearchTaskSourceResponse } from "./runtime_support/source_aggregates.js";
export { normalizeResearchTask, normalizeResearchTaskSourceSnapshot } from "./runtime_support/research_task.js";
export { runtimeDailyPublicBindings, runtimeDailyRegisteredBindings, runtimeDailyResponse, runtimeDailyTrustedBinding, syncRuntimeDailyResponse } from "./runtime_support/runtime_daily.js";
export { controlPlaneResponse, currentControlPlanePayload, exactHumanDecisionResponse, humanDecisionReceipt, normalizeOwnerDecisionIntent, overlayPromotionDecision, ownerDecisionQueueResponse, promotionTicketWithAuthority, publishHumanOwnerMaterials, publishHumanPromotionMaterial, publishHumanRecoveryMaterials, readHumanDecisionAuthority, readOwnerDecisionIntent, recordOwnerDecisionResponse, syncControlPlaneResponse, syncControlPlaneSourceResponse } from "./runtime_support/human_decisions.js";
export { aggregateReconciliationRecoverySources, initialEnrollmentAccountOption, readReconciliationRecoveryConfirmation, readReconciliationRecoverySources, reconciliationRecoveryControllerReadResponse, reconciliationRecoveryResponse, recordReconciliationRecoveryConfirmationResponse, syncReconciliationRecoverySourceResponse } from "./runtime_support/reconciliation_recovery.js";
export { acceptHkStopResult, binanceResumeTarget, dispatchBinanceResume, dispatchHkRuntimeStop, dispatchPlatformControlReadback, dispatchPlatformRuntimeControl, dispatchRuntimeStop, dispatchSwitch, loadHkStopAccount, logout, readPlatformRuntimeControl, readRuntimeStop, runtimeControlSource, runtimeControlStopRequest, syncAccountDefaultResponse, syncDefaultStrategyForAccount } from "./runtime_support/runtime_control.js";
export { configPayload, executionEvidenceFallback, isConfigJsonParseError, isDegradedCurrentStrategies, loadCurrentStrategies, loadCurrentStrategiesSafely, loadStrategiesForPlatform, readCurrentStrategies, readCurrentStrategiesCacheEntry, resetCurrentStrategiesMemo, resolveCurrentStrategyForAccount, runtimeCatalogResponse, strategyProfilesPayload, usesServiceTargetsAsRuntimeSource, writeCurrentStrategiesCache } from "./runtime_support/current_strategies.js";
export { accountDraftStrategyChoices, accountSettingsProfileRuntimeReadback, accountSettingsResponse, approveAccountSettingsProfileApplication, assertAccountDraftPatch, buildAdminState, claimAccountSettingsProfileApplicationFromGitHub, consoleRunControls, dcaDraftSupported, effectiveAccountSettings, loadAccountDraftProfiles, presentAccountSettings, riskProfileBindingsResponse, saveAccountSettings, saveAdminConfig, saveCombinedAccountDraft, saveRiskProfileBindings } from "./runtime_support/account_settings.js";
export { applicationIdFromPath, applyResearchPromotionDecision, assertResearchPromotionExpectedCandidate, attachResearchPromotionApplicationPreparation, dispatchV7PaperApplication, fetchResearchPromotionTicketResponse, listResearchPromotionTickets, loadStoredResearchPromotionTicket, publicResearchPromotionApplication, qualifyV7PaperApplication, recordResearchPromotionDecisionResponse, researchCandidateApplicationAdapter, researchCandidateIdentityForStrategy, researchPromotionApplicationBlocker, researchPromotionApplicationInternalResponse, researchPromotionApplicationResponse, researchPromotionCandidateIdentity, researchPromotionCandidatesMatch, researchPromotionTicketsResponse, syncResearchPromotionTicketResponse, v7PaperApplicationCandidate, validateResearchPromotionSelectedAccount, validateV7PaperApplicationReadback } from "./runtime_support/research_promotion.js";
export { deskTargetReadback } from "./runtime_support/desk_readback.js";
export { adminConfigResponse, credentialMaintenanceResponse, deskAuth, runtimeInstancesResponse, sessionPayload } from "./runtime_support/session_auth.js";
export { auditEventAction, auditEventSubjectId, auditEventsResponse, decisionActionResponse, decisionInboxSources, decisionIntentTargetJson, decisionReviewResponse, decisionSelection, decisionSourceUnreadable, decodeDecisionApiId, decodeOperationApiId, durableDecisionItem, loadDecisionById, operationDecisionStatus, operationResponse, readDecisionAuthorityOrNull, recordedDecisionOperationId } from "./runtime_support/decisions_audit.js";

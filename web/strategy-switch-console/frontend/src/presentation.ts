// Facade barrel for presentation.ts. Public API is preserved; implementations live in ./presentation/.

export { resolveRuntimeDailyTarget, runtimeDailyExpectedLane, runtimeDailySelectionBinding } from "../../runtime_daily_contract.js";

export {
  OVERVIEW_FX_API_URL,
  OVERVIEW_FX_CACHE_MS,
  OVERVIEW_FX_SOURCE,
  OVERVIEW_FX_SYMBOLS,
  OVERVIEW_FX_UPSTREAM_URL,
  formatOverviewUsdAmount,
  loadOverviewUsdRates,
  parseFrankfurterUsdBaseRates,
  resetOverviewUsdRatesCache,
  roundDecimalHalfUp,
} from "./overviewUsd.ts";

export { isAggregateAssetAccount } from "../../performance_math.js";

export {
  accountNativeReadout, accountSettingsOperationReason, accountSettingsSaveBlockReason, adminDirectoryTitle, brokerAccountType, decisionActionState,
  environmentEditState, mergeAdminFields, routeAfterDirtyPrompt, safeActionVisibility,
} from "./presentation/account_settings_presentation.ts";
export {
  MARKET_BENCHMARK_INCEPTION_DATE, MARKET_BENCHMARK_TIMEZONE, buildBenchmarkChartGeometry, presentMarketBenchmarkSeries, shanghaiCalendarDate,
} from "./presentation/benchmarks.ts";
export {
  BINANCE_SCOPE_FUTURE_SKEW_MS, BINANCE_WALLET_VALUATION_MAX_AGE_MS, binanceWalletStatusDetail, formatBinanceNativeQuantity, formatBinanceWalletAmount, presentBinancePrivateScope, presentBinanceWalletValuation, presentBinanceWalletValuationForAccount,
  scheduleBinancePrivateScopeExpiry, validBinanceScopeInstant,
} from "./presentation/binance.ts";
export {
  accountRouteId, cashDraftDirty, dcaSettingsReadout, decimalUnitRatio, percentTextToRatio, preferenceDirty,
  ratioTextToPercent, readOnlyLayerState, reservedCashAmount, reservedCashEditor,
} from "./presentation/cash_settings.ts";
export {
  CHART_RANGE_OPTIONS, DATE_RE, DEFAULT_CHART_RANGE, MONEY_RE, RETURN_INDEX_LEGEND, RUNTIME_DAILY_TIMEZONE, addUtcDays, assetHistoryCoverage, buildAssetChartGeometry,
  buildBinanceWalletHistoryChartGeometry, chartRangeEmptyNote, chartRangeNote, chartUnavailable, defaultOverviewChartAccountId, filterAssetHistoryByRange,
  overviewFigures, parseMoneyForChart, resolveOverviewChartAccount, runtimeBusinessDate, runtimeDateBounds, runtimeDateSelectable,
} from "./presentation/charts.ts";
export {
  BUILTIN_USD_RATES, OVERVIEW_USD_RATES, amountToUsd, buildAggregateAssetSeries, overviewReportingCurrency, presentAggregateReturn,
  readQualifiedPeriodReturn, sumAmountsToUsd,
} from "./presentation/currency.ts";
export {
  DECISION_SOURCE_LABELS, decisionSourceDegradedLabels, decisionSourceFailureLabels, decisionSourceReadStatus, humanDecisionQueue, listDailyDecisions,
  promotionMaterialNotes, unreadDecisionSourceLabels,
} from "./presentation/decisions.ts";
export {
  accountDisplayTitle, accountIdentity, candidateDisplayName, formatAccountIdentity, frozenResearchIdentity, strategyDisplayName, strategyIdentityView,
  strategyNote, strategyOccupiedNames, strategySelectionName, unnamedDecisionOrdinal, verifiedSchwabAccountTypeToken,
} from "./presentation/identity_strategy.ts";
export { knownAccountLabel, overviewRuntimeHealth } from "./presentation/overview.ts";
export {
  paperApplicationAccounts, paperApplicationActionable, paperApplicationReady, paperApplicationUnresolved,
} from "./presentation/paper_applications.ts";
export {
  RUNTIME_DAILY_PLATFORM, RUNTIME_DAILY_STATUS_LABELS, presentRuntimeDaily, runtimeDailyAccountDateKey, runtimeDailySelectionEligible, runtimeDailySelectionFromAccount, runtimeDailySnapshotMatchesSelection,
  runtimeDeploymentReadout, selectionRuntimeDailyTarget,
} from "./presentation/runtime_daily.ts";
export {
  accountStatusView, activationFromProjection, overviewActivationLabel, overviewActivationLabelFromProjection, overviewMonitoringPillLabel, overviewRuntimeStatusLabel,
  overviewTypePillLabel, presentAccountHoldings,
} from "./presentation/status_labels.ts";
export {
  activationLabel, changeAccountName, formatLocalChangeTime, formatOverviewInstant, formatOverviewShortInstant, overviewAccountTypeLabel,
  overviewCardStatusDetail, overviewLifecycleDetail, recentUserChanges,
} from "./presentation/user_changes.ts";

export type { MarketBenchmarkPoint, MarketBenchmarkSeriesId } from "./presentation/benchmarks.ts";
export type { ReservedCashMode } from "./presentation/cash_settings.ts";
export type {
  AssetChartGeometry, AssetHistoryCoverage, AssetHistoryPoint, ChartMode, ChartRange, OverviewChartAccountCandidate,
  OverviewFigures,
} from "./presentation/charts.ts";
export type { AggregateAssetPoint, QualifiedPeriodReturn } from "./presentation/currency.ts";
export type { DailyDecision, DecisionSourceId, DecisionSourceReadStatus, DecisionSourceStatuses } from "./presentation/decisions.ts";
export type { AccountIdentity, StrategyIdentityRecord, StrategyIdentityView } from "./presentation/identity_strategy.ts";
export type {
  RuntimeDailyBinding, RuntimeDailyPresentation, RuntimeDailySelection, RuntimeDailySnapshot, RuntimeDailyTargetDescriptor,
} from "./presentation/runtime_daily.ts";
export type { AccountHoldingsView } from "./presentation/status_labels.ts";
export type { UserChange } from "./presentation/user_changes.ts";

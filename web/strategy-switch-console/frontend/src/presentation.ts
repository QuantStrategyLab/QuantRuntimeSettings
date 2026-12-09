
import type { CredentialMaintenance, Source } from "./api";
import { ownerDecisionBinding, presentAccountState, promotionSuggestion, promotionDecisionReady, type HumanDecisionState, recoveryBinding } from "./operations.ts";
import { accountFactsForDisplay, binanceProviderProductTypeForDisplay } from "./types.ts";
import type { AccountFactsAccount } from "./types";
import type { LifecycleRecord } from "./api";
import { runtimeDailyTarget, runtimeDailyRunIssue, runtimeDailyExpectedLane } from "../../runtime_daily_contract.js";
import { RUNTIME_DAILY_TIMEZONE, runtimeBusinessDate } from "./presentation/charts.ts";
import { accountIdentity, candidateDisplayName, strategySelectionName, type StrategyIdentityView, strategyIdentityView, verifiedSchwabAccountTypeToken, frozenResearchIdentity } from "./presentation/identity_strategy.ts";
import { type RuntimeDailySnapshot, type RuntimeDailySelection, selectionRuntimeDailyTarget, runtimeDailySelectionEligible, runtimeDailySnapshotMatchesSelection, RUNTIME_DAILY_STATUS_LABELS } from "./presentation/runtime_daily.ts";
export * from "./presentation/identity_strategy.ts";
export * from "./presentation/currency.ts";
export * from "./presentation/runtime_daily.ts";
export * from "./presentation/binance.ts";
export * from "./presentation/cash_settings.ts";
export * from "./presentation/charts.ts";
export * from "./presentation/paper_applications.ts";
export * from "./presentation/benchmarks.ts";
export { resolveRuntimeDailyTarget, runtimeDailyExpectedLane, runtimeDailySelectionBinding } from "../../runtime_daily_contract.js";
const BINANCE_WALLET_VALUATION_MAX_AGE_MS = 36 * 60 * 60 * 1000;
const BINANCE_SCOPE_FUTURE_SKEW_MS = 60 * 1000;

function validBinanceScopeInstant(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , , offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return false;
  if (Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59) return false;
  if (offsetHourText && (Number(offsetHourText) > 23 || Number(offsetMinuteText) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}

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

export function overviewRuntimeHealth(
  runtime: LifecycleRecord | null | undefined,
  snapshot: RuntimeDailySnapshot | null | undefined,
  selection: RuntimeDailySelection,
  identityMismatch = false,
  now = Date.now(),
): { label: "健康" | "异常"; detail: string; observedAt: string | null; nextDueAt: string | null; lastSuccessAt: string | null } {
  const result = { label: "异常" as "健康" | "异常", detail: "暂无运行数据", observedAt: runtime?.observed_at || null, nextDueAt: null as string | null, lastSuccessAt: null as string | null };
  const fail = (detail: string) => ({ ...result, label: "异常" as const, detail });
  // Former 健康未知 / 待确认: missing or stale evidence is shown as 异常.
  const unknown = (detail: string) => ({ ...result, label: "异常" as const, detail });
  const healthy = (detail: string) => ({ ...result, label: "健康" as const, detail });
  // Cycle gaps stay visible in detail but do not flip lifecycle monitoring by themselves.
  const dailyIssue = (detail: string) => ({ ...result, label: "健康" as const, detail });
  if (identityMismatch) return fail("账户身份不匹配");
  if (!runtime) return unknown("暂无运行数据");
  const activation = runtime.account_state?.activation;
  const observed = validBinanceScopeInstant(runtime.observed_at) ? Date.parse(runtime.observed_at) : NaN;
  const ttl = runtime.evidence_valid_for_seconds;
  if (!Number.isFinite(observed) || typeof ttl !== "number" || !Number.isFinite(ttl) || ttl <= 0) return unknown("运行数据缺少时间");
  if (observed > now) return unknown("运行数据时间异常");
  if (runtime.freshness?.data_status !== "ready" || now - observed > ttl * 1000) return unknown("运行数据已过期");
  const deployment = runtime.target.deployment;
  if (runtime.account_state?.health === "abnormal") {
    const monitoring = runtime.target?.monitoring;
    const retainedAttentionDetails = runtime.account_state.reason === "retained_attention"
      && runtime.target?.disposition?.code !== "parked"
      ? [
        monitoring?.runtime_guard === "attention" ? "近期运行检查失败" : null,
        monitoring?.execution_heartbeat === "attention" ? "近期执行报告检查失败" : null,
      ].filter((detail): detail is string => detail !== null)
      : [];
    if (retainedAttentionDetails.length) return fail(retainedAttentionDetails.join("；"));
    const state = presentAccountState(runtime.account_state, runtime.freshness?.data_status);
    return fail(state.detail === "暂未取得状态" ? "账户运行异常" : state.detail);
  }
  const deployedAt = validBinanceScopeInstant(deployment?.observed_at) ? Date.parse(deployment.observed_at) : NaN;
  if (!Number.isFinite(deployedAt) || deployedAt > now) return unknown("启用时间待确认");
  if (runtime.deployment_freshness?.data_status !== "ready" || now - deployedAt > ttl * 1000) return unknown("启用状态已过期");
  if (activation !== "enabled" && activation !== "disabled") return unknown("启用状态未确认");
  const configuredState = runtime.target.target?.configured_state;
  const monitoring = runtime.target.monitoring;
  const disposition = runtime.target.disposition?.code;
  const disabledAgrees = activation === "disabled"
    && runtime.account_state?.health === "normal"
    && configuredState === "disabled"
    && deployment?.runtime_enabled === false
    && deployment.scheduler_state === "paused"
    && monitoring?.runtime_guard === "pass"
    && monitoring.execution_heartbeat === "not_applicable"
    && disposition === "continue_disabled_validation";
  if (activation === "disabled") {
    if (disabledAgrees) return healthy("运行监测正常，已停用。");
    const disabledConflict = configuredState === "enabled" || deployment?.runtime_enabled === true
      || deployment?.scheduler_state === "enabled" || disposition === "parked"
      || disposition === "continue_enabled_monitoring" || monitoring?.execution_heartbeat === "pass";
    return disabledConflict ? fail("启用状态冲突") : unknown("运行监测未确认");
  }
  if (deployment?.runtime_enabled === false || deployment?.scheduler_state === "paused" || configuredState === "disabled") return fail("启用状态冲突");
  if (deployment?.runtime_enabled !== true || deployment.scheduler_state !== "enabled" || configuredState !== "enabled") return unknown("启用状态未确认");
  const enabledMonitoringAgrees = runtime.account_state?.health === "normal"
    && monitoring?.runtime_guard === "pass"
    && monitoring.execution_heartbeat === "pass"
    && disposition === "continue_enabled_monitoring";
  const platformCheckNotDue = runtime.account_state?.health === "unknown"
    && runtime.account_state.reason === "check_not_due"
    && monitoring?.runtime_guard === "pass"
    && monitoring.execution_heartbeat === "not_due"
    && disposition === "continue_enabled_monitoring";
  if (runtime.account_state?.health !== "normal" && !platformCheckNotDue) return unknown("运行监测未确认");
  if (runtime.account_state?.health === "normal" && !enabledMonitoringAgrees) return unknown("运行监测未确认");
  // Prefer the account-bound target; fall back to the platform fixture only to
  // fail closed when dailyBinding itself is missing from the selection.
  const dailyTarget = selectionRuntimeDailyTarget(selection)
    || (typeof selection.platform === "string" ? runtimeDailyTarget(selection.platform) : null);
  if (dailyTarget && selection.dailyBinding === "read_failed") return dailyIssue("周期记录绑定读取失败");
  if (dailyTarget && selection.dailyBinding !== "bound" && selection.dailyBinding !== "not_applicable") return dailyIssue("周期记录目标绑定未确认");
  // Each account owns its lifecycle cadence via the bound target. Do not require
  // another account's daily feed, and never infer a due time from freshness TTL.
  if (!runtimeDailySelectionEligible(selection)) {
    return platformCheckNotDue ? healthy("尚未到检查时间") : healthy("运行监测正常，已启用。");
  }
  if (!snapshot || snapshot.ok !== true || snapshot.account_key !== selection.accountKey) return dailyIssue("周期记录未取得");
  const record = snapshot.record;
  if (!runtimeDailySnapshotMatchesSelection(snapshot, selection)) return dailyIssue("周期记录目标不匹配");
  if (snapshot.date !== runtimeBusinessDate(now) || record?.business_date !== snapshot.date || snapshot.timezone !== RUNTIME_DAILY_TIMEZONE) return dailyIssue("今日周期记录未取得");
  if (snapshot.data_status !== "fresh") return dailyIssue("周期记录已过期");
  if (!validBinanceScopeInstant(record.observed_at) || Date.parse(record.observed_at) > now) return dailyIssue("周期记录时间异常");
  if (record.completeness !== "complete" || !Array.isArray(record.runs) || (snapshot.read_error_count || 0) > 0 || (snapshot.unmatched_count || 0) > 0 || (record.conflict_count || 0) > 0) return dailyIssue("周期记录不完整");
  if ((record.runs || []).some(run => runtimeDailyRunIssue(run) !== null)) return dailyIssue("周期记录明细未确认或与汇总冲突");
  // A no-run schedule from the exact bound target may honestly have no observed
  // execution lane. This does not invent a lane from the platform name.
  const scheduleWithoutRun = record.kind === "schedule" && record.runs.length === 0
    && ["not_due", "market_closed", "outside_window", "within_grace"].includes(record.status);
  const expectedLane = runtimeDailyExpectedLane(dailyTarget);
  if (!expectedLane
    || (record.execution_lane !== expectedLane && !(scheduleWithoutRun && record.execution_lane === "insufficient"))
    || record.runs.some(run => run.execution_lane !== expectedLane)) return dailyIssue("真实账户周期未确认");
  const schedule = record.schedule;
  const nextDue = validBinanceScopeInstant(schedule?.next_due_at) ? Date.parse(schedule.next_due_at) : NaN;
  const graceEnds = validBinanceScopeInstant(schedule?.grace_ends_at) ? Date.parse(schedule.grace_ends_at) : NaN;
  result.nextDueAt = Number.isFinite(nextDue) ? schedule!.next_due_at! : null;
  if (record.kind === "schedule" && ["not_due", "market_closed", "outside_window"].includes(record.status)) {
    // Live cadence may publish an explicit closed/no-cron session with null next_due.
    // Read that from schedule.state/reason; do not special-case a platform name.
    const latestDue = validBinanceScopeInstant(schedule?.latest_due_at) ? Date.parse(schedule.latest_due_at) : NaN;
    const closedToday = expectedLane === "live" && schedule?.state === record.status
      && schedule.business_date === snapshot.date && schedule.timezone === snapshot.timezone
      && runtimeBusinessDate(Date.parse(record.observed_at)) === snapshot.date
      && schedule.next_due_at === null && schedule.grace_ends_at === null && schedule.publication_grace_ended === null
      && ((record.status === "not_due" && schedule.reason === "no_cron_on_business_date" && schedule.latest_due_at === null
          && ["unspecified", "inside"].includes(schedule.expected_window || ""))
        || (record.status === "market_closed" && schedule.reason === "market_closed" && Number.isFinite(latestDue)
          && latestDue <= Date.parse(record.observed_at) && runtimeBusinessDate(latestDue) === snapshot.date));
    if (closedToday) return healthy(RUNTIME_DAILY_STATUS_LABELS[record.status]);
    return Number.isFinite(nextDue) && nextDue > now && schedule?.state === record.status
      ? healthy("已启用，尚未到运行时间") : dailyIssue("运行时间未确认或已到期");
  }
  if (record.kind === "schedule" && record.status === "within_grace") {
    return Number.isFinite(graceEnds) && graceEnds > now && schedule?.state === "within_grace" && schedule.publication_grace_ended === false
      ? healthy("已启用，仍在允许延迟内") : dailyIssue("周期报告已到期");
  }
  if (["failed", "blocked"].includes(record.status)) return dailyIssue("周期失败或已阻断");
  if (["unknown", "reconciliation_required", "conflict", "submitted", "broker_acknowledged", "partially_filled"].includes(record.status)) return dailyIssue("运行结果待确认");
  if (!['no_submission', 'no_signal', 'no_rebalance', 'filled'].includes(record.status) || record.kind !== "run") return dailyIssue("周期报告未取得");
  const finished = (record.runs || []).filter(run => validBinanceScopeInstant(run.finished_at) && Date.parse(run.finished_at!) <= now
    && validBinanceScopeInstant(run.started_at) && Date.parse(run.started_at!) <= Date.parse(run.finished_at!));
  if (!finished.length) return dailyIssue("完整周期时间未取得");
  const latest = finished.map(run => run.finished_at!).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1)!;
  result.lastSuccessAt = latest;
  const latestDue = validBinanceScopeInstant(schedule?.latest_due_at) ? Date.parse(schedule.latest_due_at) : NaN;
  if (!["due", "within_grace", "not_due", "market_closed", "outside_window"].includes(schedule?.state || "")
    || (!Number.isFinite(nextDue) && !Number.isFinite(latestDue))
    || (Number.isFinite(latestDue) && latestDue > now)) return dailyIssue("运行时间未确认或已到期");
  if (Number.isFinite(nextDue) && nextDue <= now && Date.parse(latest) < nextDue) {
    return Number.isFinite(graceEnds) && graceEnds > now && graceEnds >= nextDue && schedule?.publication_grace_ended === false
      ? healthy("已启用，仍在允许延迟内") : dailyIssue("周期报告已到期");
  }
  if (Number.isFinite(latestDue) && Date.parse(latest) < latestDue) {
    return Number.isFinite(graceEnds) && graceEnds > now && graceEnds >= latestDue && schedule?.publication_grace_ended === false
      ? healthy("已启用，仍在允许延迟内") : dailyIssue("周期报告已到期");
  }
  return healthy("最近完整周期正常");
}

export function knownAccountLabel(options: Record<string, Array<{ key?: unknown; target_name?: unknown; label?: unknown }> | undefined> | null | undefined, platform: unknown, targetName: unknown): string {
  if (!options || typeof platform !== "string" || !platform || typeof targetName !== "string" || !targetName) return "";
  const accounts = options[platform];
  if (!Array.isArray(accounts)) return "";
  const matches = accounts.filter((account) => account && (account.target_name === targetName || account.key === targetName));
  if (matches.length !== 1) return "";
  return typeof matches[0].label === "string" ? matches[0].label.trim() : "";
}

export function decisionActionState(item: { kind?: string; canAdopt: boolean; canReject: boolean; accountChoices: Array<{ id: string }> }, input: { admin: boolean; busy: boolean; selectedAccountId: string }): { adoptEnabled: boolean; rejectEnabled: boolean } {
  if (item.kind === "maintenance") return { adoptEnabled: false, rejectEnabled: false };
  const accountReady = item.accountChoices.length <= 1 || item.accountChoices.some(account => account.id === input.selectedAccountId);
  const allowed = input.admin === true && input.busy !== true;
  return {
    adoptEnabled: allowed && item.canAdopt === true && accountReady,
    rejectEnabled: allowed && item.canReject === true,
  };
}

export function routeAfterDirtyPrompt(dirty: boolean, discardConfirmed: boolean): "stay" | "leave" {
  if (dirty !== true) return "leave";
  return discardConfirmed === true ? "leave" : "stay";
}

export function safeActionVisibility(input: { settingsUnavailable: boolean; activation: string; refreshSupported: boolean; resumeSupported: boolean }): { stop: boolean; refresh: boolean; resume: boolean } {
  const stop = (input.settingsUnavailable === true || input.settingsUnavailable === false) && typeof input.activation === "string";
  return {
    stop,
    refresh: input.refreshSupported === true,
    resume: input.resumeSupported === true,
  };
}

export function accountSettingsOperationReason(reason: unknown): string {
  if (reason === "admin_required") return "当前登录不能保存这项设置。";
  if (reason === "option_overlay_not_defined") return "该策略尚未定义期权层。";
  if (reason === "strategy_application_not_connected") return "策略应用与账户启用操作尚未接通。";
  return "这项操作暂不可用。";
}

export function accountSettingsSaveBlockReason(settings: Record<string, any> | null | undefined, readState: string, kind: "draft" | "risk"): string | null {
  if (readState === "refreshing") return "正在重新读取设置，完成后可保存。";
  if (readState !== "ready") return "请重新读取成功后再保存。";
  if (!settings?.identity || typeof settings.identity !== "object" || Array.isArray(settings.identity)) return "缺少账户来源，不能保存。";
  if (kind === "draft" && settings?.draft?.status === "identity_conflict") return "请重新读取并确认当前账户来源。";
  const operation = kind === "draft" ? "save_draft" : "save_risk_preference";
  if (settings?.operations?.[operation] !== true) return accountSettingsOperationReason(settings?.operations?.[`${operation}_reason`]);
  if (!Number.isSafeInteger(settings?.[kind]?.revision)) return "设置版本未确认，请重新读取后再保存。";
  return null;
}

export function mergeAdminFields(previous: Record<string, string>, next: Record<string, string>, dirty: Record<string, boolean>, readonlyKeys: string[] = []): { text: Record<string, string>; kept: boolean } {
  if (!Object.keys(previous).length) return { text: { ...next }, kept: false };
  const text = { ...next };
  let kept = false;
  for (const key of Object.keys(next)) {
    if (readonlyKeys.includes(key)) continue;
    if (!dirty[key]) continue;
    if ((previous[key] || "") !== (next[key] || "")) kept = true;
    text[key] = previous[key] || "";
  }
  return { text, kept };
}

export function environmentEditState(baseline: string, local: string, server: string): { value: string; conflict: boolean } {
  if (local === baseline || local === server) return { value: server, conflict: false };
  return { value: local, conflict: server !== baseline };
}

/** Configuration labels never establish a native Cash/Margin/SPOT identity. */
export function brokerAccountType(value: unknown): "配置 paper 环境" | "配置 live 环境" | "配置环境待确认" {
  if (value === "paper") return "配置 paper 环境";
  if (value === "live") return "配置 live 环境";
  return "配置环境待确认";
}

export function accountNativeReadout(
  platform: string,
  accountKey: string,
  facts: AccountFactsAccount | null | undefined,
  binanceReport: Record<string, any> | null | undefined,
  now = Date.now(),
): { nativeType: string | null; identityLabel: string } {
  const unknown = { nativeType: null, identityLabel: "身份待确认" };
  if (platform === "binance") {
    if (binanceReport?.platform !== platform || binanceReport.account_key !== accountKey
        || !validBinanceScopeInstant(binanceReport.observed_finished_at)) return unknown;
    const age = now - Date.parse(binanceReport.observed_finished_at);
    if (age > BINANCE_WALLET_VALUATION_MAX_AGE_MS) return { nativeType: null, identityLabel: "身份资料已过期" };
    if (age < -BINANCE_SCOPE_FUTURE_SKEW_MS) return unknown;
    const product = binanceProviderProductTypeForDisplay(binanceReport, true);
    const observed = product && validBinanceScopeInstant(product.observed_at) ? Date.parse(product.observed_at) : null;
    const nativeType = observed !== null && observed <= Date.parse(binanceReport.observed_finished_at)
      && now - observed <= BINANCE_WALLET_VALUATION_MAX_AGE_MS
      && now - observed >= -BINANCE_SCOPE_FUTURE_SKEW_MS ? product!.value : null;
    return { nativeType, identityLabel: "身份部分核验" };
  }
  if (!facts || facts.platform !== platform || facts.account_key !== accountKey) return unknown;
  facts = accountFactsForDisplay(facts, now);
  if (!facts) return unknown;
  if (facts.identity_mismatch === true) return { nativeType: null, identityLabel: "账户身份不匹配" };
  if (facts.binding_status !== "bound" || facts.identity_status !== "partial_identity") return unknown;
  if (facts.data_status === "stale") return { nativeType: null, identityLabel: "身份资料已过期" };
  if (facts.data_status !== "fresh") return unknown;
  return {
    nativeType: verifiedSchwabAccountTypeToken(platform, facts.data_status, facts.broker_account_type),
    identityLabel: "身份部分核验",
  };
}

export function adminDirectoryTitle(account: { label?: unknown; key?: unknown; account_selector?: unknown }, platformLabel: string, occupiedNames: string[] = []): string {
  const identity = accountIdentity(account, platformLabel, "", occupiedNames);
  const platform = identity.platform;
  const name = identity.kind === "masked" ? identity.tail : identity.kind === "nickname" ? identity.text : identity.kind === "alias" ? identity.alias : "";
  if (!name || name === "账户" || name === "Account") return platform;
  return platform ? `${platform} · ${name}` : name;
}

export type UserChange = { at: number; actor: string; action: string; actions?: string[]; target: string; platform?: string; accountKey?: string };

const ACCOUNT_SETTING_CHANGE_LABELS: Record<string, string> = {
  cash_draft: "现金草案已保存",
  income_draft: "收入层草案已保存",
  risk_saved: "风险偏好已保存",
  risk_cleared: "风险偏好已清除",
};

const USER_CHANGE_ACTIONS: Record<string, string> = {
  create: "新增了账户资料",
  edit: "更新了账户资料",
  request_retirement: "提交了退役申请",
  set_broker_environment: "更新了配置环境标记",
  initialize: "导入了账户配置",
  save_config: "更新了访问设置",
  save_risk_profile_bindings: "保存了风险偏好",
};

function changeTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function recordTarget(record: Record<string, unknown>): string {
  const nested = [record.after, record.before].find(item => item && typeof item === "object" && !Array.isArray(item)) as Record<string, unknown> | undefined;
  const source = nested || record;
  const platform = typeof source.platform === "string" ? source.platform : "";
  const key = typeof source.key === "string" ? source.key : "";
  if (platform && key) return `${platform} · ${key}`;
  if (typeof record.target === "string" && record.target.trim()) return record.target.trim();
  return "账户资料";
}

function savedApplicationChange(item: unknown): UserChange | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const ticket = item as Record<string, unknown>;
  const saved = ticket.application;
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return null;
  const application = saved as Record<string, unknown>;
  const at = changeTimestamp(application.updated_at ?? application.created_at ?? application.ts);
  if (at === null) return null;
  const actor = typeof application.login === "string" && application.login.trim() ? application.login : typeof application.actor === "string" && application.actor.trim() ? application.actor : "未知操作者";
  const ticketId = typeof ticket.ticket_id === "string" && ticket.ticket_id.trim() ? ticket.ticket_id : "申请";
  return { at, actor, action: "变更记录", target: ticketId };
}

export function recentUserChanges(sources: { history?: unknown; audit?: unknown; applications?: unknown }, limit = 5): UserChange[] {
  const rows: UserChange[] = [];
  const take = (list: unknown, kind: "history" | "audit") => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      const action = typeof record.action === "string" ? record.action : "";
      if (!action || action.startsWith("sync_")) continue;
      const at = changeTimestamp(record.ts ?? record.updated_at);
      if (at === null) continue;
      const actor = typeof record.login === "string" && record.login.trim() ? record.login : "未知操作者";
      const settingActions = action === "save_account_settings" && Array.isArray(record.changes)
        ? record.changes.map(item => ACCOUNT_SETTING_CHANGE_LABELS[String(item)]).filter((item): item is string => Boolean(item))
        : [];
      rows.push({
        at,
        actor,
        action: settingActions[0] || USER_CHANGE_ACTIONS[action] || "设置已更新",
        actions: settingActions.length ? settingActions : undefined,
        target: settingActions.length ? "账户" : kind === "audit" && action === "save_config" ? "访问设置" : recordTarget(record),
        platform: settingActions.length && typeof record.platform === "string" ? record.platform : undefined,
        accountKey: settingActions.length && typeof record.key === "string" ? record.key : undefined,
      });
    }
  };
  take(sources.history, "history");
  take(sources.audit, "audit");
  if (Array.isArray(sources.applications)) {
    for (const item of sources.applications) {
      const change = savedApplicationChange(item);
      if (change) rows.push(change);
    }
  }
  return rows.sort((left, right) => right.at - left.at).slice(0, limit);
}

export function changeAccountName(account: { label?: unknown; key?: unknown; account_selector?: unknown } | null, platformLabel: string, occupiedNames: string[] = []): string {
  if (!account) return "";
  const identity = accountIdentity(account, platformLabel, "", occupiedNames);
  if (identity.kind === "masked") return identity.tail;
  if (identity.kind === "alias") return identity.alias;
  if (identity.kind === "nickname") return identity.text;
  return "";
}

export function formatLocalChangeTime(epochMs: number, language: "zh" | "en", timeZone?: string): string {
  const zone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const formatted = new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : "en-US", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone, timeZoneName: "short",
  }).format(new Date(epochMs));
  return formatted.includes(zone) ? formatted : `${formatted} (${zone})`;
}

export function formatOverviewInstant(value: string | null | undefined, language: "zh" | "en", timeZone = RUNTIME_DAILY_TIMEZONE): string | null {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return formatLocalChangeTime(ms, language, timeZone);
}

export function formatOverviewShortInstant(value: string | null | undefined, language: "zh" | "en", timeZone = RUNTIME_DAILY_TIMEZONE): string | null {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : "en-US", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    timeZone, timeZoneName: "short",
  }).format(new Date(ms));
}

/** Fallback for accounts without fresh, validated native broker-type data. */
export function overviewAccountTypeLabel(): "账户类型待确认" {
  return "账户类型待确认";
}

const OVERVIEW_SUPPRESSED_STATUS_DETAILS = new Set([
  "账户尚未绑定运行目标",
  "运行目标映射重复，无法唯一匹配",
  "运行状态接口读取失败",
  "运行状态来源已过期",
  "运行状态来源暂不可用",
  "未取得对应运行目标记录",
  "来源包含重复运行目标",
  "运行状态来源已过期或不可用",
  "尚未取得该目标的部署读回",
  "部署状态读回已过期",
  "运行启用状态尚未确认",
  "尚未到检查时间",
  "运行状态待确认",
  "暂未取得状态",
  "运行监测正常，已启用。",
  "运行监测正常，已停用。",
]);

const OVERVIEW_BUSINESS_STATUS_DETAILS = new Set([
  "账户运行异常",
  "设置尚未生效",
]);

/** Keep brief business exceptions only; mapping/API/source internals stay off the Overview card. */
export function overviewCardStatusDetail(detail: string | null | undefined): string | null {
  if (typeof detail !== "string" || !detail) return null;
  if (OVERVIEW_BUSINESS_STATUS_DETAILS.has(detail)) return detail;
  if (OVERVIEW_SUPPRESSED_STATUS_DETAILS.has(detail)) return null;
  return null;
}

/**
 * Prefer runtime-link / binding reasons when lifecycle row is missing.
 * Generic "运行证据未取得" alone does not tell operators the account is unbound.
 */
export function overviewLifecycleDetail(
  runtime: { observed_at?: string | null } | null | undefined,
  statusDetail: string | null | undefined,
  healthDetail: string | null | undefined,
): string {
  if (!runtime && typeof statusDetail === "string" && statusDetail.trim()) {
    return statusDetail.trim();
  }
  const detail = typeof healthDetail === "string" ? healthDetail : "";
  if (detail === "今日周期记录未取得") {
    return "今日周期记录未取得，不能据此确认周期结果。";
  }
  return detail;
}

export function activationLabel(activation: unknown): "已启用" | "已停用" | "—" {
  if (activation === "enabled" || activation === true) return "已启用";
  if (activation === "disabled" || activation === false) return "已停用";
  return "—";
}

export type DailyDecision = {
  id: string;
  kind: "promotion" | "owner_observation" | "owner_retire" | "recovery" | "maintenance";
  maintenance?: CredentialMaintenance | null;
  title: string;
  kicker: string;
  question: string;
  accountLine: string;
  currentName: string;
  proposedName: string;
  explanationKind: "ai" | "system" | "none";
  explanation: { question: string; basis: string; limits: string; suggestion: string; provider: string; model: string } | null;
  reasons: string[];
  impact: string;
  technical: string;
  reference: string;
  materialNotes: string[];
  identity?: StrategyIdentityView;
  canAdopt: boolean;
  canReject: boolean;
  adoptDecision: string | null;
  rejectDecision: string | null;
  accountChoices: Array<{ id: string; label: string }>;
  comparisonReady?: boolean;
  shadowReady?: boolean;
  shadowReadout?: "影子跑下来更好" | "影子跑下来更差" | "影子跑下来和原来一样" | "还算不出赚了多少" | "没有记录";
};

type SourceState = { data_status?: unknown; value?: any; error?: unknown };

export type DecisionSourceId = "promotions" | "owners" | "recovery";
export type DecisionSourceReadStatus = "ready" | "unavailable" | "stale" | "failed" | "missing";
export type DecisionSourceStatuses = Record<DecisionSourceId, DecisionSourceReadStatus>;

export const DECISION_SOURCE_LABELS: Record<DecisionSourceId, "晋级方案" | "负责人决定" | "对账恢复"> = {
  promotions: "晋级方案",
  owners: "负责人决定",
  recovery: "对账恢复",
};

export function decisionSourceReadStatus(source: SourceState | null | undefined): DecisionSourceReadStatus {
  if (source?.error) return "failed";
  if (!source?.value) return "missing";
  const status = source.value.data_status;
  if (status === "ready") return "ready";
  if (status === "stale") return "stale";
  if (status === "unavailable") return "unavailable";
  return "unavailable";
}

export function unreadDecisionSourceLabels(sources: DecisionSourceStatuses): Array<"晋级方案" | "负责人决定" | "对账恢复"> {
  return (Object.keys(DECISION_SOURCE_LABELS) as DecisionSourceId[])
    .filter(id => sources[id] !== "ready")
    .map(id => DECISION_SOURCE_LABELS[id]);
}

/** Hard unread: fetch/parse failure. Soft unread: empty/unavailable/stale/missing read models. */
export function decisionSourceFailureLabels(sources: DecisionSourceStatuses): Array<"晋级方案" | "负责人决定" | "对账恢复"> {
  return (Object.keys(DECISION_SOURCE_LABELS) as DecisionSourceId[])
    .filter(id => sources[id] === "failed")
    .map(id => DECISION_SOURCE_LABELS[id]);
}

export function decisionSourceDegradedLabels(sources: DecisionSourceStatuses): Array<"晋级方案" | "负责人决定" | "对账恢复"> {
  return (Object.keys(DECISION_SOURCE_LABELS) as DecisionSourceId[])
    .filter(id => sources[id] === "unavailable" || sources[id] === "stale" || sources[id] === "missing")
    .map(id => DECISION_SOURCE_LABELS[id]);
}

function ready(source: SourceState | null | undefined): boolean {
  return decisionSourceReadStatus(source) === "ready";
}

// This one partial contract isolates invalid review material. It never makes
// the source ready: listDailyDecisions still shows its existing partial warning.
function readablePromotionQueue(source: SourceState | null | undefined): boolean {
  if (ready(source)) return true;
  const value = source?.value;
  const code = "research_promotion_review_material_invalid";
  const onlyCode = (codes: unknown) => Array.isArray(codes) && codes.length === 1 && codes[0] === code;
  if (source?.error || value?.schema_version !== "qsl.research_promotion_ticket_queue.v1"
    || value.data_status !== "partial" || !onlyCode(value.errors)) return false;
  const count = value.summary?.invalid_review_count;
  const invalid = value.invalid_tickets;
  const tickets = value.tickets;
  if (!Number.isSafeInteger(count) || count < 1 || count > 100
    || !Array.isArray(invalid) || invalid.length !== count
    || !Array.isArray(tickets) || tickets.length + count > 100
    || value.summary.ticket_count !== tickets.length) return false;
  const ids = new Set<string>();
  for (const ticket of invalid) {
    if (typeof ticket?.ticket_id !== "string" || !ticket.ticket_id || ids.has(ticket.ticket_id)
      || ticket.decision_binding !== null || ticket.decision_material?.eligible !== false
      || ticket.decision_material?.blocked !== true || !onlyCode(ticket.decision_material?.blocker_codes)
      || ticket.live_authority_granted !== false || ticket.no_order !== true) return false;
    ids.add(ticket.ticket_id);
  }
  for (const ticket of tickets) {
    const binding = ticket?.decision_binding;
    const review = binding?.review_binding;
    if (typeof ticket?.ticket_id !== "string" || !ticket.ticket_id || ids.has(ticket.ticket_id)
      || ticket.state !== "awaiting_human" || ticket.live_authority_granted !== false
      || binding?.kind !== "promotion" || binding.subject_id !== ticket.ticket_id
      || typeof binding.material_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(binding.material_sha256)
      || (review !== null && (review?.schema_version !== "qsl_promotion_review_binding.v2"
        || typeof review.review_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(review.review_sha256)))) return false;
    ids.add(ticket.ticket_id);
  }
  return true;
}

function profileName(profiles: any[], id: unknown, language: "zh" | "en"): string {
  const found = profiles.find(item => item?.profile === id);
  return found ? strategySelectionName(found, profiles, language) : candidateDisplayName(id, language);
}

export function promotionMaterialNotes(summary: Record<string, any> | null | undefined): string[] {
  const comparison = summary?.comparison;
  const comparisonNote = comparison == null
    ? "未提供比较材料，无法查看方案差异。"
    : comparison?.status === "comparable"
      ? "比较材料已提供，详情见方案。"
      : comparison?.status === "unavailable"
        ? "比较结果暂不可用，无法查看方案差异。"
        : "比较材料状态未确认。";
  const limitations = summary?.limitations;
  const limitationsNote = !Array.isArray(limitations) || limitations.some(item => typeof item !== "string")
    ? "未提供限制材料，请先查看原始方案。"
    : limitations.some(item => item.trim())
      ? "限制材料已提供，详情见方案。"
      : "材料未列出限制条件，请先查看原始方案。";
  return [comparisonNote, limitationsNote];
}

function promotionComparisonReady(ticket: any): boolean {
  const comparison = ticket?.research_summary?.comparison;
  if (!comparison || typeof comparison !== "object") return false;
  if (comparison.status === "comparable") return true;
  return Boolean(comparison.baseline) || Boolean(comparison.candidate);
}

function promotionShadowReady(ticket: any): boolean {
  if (ticket?.shadow_passed === true || ticket?.shadow_passed === false) return true;
  const kind = ticket?.shadow_evidence_kind;
  return typeof kind === "string" && kind.length > 0 && kind !== "none" && kind !== "missing";
}

function finiteComparisonNumber(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const key of ["return", "twr", "value", "source_value"]) {
    const raw = record[key];
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (typeof raw === "string" && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) return Number(raw);
  }
  return null;
}

function promotionShadowReadout(ticket: any): "影子跑下来更好" | "影子跑下来更差" | "影子跑下来和原来一样" | "还算不出赚了多少" | "没有记录" {
  const comparison = ticket?.research_summary?.comparison;
  const current = finiteComparisonNumber(comparison?.baseline);
  const proposed = finiteComparisonNumber(comparison?.candidate);
  if (current !== null && proposed !== null) {
    if (proposed > current) return "影子跑下来更好";
    if (proposed < current) return "影子跑下来更差";
    return "影子跑下来和原来一样";
  }
  return promotionComparisonReady(ticket) || promotionShadowReady(ticket) ? "还算不出赚了多少" : "没有记录";
}

export function humanDecisionQueue<T extends { kind: string; title: string; reference: string; proposedName: string; comparisonReady?: boolean; shadowReady?: boolean }>(items: T[]): T[] {
  return items.filter(item => {
    const title = item.title.trim();
    if (!title || title === "未命名策略" || title === "Unnamed strategy") return false;
    if (/smoke/i.test(`${item.title} ${item.reference} ${item.proposedName}`)) return false;
    if (item.kind === "promotion" && item.comparisonReady !== true && item.shadowReady !== true) return false;
    return true;
  });
}

export function listDailyDecisions(input: {
  language: "zh" | "en";
  profiles: any[];
  promotions: SourceState | null | undefined;
  owners: SourceState | null | undefined;
  recovery: SourceState | null | undefined;
  accountsFor: (ticket: any) => Array<{ platform: string; key: string; label: string }>;
  decisionStates?: HumanDecisionState[];
  maintenance?: Source<CredentialMaintenance>;
}): { blocked: boolean; sources: DecisionSourceStatuses; items: DailyDecision[] } {
  const sources: DecisionSourceStatuses = {
    promotions: decisionSourceReadStatus(input.promotions),
    owners: decisionSourceReadStatus(input.owners),
    recovery: decisionSourceReadStatus(input.recovery),
  };
  const blocked = sources.promotions !== "ready" || sources.owners !== "ready" || sources.recovery !== "ready";
  const items: DailyDecision[] = [];
  if (readablePromotionQueue(input.promotions)) {
    for (const ticket of input.promotions?.value?.tickets || []) {
      if (!ticket?.ticket_id || ticket.state !== "awaiting_human" || ticket.source_check_required) continue;
      const summary = ticket.research_summary || {};
      const suggestion = promotionSuggestion(ticket, input.language);
      const accounts = input.accountsFor(ticket).filter(account => account.label.trim());
      const name = profileName(input.profiles, ticket.strategy_profile || summary.strategy_profile, input.language);
      items.push({
        id: `promotion:${ticket.ticket_id}`,
        kind: "promotion",
        title: name,
        kicker: "新策略方案",
        question: "是否采用这项方案？",
        accountLine: accounts.length === 1 ? accounts[0].label : accounts.length ? "多个账户可选" : "",
        currentName: "当前策略",
        proposedName: name,
        explanationKind: suggestion ? "ai" : "system",
        explanation: suggestion,
        reasons: [],
        impact: "采用只记录你的意向，账户策略和交易权限保持不变。",
        technical: JSON.stringify({ ticket_id: ticket.ticket_id, proposed_params: ticket.proposed_params ?? null, comparison: summary.comparison ?? null, limitations: summary.limitations ?? null }, null, 2),
        reference: ticket.ticket_id,
        materialNotes: promotionMaterialNotes(ticket.research_summary),
        identity: strategyIdentityView({ profileId: ticket.strategy_profile, basis: "研究票据", record: {
          candidateId: ticket.proposed_params?.candidate_id, configHash: ticket.proposed_params?.config_sha256,
        } }),
        canAdopt: accounts.length > 0 && promotionDecisionReady(ticket),
        canReject: promotionDecisionReady(ticket),
        adoptDecision: "accept",
        rejectDecision: "reject",
        accountChoices: accounts.map(account => ({ id: `${account.platform}:${account.key}`, label: account.label })),
        comparisonReady: promotionComparisonReady(ticket),
        shadowReady: promotionShadowReady(ticket),
        shadowReadout: promotionShadowReadout(ticket),
      });
    }
  }
  if (ready(input.owners)) {
    for (const entry of input.owners?.value?.candidates || []) {
      if (entry?.intent || !entry?.candidate?.candidate_id) continue;
      const candidate = { ...entry.candidate, candidate_evidence_sha256: entry.candidate_evidence_sha256 };
      const adopt = ownerDecisionBinding(candidate, "approve_limited_live_canary");
      const reject = ownerDecisionBinding(candidate, "keep_parked");
      if (!adopt || !reject || ownerDecisionBinding(candidate, "retire_candidate")) continue;
      items.push({
        id: `owner:${entry.candidate.candidate_id}`,
        kind: "owner_observation",
        title: frozenResearchIdentity(entry.candidate.candidate_id) ? candidateDisplayName(entry.candidate.candidate_id, input.language) : "有限执行观察",
        kicker: "有限执行观察",
        question: "是否进行有限执行观察？",
        accountLine: "",
        currentName: "保持暂停",
        proposedName: "有限观察",
        explanationKind: "system",
        explanation: null,
        reasons: [],
        impact: "有限观察只记录意向，不授予交易权限。不采用会保持暂停，不会退役候选。",
        technical: JSON.stringify({ candidate_id: entry.candidate.candidate_id, recommendation: entry.candidate.recommendation?.code ?? null }, null, 2),
        reference: entry.candidate.candidate_id,
        identity: strategyIdentityView({ basis: "候选材料", record: {
          candidateId: entry.candidate.candidate_id, configHash: entry.candidate.evidence?.p2_config_digest,
          sourceRevision: entry.candidate.evidence?.source_revision,
        } }),
        materialNotes: [],
        canAdopt: true,
        canReject: true,
        adoptDecision: "approve_limited_live_canary",
        rejectDecision: "keep_parked",
        accountChoices: [],
      });
    }
  }
  if (ready(input.recovery)) {
    for (const entry of input.recovery?.value?.recoveries || []) {
      const adopt = recoveryBinding(entry, "approve");
      const reject = recoveryBinding(entry, "reject");
      if (!adopt || !reject || adopt.decision !== "approve" || reject.decision !== "reject") continue;
      const recovery = entry.recovery || {};
      items.push({
        id: `recovery:${recovery.recovery_id}`,
        kind: "recovery",
        title: "恢复确认",
        kicker: "恢复确认",
        question: "是否确认这份恢复方案？",
        accountLine: "",
        currentName: "待确认材料",
        proposedName: "确认材料",
        explanationKind: "system",
        explanation: null,
        reasons: [],
        impact: "确认后只保存确认结果，账户不会因此重新启用。",
        technical: JSON.stringify({ recovery_id: recovery.recovery_id, platform: recovery.platform ?? null, candidate_sha256: recovery.candidate_sha256 ?? null, dual_review_binding_sha256: recovery.dual_review?.evidence_binding_sha256 ?? null }, null, 2),
        reference: recovery.recovery_id,
        materialNotes: [],
        canAdopt: true,
        canReject: true,
        adoptDecision: "approve",
        rejectDecision: "reject",
        accountChoices: [],
      });
    }
  }
  if (input.maintenance && (input.maintenance.error || !input.maintenance.value || input.maintenance.value.requires_action)) {
    const maintenance = input.maintenance.error ? null : input.maintenance.value;
    const question = !maintenance ? "到期时间读取失败" : maintenance.phase === "unknown" ? "登记到期时间" : maintenance.phase === "expired" ? "已到登记到期时间" : "即将到登记到期时间";
    items.unshift({ id: "maintenance:ibkr_flex", kind: "maintenance", maintenance,
      title: "IBKR Flex", kicker: "凭据维护", question, accountLine: "", currentName: "", proposedName: "",
      explanationKind: "none", explanation: null, reasons: [], impact: "", technical: "", reference: "ibkr_flex",
      materialNotes: [], canAdopt: false, canReject: false, adoptDecision: null, rejectDecision: null, accountChoices: [] });
  }
  return { blocked, sources, items: items.filter(item => {
    if (item.kind === "maintenance") return true;
    const kind = item.kind === "owner_observation" ? "owner" : item.kind;
    const source = kind === "promotion" ? input.promotions?.value?.tickets?.find((t: any) => t.ticket_id === item.reference)
      : kind === "owner" ? input.owners?.value?.candidates?.find((e: any) => e.candidate?.candidate_id === item.reference)
      : input.recovery?.value?.recoveries?.find((e: any) => e.recovery?.recovery_id === item.reference);
    const state = input.decisionStates?.find(s => s.expected.kind === kind && s.expected.subject_id === item.reference
      && s.expected.material_sha256 === source?.decision_binding?.material_sha256);
    if (!state) return true;
    if (state.status === "recorded") return false;
    item.canAdopt = false; item.canReject = false;
    return true;
  }) };
}

export function activationFromProjection(projection: unknown): "已启用" | "已停用" | "—" {
  const view = presentAccountState(projection as any);
  if (view.detail === "暂未取得状态") return "—";
  const activation = projection && typeof projection === "object" ? (projection as { activation?: unknown }).activation : null;
  return activationLabel(activation);
}

/** User-facing enable pill: 已启用 / 已停用 / 启用待确认. Unknown evidence is not labeled 异常 (avoids twin 异常 pills). */
export function overviewActivationLabel(activation: unknown): "已启用" | "已停用" | "启用待确认" {
  if (activation === "已启用" || activation === "enabled") return "已启用";
  if (activation === "已停用" || activation === "disabled") return "已停用";
  return "启用待确认";
}

export function overviewActivationLabelFromProjection(projection: unknown): "已启用" | "已停用" | "启用待确认" {
  return overviewActivationLabel(activationFromProjection(projection));
}

/** Overview type pill: paper / configured-live / unconfirmed. Never invents live from regional scopes alone. */
export function overviewTypePillLabel(account: {
  brokerEnvironment?: string | null;
  facts?: { broker_environment?: string | null; account_scope?: string | null } | null;
}): "模拟" | "真实" | "环境待确认" {
  const paper = account.brokerEnvironment === "paper"
    || account.facts?.broker_environment === "paper"
    || account.facts?.account_scope === "paper";
  if (paper) return "模拟";
  const live = account.brokerEnvironment === "live"
    || account.facts?.broker_environment === "live"
    || account.facts?.account_scope === "live";
  return live ? "真实" : "环境待确认";
}

/** Monitoring pill copy for the overview table — distinct from enable pills. */
export function overviewMonitoringPillLabel(healthLabel: string): "健康" | "监测异常" {
  return healthLabel === "健康" ? "健康" : "监测异常";
}

export function accountStatusView(projection: unknown, sourceFreshness?: string | null): { label: string; detail: string } {
  const view = presentAccountState(projection as any, sourceFreshness);
  return { label: overviewRuntimeStatusLabel(projection, sourceFreshness), detail: view.detail };
}

/** Platform monitoring pill: only 健康 or 异常. check_not_due stays 健康; unknown evidence is 异常. */
export function overviewRuntimeStatusLabel(projection: unknown, sourceFreshness?: string | null): "健康" | "异常" {
  const view = presentAccountState(projection as any, sourceFreshness);
  const activation = projection && typeof projection === "object" ? (projection as { activation?: unknown }).activation : null;
  if (view.detail === "尚未到检查时间" && activation === "enabled" && sourceFreshness === "ready") return "健康";
  if (view.label === "异常") return "异常";
  if (view.label === "正常") return "健康";
  return "异常";
}

export type AccountHoldingsView =
  | { status: "empty" }
  | {
    status: "available";
    scopeNote: "仅股票，不含期权等其他品种" | "仅列出策略标的，不是账户全部持仓";
    rows: Array<{ symbol: string; quantity: string; marketValue: string; currency: string }>;
  };

const HOLDINGS_DECIMAL_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

/**
 * Read-only holdings from broker-reported run-report positions. Anything
 * missing, stale, unscoped or malformed is "empty" (shown as 暂无), never a
 * zero-quantity list.
 */
export function presentAccountHoldings(facts: { data_status?: string; positions?: unknown; positions_scope?: unknown } | null | undefined): AccountHoldingsView {
  if (!facts || facts.data_status !== "fresh" || !Array.isArray(facts.positions) || !facts.positions.length) return { status: "empty" };
  const scopeNote = facts.positions_scope === "stocks_only" ? "仅股票，不含期权等其他品种"
    : facts.positions_scope === "strategy_symbols_only" ? "仅列出策略标的，不是账户全部持仓" : null;
  if (!scopeNote) return { status: "empty" };
  const rows: Array<{ symbol: string; quantity: string; marketValue: string; currency: string }> = [];
  for (const item of facts.positions as Array<Record<string, unknown>>) {
    if (!item || typeof item.symbol !== "string" || typeof item.currency !== "string"
        || typeof item.quantity !== "string" || !HOLDINGS_DECIMAL_RE.test(item.quantity)
        || typeof item.market_value !== "string" || !HOLDINGS_DECIMAL_RE.test(item.market_value)) {
      return { status: "empty" };
    }
    rows.push({ symbol: item.symbol, quantity: item.quantity, marketValue: item.market_value, currency: item.currency });
  }
  return { status: "available", scopeNote, rows };
}

// Runtime daily snapshot and deployment readout presentation helpers.
import { resolveRuntimeDailyTarget, RUNTIME_DAILY_TARGET, runtimeDailyRecordMatchesTarget, runtimeDailyRunIssue, runtimeDailyTarget } from "../../../runtime_daily_contract.js";
import type { LifecycleRecord } from "../api";
import { validBinanceScopeInstant } from "./binance.ts";

export type RuntimeDailySnapshot = {
  ok: true;
  platform?: string;
  target_key?: string;
  date: string;
  timezone: string;
  account_key: string;
  data_status: "fresh" | "stale" | "historical" | "unavailable";
  record: {
    target_key: string;
    service: string;
    strategy_profile: string;
    account_scope: string;
    status: string;
    kind: string;
    execution_lane: string;
    business_date: string;
    observed_at: string;
    completeness?: string;
    schedule?: { state?: string; business_date?: string; timezone?: string; expected_window?: string; reason?: string | null; latest_due_at?: string | null; next_due_at?: string | null; grace_ends_at?: string | null; publication_grace_ended?: boolean | null };
    runs?: Array<{ run_id: string | null; started_at: string | null; finished_at: string | null; activity: string; execution_lane: string; errors_present: boolean; issue?: "failure" | "unconfirmed" | null }>;
    conflict_count?: number;
  } | null;
  fills: { source: "not_connected"; records: []; count: null } | null;
  read_error_count?: number;
  unmatched_count?: number;
  history?: {
    available_from: string | null;
    available_through: string | null;
    stored_days: number;
    truncated: boolean;
  };
};

export type RuntimeDailyPresentation = {
  available: boolean;
  accountMatched: boolean;
  title: string;
  statusLabel: string;
  statusDetails: string[];
  runStartedAt: string | null;
  runFinishedAt: string | null;
  dryRun: boolean;
  fillsLabel: string;
  dataStatusLabel: string;
  updatedAt: string | null;
  historyFrom: string | null;
  historyThrough: string | null;
  historyDays: number;
  historyTruncated: boolean;
};

const RUNTIME_DAILY_STATUS_LABELS: Record<string, string> = {
  no_submission: "无交易",
  no_signal: "无交易",
  no_rebalance: "无交易",
  submitted: "已提交",
  broker_acknowledged: "券商已确认",
  partially_filled: "部分成交",
  filled: "已成交",
  reconciliation_required: "结果待确认",
  unknown: "结果待确认",
  failed: "异常",
  blocked: "已阻断",
  dry_run: "只读演练",
  shadow: "模拟观察",
  validation: "验证",
  not_due: "未到期",
  market_closed: "休市",
  outside_window: "窗口外",
  within_grace: "宽限内",
  missing_report: "暂无数据",
  read_incomplete: "暂不可用",
  insufficient: "暂不可用",
  conflict: "结果待确认",
};

export const RUNTIME_DAILY_PLATFORM = RUNTIME_DAILY_TARGET.platform;

export type RuntimeDailyBinding = "bound" | "not_applicable" | "unresolved" | "read_failed";

export type RuntimeDailyTargetDescriptor = {
  platform: string;
  service: string;
  strategy_profile: string;
  account_scope: string;
  target_key: string;
};

export type RuntimeDailySelection = {
  platform: string | null | undefined;
  accountKey: string | null | undefined;
  dailyBinding: RuntimeDailyBinding;
  /** Bound cadence target for this account when already resolved. */
  target?: RuntimeDailyTargetDescriptor | null;
};

export function selectionRuntimeDailyTarget(selection: RuntimeDailySelection | null | undefined): RuntimeDailyTargetDescriptor | null {
  if (!selection) return null;
  if (selection.target) return selection.target;
  if (typeof selection.platform !== "string" || !selection.platform) return null;
  // Tests may pass a bound selection without options; fixture lookup stays last-resort only.
  return resolveRuntimeDailyTarget({
    platform: selection.platform,
    accountKey: typeof selection.accountKey === "string" ? selection.accountKey : undefined,
  }) || (selection.dailyBinding === "bound" ? runtimeDailyTarget(selection.platform) : null);
}

export function runtimeDailySelectionFromAccount(account: {
  platformKey: string;
  accountKey: string;
  runtimeDailyBinding: RuntimeDailyBinding;
  runtimeDailyTarget?: RuntimeDailyTargetDescriptor | null;
}): RuntimeDailySelection {
  return {
    platform: account.platformKey,
    accountKey: account.accountKey,
    dailyBinding: account.runtimeDailyBinding,
    target: account.runtimeDailyTarget ?? null,
  };
}

export function runtimeDailySelectionEligible(selection: RuntimeDailySelection | null | undefined): boolean {
  if (!selection) return false;
  if (typeof selection.platform !== "string" || !selection.platform) return false;
  if (typeof selection.accountKey !== "string" || !selection.accountKey) return false;
  return Boolean(selectionRuntimeDailyTarget(selection)) && selection.dailyBinding === "bound";
}

export function runtimeDailyAccountDateKey(platform: string, accountKey: string, date: string): string {
  return JSON.stringify([platform, accountKey, date]);
}

export function runtimeDailySnapshotMatchesSelection(snapshot: RuntimeDailySnapshot, selection: RuntimeDailySelection, date?: string): boolean {
  const target = selectionRuntimeDailyTarget(selection);
  if (!target || snapshot.ok !== true || snapshot.account_key !== selection.accountKey) return false;
  // Legacy paper reads may omit identity fields; live cadence always requires explicit identity.
  if ((snapshot.platform !== undefined && snapshot.platform !== target.platform)
    || (snapshot.target_key !== undefined && snapshot.target_key !== target.target_key)
    || (target.account_scope === "live" && (snapshot.platform !== target.platform || snapshot.target_key !== target.target_key))) return false;
  return (!snapshot.record || (runtimeDailyRecordMatchesTarget as (record: unknown, platformOrTarget?: unknown) => boolean)(snapshot.record, target))
    && (!date || (snapshot.date === date && (!snapshot.record || snapshot.record.business_date === date)));
}

export function presentRuntimeDaily(
  snapshot: RuntimeDailySnapshot | null | undefined,
  selection: RuntimeDailySelection | null | undefined,
  date?: string,
): RuntimeDailyPresentation {
  const empty: RuntimeDailyPresentation = {
    available: false,
    accountMatched: false,
    title: "每日运行记录",
    statusLabel: "—",
    statusDetails: ["请选择账户"],
    runStartedAt: null,
    runFinishedAt: null,
    dryRun: false,
    fillsLabel: "—",
    dataStatusLabel: "—",
    updatedAt: null,
    historyFrom: null,
    historyThrough: null,
    historyDays: 0,
    historyTruncated: false,
  };
  if (!selection || typeof selection.accountKey !== "string" || !selection.accountKey) return empty;
  // Eligibility is the unique configured source binding, not a platform or lane guess.
  if (!runtimeDailySelectionEligible(selection)) {
    if (selection.dailyBinding === "read_failed") return { ...empty, statusLabel: "读取失败",
      statusDetails: ["周期记录绑定读取失败"], fillsLabel: "暂无数据" };
    const unresolved = selection.dailyBinding !== "not_applicable" || typeof selection.platform !== "string" || !selection.platform;
    return {
      ...empty,
      accountMatched: false,
      statusLabel: unresolved ? "待确认" : "未接入",
      statusDetails: [unresolved ? "周期记录目标绑定未确认" : "该账户尚未接入此日报来源"],
      fillsLabel: unresolved ? "暂无数据" : "未接入",
      dataStatusLabel: "—",
    };
  }
  if (!snapshot || snapshot.ok !== true) {
    return {
      ...empty,
      accountMatched: false,
      statusDetails: [],
      fillsLabel: "暂无数据",
      dataStatusLabel: "暂不可用",
    };
  }
  if (!runtimeDailySnapshotMatchesSelection(snapshot, selection, date)) {
    return {
      ...empty,
      accountMatched: false,
      statusLabel: "无记录",
      statusDetails: ["该账户暂无可用运行记录"],
      fillsLabel: "暂无数据",
      dataStatusLabel: "暂无数据",
    };
  }
  const observedAt = typeof snapshot.record?.observed_at === "string" ? snapshot.record.observed_at : null;
  const fillsLabel = snapshot.fills?.source === "not_connected" ? "未接入" : "暂无数据";
  const dataStatusLabel = snapshot.data_status === "stale"
    ? "数据暂不可用"
    : snapshot.data_status === "unavailable"
      ? "暂不可用"
      : "—";
  const history = snapshot.history;
  const historyDays = history && Number.isInteger(history.stored_days) && history.stored_days >= 0 ? history.stored_days : 0;
  const historyFields = {
    historyFrom: history && typeof history.available_from === "string" ? history.available_from : null,
    historyThrough: history && typeof history.available_through === "string" ? history.available_through : null,
    historyDays,
    historyTruncated: history?.truncated === true,
  };
  if (!snapshot.record) {
    const unavailable = snapshot.data_status === "unavailable";
    return {
      available: true,
      accountMatched: true,
      title: "每日运行记录",
      statusLabel: unavailable ? "未取得" : "无记录",
      statusDetails: [unavailable
        ? "未取得该日记录；不能据此判断是否运行。"
        : "该日没有匹配记录；这不能证明账户未运行。"],
      runStartedAt: null,
      runFinishedAt: null,
      dryRun: false,
      fillsLabel,
      dataStatusLabel,
      updatedAt: null,
      ...historyFields,
    };
  }
  const record = snapshot.record;
  const status = typeof record.status === "string" ? record.status : "unknown";
  const runIssues = (record.runs || []).map(run => runtimeDailyRunIssue(run));
  const runIssue = runIssues.includes("failure") ? "failure" : runIssues.find(issue => issue !== null);
  const conflictingRun = ["no_submission", "no_signal", "no_rebalance", "filled", "not_due", "market_closed", "outside_window", "within_grace"].includes(status) ? runIssue : null;
  const statusLabel = conflictingRun ? conflictingRun === "failure" ? "异常" : "结果待确认" : RUNTIME_DAILY_STATUS_LABELS[status] || status;
  const statusDetails = conflictingRun ? [conflictingRun === "failure" ? "异常" : "结果待确认"] : [];
  if (record.schedule?.state === "unevaluable") statusDetails.push("运行计划资料未确认");
  if (record.completeness !== undefined && record.completeness !== "complete") statusDetails.push("周期记录不完整，结果待确认");
  if ((snapshot.read_error_count || 0) > 0) statusDetails.push("部分来源读取失败");
  if ((snapshot.unmatched_count || 0) > 0) statusDetails.push("存在未匹配的来源报告");
  if ((record.conflict_count || 0) > 0) statusDetails.push("存在冲突运行记录");
  const dryRun = record.execution_lane === "dry_run" || status === "dry_run" || (record.runs || []).some((run) => run.execution_lane === "dry_run");
  const run = (record.runs || []).find((item) => item.started_at || item.finished_at) || null;
  return {
    available: true,
    accountMatched: true,
    title: "每日运行记录",
    statusLabel,
    statusDetails: conflictingRun ? ["周期记录明细未确认或与汇总冲突", ...statusDetails.slice(1)] : statusDetails,
    runStartedAt: typeof run?.started_at === "string" ? run.started_at : null,
    runFinishedAt: typeof run?.finished_at === "string" ? run.finished_at : null,
    dryRun,
    fillsLabel,
    dataStatusLabel,
    updatedAt: snapshot.data_status === "stale" ? observedAt : null,
    ...historyFields,
  };
}

export function runtimeDeploymentReadout(
  runtime: LifecycleRecord | null | undefined,
  identityMismatch = false,
  now = Date.now(),
): { scheduler: string; runtimeSwitch: string; observedAt: string | null } {
  const unknown = { scheduler: "待确认", runtimeSwitch: "待确认", observedAt: null };
  const deployment = runtime?.target?.deployment;
  const observed = validBinanceScopeInstant(deployment?.observed_at) ? Date.parse(deployment.observed_at) : NaN;
  const ttl = runtime?.evidence_valid_for_seconds;
  if (identityMismatch || runtime?.deployment_freshness?.data_status !== "ready"
    || !Number.isFinite(observed) || observed > now
    || typeof ttl !== "number" || !Number.isFinite(ttl) || ttl <= 0 || now - observed > ttl * 1000) return unknown;
  return {
    scheduler: deployment?.scheduler_state === "enabled" ? "已启用" : deployment?.scheduler_state === "paused" ? "已暂停" : "待确认",
    runtimeSwitch: deployment?.runtime_enabled === true ? "已启用" : deployment?.runtime_enabled === false ? "已停用" : "待确认",
    observedAt: deployment?.observed_at || null,
  };
}

export { RUNTIME_DAILY_STATUS_LABELS };

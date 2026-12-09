// Overview health and account label presentation helpers.
import { runtimeDailyExpectedLane, runtimeDailyRunIssue, runtimeDailyTarget } from "../../../runtime_daily_contract.js";
import { presentAccountState } from "../operations.ts";
import type { LifecycleRecord } from "../api";
import { validBinanceScopeInstant } from "./binance.ts";
import { RUNTIME_DAILY_TIMEZONE, runtimeBusinessDate } from "./charts.ts";
import { RUNTIME_DAILY_STATUS_LABELS, runtimeDailySelectionEligible, runtimeDailySnapshotMatchesSelection, selectionRuntimeDailyTarget } from "./runtime_daily.ts";
import type { RuntimeDailySelection, RuntimeDailySnapshot } from "./runtime_daily.ts";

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

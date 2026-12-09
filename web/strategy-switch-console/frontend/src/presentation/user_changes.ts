// User change history and overview time/status presentation helpers.
import { RUNTIME_DAILY_TIMEZONE } from "./charts.ts";
import { accountIdentity } from "./identity_strategy.ts";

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

export function overviewCardStatusDetail(detail: string | null | undefined): string | null {
  if (typeof detail !== "string" || !detail) return null;
  if (OVERVIEW_BUSINESS_STATUS_DETAILS.has(detail)) return detail;
  if (OVERVIEW_SUPPRESSED_STATUS_DETAILS.has(detail)) return null;
  return null;
}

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

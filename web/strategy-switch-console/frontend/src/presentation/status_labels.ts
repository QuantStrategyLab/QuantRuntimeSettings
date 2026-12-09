// Activation, monitoring, status and holdings presentation helpers.
import { presentAccountState } from "../operations.ts";
import { activationLabel } from "./user_changes.ts";

export function activationFromProjection(projection: unknown): "已启用" | "已停用" | "—" {
  const view = presentAccountState(projection as any);
  if (view.detail === "暂未取得状态") return "—";
  const activation = projection && typeof projection === "object" ? (projection as { activation?: unknown }).activation : null;
  return activationLabel(activation);
}

export function overviewActivationLabel(activation: unknown): "已启用" | "已停用" | "启用待确认" {
  if (activation === "已启用" || activation === "enabled") return "已启用";
  if (activation === "已停用" || activation === "disabled") return "已停用";
  return "启用待确认";
}

export function overviewActivationLabelFromProjection(projection: unknown): "已启用" | "已停用" | "启用待确认" {
  return overviewActivationLabel(activationFromProjection(projection));
}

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

export function overviewMonitoringPillLabel(healthLabel: string): "健康" | "监测异常" {
  return healthLabel === "健康" ? "健康" : "监测异常";
}

export function accountStatusView(projection: unknown, sourceFreshness?: string | null): { label: string; detail: string } {
  const view = presentAccountState(projection as any, sourceFreshness);
  return { label: overviewRuntimeStatusLabel(projection, sourceFreshness), detail: view.detail };
}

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

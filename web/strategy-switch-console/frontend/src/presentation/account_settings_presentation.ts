// Account settings, paper application and admin readout presentation helpers.
import { accountFactsForDisplay, binanceProviderProductTypeForDisplay } from "../types.ts";
import type { AccountFactsAccount } from "../types";
import { BINANCE_SCOPE_FUTURE_SKEW_MS, BINANCE_WALLET_VALUATION_MAX_AGE_MS, validBinanceScopeInstant } from "./binance.ts";
import { accountIdentity, verifiedSchwabAccountTypeToken } from "./identity_strategy.ts";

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

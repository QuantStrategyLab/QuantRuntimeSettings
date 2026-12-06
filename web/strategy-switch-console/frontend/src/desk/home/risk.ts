/**
 * Risk-level state for the single page, kept free of React so the real load and save paths run in tests.
 * Permission is per account: it comes from that account's own settings and is refreshed after every save.
 */
import { readRiskSettings, type AccountAdvancedSettings } from "./model";

/** A status that outlives the drawer, kept as a code so the page renders it in the current language. */
export type RiskNotice = "saved_unread" | "save_failed";

export function riskNoticeText(notice: RiskNotice, zh: boolean): string {
  return notice === "saved_unread" ? savedButUnreadReason(zh) : saveFailedReason(zh);
}

export type RiskState = {
  loading: boolean;
  /** Per target: does that account's own settings allow saving a risk preference. */
  allowed: Record<string, boolean>;
  saved: Record<string, string>;
  /** Per-account identity and revision: a save must send the target's own pair. */
  identity: Record<string, Record<string, unknown>>;
  revision: Record<string, number>;
  /** Per-account read-only settings snapshot from /api/account-settings. */
  settings: Record<string, AccountAdvancedSettings>;
  error: string | null;
  /** A status that outlives the drawer, e.g. a save whose account could not be re-read. */
  /** Per account: a status that outlives the drawer, so one account's pause never shows on another. */
  notices: Record<string, RiskNotice>;
};

export const EMPTY_RISK: RiskState = { loading: false, allowed: {}, saved: {}, identity: {}, revision: {}, settings: {}, error: null, notices: {} };

type Settings = Record<string, any>;
export type LoadSettings = (platform: string, key: string) => Promise<Record<string, unknown>>;
export type PostJson = (path: string, body: unknown) => Promise<unknown>;

export function sampleReason(zh: boolean): string {
  return zh ? "示例数据 / Sample data" : "Sample data";
}

export function savedButUnreadReason(zh: boolean): string {
  return zh ? "已保存，但未能重新读取账户设置，暂不能再次修改" : "Saved, but the account settings could not be re-read; changes are paused";
}

export function saveFailedReason(zh: boolean): string {
  return zh ? "没有保存成功，请再试一次。" : "The change was not saved; try again.";
}

export function notAllowedReason(zh: boolean): string {
  return zh ? "该账户不允许修改风险等级" : "Risk level changes are not allowed for this account";
}

/** Sample data has no saved level and no account that can save one; otherwise each account is read on its own. */
export async function loadRiskState(targets: readonly string[], mock: boolean, loadSettings: LoadSettings): Promise<RiskState> {
  if (mock) return EMPTY_RISK;
  const results = await Promise.all(targets.map(async target => {
    const [platform, key] = target.split("/");
    try {
      return [target, await loadSettings(platform, key) as Settings] as const;
    } catch {
      return [target, null] as const;
    }
  }));
  return { ...readRiskSettings(results), loading: false, error: null, notices: {} };
}

export function loadingReason(zh: boolean): string {
  return zh ? "正在读取账户设置" : "Loading account settings";
}

/** Why `target` cannot change its level right now, or null when it can. Fails closed while settings load. */
export function riskBlockedReason(input: { mock: boolean; target: string | null; allowed: Readonly<Record<string, boolean>>; loading: boolean; zh: boolean }): string | null {
  if (input.mock) return sampleReason(input.zh);
  if (!input.target) return null;
  if (input.loading) return loadingReason(input.zh);
  return input.allowed[input.target] ? null : notAllowedReason(input.zh);
}

/**
 * Save one account's level. Refuses locally (no request) unless that account's own settings allow it, then
 * re-reads the account so the next save carries its new revision, identity and permission.
 */
export async function saveRiskTier(input: {
  target: string | null; tier: string; risk: RiskState; mock: boolean; zh: boolean; post: PostJson; loadSettings: LoadSettings;
}): Promise<{ ok: boolean; risk: RiskState }> {
  const { target, tier, risk, mock, zh } = input;
  const fail = (error: string) => ({ ok: false, risk: { ...risk, error } });
  if (!target) return fail(zh ? "请先在上方选择一个账户。" : "Choose an account above first.");
  if (mock || !risk.allowed[target]) return fail(mock ? sampleReason(zh) : `${notAllowedReason(zh)}${zh ? "。" : "."}`);
  const [platform, key] = target.split("/");
  if (!risk.identity[target] || risk.revision[target] === undefined) {
    return fail(zh ? "这个账户的设置还没读到，暂时不能修改。" : "This account's settings have not loaded yet.");
  }
  try {
    await input.post("/api/account-settings", {
      platform, key, identity: risk.identity[target], expected_risk_revision: risk.revision[target], risk_preference: tier,
    });
  } catch {
    // The save did not happen: nothing changed, and the operator may try again.
    return { ok: false, risk: { ...risk, error: saveFailedReason(zh), notices: { ...risk.notices, [target]: "save_failed" } } };
  }
  // From here the save is done. Anything that goes wrong now is a failed re-read, never a failed save.
  let read: ReturnType<typeof readRiskSettings> | null = null;
  try {
    const fresh = await input.loadSettings(platform, key) as Settings | null;
    const candidate = fresh ? readRiskSettings([[target, fresh]]) : null;
    // A usable re-read yields both the permission and the revision for this account.
    if (candidate && typeof fresh?.operations?.save_risk_preference === "boolean" && target in candidate.revision) read = candidate;
  } catch {
    read = null;
  }
  if (!read) {
    // Saved, but permission and revision can no longer be trusted: pause changes for this account and say so.
    return {
      ok: true,
      risk: {
        ...risk, error: null, notices: { ...risk.notices, [target]: "saved_unread" }, saved: { ...risk.saved, [target]: tier },
        allowed: { ...risk.allowed, [target]: false }, revision: dropOrSet<number>(risk.revision, target, undefined), identity: dropOrSet<Record<string, unknown>>(risk.identity, target, undefined),
      },
    };
  }
  return {
    ok: true,
    risk: {
      ...risk, error: null, notices: dropOrSet<RiskNotice>(risk.notices, target, undefined),
      saved: { ...risk.saved, [target]: read.saved[target] ?? tier },
      revision: dropOrSet(risk.revision, target, read.revision[target]),
      identity: dropOrSet(risk.identity, target, read.identity[target]),
      allowed: { ...risk.allowed, [target]: read.allowed[target] === true },
    },
  };
}

function dropOrSet<T>(map: Readonly<Record<string, T>>, key: string, value: T | undefined): Record<string, T> {
  const next = { ...map };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

/** `saveRiskTier` that never throws: an unexpected failure before the request is a failed save (retry allowed). */
export async function saveRiskTierSafely(input: Parameters<typeof saveRiskTier>[0]): Promise<{ ok: boolean; risk: RiskState }> {
  try {
    return await saveRiskTier(input);
  } catch {
    const target = input.target;
    return { ok: false, risk: { ...input.risk, error: saveFailedReason(input.zh), notices: target ? { ...input.risk.notices, [target]: "save_failed" } : input.risk.notices } };
  }
}

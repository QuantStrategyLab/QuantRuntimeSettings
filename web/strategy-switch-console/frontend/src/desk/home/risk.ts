/**
 * Risk-level state for the single page, kept free of React so the real load and save paths run in tests.
 * Permission is per account: it comes from that account's own settings and is refreshed after every save.
 */
import { readRiskSettings } from "./model";

export type RiskState = {
  loading: boolean;
  /** Per target: does that account's own settings allow saving a risk preference. */
  allowed: Record<string, boolean>;
  saved: Record<string, string>;
  /** Per-account identity and revision: a save must send the target's own pair. */
  identity: Record<string, Record<string, unknown>>;
  revision: Record<string, number>;
  error: string | null;
};

export const EMPTY_RISK: RiskState = { loading: false, allowed: {}, saved: {}, identity: {}, revision: {}, error: null };

type Settings = Record<string, any>;
export type LoadSettings = (platform: string, key: string) => Promise<Record<string, unknown>>;
export type PostJson = (path: string, body: unknown) => Promise<unknown>;

export function sampleReason(zh: boolean): string {
  return zh ? "示例数据 / Sample data" : "Sample data";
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
  return { ...readRiskSettings(results), loading: false, error: null };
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
    return fail(zh ? "没有保存成功，请再试一次。" : "The change was not saved; try again.");
  }
  const fresh = await input.loadSettings(platform, key).catch(() => null) as Settings | null;
  const read = fresh ? readRiskSettings([[target, fresh]]) : null;
  return {
    ok: true,
    risk: {
      ...risk, error: null,
      saved: { ...risk.saved, [target]: read?.saved[target] ?? tier },
      // Fail closed: when the re-read fails the old revision is spent and the permission is unknown, so the
      // account cannot save again until its settings are read successfully.
      revision: dropOrSet(risk.revision, target, read?.revision[target]),
      identity: dropOrSet(risk.identity, target, read?.identity[target]),
      allowed: { ...risk.allowed, [target]: read?.allowed[target] === true },
    },
  };
}

function dropOrSet<T>(map: Readonly<Record<string, T>>, key: string, value: T | undefined): Record<string, T> {
  const next = { ...map };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

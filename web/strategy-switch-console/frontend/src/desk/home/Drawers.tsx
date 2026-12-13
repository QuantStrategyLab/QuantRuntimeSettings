import { useEffect, useState } from "react";
import type { Language } from "../../lib/prefs";
import { parseRoute } from "../../app/router";
import type { N1BookRow, N1Overview, N1Ribbon } from "../contract/n1";
import { readValue } from "../api/n1.ts";
import type { AlertDelivery, Alerts, CredentialItem, Logs, NeedsYouItem } from "../contract/types";
import { deskText, deskTranslator } from "../i18n/index.ts";
import { formatMoney, formatRatio, formatZonedHm, formatZonedTime, resolveTimeZone, zoneLabel } from "../format.ts";
import { convertOverviewAmount } from "../overview/fx.ts";
import { platformLabel } from "../../../../platform_adapters.js";
import { accountDisplayBadge, accountIdentifier, accountName, accountRoleBadge, credentialsUnknownLabel, accountRunStateLabel, switchRole, resolvedFleetMode, sampleLabel, strategyDisplayName, RISK_TIERS, tierById, type AccountAdvancedSettings, type RiskTierId } from "./model";
import { Drawer, ConfirmDialog } from "./Drawer";
import { calendarState, renewalLine } from "./calendar";
import { signedDaysLeft } from "../credentials/table.ts";
import { upcomingRun } from "../components/stateModel.ts";
import { NativeCredentialRotation } from "./NativeCredentialRotation";

/** Only an https: URL becomes an external button; anything else (javascript:, data:, http:) renders none. */
export function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** Only a relative same-origin path (leading `/`, never `//` or backslashes) becomes an internal route link. */
export function safeInternalRoute(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\/(?![/\\])[^\s"'<>\\]*$/.test(trimmed)) return null;
  try {
    return new URL(trimmed, "https://same-origin.invalid").origin === "https://same-origin.invalid" ? trimmed : null;
  } catch {
    return null;
  }
}

function platformName(platform: string): string {
  return platformLabel(platform);
}

/** Percent text for a ratio, never the raw decimal: (-0.141) -> "−14.1%". */
function percentText(value: string | null | undefined, digits = 1): string {
  const formatted = formatRatio(value, digits, false);
  return formatted ? formatted.text : "—";
}

/** Synthetic fixture log lines (operational text from a real server passes through). */
const MOCK_LOG_ZH: Record<string, string> = {
  "desk read model refreshed (overview, ribbon, alerts)": "控制台只读模型已刷新（总览、运行状态、提醒）",
  "DCA order filled: 1 fill, 0.0012 BTC": "定投订单已成交：1 笔成交，0.0012 BTC",
  "config drift detected: enabled, reserved_cash_ratio": "检测到配置不一致：enabled、reserved_cash_ratio",
  "intraday check: nothing to do": "盘中检查：无需操作",
  "rebalance check: nothing to do": "调仓检查：无需操作",
  "drawdown near limit: -0.141 against -0.150": "回撤接近上限：−14.1%，上限 −15.0%",
  "close cycle finished with drift: 2 fields differ": "收盘流程完成，有偏离：2 项设置不同",
  "pre-open check: nothing to do": "盘前检查：无需操作",
  "digest delivered to 1 chat (7 targets, 11 runs)": "摘要已发送到 1 个会话（7 个目标，11 次运行）",
  "digest composed from 11 runs": "摘要由 11 次运行汇总",
  "account facts snapshot stored for 6 accounts": "已保存 6 个账户的账户事实快照",
};

/** Sort key for an activity time: the instant itself, so 12.500Z follows 12Z; unparseable times sort last. */
function instantMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

function logText(message: string, zh: boolean): string {
  return zh ? MOCK_LOG_ZH[message] ?? message : message;
}

function zoneSubtitle(language: Language, timeZone: string | undefined): string {
  const zone = resolveTimeZone(timeZone);
  return language === "zh" ? `时间为${zoneLabel(zone, "zh")}` : `Times in ${zoneLabel(zone, "en")}`;
}

export function AccountDrawer({ open, row, credentials, readAt, language, timeZone, hideAmounts = false, usdRates = {}, onRecordCashFlow, onClose, onOpenCred }: {
  open: boolean;
  row: N1BookRow | null;
  credentials: readonly CredentialItem[];
  /** The credentials read instant; day counts are measured from it, not from the device clock. */
  readAt: string;
  language: Language;
  timeZone?: string;
  /** The amount mask: NAV renders as •••• while it is on. */
  hideAmounts?: boolean;
  usdRates?: Readonly<Record<string, string>>;
  onRecordCashFlow?: (entry: { target_id: string; date: string; type: "deposit" | "withdrawal"; amount: number; currency: string; note?: string }) => Promise<void>;
  onClose: () => void;
  onOpenCred: () => void;
}) {
  const zh = language === "zh";
  const [cfOpen, setCfOpen] = useState(false);
  const [cfDate, setCfDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [cfType, setCfType] = useState<"deposit" | "withdrawal">("withdrawal");
  const [cfAmount, setCfAmount] = useState("");
  const [cfNote, setCfNote] = useState("");
  const [cfBusy, setCfBusy] = useState(false);
  const [cfMsg, setCfMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!open) {
      setCfOpen(false);
      setCfMsg(null);
      setCfAmount("");
      setCfNote("");
    }
  }, [open]);
  if (!row) return null;
  const zone = resolveTimeZone(timeZone);
  const credential = credentials.find(item => item.platform === row.platform) ?? null;
  const when = (iso: string | null | undefined) => formatZonedTime(iso, language, zone) ?? "—";
  const ratio = percentText(row.drawdown?.ratio ?? null);
  const limit = percentText(row.drawdown?.limit_ratio ?? null);
  const credentialLeft = credential?.expiry.status === "known" ? signedDaysLeft(credential.expiry.at, readAt) : null;
  const observedMode = row.mode.status === "known" ? row.mode.value : null;
  const identifier = accountIdentifier(row, language);
  const modeLabel = observedMode
    ? (zh ? { dry_run: "演练", paper: "模拟盘", live: "实盘" }[observedMode] : { dry_run: "Dry run", paper: "Paper", live: "Live" }[observedMode])
    : (zh ? "未知" : "Unknown");
  const facts: [string, string][] = [
    [zh ? "账户标识" : "Account ID", identifier || (zh ? "未提供" : "Not provided")],
    [zh ? "策略" : "Strategy", row.strategy.status === "known" ? strategyDisplayName(row.strategy.value.profile, row.strategy.value.label, language) : (zh ? "未知" : "Unknown")],
    [zh ? "运行模式" : "Mode", modeLabel],
    [zh ? "今日变动" : "Today", row.day_change ? percentText(row.day_change.ratio, 2) : "—"],
    [zh ? "回撤 / 上限" : "Drawdown / limit", `${ratio} / ${limit}`],
    ...(row.config.state === "drift" ? [[zh ? "设置" : "Settings", zh ? `与券商有 ${row.config.drift_count.status === "known" ? row.config.drift_count.value : "?"} 处不同` : `${row.config.drift_count.status === "known" ? row.config.drift_count.value : "?"} differences from broker`] as [string, string]] : []),
    [zh ? "最近一次运行" : "Last run", when(readValue(row.last_run)?.at)],
    [zh ? "数据时间" : "As of", when(row.nav.status === "unknown" ? null : row.nav.observed_at)],
  ];
  const credBadge = (() => {
    if (!credential) return null;
    const app = credential.calendar?.applicability;
    if (app === "not_applicable") return { cls: "mrd-v5tag", text: zh ? "无需处理" : "No action needed" };
    if (app === "unsupported") return { cls: "mrd-v5tag", text: zh ? "无法自动读取" : "Expiry unavailable" };
    if (credential.phase === "expired" || (credentialLeft !== null && credentialLeft <= 0)) {
      return { cls: "mrd-v5tag mrd-v5blk", text: zh ? "已过期" : "Expired" };
    }
    if (credentialLeft !== null) {
      return { cls: credentialLeft <= 30 ? "mrd-v5tag mrd-v5attn" : "mrd-v5tag", text: `${credentialLeft} ${zh ? "天" : "d"}` };
    }
    if (credential.phase === "unknown") return { cls: "mrd-v5tag", text: zh ? "状态未读取" : "Not read yet" };
    return { cls: "mrd-v5tag mrd-v5attn", text: zh ? "需要注意" : "Needs attention" };
  })();
  const badge = accountDisplayBadge(row, zh);
  const runStateLabel = accountRunStateLabel(row, zh);
  return (
    <Drawer open={open} language={language} title={accountName(row, language)}
      subtitle={`${badge ? `${badge.label} · ` : ""}${runStateLabel} · ${zoneSubtitle(language, zone)}`}
      onClose={onClose}
      footer={<><button type="button" className="mrd-v5pill" onClick={onOpenCred}>{zh ? "登录令牌" : "Login tokens"}</button><button type="button" className="mrd-v5pill mrd-v5solid" onClick={onClose}>{zh ? "关闭" : "Close"}</button></>}>
      <p className="mrd-v5drawer-value">
        {hideAmounts ? "••••" : row.nav.status === "unknown" ? "—" : (() => {
          const nativeText = formatMoney(row.nav.amount, row.nav.currency, { digits: 2 }) ?? "—";
          if (row.nav.currency === "USD") return nativeText;
          const usd = convertOverviewAmount(row.nav.amount, row.nav.currency, null, "USD", usdRates);
          const usdText = usd.value ? formatMoney(usd.value, "USD", { digits: 2 }) : null;
          return usdText ? `≈ ${usdText} (${nativeText})` : nativeText;
        })()}
      </p>
      <div className="mrd-v5tags">
        <span className="mrd-v5tag">{runStateLabel}</span>
        {badge ? <span className="mrd-v5tag">{badge.label}</span> : null}
        <span className="mrd-v5tag">{zh ? "快照" : "Snapshot"} · {when(row.nav.status === "unknown" ? null : row.nav.observed_at)}</span>
        {credBadge ? <span className={credBadge.cls}>{zh ? "登录令牌" : "Login token"} · {credBadge.text}</span> : null}
      </div>
      <h3 className="mrd-v5drawer-sec">{zh ? "账户信息" : "Account facts"}</h3>
      <dl className="mrd-v5kv">
        {facts.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}
      </dl>
      {onRecordCashFlow && row.nav.status !== "unknown" && accountRoleBadge(row, zh).kind !== "paper" ? (
        <section>
          <div className="mrd-v5setting">
            <span>{zh ? "出入金记录（修正收益曲线）" : "Cash flow (adjusts curve)"}</span>
            <button type="button" className="mrd-v5pill" onClick={() => setCfOpen(v => !v)}>
              {cfOpen ? (zh ? "收起" : "Close") : (zh ? "记录出入金" : "Record flow")}
            </button>
          </div>
          {cfOpen ? (
            <div className="mrd-v5rot" data-testid="cash-flow-form">
              <div className="mrd-v5rot-row">
                <label className="mrd-v5rot-field">
                  <span>{zh ? "类型" : "Type"}</span>
                  <select value={cfType} onChange={e => setCfType(e.target.value as "deposit" | "withdrawal")} disabled={cfBusy}>
                    <option value="withdrawal">{zh ? "取出 / 提现" : "Withdrawal"}</option>
                    <option value="deposit">{zh ? "存入 / 入金" : "Deposit"}</option>
                  </select>
                </label>
                <label className="mrd-v5rot-field">
                  <span>{zh ? "日期" : "Date"}</span>
                  <input type="date" value={cfDate} onChange={e => setCfDate(e.target.value)} disabled={cfBusy} />
                </label>
              </div>
              <div className="mrd-v5rot-row">
                <label className="mrd-v5rot-field">
                  <span>{zh ? `金额（${row.nav.currency}）` : `Amount (${row.nav.currency})`}</span>
                  <input type="number" min="0.01" step="0.01" value={cfAmount} onChange={e => setCfAmount(e.target.value)} disabled={cfBusy} placeholder="0.00" />
                </label>
                <label className="mrd-v5rot-field">
                  <span>{zh ? "备注（可选）" : "Note (optional)"}</span>
                  <input type="text" maxLength={120} value={cfNote} onChange={e => setCfNote(e.target.value)} disabled={cfBusy} />
                </label>
              </div>
              {cfMsg ? <p className={cfMsg.ok ? "mrd-v5note mrd-v5ok" : "mrd-v5note mrd-v5dn"} role="status">{cfMsg.text}</p> : null}
              <div className="mrd-v5rot-acts">
                <button
                  type="button"
                  className="mrd-v5pill mrd-v5solid"
                  disabled={cfBusy || !cfDate || !(Number(cfAmount) > 0)}
                  onClick={async () => {
                    const num = Number(cfAmount);
                    if (!Number.isFinite(num) || num <= 0 || row.nav.status === "unknown") return;
                    setCfBusy(true);
                    setCfMsg(null);
                    try {
                      await onRecordCashFlow({
                        target_id: row.target_id,
                        date: cfDate,
                        type: cfType,
                        amount: num,
                        currency: row.nav.currency,
                        note: cfNote.trim() || undefined,
                      });
                      setCfAmount("");
                      setCfNote("");
                      setCfMsg({ ok: true, text: zh ? "已记录，曲线将按扣除出入金后重新计算。" : "Saved. Curve recalculated excluding this cash flow." });
                    } catch (err) {
                      const msg = err instanceof Error ? err.message : String(err);
                      setCfMsg({ ok: false, text: zh ? `保存失败（${msg}）` : `Save failed (${msg})` });
                    } finally {
                      setCfBusy(false);
                    }
                  }}
                >
                  {cfBusy ? (zh ? "保存中…" : "Saving…") : (zh ? "保存记录" : "Save")}
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}
    </Drawer>
  );
}

export function CredentialsDrawer({ open, items, readAt, language, timeZone, unknown = false, sample = false, onRotated, onClose }: {
  open: boolean;
  /** The credentials read failed or is not back: say so instead of showing an empty list. */
  unknown?: boolean;
  /** The credentials came from the sample fixtures. */
  sample?: boolean;
  items: readonly CredentialItem[];
  readAt: string;
  language: Language;
  timeZone?: string;
  onRotated?: () => void;
  onClose: () => void;
}) {
  const zh = language === "zh";
  const t = deskTranslator(language);
  const zone = resolveTimeZone(timeZone);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  useEffect(() => {
    if (!open) setRotatingId(null);
  }, [open]);
  const fmt = (iso: string) => formatZonedTime(iso, language, zone) ?? "—";
  const groups = unknown ? [] : [...new Set(items.map(item => item.platform))];
  const kindLabel = (kind: string) => zh
    ? ({ flex_token: "年度令牌", oauth_refresh: "交易授权", access_token: "访问令牌", api_key: "只读密钥", password: "登录密码", session: "登录会话", other: "其他" } as Record<string, string>)[kind] ?? "登录令牌"
    : ({ flex_token: "Annual token", oauth_refresh: "Trading authorisation", access_token: "Access token", api_key: "Read-only key", password: "Password", session: "Session", other: "Token" } as Record<string, string>)[kind] ?? "Login token";
  return (
    <Drawer open={open} language={language} title={zh ? "登录令牌" : "Login tokens"} subtitle={`${zh ? "令牌本身不会在这里显示" : "Tokens themselves are never shown here"} · ${zoneSubtitle(language, zone)}`} onClose={onClose}>
      {sample ? <p className="mrd-v5sample" data-sample="true">{sampleLabel(zh)}</p> : null}
      {unknown ? <p className="mrd-v5note mrd-v5unk" role="status" data-unknown="true">{credentialsUnknownLabel(zh)}</p>
        : items.length === 0 ? <p className="mrd-v5note">{zh ? "没有可显示的登录令牌。" : "No login tokens to show."}</p> : null}
      {groups.map(platform => (
        <section key={platform}>
          <h3 className="mrd-v5drawer-sec">{platformName(platform)}</h3>
          <div className="mrd-v5creds">
            {items.filter(item => item.platform === platform).map(item => {
              const left = item.expiry.status === "known" ? signedDaysLeft(item.expiry.at, readAt) : null;
              const brokerUrl = safeHttpsUrl(item.links?.broker_portal);
              const secretUrl = safeHttpsUrl(item.links?.secret_version);
              const rotateRoute = item.rotation.supported ? safeInternalRoute(item.rotation.route) : null;
              const expired = left !== null && left <= 0;
              const tone = expired || item.phase === "expired" ? "blk" : left !== null && left <= 30 ? "attn" : "";
              const state = calendarState(item, t, language);
              const renewal = renewalLine(item, t, language, fmt);
              // An expired credential is never shown as OK, even if it is set to renew automatically.
              const autoOk = renewal?.tone === "ok" && !expired && item.phase !== "expired";
              const badge = state ? state.label : autoOk ? (zh ? "正常" : "OK") : item.expiry.status === "none" ? (zh ? "不会过期" : "Does not expire") : item.expiry.status === "unknown" ? (zh ? "未知" : "Unknown") : expired || item.phase === "expired" ? (zh ? "已过期" : "Expired") : left !== null ? (zh ? `${left} 天` : `${left} days`) : (zh ? "未知" : "Unknown");
              return (
                <article key={item.id} className="mrd-v5cred" data-credential-id={item.id}>
                  <div className="mrd-v5cred-top">
                    <span><b>{item.label}</b><small>{kindLabel(item.kind)}{item.expiry.status === "known" ? ` · ${zh ? "到期" : "Expires"} ${fmt(item.expiry.at)}` : ""}</small></span>
                    <span className={state?.tone === "unknown" ? "mrd-v5unk" : autoOk ? "mrd-v5ok" : tone ? `mrd-v5${tone}` : "mrd-v5ok"}>{badge}</span>
                  </div>
                  {state?.note ? <p className="mrd-v5note">{state.note}</p> : null}
                  {renewal ? <p className={renewal.tone === "error" ? "mrd-v5note mrd-v5dn" : "mrd-v5note"}>{renewal.text}</p> : null}
                  {rotateRoute && (!renewal || renewal.manual || renewal.tone !== "ok") ? (
                    <button type="button" className="mrd-v5pill" onClick={() => setRotatingId(rotatingId === item.id ? null : item.id)}>
                      {rotatingId === item.id ? (zh ? "收起" : "Close") : (zh ? "更新令牌" : "Update token")}
                    </button>
                  ) : null}
                  {brokerUrl && (!renewal || renewal.manual || renewal.tone !== "ok") ? <a className="mrd-v5pill" href={brokerUrl} target="_blank" rel="noopener noreferrer">{zh ? "去券商后台重置" : "Reset at broker"}</a> : null}
                  {secretUrl && (!renewal || renewal.manual || renewal.tone !== "ok") ? <a className="mrd-v5pill" href={secretUrl} target="_blank" rel="noopener noreferrer">{zh ? "去云端粘贴新版本" : "Add new version in cloud"}</a> : null}
                  {rotatingId === item.id && rotateRoute ? (
                    <NativeCredentialRotation language={language} onRotated={onRotated} />
                  ) : null}
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </Drawer>
  );
}

/**
 * The decision id the decisions page would resolve for a needs-you item: the `decision` the item's own link
 * carries, read with the app router's parser (the id the page then matches against its inbox). The item id is
 * an alert id and never stands in for it. Only a pending decision with such a link can be declined.
 */
export function decisionIdOf(item: Pick<NeedsYouItem, "kind" | "action">): string | null {
  if (item.kind !== "decision_pending") return null;
  const route = item.action.route;
  const query = route.includes("?") ? route.slice(route.indexOf("?")) : "";
  const parsed = parseRoute(query);
  return parsed.page === "decisions" && parsed.decision ? parsed.decision : null;
}

/** Where Confirm or Decline sends the operator: the credentials drawer, or the decisions page for one decision id. */
export type ApprovalDestination = { kind: "credentials" } | { kind: "url"; url: string };

export function approvalDestination(item: { id: string; action: { route: string } }, decisionId?: string): ApprovalDestination {
  if (!decisionId && item.action.route.includes("credential")) return { kind: "credentials" };
  return { kind: "url", url: `/?page=decisions&decision=${encodeURIComponent(decisionId ?? item.id)}` };
}

/** Hide for now: the drawer hides the row, and the page is told so its pending count follows. */
export function hideNeed(id: string, hideLocally: (id: string) => void, onHide?: (id: string) => void): void {
  hideLocally(id);
  onHide?.(id);
}

export function ApprovalsDrawer({ open, needs, highlightedDecisionId = null, sample = false, onHide, onNavigate = url => window.location.assign(url), language, onClose, onOpenCred }: {
  open: boolean;
  /** Optional decision id carried from a ?page=decisions&decision=<id> deep link. */
  highlightedDecisionId?: string | null;
  /** True when `needs` came from the sample fixtures; the marker then sits inside the drawer. */
  sample?: boolean;
  /** Called when an item is hidden for now, so the page can keep its pending count in step. */
  onHide?: (id: string) => void;
  /** Where the decisions page link goes; defaults to a full navigation. */
  onNavigate?: (url: string) => void;
  needs: readonly NeedsYouItem[];
  language: Language;
  onClose: () => void;
  onOpenCred: () => void;
}) {
  const zh = language === "zh";
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const rawItems = (needs ?? []).filter(item => !done.has(item.id));
  const matchesTarget = (item: NeedsYouItem) => Boolean(
    highlightedDecisionId && (decisionIdOf(item) === highlightedDecisionId || item.id === highlightedDecisionId),
  );
  const items = highlightedDecisionId
    ? [...rawItems.filter(matchesTarget), ...rawItems.filter(item => !matchesTarget(item))]
    : rawItems;
  const targetFound = Boolean(highlightedDecisionId && rawItems.some(matchesTarget));
  // Confirm and Decline both go to the existing decision flow, which asks for its own confirmation.
  const decide = (item: { id: string; action: { route: string } }, decisionId?: string) => {
    const destination = approvalDestination(item, decisionId);
    if (destination.kind === "credentials") onOpenCred();
    else onNavigate(destination.url);
  };
  return (
    <Drawer open={open} language={language} title={zh ? "审批" : "Approvals"} subtitle={zh ? "需要你决定的事都在这里" : "Everything that needs your decision"} onClose={onClose}>
      {sample ? <p className="mrd-v5sample" data-sample="true">{zh ? "示例数据 / Sample data" : "Sample data"}</p> : null}
      {highlightedDecisionId && !targetFound ? (
        <p className="mrd-v5note" role="status" data-decision-missing="true">
          {zh ? `该审批项（${highlightedDecisionId}）已不在待处理队列中。` : `Decision ${highlightedDecisionId} is no longer in the pending queue.`}
        </p>
      ) : null}
      {items.length === 0 ? <p className="mrd-v5note">{zh ? "现在没有等你决定的事。" : "Nothing is waiting for your decision."}</p> : null}
      {items.map(item => {
        const decisionId = decisionIdOf(item);
        const selected = matchesTarget(item);
        return (
          <article key={item.id} className="mrd-v5decision" data-kind={item.kind} data-selected-decision={selected ? "true" : undefined}>
            <div className="mrd-v5decision-head"><b>{deskText(language, item.title)}</b><span className="mrd-v5tag">{item.severity === "critical" ? (zh ? "重要" : "Critical") : (zh ? "待处理" : "Open")}</span></div>
            <p>{deskText(language, item.detail)}</p>
            <div className="mrd-v5decision-actions">
              {decisionId ? <button type="button" className="mrd-v5pill mrd-v5decline" onClick={() => decide(item, decisionId)}>{zh ? "拒绝" : "Decline"}</button> : null}
              <button type="button" className="mrd-v5pill" title={zh ? "只在本页暂时隐藏，重新加载后会再次出现。" : "Hidden on this page only; it reappears after a reload."}
                onClick={() => hideNeed(item.id, id => setDone(prev => new Set(prev).add(id)), onHide)}>{zh ? "暂时隐藏" : "Hide for now"}</button>
              {/* A pending decision is confirmed by its own decision id; without one there is nothing to confirm. */}
              {item.kind !== "decision_pending" || decisionId ? <button type="button" className="mrd-v5pill mrd-v5solid" onClick={() => decide(item, decisionId ?? undefined)}>{zh ? "确认" : "Confirm"}</button> : null}
            </div>
          </article>
        );
      })}
    </Drawer>
  );
}

export function RunDrawer({ open, ribbon, totals, accounts, alerts, logs, alertDelivery = null, alertsMock = false, logsMock = false, alertDeliveryMock = false, ribbonMock = false, nowIso = "", language, timeZone, onClose }: {
  open: boolean;
  ribbon: N1Ribbon | null;
  totals: N1Overview["totals"] | null;
  accounts: N1BookRow[];
  alerts: Alerts | null;
  logs: Logs | null;
  /** Live sender-log delivery & digest state (`GET /api/desk/alerts/delivery`). */
  alertDelivery?: AlertDelivery | null;
  /** True when that list came from the sample fixtures; its rows then carry the sample marker. */
  alertsMock?: boolean;
  logsMock?: boolean;
  alertDeliveryMock?: boolean;
  /** True when the run state (mode, next run) came from the sample fixtures. */
  ribbonMock?: boolean;
  /** The console clock; a next run at or before it is unknown, as in the top bar. */
  nowIso?: string;
  language: Language;
  timeZone?: string;
  onClose: () => void;
}) {
  const zh = language === "zh";
  const zone = resolveTimeZone(timeZone);
  const modeRead = resolvedFleetMode(ribbon);
  const mode = modeRead?.status === "known" ? modeRead.value : null;
  const next = ribbon && (ribbon.next_run.status === "known" || ribbon.next_run.status === "stale") ? upcomingRun(ribbon.next_run, nowIso) : null;
  const usSession = ribbon?.sessions?.find(item => item.market === "US") ?? null;
  const marketClosed = usSession?.state === "closed";
  const nextOpenIso = (() => {
    if (!marketClosed || !usSession?.next_change_at) return null;
    const openMs = Date.parse(usSession.next_change_at);
    if (!Number.isFinite(openMs)) return null;
    const nowMs = nowIso ? Date.parse(nowIso) : NaN;
    if (Number.isFinite(nowMs) && openMs <= nowMs) return null;
    return usSession.next_change_at;
  })();
  const drift = totals?.config_drift;
  const tapeRows = (() => {
    const entries = ribbon?.tape ? (readValue(ribbon.tape) ?? []) : [];
    return entries.map(entry => {
      const acct = accounts.find(item => item.target_id === entry.target_id);
      const who = acct ? accountName(acct, language) : entry.label;
      const outcomeLabel = entry.outcome === "filled"
        ? (zh ? "已成交" : "Filled")
        : entry.outcome === "no_op"
          ? (zh ? "无需调仓" : "No action needed")
          : entry.outcome === "error"
            ? (zh ? "运行异常" : "Run error")
            : entry.state === "done"
              ? (zh ? "已完成运行" : "Run completed")
              : (zh ? "运行状态未知" : "Run status unknown");
      return {
        at: entry.at,
        text: zh ? `${who}：${outcomeLabel}` : `${who}: ${outcomeLabel}`,
        tone: entry.outcome === "error" ? "attn" : "ok",
        sample: ribbonMock,
      };
    });
  })();
  const deliveryRows = (() => {
    if (!alertDelivery) return [];
    const fallback: Array<{ at: string; text: string; tone: string; sample: boolean }> = [];
    if (alertDelivery.last_delivery?.at) {
      const ok = alertDelivery.last_delivery.outcome === "ok";
      const channel = alertDelivery.channel?.name || (zh ? "通知渠道" : "Alert channel");
      fallback.push({
        at: alertDelivery.last_delivery.at,
        text: ok
          ? (zh ? `${channel} · 通知已发送` : `${channel} · Notification sent`)
          : (zh ? `${channel} · 通知发送失败` : `${channel} · Notification failed`),
        tone: ok ? "ok" : "attn",
        sample: alertDeliveryMock,
      });
    } else if (alertDelivery.digest?.last_composed_at) {
      fallback.push({
        at: alertDelivery.digest.last_composed_at,
        text: zh
          ? `每日摘要已生成（${alertDelivery.digest.targets} 个目标，${alertDelivery.digest.runs} 次运行）`
          : `Daily digest composed (${alertDelivery.digest.targets} targets, ${alertDelivery.digest.runs} runs)`,
        tone: "ok",
        sample: alertDeliveryMock,
      });
    }
    return fallback;
  })();
  const legacyActivity = [
    ...(alerts?.items ?? []).map(item => ({ at: item.last_seen_at, text: deskText(language, item.title), tone: item.severity === "critical" ? "attn" : "ok", sample: alertsMock })),
    ...(logs?.items ?? []).map(item => ({ at: item.at, text: logText(item.message, zh), tone: item.level === "error" ? "attn" : "ok", sample: logsMock })),
  ];
  const deliveryUntracked = alertDelivery?.source?.read_status === "not_connected";
  const activity = (legacyActivity.length > 0 ? legacyActivity : [...tapeRows, ...deliveryRows])
    .sort((a, b) => instantMs(b.at) - instantMs(a.at))
    .slice(0, 6);
  const nextWho = next ? accounts.find(item => item.target_id === next.target_id) : null;
  const nextRunSummary = (() => {
    if (next) return `${formatZonedTime(next.due_at, language, zone) ?? "—"}${nextWho ? ` · ${accountName(nextWho, language)}` : ""}`;
    if (nextOpenIso) {
      const openText = formatZonedTime(nextOpenIso, language, zone);
      if (openText) return zh ? `休市 · 下次开盘 ${openText}` : `Closed · Next open ${openText}`;
    }
    if (marketClosed) return zh ? "今日休市" : "Market closed";
    return zh ? "未知" : "Unknown";
  })();
  const driftSummary = (() => {
    if (drift?.status === "known" && drift.value.count !== null) {
      return drift.value.count > 0 ? (zh ? `${drift.value.count} 处` : `${drift.value.count}`) : (zh ? "无" : "None");
    }
    if (drift?.status === "partial" && drift.value.count !== null && drift.value.count > 0) {
      return zh ? `${drift.value.count} 处（部分核对）` : `${drift.value.count} (partial)`;
    }
    if (drift?.status === "unknown" && drift.reason === "source_unavailable") {
      return zh ? "未核对" : "Not checked";
    }
    return zh ? "未知" : "Unknown";
  })();
  const roleCounts = accounts.reduce(
    (acc, item) => {
      const kind = accountRoleBadge(item, zh).kind;
      const role = switchRole(item);
      if (kind === "paper") {
        acc.paper += 1;
      } else if (item.pilot_stop !== undefined && !role) {
        acc.unknown += 1;
      } else if (role === "paused") {
        acc.paused += 1;
      } else if (role === "snapshot_only" || role === "archived") {
        acc.observe += 1;
      } else {
        acc[kind] += 1;
      }
      return acc;
    },
    { managed: 0, paused: 0, observe: 0, paper: 0, unknown: 0 },
  );
  const liveCount = roleCounts.managed + roleCounts.paused + roleCounts.observe + roleCounts.unknown;
  const accountsSummary = roleCounts.paper > 0 && liveCount > 0
    ? (zh ? `${accounts.length}（${liveCount} 实盘 · ${roleCounts.paper} 模拟）` : `${accounts.length} (${liveCount} live · ${roleCounts.paper} paper)`)
    : String(accounts.length);
  const modeSummary = (() => {
    if (accounts.length > 0 && (roleCounts.managed > 0 || roleCounts.paused > 0 || roleCounts.observe > 0 || roleCounts.paper > 0 || roleCounts.unknown > 0)) {
      const parts: string[] = [];
      if (roleCounts.managed) parts.push(zh ? `${roleCounts.managed} 量化托管` : `${roleCounts.managed} managed`);
      if (roleCounts.paused) parts.push(zh ? `${roleCounts.paused} 已暂停` : `${roleCounts.paused} paused`);
      if (roleCounts.observe) parts.push(zh ? `${roleCounts.observe} 只读观测` : `${roleCounts.observe} observe-only`);
      if (roleCounts.unknown) parts.push(zh ? `${roleCounts.unknown} 暂停未确认` : `${roleCounts.unknown} stop unconfirmed`);
      if (roleCounts.paper) parts.push(zh ? `${roleCounts.paper} 模拟` : `${roleCounts.paper} paper`);
      return parts.join(" · ");
    }
    return mode ? (zh ? { dry_run: "关 / 关", paper: "关 / 开", live: "开 / 关" }[mode] : mode) : (zh ? "未知" : "Unknown");
  })();
  const runsRead = totals?.runs_today;
  const runsState = runsRead?.status === "known" || runsRead?.status === "partial" ? runsRead.status : null;
  const runsValue = runsRead && (runsRead.status === "known" || runsRead.status === "partial") ? runsRead.value : null;
  const runsSummary = (() => {
    if (!runsValue) return marketClosed ? (zh ? "今日休市" : "Market closed") : "—";
    if (runsState === "known") {
      return runsValue.expected !== null
        ? `${runsValue.done ?? "?"} / ${runsValue.expected}`
        : runsValue.done !== null
          ? (zh ? `${runsValue.done} 次` : `${runsValue.done}`)
          : "—";
    }
    return runsValue.done !== null
      ? (zh ? `已观测 ${runsValue.done} 次（部分覆盖）` : `${runsValue.done} observed (partial)`)
      : "—";
  })();
  return (
    <Drawer open={open} language={language} title={zh ? "运行情况" : "How it is running"} subtitle={zoneSubtitle(language, zone)} onClose={onClose}>
      {ribbonMock ? <p className="mrd-v5sample" data-sample="true">{sampleLabel(zh)}</p> : null}
      <dl className="mrd-v5kv">
        <div><dt>{zh ? "运行分布" : "Fleet mode"}</dt><dd>{modeSummary}</dd></div>
        <div><dt>{zh ? "下次运行" : "Next run"}</dt><dd>{nextRunSummary}</dd></div>
        <div><dt>{zh ? "今天已运行" : "Runs today"}</dt><dd data-read={runsState === "partial" ? "partial" : undefined}>{runsSummary}</dd></div>
        <div><dt>{zh ? "设置与券商不一致" : "Settings differ from broker"}</dt><dd>{driftSummary}</dd></div>
        <div><dt>{zh ? "账户" : "Accounts"}</dt><dd>{accountsSummary}</dd></div>
      </dl>
      <h3 className="mrd-v5drawer-sec">{zh ? "最近动态" : "Recent"}</h3>
      {deliveryUntracked && (
        <p className="mrd-v5note">{zh ? "告警送达未跟踪" : "Alert delivery not tracked"}</p>
      )}
      {activity.length === 0 ? (
        <p className="mrd-v5note">{deliveryUntracked
          ? (zh ? "近期暂无运行记录" : "No recent runs")
          : (zh ? "近期暂无运行或告警动态。" : "No recent runs or alerts yet.")}</p>
      ) : (
        <ol className="mrd-v5feed">
          {activity.map((item, index) => (
            <li key={index}><time>{formatZonedHm(item.at, zone) ?? "—"}</time><span><i className={item.tone === "attn" ? "mrd-v5attn-dot" : "mrd-v5ok-dot"} />{item.text}{item.sample ? <small className="mrd-v5sample" data-sample="true"> · {zh ? "示例数据 / Sample data" : "Sample data"}</small> : null}</span></li>
          ))}
        </ol>
      )}
    </Drawer>
  );
}

export interface AdvancedRow { id: string; zh: string; en: string; valueZh: string; valueEn: string; tipZh: string; tipEn: string }

export const ADVANCED_ROWS: readonly AdvancedRow[] = [
  { id: "cash", zh: "预留现金", en: "Cash reserve", valueZh: "5%", valueEn: "5%", tipZh: "这部分钱一直留作现金，不用于投资，用于手续费和临时取用。", tipEn: "This share always stays in cash." },
  { id: "switch", zh: "交易开关", en: "Trading switches", valueZh: "全部关闭", valueEn: "All off", tipZh: "实盘、模拟盘、Kelly 仓位和止损。关着时只计算和记录，不会下单。", tipEn: "Live, paper, Kelly sizing and stop-loss. While off, nothing is traded." },
];

export const ADVANCED_CAUTION_ZH = "以下设置直接影响交易执行。一般情况下，调整风险等级即可满足需求。修改将在下次运行时生效，生效前可在“审批”中撤回。";
export const ADVANCED_CAUTION_EN = "These settings directly affect trade execution. In most cases, adjusting the risk level is sufficient. Changes take effect at the next run and can be withdrawn under Approvals before then.";
export const NOT_CONNECTED_ZH = "未接入";
export const NOT_CONNECTED_EN = "Not connected";
export const READ_ONLY_TIP_ZH = "接口接入后可改";
export const READ_ONLY_TIP_EN = "Available once connected";

export interface SettingsLiveContext {
  selectedTarget: string | null;
  book: readonly N1BookRow[];
  settingsByTarget: Readonly<Record<string, AccountAdvancedSettings>>;
}

function summarizeLiveAdvancedRow(
  id: string,
  live: SettingsLiveContext,
  zh: boolean,
  masked = false,
): { value: string; note: string; unknown: boolean } {
  const scopeRows = live.selectedTarget
    ? live.book.filter(row => row.target_id === live.selectedTarget)
    : live.book;
  if (id === "cash") {
    const knownEntries = scopeRows
      .map(row => live.settingsByTarget[row.target_id] ?? null)
      .filter((cfg): cfg is AccountAdvancedSettings => cfg !== null
        && (cfg.reservedCashRatio.status === "known" || cfg.reservedCashFloor.status === "known"));
    if (!knownEntries.length) {
      const allLoaded = scopeRows.length > 0 && scopeRows.every(row => row.target_id in live.settingsByTarget);
      if (allLoaded) {
        return {
          value: zh ? "按策略默认" : "Strategy default",
          note: zh ? "未单独设置预留现金" : "No custom cash reserve configured",
          unknown: false,
        };
      }
      return { value: zh ? "状态未读取" : "Not read", note: zh ? "账户预留现金尚未读取" : "Cash reserve setting not read yet", unknown: true };
    }
    const labels = [...new Set(knownEntries.map(cfg => {
      const parts: string[] = [];
      if (cfg.reservedCashRatio.status === "known") {
        const pct = Number(cfg.reservedCashRatio.value);
        parts.push(Number.isFinite(pct) ? `${Number((pct * 100).toFixed(2))}%` : cfg.reservedCashRatio.value);
      }
      if (cfg.reservedCashFloor.status === "known") {
        const floorVal = Number(cfg.reservedCashFloor.value);
        if (Number.isFinite(floorVal) && floorVal > 0) {
          parts.push(masked ? "••••" : (formatMoney(cfg.reservedCashFloor.value, "USD", { digits: 0 }) ?? `$${cfg.reservedCashFloor.value}`));
        } else if (parts.length === 0) {
          parts.push(masked ? "••••" : "$0");
        }
      }
      return parts.join(" · ");
    }))];
    if (labels.length === 1) {
      return { value: labels[0], note: zh ? "来自账户设置（只读）" : "From account settings (read-only)", unknown: false };
    }
    return {
      value: zh ? "各账户不同" : "Varies by account",
      note: zh ? "请在首页上方选择单个账户查看" : "Select one account above to inspect",
      unknown: false,
    };
  }
  if (id === "switch") {
    if (!scopeRows.length) {
      return { value: zh ? "无账户" : "No accounts", note: zh ? "当前无已配置账户" : "No configured accounts", unknown: true };
    }
    let liveOn = 0;
    let paperCount = 0;
    let pausedOrReadOnly = 0;
    let unknownCount = 0;
    for (const row of scopeRows) {
      const mode = row.mode.status === "known" ? row.mode.value : null;
      const role = accountRoleBadge(row, zh).kind;
      const obsRole = switchRole(row);
      const schedulerPaused = String(row.scheduler_state ?? "").toLowerCase() === "paused";
      if (role === "paper") {
        paperCount += 1;
      } else if (row.pilot_stop !== undefined && !obsRole) {
        unknownCount += 1;
      } else if (obsRole === "paused" || obsRole === "snapshot_only" || obsRole === "archived" || row.runtime_enabled === false || schedulerPaused || mode === "dry_run") {
        pausedOrReadOnly += 1;
      } else if (obsRole === "active" || mode === "live") {
        liveOn += 1;
      } else if (mode === "paper") {
        paperCount += 1;
      } else {
        unknownCount += 1;
      }
    }
    if (scopeRows.length === 1) {
      if (unknownCount === 1) {
        return { value: zh ? "状态未读取" : "Not read", note: zh ? "尚未读到该账户运行状态" : "Runtime state not read yet", unknown: true };
      }
      const text = liveOn ? (zh ? "托管开启" : "Managed live")
        : paperCount ? (zh ? "模拟账户" : "Paper account")
          : (zh ? "只读 / 已暂停" : "Read-only / paused");
      return { value: text, note: zh ? "由安全门禁与审批流程控制" : "Controlled via safety gates & approvals", unknown: false };
    }
    if (liveOn === 0 && paperCount === 0 && pausedOrReadOnly === 0) {
      return { value: zh ? "状态未读取" : "Not read", note: zh ? "尚未读到账户运行状态" : "Runtime state not read yet", unknown: true };
    }
    const summaryParts: string[] = [];
    if (liveOn) summaryParts.push(zh ? `${liveOn} 托管开启` : `${liveOn} managed`);
    if (pausedOrReadOnly) summaryParts.push(zh ? `${pausedOrReadOnly} 只读/暂停` : `${pausedOrReadOnly} view-only/paused`);
    if (paperCount) summaryParts.push(zh ? `${paperCount} 模拟` : `${paperCount} paper`);
    if (unknownCount) summaryParts.push(zh ? `${unknownCount} 未读取` : `${unknownCount} unread`);
    return {
      value: summaryParts.join(" · "),
      note: zh ? "按账户实时状态汇总（只读）" : "Live per-account summary (read-only)",
      unknown: false,
    };
  }
  return {
    value: zh ? NOT_CONNECTED_ZH : NOT_CONNECTED_EN,
    note: zh ? READ_ONLY_TIP_ZH : READ_ONLY_TIP_EN,
    unknown: true,
  };
}

const OBSERVATION_MODES = [
  { role: "snapshot_only", zh: "只读", en: "Read-only" },
  { role: "paused", zh: "暂停", en: "Paused" },
  { role: "active", zh: "交易", en: "Trade" },
] as const;

/**
 * The live-enable confirmation must not promise orders the account cannot place.
 * LongBridge HK/SG carry read-only OAuth2 today, so enabling managed status alone
 * is not enough until trading authorisation and the /run scheduler are configured.
 */
export function enableConfirmDescription(platform: string | null | undefined, language: Language): string {
  const zh = language === "zh";
  if (platform === "longbridge") {
    return zh
      ? "开启托管本身不会提交实盘订单；需先配置交易授权与 /run 调度。随时可以在这里暂停。"
      : "Enabling managed status alone will not submit live orders; trading authorisation and a /run scheduler must be configured first. You can pause it again here anytime.";
  }
  return zh
    ? "开启后该实盘账户将在下次调度窗口按配置策略自动下单。随时可以在这里暂停。"
    : "This live account will resume automated trading on its next scheduled run. You can pause it again here anytime.";
}

export function SettingsDrawer({ open, language, theme, masked, onToggleMask, onOpenRun, onOpenApprovals, onOpenCred, approvals, liveSettings, onToggleSwitch, switchBusyTarget = null, switchError = null, onLanguage, onTheme, onClose }: {
  open: boolean;
  language: Language;
  theme: "light" | "dark";
  masked?: boolean;
  onToggleMask?: () => void;
  onOpenRun?: () => void;
  onOpenApprovals?: () => void;
  onOpenCred?: () => void;
  approvals?: number | null;
  liveSettings?: SettingsLiveContext | null;
  onToggleSwitch?: (targetId: string, nextRole: "snapshot_only" | "paused" | "active") => Promise<void>;
  switchBusyTarget?: string | null;
  switchError?: string | null;
  onLanguage: (language: Language) => void;
  onTheme: (theme: "light" | "dark") => void;
  onClose: () => void;
}) {
  const zh = language === "zh";
  const [confirmEnable, setConfirmEnable] = useState<{ targetId: string; label: string; platform: string } | null>(null);
  useEffect(() => {
    if (!open) {
      setConfirmEnable(null);
    }
  }, [open]);
  const switchRows = (liveSettings?.book ?? []).filter(row => accountRoleBadge(row, zh).kind !== "paper");
  return (
    <>
    <Drawer open={open} language={language} title={zh ? "设置" : "Settings"} onClose={onClose}>
      {onToggleMask || onOpenRun || onOpenApprovals ? (
        <div className="mrd-v5mobile-only">
          <h3 className="mrd-v5drawer-sec">{zh ? "快捷操作" : "Quick actions"}</h3>
          {onOpenRun ? (
            <div className="mrd-v5setting">
              <span>{zh ? "运行情况" : "How it is running"}</span>
              <button type="button" className="mrd-v5pill" onClick={onOpenRun}>{zh ? "查看" : "Open"}</button>
            </div>
          ) : null}
          {onOpenApprovals ? (
            <div className="mrd-v5setting">
              <span className="mrd-v5setting-label">
                {zh ? "审批" : "Approvals"}
                {typeof approvals === "number" && approvals > 0
                  ? <b className="mrd-v5count">{approvals}</b>
                  : <span className="mrd-v5count-muted" data-unknown={approvals === null ? "true" : undefined}>{approvals === 0 ? "0" : "—"}</span>}
              </span>
              <button type="button" className="mrd-v5pill" onClick={onOpenApprovals}>{zh ? "查看" : "Open"}</button>
            </div>
          ) : null}
          {onToggleMask ? (
            <div className="mrd-v5setting">
              <span>{zh ? "金额显示" : "Amounts"}</span>
              <button type="button" className="mrd-v5pill" onClick={onToggleMask}>{masked ? (zh ? "显示金额" : "Show amounts") : (zh ? "隐藏金额" : "Hide amounts")}</button>
            </div>
          ) : null}
        </div>
      ) : null}
      <h3 className="mrd-v5drawer-sec">{zh ? "外观" : "Appearance"}</h3>
      <div className="mrd-v5setting">
        <span>{zh ? "语言" : "Language"}</span>
        <span className="mrd-v5seg">
          <button type="button" aria-pressed={zh} onClick={() => onLanguage("zh")}>中文</button>
          <button type="button" aria-pressed={!zh} onClick={() => onLanguage("en")}>English</button>
        </span>
      </div>
      <div className="mrd-v5setting">
        <span>{zh ? "主题" : "Theme"}</span>
        <span className="mrd-v5seg">
          <button type="button" aria-pressed={theme === "light"} onClick={() => onTheme("light")}>{zh ? "浅色" : "Light"}</button>
          <button type="button" aria-pressed={theme === "dark"} onClick={() => onTheme("dark")}>{zh ? "深色" : "Dark"}</button>
        </span>
      </div>
      {onOpenCred ? (
        <div className="mrd-v5setting">
          <span>{zh ? "登录令牌" : "Login tokens"}</span>
          <button type="button" className="mrd-v5pill" onClick={onOpenCred}>{zh ? "查看" : "Open"}</button>
        </div>
      ) : null}
      <h3 className="mrd-v5drawer-sec">{zh ? "高级设置" : "Advanced settings"}</h3>
      <p className="mrd-v5note mrd-v5caution">{zh ? ADVANCED_CAUTION_ZH : ADVANCED_CAUTION_EN}</p>
      {ADVANCED_ROWS.map(row => {
        const resolved = liveSettings ? summarizeLiveAdvancedRow(row.id, liveSettings, zh, Boolean(masked)) : null;
        const canManageSwitch = row.id === "switch" && Boolean(onToggleSwitch) && switchRows.length > 0;
        return (
          <div key={row.id}>
            <div className="mrd-v5adv" data-readonly={canManageSwitch ? undefined : "true"}
              title={`${zh ? row.tipZh : row.tipEn} · ${resolved ? resolved.note : (zh ? READ_ONLY_TIP_ZH : READ_ONLY_TIP_EN)}`}>
              <span className="mrd-v5adv-name">{zh ? row.zh : row.en}</span>
              <span className={resolved && !resolved.unknown ? "mrd-v5adv-value" : "mrd-v5adv-value mrd-v5unk"}>
                {resolved ? resolved.value : (zh ? NOT_CONNECTED_ZH : NOT_CONNECTED_EN)}
              </span>
              {!canManageSwitch ? (
                <span className="mrd-v5adv-flag">{resolved ? resolved.note : (zh ? READ_ONLY_TIP_ZH : READ_ONLY_TIP_EN)}</span>
              ) : null}
            </div>
            {canManageSwitch ? (
              <div className="mrd-v5switch-list" data-testid="trading-switch-list">
                {switchError ? <p className="mrd-v5note mrd-v5dn" role="alert">{switchError}</p> : null}
                {switchRows.map(acct => {
                  // Unconfigured live accounts fail closed to paused, matching the
                  // runtime read model; defaulting to active would swallow the
                  // operator's click to open the enable confirmation.
                  const stop = acct.pilot_stop;
                  const isPilot = stop !== undefined;
                  const obsRole = switchRole(acct) ?? (isPilot ? null : "paused");
                  const stopLabel = isPilot ? accountRunStateLabel(acct, zh) : null;
                  const isArchived = obsRole === "archived";
                  const isActive = obsRole === "active";
                  const isBusy = switchBusyTarget === acct.target_id;
                  const label = accountName(acct, language);
                  const stateKind = !obsRole ? "unknown" : isArchived ? "readonly" : obsRole === "snapshot_only" ? "snapshot" : isActive ? "active" : "paused";
                  // LongBridge HK/SG currently run on read-only OAuth2: the switch alone
                  // cannot place live orders until trading auth and the /run scheduler are wired.
                  const readOnlyOAuthHint = acct.platform === "longbridge"
                    ? (zh ? "当前只读授权，启用实盘前需切换交易授权与调度" : "Read-only authorisation today; live orders also need trading auth and a /run scheduler")
                    : null;
                  return (
                    <div key={acct.target_id} className="mrd-v5switch-row" data-switch-target={acct.target_id} data-switch-state={stateKind}>
                      <span className="mrd-v5switch-info">
                        <b>{label}</b>
                        <small className="mrd-v5switch-state" data-state={stateKind}>
                          <i aria-hidden="true" />
                          {isArchived
                            ? (zh ? "已归档（只读）" : "Archived (read-only)")
                            : !obsRole ? stopLabel : obsRole === "snapshot_only"
                              ? (zh ? "仅快照（只读）" : "Snapshot only")
                              : isActive
                                ? (zh ? "托管开启" : "Managed live")
                                : (zh ? "已暂停" : "Paused")}
                          {isBusy ? <span className="mrd-v5switch-busy" role="status">{zh ? " · 保存中…" : " · Saving…"}</span> : null}
                        </small>
                        {stopLabel && obsRole ? <small className="mrd-v5switch-hint">{stopLabel}</small> : null}
                        {!obsRole ? (
                          <small className="mrd-v5switch-hint">{zh ? "请执行紧急停止流程" : "Follow the emergency stop procedure"}</small>
                        ) : null}
                        {readOnlyOAuthHint ? (
                          <small className="mrd-v5switch-hint" data-testid="longbridge-readonly-hint">{readOnlyOAuthHint}</small>
                        ) : null}
                      </span>
                      {isArchived ? (
                        <span className="mrd-v5switch-ro">{zh ? "只读" : "Read-only"}</span>
                      ) : (
                        <span className="mrd-v5switch-modes" role="group" aria-label={zh ? "账户模式" : "Account mode"} aria-busy={isBusy}>
                          {OBSERVATION_MODES.map(mode => {
                            const selected = obsRole === mode.role;
                            return (
                              <button
                                key={mode.role}
                                type="button"
                                className="mrd-v5switch-mode"
                                aria-pressed={selected}
                                disabled={Boolean(switchBusyTarget)}
                                onClick={() => {
                                  if (selected && (!isPilot || mode.role === "active")) return;
                                  if (mode.role === "active") {
                                    setConfirmEnable({ targetId: acct.target_id, label, platform: acct.platform });
                                  } else {
                                    void onToggleSwitch?.(acct.target_id, mode.role);
                                  }
                                }}
                              >
                                {zh ? mode.zh : mode.en}
                              </button>
                            );
                          })}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
    </Drawer>
    <ConfirmDialog
      open={confirmEnable !== null}
      title={confirmEnable
        ? confirmEnable.platform === "longbridge"
          ? (zh ? `开启 ${confirmEnable.label} 托管？` : `Enable managed status for ${confirmEnable.label}?`)
          : (zh ? `确定开启 ${confirmEnable.label} 自动交易？` : `Enable live trading for ${confirmEnable.label}?`)
        : ""}
      body={confirmEnable ? enableConfirmDescription(confirmEnable.platform, language) : ""}
      confirmLabel={zh ? "确认开启" : "Confirm enable"}
      cancelLabel={zh ? "取消" : "Cancel"}
      confirmDisabled={Boolean(switchBusyTarget)}
      onConfirm={() => {
        const target = confirmEnable;
        setConfirmEnable(null);
        if (target) void onToggleSwitch?.(target.targetId, "active");
      }}
      onCancel={() => setConfirmEnable(null)}
    />
    </>
  );
}

export function RiskChangeDrawer({ open, targetName, from, to, language, busy, error, blockedReason = null, onClose, onConfirm }: {
  open: boolean;
  targetName: string;
  from: string | null;
  to: RiskTierId | null;
  language: Language;
  busy: boolean;
  error: string | null;
  /** Sample data or an account that may not change its level: the change cannot be confirmed. */
  blockedReason?: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const zh = language === "zh";
  const [checked, setChecked] = useState(false);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    // The acknowledgement always starts unchecked, including on the deep link.
    if (!open) {
      setChecked(false);
      setConfirm(false);
    }
  }, [open]);
  const fromTier = tierById(from);
  const toTier = tierById(to);
  return (
    <>
      <Drawer open={open} language={language} title={toTier ? (zh ? `改为${toTier.zh}` : `Switch to ${toTier.en}`) : (zh ? "风险等级" : "Risk level")}
        subtitle={`${targetName} · ${zh ? "提交后在下次运行时生效" : "Takes effect at the next run"}`} onClose={onClose}
        footer={<><button type="button" className="mrd-v5pill" onClick={onClose}>{zh ? "取消" : "Cancel"}</button><button type="button" className="mrd-v5pill mrd-v5solid" disabled={!checked || busy || blockedReason !== null} onClick={() => setConfirm(true)}>{zh ? "下一步" : "Next"}</button></>}>
        <p className="mrd-v5steps"><span className="mrd-v5step-on"><i>1</i>{zh ? "看清变化" : "Review"}</span><span><i>2</i>{zh ? "最后确认" : "Confirm"}</span></p>
        <table className="mrd-v5diff"><thead><tr><th /><th>{zh ? "现在" : "Now"}</th><th>{zh ? "之后" : "After"}</th></tr></thead>
          <tbody>
            <tr><td>{zh ? "风险等级" : "Risk level"}</td><td className="mrd-v5was">{fromTier ? (zh ? fromTier.zh : fromTier.en) : "—"}</td><td className="mrd-v5now">{toTier ? (zh ? toTier.zh : toTier.en) : "—"}</td></tr>
            <tr><td>{zh ? "回撤预算" : "Drawdown budget"}</td><td className="mrd-v5was">{fromTier?.budget ?? "—"}</td><td className="mrd-v5now">{toTier?.budget ?? "—"}</td></tr>
            <tr><td>{zh ? "投入组合" : "Invested"}</td><td className="mrd-v5was">—</td><td className="mrd-v5now">—</td></tr>
          </tbody></table>
        <label className="mrd-v5check"><input type="checkbox" checked={checked} disabled={blockedReason !== null} onChange={event => setChecked(event.target.checked)} /><span>{zh ? "我知道这项改动会在下次运行时生效，并会按新的档位重新计算配比。" : "I understand this applies at the next run and weights are recalculated for the new level."}</span></label>
        {blockedReason ? <p className="mrd-v5note" role="status" data-blocked="true">{blockedReason}</p> : null}
        {error ? <p className="mrd-v5blk" role="alert">{error}</p> : null}
        {busy ? <p className="mrd-v5note" role="status">{zh ? "正在保存…" : "Saving…"}</p> : null}
      </Drawer>
      <ConfirmDialog open={confirm} title={toTier ? (zh ? `确定改为${toTier.zh}？` : `Switch to ${toTier.en}?`) : ""}
        body={zh ? "提交后在下次运行时生效。生效前可以在“审批”里撤回。" : "Applies at the next run. You can withdraw it under Approvals before then."}
        confirmLabel={zh ? "确认更改" : "Confirm change"} cancelLabel={zh ? "返回" : "Back"}
        onConfirm={() => { setConfirm(false); onConfirm(); }} onCancel={() => setConfirm(false)} confirmDisabled={!checked || busy || blockedReason !== null} />
    </>
  );
}

export { RISK_TIERS };

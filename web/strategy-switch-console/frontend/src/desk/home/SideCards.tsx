import type { Language } from "../../lib/prefs";
import type { N1BookRow, N1Overview } from "../contract/n1";
import type { CredentialItem } from "../contract/types";
import { formatZonedTime } from "../format.ts";
import { riskNoticeText, type RiskNotice } from "./risk";
import { accountName, attentionCredentials, credentialsUnknownLabel, RISK_TIERS, sampleLabel, tierById, unreadCredentials, type RiskTierId } from "./model";

interface RiskCardProps {
  book: readonly N1BookRow[];
  selected: string | null;
  tiers: Readonly<Record<string, string>>;
  gateOpen: boolean;
  /** Why the chosen account cannot change its level (sample data, or its own settings); null when it can. */
  blockedReason?: string | null;
  /** A status that stays on the page after the drawer closes (e.g. saved but not re-read). */
  notice?: RiskNotice | null;
  totals: N1Overview["totals"];
  /** Observed peak-to-latest drawdown % from the full-history curve when 1-year TWR drawdown is unavailable. */
  observedDrawdownPct?: number | null;
  language: Language;
  onPick: (tier: RiskTierId, target: string | null) => void;
}

export function RiskCard({ book, selected, tiers, gateOpen, blockedReason = null, notice = null, totals, observedDrawdownPct = null, language, onPick }: RiskCardProps) {
  const zh = language === "zh";
  const trading = book.filter(row => row.runtime_enabled !== false);
  const current = selected ? tiers[selected] ?? null : (() => {
    const values = trading.map(row => tiers[row.target_id]).filter(Boolean);
    return values.length === trading.length && new Set(values).size === 1 ? values[0] : null;
  })();
  const mixed = !selected && current === null && trading.some(row => tiers[row.target_id]);
  const ratio = totals.drawdown?.ratio ?? null;
  const limit = totals.drawdown?.limit_ratio ?? null;
  const used = ratio !== null && limit !== null && Number(limit) !== 0
    ? Math.max(0, Math.min(100, Math.round((Number(ratio) / Number(limit)) * 100)))
    : null;
  const activeBudgetPct = (() => {
    const t = tierById(current);
    const parsed = t ? Number.parseFloat(t.budget) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  })();
  const observedFill = used === null && activeBudgetPct !== null && observedDrawdownPct !== null && Number.isFinite(observedDrawdownPct)
    ? Math.max(0, Math.min(100, Math.round((observedDrawdownPct / activeBudgetPct) * 100)))
    : null;
  const meterLabel = used !== null
    ? (zh ? `已用 ${used}%` : `${used}% used`)
    : observedDrawdownPct !== null && Number.isFinite(observedDrawdownPct)
      ? (zh ? `观察回撤 ${observedDrawdownPct.toFixed(2)}%` : `Observed drawdown ${observedDrawdownPct.toFixed(2)}%`)
      : (zh ? "已用未知" : "Used unknown");
  const meterTitle = used === null && observedDrawdownPct !== null
    ? (zh ? "基于现有净值记录的高点回撤（未剔除出入金，仅供参考）；完整回撤预算占比待满 1 年时间加权收益（TWR）后启用" : "Peak-to-latest observed NAV drawdown (unadjusted for cash flows; reference only); full drawdown budget requires 1-year TWR")
    : undefined;
  const disabled = !gateOpen || blockedReason !== null || book.length === 0;
  return (
    <section className="mrd-v5card mrd-v5risk" aria-labelledby="mrd-home-risk">
      <h2 id="mrd-home-risk" className="mrd-v5risk-title">{zh ? "风险等级" : "Risk level"}</h2>
      <p className="mrd-v5risk-desc">{zh ? "只选一档，配比和调仓都由系统按这一档计算。" : "Pick one level; the system works out weights and rebalancing from it."}</p>
      {mixed ? <p className="mrd-v5note" role="status">{zh ? "各账户不同，请在上方选择一个账户。" : "Accounts differ; select one account above."}</p> : null}
      <div className="mrd-v5tiers" role="radiogroup" aria-label={zh ? "风险等级" : "Risk level"}>
        {RISK_TIERS.map(tier => {
          const checked = current === tier.id;
          const reason = blockedReason ?? (!gateOpen ? (zh ? "当前不可修改，接口未开放。" : "Read-only: the operation is not open.") : "");
          return (
            <button key={tier.id} type="button" role="radio" aria-checked={checked} className="mrd-v5tier"
              title={reason || undefined} disabled={disabled || checked}
              data-tier={tier.id}
              onClick={() => onPick(tier.id, selected)}>
              <span className="mrd-v5radio" />
              <span><b>{zh ? tier.zh : tier.en}</b><small>{zh ? tier.descZh : tier.descEn}</small></span>
              <span className="mrd-v5budget">{zh ? "回撤预算" : "Budget"} {tier.budget}</span>
            </button>
          );
        })}
      </div>
      {notice ? <p className="mrd-v5note" role="status" data-notice="true">{riskNoticeText(notice, zh)}</p> : null}
      <div className="mrd-v5used" title={meterTitle}>
        <span>{meterLabel}</span>
        <span className="mrd-v5meter"><i style={{ width: `${used ?? observedFill ?? 0}%` }} /></span>
      </div>
      {blockedReason ? <p className="mrd-v5note" role="status">{blockedReason}</p> : !gateOpen ? <p className="mrd-v5note">{zh ? "当前不可修改：这项操作还没有开放。" : "Read-only: this operation is not open yet."}</p> : null}
    </section>
  );
}

interface TokensCardProps {
  items: readonly CredentialItem[];
  readAt: string;
  language: Language;
  timeZone?: string;
  /** The credentials read failed or is not back: show unknown, not an empty list. */
  unknown?: boolean;
  /** The credentials came from the sample fixtures. */
  sample?: boolean;
  onOpen: () => void;
}

export function TokensCard({ items, readAt, language, timeZone, unknown = false, sample = false, onOpen }: TokensCardProps) {
  const zh = language === "zh";
  const urgent = unknown ? [] : attentionCredentials(items, readAt).slice(0, 3);
  const unread = unknown ? [] : unreadCredentials(items);
  // Healthy tokens live in Settings -> Login tokens; only surface on the home page when attention is needed.
  if (!unknown && urgent.length === 0 && unread.length === 0 && !sample) return null;
  return (
    <section className="mrd-v5card mrd-v5tokens" aria-labelledby="mrd-home-tokens">
      <button type="button" className="mrd-v5tokens-head" onClick={onOpen}>
        <h2 id="mrd-home-tokens" className="mrd-v5sec mrd-v5sec-inline">{zh ? "登录令牌" : "Login tokens"}</h2>
        {unknown ? <span className="mrd-v5unk" data-unknown="true">{credentialsUnknownLabel(zh)}</span>
          : urgent.length ? <span className="mrd-v5warn">{zh ? `${urgent.length} 个需要处理` : `${urgent.length} need attention`}</span>
          : unread.length ? <span className="mrd-v5unk">{zh ? `${unread.length} 个状态未读取` : `${unread.length} unread`}</span>
          : <span>{zh ? "全部正常" : "All healthy"}</span>}
        <span aria-hidden="true">›</span>
      </button>
      {sample ? <p className="mrd-v5sample" data-sample="true">{sampleLabel(zh)}</p> : null}
      {urgent.map(item => {
        const at = item.expiry.status === "known" ? formatZonedTime(item.expiry.at, language, timeZone) : null;
        const days = item.calendar?.days_remaining ?? null;
        const label = item.phase === "expired" ? (zh ? "已过期" : "Expired") : days !== null ? (zh ? `${days} 天` : `${days} days`) : (zh ? "需要处理" : "Needs attention");
        return (
          <button key={item.id} type="button" className="mrd-v5token" onClick={onOpen}>
            <span>{item.label}<small>{item.kind === "flex_token" ? (zh ? "年度令牌" : "Annual token") : item.kind === "oauth_refresh" ? (zh ? "交易授权" : "Trading authorisation") : (zh ? "访问令牌" : "Access token")}{at ? ` · ${zh ? "到期" : "Expires"} ${at}` : ""}</small></span>
            <span className={item.phase === "expired" ? "mrd-v5dn" : "mrd-v5warn"}>{label}</span>
          </button>
        );
      })}
    </section>
  );
}

export function selectedTierLabel(id: string | null, language: Language): string {
  const tier = tierById(id);
  return tier ? (language === "zh" ? tier.zh : tier.en) : "—";
}

export { accountName };

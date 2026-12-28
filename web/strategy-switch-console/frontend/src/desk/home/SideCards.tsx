import type { N1BookRow, N1Overview } from "../contract/n1";
import type { CredentialItem } from "../contract/types";
import { formatZonedTime } from "../format.ts";
import { AsOfLine } from "./AsOf.tsx";
import type { AsOf } from "./asOf.ts";
import { drawdownBasisText, type DrawdownBasis } from "./drawdownBasis.ts";
import { riskNoticeText, type RiskNotice } from "./risk";
import { accountName, attentionCredentials, credentialsUnknownLabel, isTrading, RISK_TIERS, sampleLabel, tierById, unreadCredentials, type RiskTierId } from "./model";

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
  /** What the observed curve covers; shown under the meter so the number is never read as the whole book. */
  drawdownBasis?: DrawdownBasis | null;
  asOf?: AsOf | null;
  timeZone?: string;
  onPick: (tier: RiskTierId, target: string | null) => void;
}

export function RiskCard({ book, selected, tiers, gateOpen, blockedReason = null, notice = null, totals, observedDrawdownPct = null, drawdownBasis = null, asOf = null, timeZone, onPick }: RiskCardProps) {
  const trading = book.filter(row => isTrading(row));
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
    ? `${used}% used`
    : observedDrawdownPct !== null && Number.isFinite(observedDrawdownPct)
      ? `Observed drawdown ${observedDrawdownPct.toFixed(2)}%`
      : "Used unknown";
  const meterTitle = used === null && observedDrawdownPct !== null
    ? "Peak-to-latest decline on the displayed curve, compared with the saved preference."
    : "Share of the one-year time-weighted drawdown limit used.";
  const basisText = used !== null || observedDrawdownPct !== null ? drawdownBasisText(used !== null, drawdownBasis) : null;
  const disabled = !gateOpen || blockedReason !== null || book.length === 0;
  return (
    <section className="mrd-v5card mrd-v5risk" aria-labelledby="mrd-home-risk" data-stale={asOf && asOf.status !== "ready" ? "true" : undefined}>
      <h2 id="mrd-home-risk" className="mrd-v5risk-title">Risk level</h2>
      <p className="mrd-v5risk-desc">Save an account preference. LIVE trading follows a separately signed tier.</p>
      {mixed ? <p className="mrd-v5note" role="status">Accounts differ; select one account above.</p> : null}
      <div className="mrd-v5tiers" role="radiogroup" aria-label="Risk level">
        {RISK_TIERS.map(tier => {
          const checked = current === tier.id;
          const reason = blockedReason ?? (!gateOpen ? "Read-only: the operation is not open." : "");
          return (
            <button key={tier.id} type="button" role="radio" aria-checked={checked} className="mrd-v5tier"
              title={reason || undefined} disabled={disabled || checked}
              data-tier={tier.id}
              onClick={() => onPick(tier.id, selected)}>
              <span className="mrd-v5radio" />
              <span><b>{tier.en}</b><small>{tier.descEn}</small></span>
              <span className="mrd-v5budget">Budget {tier.budget}</span>
            </button>
          );
        })}
      </div>
      {notice ? <p className="mrd-v5note" role="status" data-notice="true">{riskNoticeText(notice)}</p> : null}
      <div className="mrd-v5used" title={meterTitle}>
        <span>{meterLabel}</span>
        <span className="mrd-v5meter"><i style={{ width: `${used ?? observedFill ?? 0}%` }} /></span>
      </div>
      {basisText ? <p className="mrd-v5note mrd-v5basis" data-basis="true">{basisText}</p> : null}
      {asOf ? <AsOfLine asOf={asOf} timeZone={timeZone} /> : null}
      {blockedReason ? <p className="mrd-v5note" role="status">{blockedReason}</p> : !gateOpen ? <p className="mrd-v5note">Read-only: this operation is not open yet.</p> : null}
    </section>
  );
}

interface TokensCardProps {
  items: readonly CredentialItem[];
  readAt: string;
  timeZone?: string;
  /** The credentials read failed or is not back: show unknown, not an empty list. */
  unknown?: boolean;
  /** The credentials came from the sample fixtures. */
  sample?: boolean;
  onOpen: () => void;
}

export function TokensCard({ items, readAt, timeZone, unknown = false, sample = false, onOpen }: TokensCardProps) {
  const urgent = unknown ? [] : attentionCredentials(items, readAt).slice(0, 3);
  const unread = unknown ? [] : unreadCredentials(items);
  // Healthy tokens live in Settings -> Login tokens; only surface on the home page when attention is needed.
  if (!unknown && urgent.length === 0 && unread.length === 0 && !sample) return null;
  return (
    <section className="mrd-v5card mrd-v5tokens" aria-labelledby="mrd-home-tokens">
      <button type="button" className="mrd-v5tokens-head" onClick={onOpen}>
        <h2 id="mrd-home-tokens" className="mrd-v5sec mrd-v5sec-inline">Login tokens</h2>
        {unknown ? <span className="mrd-v5unk" data-unknown="true">{credentialsUnknownLabel()}</span>
          : urgent.length ? <span className="mrd-v5warn">{`${urgent.length} need attention`}</span>
          : unread.length ? <span className="mrd-v5unk">{`${unread.length} unread`}</span>
          : <span>All healthy</span>}
        <span aria-hidden="true">›</span>
      </button>
      {sample ? <p className="mrd-v5sample" data-sample="true">{sampleLabel()}</p> : null}
      {urgent.map(item => {
        const at = item.expiry.status === "known" ? formatZonedTime(item.expiry.at, timeZone) : null;
        const days = item.calendar?.days_remaining ?? null;
        const label = item.phase === "expired" ? "Expired" : days !== null ? `${days} days` : "Needs attention";
        return (
          <button key={item.id} type="button" className="mrd-v5token" onClick={onOpen}>
            <span>{item.label}<small>{item.kind === "flex_token" ? "Annual token" : item.kind === "oauth_refresh" ? "Trading authorisation" : "Access token"}{at ? ` · Expires ${at}` : ""}</small></span>
            <span className={item.phase === "expired" ? "mrd-v5dn" : "mrd-v5warn"}>{label}</span>
          </button>
        );
      })}
    </section>
  );
}

export function selectedTierLabel(id: string | null): string {
  const tier = tierById(id);
  return tier ? tier.en : "—";
}

export { accountName };

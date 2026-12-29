import { useState } from "react";
import type { N1BookRow } from "../contract/n1";
import type { PortfolioReport } from "../contract/portfolio";
import type { DeskTranslate } from "../i18n/index.ts";
import { accountName, RISK_TIERS, strategyDisplayName, tierById, type AccountAdvancedSettings, type RiskTierId } from "./model.ts";
import { moneyText, shareText, wholeDigits } from "./portfolioModel.ts";
import { riskBlockedReason, riskNoticeText, type RiskState } from "./risk.ts";

/** The tier's budget as a fraction: "30%" -> 0.3. The tier list is the only source of the levels. */
export const tierShare = (budget: string) => Number.parseFloat(budget) / 100;

/** The account the setting starts with: the one in the link, else the first that may be changed. */
export function settingAccount(book: readonly N1BookRow[], wanted: string | null, allowed: Readonly<Record<string, boolean>>): N1BookRow | null {
  return book.find(row => row.target_id === wanted) ?? book.find(row => allowed[row.target_id]) ?? book[0] ?? null;
}

function reserveText(settings: AccountAdvancedSettings | undefined, currency: string, hidden: boolean, t: DeskTranslate): string {
  if (!settings) return t("set.detail.unread");
  const { reservedCashRatio: ratio, reservedCashFloor: floor } = settings;
  const parts = [
    ratio.status === "known" && Number.isFinite(Number(ratio.value)) ? shareText(Number(ratio.value)) : null,
    floor.status === "known" && Number(floor.value) > 0 ? moneyText(Number(floor.value), currency, { hidden, digits: 0 }) : null,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : t("set.detail.reserve_default");
}

/** One question: how large a temporary fall is bearable. The answer is shown in money and what follows from it. */
export function LossSetting({ t, book, account, onAccount, risk, mock, report, hidden, onReview }: {
  t: DeskTranslate;
  book: readonly N1BookRow[];
  /** The account chosen here or by a link; null picks a default. */
  account: string | null;
  onAccount: (target: string) => void;
  risk: RiskState;
  mock: boolean;
  report: PortfolioReport | null;
  hidden: boolean;
  onReview: (tier: RiskTierId, target: string) => void;
}) {
  const [draft, setDraft] = useState<{ target: string; tier: RiskTierId } | null>(null);
  const row = settingAccount(book, account, risk.allowed);
  if (!row) return <p className="mrd-small">{t("set.no_accounts")}</p>;
  const target = row.target_id;
  const saved = tierById(risk.saved[target]);
  const chosen = tierById(draft?.target === target ? draft.tier : null) ?? saved;
  const blocked = riskBlockedReason({ mock, target, allowed: risk.allowed, loading: risk.loading });
  const nav = row.nav.status === "unknown" ? null : row.nav;
  const value = nav?.amount ? Number(nav.amount) : null;
  const usable = value !== null && value > 0 && nav ? { value, currency: nav.currency } : null;
  const money = (amount: number) => moneyText(amount, usable?.currency ?? "", { hidden, digits: wholeDigits(amount) });
  const signed = (report?.portfolios ?? []).flatMap(item => item.budget === null ? []
    : [t(item.source === "PAPER" ? "set.signed_paper" : "set.signed_live", { percent: shareText(item.budget) })]);
  const notice = risk.notices[target];
  const changed = chosen !== null && chosen.id !== saved?.id;
  return (
    <div className="mrd-loss-setting">
      {book.length > 1 ? (
        <label className="mrd-field">{t("set.account")}
          <select value={target} onChange={event => { setDraft(null); onAccount(event.target.value); }}>
            {book.map(item => <option key={item.target_id} value={item.target_id}>{accountName(item)}</option>)}
          </select>
        </label>
      ) : null}
      <div className="mrd-choices" role="radiogroup" aria-labelledby="desk-loss-title">
        {RISK_TIERS.map(tier => (
          <label key={tier.id} className="mrd-choice" data-tier={tier.id}>
            <input className="mrd-sr-only" type="radio" name="loss" value={tier.id} checked={chosen?.id === tier.id} disabled={blocked !== null} onChange={() => setDraft({ target, tier: tier.id })} />
            <b>{usable && !hidden ? money(usable.value * tierShare(tier.budget)) : tier.budget}</b>
            <small>{[usable && !hidden ? tier.budget : null, saved?.id === tier.id ? t("set.saved") : null, tier.research ? t("set.research") : null].filter(Boolean).join(", ") || tier.en}</small>
          </label>
        ))}
      </div>
      {!saved && !risk.loading && !blocked ? <p className="mrd-small">{t("set.none_saved")}</p> : null}
      {blocked ? <p className="mrd-small" role="status" data-blocked="true">{blocked}</p> : null}
      {notice ? <p className="mrd-warn" role="status" data-notice="true">{riskNoticeText(notice)}</p> : null}
      {changed ? <button type="button" className="mrd-v5pill mrd-v5solid" disabled={blocked !== null} onClick={() => onReview(chosen.id, target)}>{t("set.review")}</button> : null}
      <p className="mrd-small">{t("set.effect_body")} {signed.length ? t("set.effect_now", { limits: signed.join(", ") }) : t("set.effect_unknown")}</p>
      <details className="mrd-fold">
        <summary>{t("set.means")}</summary>
        {chosen ? (
          <ul className="mrd-means">
            <li>{usable && !hidden
              ? t("set.means_fall", { value: money(usable.value), after: money(usable.value * (1 - tierShare(chosen.budget))) })
              : t("set.means_fall_percent", { after: Math.round(100 * (1 - tierShare(chosen.budget))) })}</li>
            <li>{t("set.means_steps")}</li>
            <li>{t("set.means_plan")}</li>
          </ul>
        ) : null}
        <dl className="mrd-facts">
          <div><dt>{t("set.detail.level")}</dt><dd>{saved ? `${saved.en}, ${saved.budget}` : t("set.detail.unread")}</dd></div>
          <div><dt>{t("set.detail.strategy")}</dt><dd>{row.strategy.status === "known" ? strategyDisplayName(row.strategy.value.profile, row.strategy.value.label) : t("set.detail.unread")}</dd></div>
          <div><dt>{t("set.detail.reserve")}</dt><dd>{reserveText(risk.settings[target], nav?.currency ?? "USD", hidden, t)}</dd></div>
        </dl>
      </details>
    </div>
  );
}

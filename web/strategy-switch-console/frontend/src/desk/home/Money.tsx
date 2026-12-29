import { useRef } from "react";
import { useWidth } from "../components/useWidth.ts";
import type { Holdings, PortfolioSeries } from "../contract/portfolio";
import type { DeskTranslate } from "../i18n/index.ts";
import { lossState, moneyText, percentText, shareText } from "./portfolioModel.ts";

type Group = Holdings["groups"][number];
/** What a fill needs to be explained; "unsplit" is an amount whose parts are not reported. */
type LegendGroup = Pick<Group, "id" | "label" | "value"> & { tone: Group["tone"] | "unsplit" };
const HEIGHT = 350;

/** Groups with something in them, and their sum. Nothing negative can take part in a bar. */
export function barGroups(holdings: Holdings | null | undefined): { groups: Group[]; total: number } | null {
  const groups = holdings?.groups.filter(group => group.value > 0) ?? [];
  return groups.length ? { groups, total: groups.reduce((sum, group) => sum + group.value, 0) } : null;
}

/** What each fill stands for, with its amount where the bar has no room for it. */
export function Legend({ groups, amount }: { groups: readonly LegendGroup[]; amount?: (group: LegendGroup) => string }) {
  return groups.length ? <ul className="mrd-legend">{groups.map(group => <li key={group.id}><i data-tone={group.tone} />{group.label}{amount ? <b>{amount(group)}</b> : null}</li>)}</ul> : null;
}

/** Where the money is, to scale. What is too small for its own text is named below the bar. */
export function HoldingsBar({ holdings, hidden, t }: { holdings: Holdings; hidden: boolean; t: DeskTranslate }) {
  const host = useRef<HTMLDivElement>(null);
  const width = useWidth(host, 354);
  const bar = barGroups(holdings);
  if (!bar) return null;
  const wide = width >= 700;
  const amount = (group: LegendGroup) => hidden ? percentText(group.value / bar.total, false, 0) : moneyText(group.value, holdings.currency, { digits: 0 });
  const blocks = bar.groups.map((group, i) => {
    const text = amount(group);
    const px = (group.value / bar.total) * ((wide ? width : HEIGHT) - 2 * (bar.groups.length - 1));
    // On a wide screen the text needs width, on a phone it needs height.
    const size = wide ? [48, 34, 27, 16].find(item => text.length * item * 0.62 + 24 <= px) : px > 58 ? i ? 21 : 27 : px >= 24 ? 17 : px >= 16 ? 14 : undefined;
    const fits = size !== undefined && (!wide || group.label.length * 7.4 + 14 <= px);
    return { group, text, px, size, fits, row: !wide && px <= 58 };
  });
  const rest = blocks.filter(block => !block.fits);
  return (
    <section className="mrd-money" aria-labelledby="desk-money">
      <h2 id="desk-money">{t("money.title")}</h2>
      <div ref={host}>
        <ul className="mrd-holdings" data-wide={wide || undefined}>
          {blocks.map(({ group, text, px, size, fits, row }) => (
            <li key={group.id} data-tone={group.tone} data-row={row || undefined} data-tight={px < 80 || undefined} style={{ flex: `${group.value} 1 0` }}>
              {fits ? <><b style={{ fontSize: size }}>{text}</b><span>{group.label}</span></> : null}
            </li>
          ))}
        </ul>
      </div>
      <Legend groups={rest.map(block => block.group)} amount={amount} />
    </section>
  );
}

/** How far below the highest value, against the most it may be. In money, or in percent when amounts are hidden. */
export function LossBar({ series, currency, hidden, t }: { series: PortfolioSeries; currency: string; hidden: boolean; t: DeskTranslate }) {
  const loss = lossState(series);
  if (loss.drawdown === null && loss.tone === "unknown") return <p className="mrd-loss-note">{t(loss.does)}</p>;
  const money = !hidden && loss.below !== null;
  const below = loss.drawdown === null ? t("loss.unavailable") : money ? moneyText(loss.below, currency, { digits: 0 }) : percentText(loss.drawdown);
  const most = loss.limit === null ? t("loss.no_limit") : money ? moneyText(loss.most, currency, { digits: 0 }) : shareText(loss.limit);
  const used = loss.used ?? 0;
  // Near the limit the two numbers would meet, so the limit moves up into the heading line.
  const near = used > 0.45;
  return (
    <section className="mrd-loss" data-tone={loss.tone} data-near={near || undefined}>
      <h2><span>{t("loss.title")}</span><span>{t("loss.limit")}{near ? ` ${most}` : ""}</span></h2>
      <div role="meter" aria-label={t("loss.title")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)}
        aria-valuetext={t("loss.meter", { value: below, limit: most })}>
        <i style={{ width: `${used * 100}%` }} />
        <b style={{ left: `${used * 100}%` }}>{below}</b>
        {near ? null : <em>{most}</em>}
      </div>
      {loss.tone === "ok" ? null : <p>{t(loss.does, { limit: loss.limit === null ? "" : shareText(loss.limit) })}</p>}
    </section>
  );
}

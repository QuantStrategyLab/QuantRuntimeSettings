import type { PortfolioReport } from "../contract/portfolio";
import type { DeskTranslate } from "../i18n/index.ts";

const PARTS = ["core", "intraday", "trend"] as const;

/**
 * The parts of the portfolio and whether they run. The server reports accounts for the core portfolio only and
 * has no route to switch a part, so the others say that they are not reported instead of showing a dead switch.
 */
export function Parts({ t, report }: { t: DeskTranslate; report: PortfolioReport | null }) {
  const accounts = (source: "LIVE" | "PAPER") => report?.portfolios.find(item => item.source === source)?.accounts ?? null;
  const live = accounts("LIVE"), paper = accounts("PAPER");
  const where = [live ? t("set.part.live") : null, paper ? t("set.part.paper") : null].filter(Boolean).join(", ");
  const core = where ? t("set.part.on", { where }) : t(live === null || paper === null ? "set.part.unread" : "set.part.off");
  return (
    <ul className="mrd-rows">
      {PARTS.map(part => (
        <li key={part}><div className="mrd-row">
          <span className="mrd-row-main"><b>{t(`set.part.${part}`)}</b><small>{t(`set.part.${part}_note`)}</small></span>
          <span className="mrd-tag" data-unknown={part === "core" ? undefined : "true"}>{part === "core" ? core : t("set.part.unread")}</span>
        </div></li>
      ))}
    </ul>
  );
}

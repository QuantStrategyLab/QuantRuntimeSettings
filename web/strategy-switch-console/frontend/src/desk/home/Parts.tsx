import type { PortfolioReport } from "../contract/portfolio";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import type { IntradayBrief } from "./headlineModel.ts";

const PARTS = ["core", "intraday", "trend"] as const;

/** Only a proven state gets its own word. */
function intradayTag({ phase, shadow }: IntradayBrief): DeskKey {
  if (phase === "loading" || phase === "absent") return "set.part.unread";
  if (phase === "running" || phase === "closing") return shadow ? "set.part.records" : "set.part.on";
  if (phase === "paused") return "set.part.paused";
  return phase === "stopped" ? "set.part.stopped" : "set.part.unknown";
}

/**
 * The parts of the portfolio and whether they run. There is no route to switch a part on, and nothing reports the
 * trend part yet, so it says that instead of showing a dead switch.
 */
export function Parts({ t, report, intraday }: { t: DeskTranslate; report: PortfolioReport | null; intraday: IntradayBrief | null }) {
  const accounts = (source: "LIVE" | "PAPER") => report?.portfolios.find(item => item.source === source)?.accounts ?? null;
  const live = accounts("LIVE"), paper = accounts("PAPER");
  const where = live && paper ? t("set.part.both") : live ? t("set.part.live") : paper ? t("set.part.paper") : null;
  const core = where ? t("set.part.on", { where }) : t(live === null || paper === null ? "set.part.unread" : "set.part.off");
  const boost = intraday ? intradayTag(intraday) : "set.part.unread";
  const tags = { core, intraday: t(boost, { where: t("set.part.paper") }), trend: t("set.part.unread") };
  const proven = { core: true, intraday: boost !== "set.part.unread" && boost !== "set.part.unknown", trend: false };
  return (
    <ul className="mrd-rows">
      {PARTS.map(part => (
        <li key={part} className="mrd-row">
          <b>{t(`set.part.${part}`)}</b>
          <span data-unknown={proven[part] ? undefined : "true"}>{tags[part]}</span>
          <small>{t(`set.part.${part}_note`)}</small>
        </li>
      ))}
    </ul>
  );
}

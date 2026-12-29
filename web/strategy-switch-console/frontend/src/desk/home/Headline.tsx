import type { ReactNode } from "react";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { deskHash } from "../router.ts";
import { whenText } from "./asOf.ts";
import { headlineId, openStopAt, type HeadlineFacts, type HeadlineId } from "./headlineModel.ts";
import { closeText, dayText, moneyText } from "./portfolioModel.ts";

type Action = "check" | "controls" | "retry" | "refresh";
const ACTIONS: Partial<Record<HeadlineId, Action>> = {
  unconfirmed: "check", emergency: "controls", stopping: "check", contract: "retry", unread: "retry", warned: "controls", unknown: "check",
  stopped: "controls", stopped_live: "controls", stopped_paper: "controls", late: "refresh", not_started: "controls",
};
/** While trading may go on against the owner's wish, the way to be sure comes with it. */
const SURE: readonly HeadlineId[] = ["unconfirmed", "emergency", "stopping", "unknown"];
const STOPS: readonly HeadlineId[] = ["unconfirmed", "stopping", "stopped", "stopped_live", "stopped_paper"];

export interface HeadlineProps {
  t: DeskTranslate;
  facts: HeadlineFacts;
  currency: string;
  hidden: boolean;
  sample: ReactNode;
  nowIso?: string;
  timeZone?: string;
  /** Reads every source of the page again. */
  onRefresh: () => void;
}

/** What the system manages, and that practice money is not real. */
function Managed({ t, facts: { series }, currency, hidden, nowIso }: HeadlineProps) {
  const last = series?.points.at(-1);
  if (!series || !last) return null;
  const [before, after] = t(series.source === "PAPER" ? "head.managed_paper" : "head.managed", { close: closeText(last.date, nowIso) }).split("{amount}");
  return <>{before}<b>{hidden ? t("head.hidden") : moneyText(last.value, currency)}</b>{after}{series.start && series.points.length > 1 ? ` ${t("head.since", { date: dayText(series.start) })}` : ""}</>;
}

/** The one thing to press, when this sign-in may press it. */
function Press({ id, facts, t, onRefresh }: Pick<HeadlineProps, "facts" | "t" | "onRefresh"> & { id: HeadlineId }) {
  const action = ACTIONS[id];
  if (!action || (!facts.trading && (action === "controls" || action === "check"))) return null;
  return <p>{action === "controls" ? <a className="mrd-v5pill" href={deskHash("overview", { focus: "controls" })}>{t("head.controls")}</a>
    : <button type="button" className="mrd-v5pill mrd-v5solid" onClick={onRefresh}>{t(`head.${action}`)}</button>}</p>;
}

/** What follows from the state; null when the first sentence says it all. */
function detailText({ facts, nowIso, timeZone, t }: HeadlineProps, id: HeadlineId): string | null {
  const last = facts.series?.points.at(-1)?.date;
  if (id === "late" && last && !facts.series?.current) return t("head.late_day", { date: dayText(last, "weekday") });
  const stopAt = STOPS.includes(id) ? openStopAt(facts) : null;
  const key = `head.${id}_detail${stopAt ? "_at" : ""}` as DeskKey;
  const text = t(key, { time: stopAt ? whenText(stopAt, nowIso, timeZone) : "" });
  return text === key ? null : text;
}

/** The first thing on the page: the state in one sentence, then what it means and the one thing to press. */
export function Headline(props: HeadlineProps) {
  const { t, facts, sample, onRefresh } = props;
  const id = headlineId(facts);
  const text = detailText(props, id);
  const count = facts.todo ?? 0;
  return (
    <header className="mrd-head" data-state={id}>
      <h1>{id === "todo" && count > 1 ? t("head.todo_many", { count }) : t(`head.${id}` as DeskKey)}</h1>
      <div>
        {sample}
        {text === null ? null : <p role={SURE.includes(id) ? "alert" : undefined}>{text}</p>}
        {SURE.includes(id) || id === "loading" ? null : <p><Managed {...props} /></p>}
        <Press id={id} facts={facts} t={t} onRefresh={onRefresh} />
        {SURE.includes(id) ? <p>{t("head.sure")}</p> : null}
        {facts.late && id !== "late" ? <p>{t("refresh.stale")} <button type="button" className="mrd-link" onClick={onRefresh}>{t("refresh.action")}</button></p> : null}
      </div>
    </header>
  );
}

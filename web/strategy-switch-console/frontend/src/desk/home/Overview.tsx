import type { N1BookRow, N1Ribbon } from "../contract/n1";
import type { PortfolioReport, PortfolioSeries } from "../contract/portfolio";
import type { DeskResult } from "../api/endpoints.ts";
import { upcomingRun } from "../components/stateModel.ts";
import type { Loadable } from "../components/useDeskLoad.ts";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { nextText } from "./asOf.ts";
import { Chart, ChartStart } from "./Chart";
import { growth } from "./chartModel.ts";
import { Switch } from "./Display";
import { CaseLoading, Sample } from "./Loading";
import { accountName } from "./model.ts";
import { HoldingsBar, LossBar } from "./Money";
import { dayText, lossState, reportPhase, shownSeries, type ReportPhase } from "./portfolioModel.ts";

/** What stands in for the chart, in plain words. */
function startText(series: PortfolioSeries, phase: ReportPhase, t: DeskTranslate): string {
  if (phase === "first" || phase === "waiting") return t(`start.${phase}`);
  return t(phase === "unread" ? "start.unread" : series.source === "PAPER" ? "start.none_paper" : "start.none");
}

function Result({ series, phase, t }: { series: PortfolioSeries; phase: ReportPhase; t: DeskTranslate }) {
  if (series.points.length < 2) return <ChartStart first={phase === "first" ? series.points[0].date : null} text={startText(series, phase, t)} />;
  const data = growth(series.points);
  return <>
    {phase === "broken" ? <p className="mrd-warn" role="status">{t("result.broken")}</p> : null}
    <Chart growth={data} t={t} />
    <p className="mrd-small">
      {t("result.note")}{data.breaks.length ? ` ${t("chart.gap")}` : ""}
      {data.missing.length ? ` ${t("chart.missing", { names: data.missing.map(id => t(`chart.${id}` as DeskKey)).join(", ") })}` : ""}
    </p>
  </>;
}

/** Facts about the result that few people need. */
function ResultFacts({ series, t }: { series: PortfolioSeries; t: DeskTranslate }) {
  const rows: [string, string][] = [
    [t("facts.start"), series.start ? dayText(series.start, "year") : t("read.unknown")],
    [t("facts.close"), series.as_of ? dayText(series.as_of, "year") : t("read.unknown")],
    [t("facts.version"), t(lossState(series).book)],
    [t("facts.gaps"), String(series.gaps)],
    ...(series.restarts > 0 ? [[t("facts.restarts"), t("facts.restarts_note")] as [string, string]] : []),
  ];
  return (
    <details className="mrd-fold">
      <summary>{t("facts.title")}</summary>
      <dl className="mrd-facts">{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
    </details>
  );
}

/** The next dates the data knows, at most two. */
function NextDates({ ribbon, book, nowIso = "", timeZone, t }: { ribbon: N1Ribbon | null; book: readonly N1BookRow[]; nowIso?: string; timeZone?: string; t: DeskTranslate }) {
  // A partial read may miss an earlier run, so its candidate is not "the next run".
  const run = ribbon && ribbon.next_run.status !== "partial" ? upcomingRun(ribbon.next_run, nowIso) : null;
  const row = run && book.find(item => item.target_id === run.target_id);
  const market = ribbon?.sessions?.find(item => item.market === "US");
  const opens = market?.state === "closed" && market.next_change_at && Date.parse(market.next_change_at) > Date.parse(nowIso) ? market.next_change_at : null;
  const rows: [string, string][] = [
    ...(opens ? [[opens, t("next.opens")] as [string, string]] : []),
    ...(run ? [[run.due_at, row ? t("next.run_for", { name: accountName(row) }) : t("next.run")] as [string, string]] : []),
  ].sort(([a], [b]) => a.localeCompare(b));
  return rows.length ? <dl className="mrd-dates">{rows.map(([at, text]) => <div key={text}><dt>{nextText(at, nowIso, timeZone)}</dt><dd>{text}</dd></div>)}</dl> : null;
}

/** The result, where the money is, how far below the highest value, and what comes next. */
export function Overview({ load, onRetry, wanted, onWanted, hidden, ribbon, book, nowIso, timeZone, t }: {
  load: Loadable<DeskResult<PortfolioReport>>;
  onRetry: () => void;
  wanted: PortfolioSeries["source"] | null;
  onWanted: (source: PortfolioSeries["source"]) => void;
  hidden: boolean;
  ribbon: N1Ribbon | null;
  book: readonly N1BookRow[];
  nowIso?: string;
  timeZone?: string;
  t: DeskTranslate;
}) {
  if (load.state !== "ready") return <CaseLoading t={t} label={t("chart.label")} failed={load.state === "failed"} contract={load.state === "failed" && load.kind === "contract"}
    message={t("report.error")} startedAt={load.state === "loading" ? load.startedAt : undefined} onRetry={onRetry} />;
  const report = load.result.data;
  const { series, choice } = shownSeries(report, wanted);
  const dates = <NextDates ribbon={ribbon} book={book} nowIso={nowIso} timeZone={timeZone} t={t} />;
  if (!series) return <><p role="status">{t("report.absent")}</p>{dates}</>;
  const phase = reportPhase(series);
  return (
    <div className="mrd-result" data-source={series.source} data-phase={phase}>
      <section aria-label={t("chart.label")}>
        {load.result.source === "mock" ? <Sample /> : null}
        {choice ? (
          <Switch label={t("report.switch")} value={series.source} onChange={onWanted} options={[["LIVE", t("report.live")], ["PAPER", t("report.paper")]]} />
        ) : null}
        <Result series={series} phase={phase} t={t} />
      </section>
      {series.holdings ? <HoldingsBar holdings={series.holdings} hidden={hidden} t={t} /> : null}
      {series.points.length ? <LossBar series={series} currency={report.currency} hidden={hidden} t={t} /> : null}
      {dates}
      {series.points.length ? <ResultFacts series={series} t={t} /> : null}
    </div>
  );
}

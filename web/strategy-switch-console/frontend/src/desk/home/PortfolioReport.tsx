import { useState, type ReactNode } from "react";
import type { MixMark, PortfolioReport as Report, PortfolioSeries } from "../contract/portfolio";
import type { DeskResult } from "../api/endpoints.ts";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import type { Loadable } from "../components/useDeskLoad.ts";
import { Chart, type ChartSeries } from "./Chart";
import { CaseLoading } from "./Loading";
import { sampleLabel } from "./model";
import {
  dayText, linePoints, lossState, moneyText, percentText, pointsText, recentBookings, reportPhase, resultRows, shareText, wholeDigits,
  type LineId, type ReportPhase,
} from "./portfolioModel.ts";

type Source = PortfolioSeries["source"];
interface ViewProps { series: PortfolioSeries; currency: string; hidden: boolean; t: DeskTranslate }

const LINES: readonly { id: LineId; color: string; dash?: string }[] = [
  { id: "me", color: "--mrd-p" },
  { id: "mix", color: "--mrd-b4" },
  { id: "qqq", color: "--mrd-b2", dash: "7 4" },
  { id: "spy", color: "--mrd-b1", dash: "2 4" },
];

const toneOf = (value: number | null) => value === null || value === 0 ? undefined : value > 0 ? "mrd-v5up" : "mrd-v5dn";
const lineName = (id: LineId, paper: boolean, t: DeskTranslate) => t(id === "me" && paper ? "chart.portfolio_paper" : id === "me" ? "chart.portfolio" : `chart.${id}`);

function markText(mark: MixMark, kind: "result" | "result.weekly", { currency, hidden, t }: ViewProps, params = {}) {
  const key = `${kind}${kind === "result" ? "." : "_"}${mark.verdict}` as DeskKey;
  return t(key, { ...params, points: pointsText(mark), amount: moneyText(mark.dollars, currency, { hidden, signed: true, digits: wholeDigits(mark.dollars) }) });
}

function Result(props: ViewProps & { phase: ReportPhase }) {
  const { series, currency, hidden, t, phase } = props;
  const last = series.points[series.points.length - 1];
  const start = series.start ? dayText(series.start, true) : "—";
  const mark = last.mark;
  const ratio = last.index === null ? null : last.index - 1;
  // The weekly mark repeats the line above it on the day it is taken.
  const same = (value: MixMark) => mark !== null && value.verdict === mark.verdict && pointsText(value) === pointsText(mark)
    && moneyText(value.dollars, currency, { digits: wholeDigits(value.dollars) }) === moneyText(mark.dollars, currency, { digits: wholeDigits(mark.dollars) });
  return (
    <div className="mrd-v5result">
      <h3>{t(series.source === "PAPER" ? "result.since_paper" : "result.since", { date: start })}</h3>
      {phase === "first" ? <p>{t("result.first", { date: start })}</p> : phase === "broken" ? <>
        <p className="mrd-v5figure mrd-v5unk">{t("result.unavailable")}</p>
        <p>{t("result.broken")}</p>
      </> : <>
        <p className="mrd-v5figure">
          <span className={toneOf(last.earned)}>{moneyText(last.earned, currency, { hidden, signed: true, digits: wholeDigits(last.earned) })}</span>
          <small className={toneOf(ratio)}>{percentText(ratio, true)}</small>
        </p>
        {mark === null ? <p className="mrd-v5unk">{t("result.no_mix")}</p>
          : <p className="mrd-v5verdict" data-verdict={mark.verdict}>{Number(pointsText(mark)) === 0 ? t("result.even") : markText(mark, "result", props)}</p>}
        {series.weekly && same(series.weekly) ? null
          : <p className="mrd-v5note">{series.weekly ? markText(series.weekly, "result.weekly", props, { date: dayText(series.weekly.date) }) : t("result.no_weekly")}</p>}
        <p className="mrd-v5note">{t("result.note")}</p>
      </>}
    </div>
  );
}

function Loss({ series, t }: Pick<ViewProps, "series" | "t">) {
  const loss = lossState(series);
  const down = loss.drawdown === null ? null : percentText(loss.drawdown);
  const limit = loss.limit === null ? null : shareText(loss.limit);
  return (
    <div className="mrd-v5loss" data-tone={loss.tone}>
      <h3>{t("loss.title")}</h3>
      <p className={down === null ? "mrd-v5figure mrd-v5unk" : "mrd-v5figure"}>
        {down === null ? t("loss.unavailable") : Number.parseFloat(down) === 0 ? t("loss.at_peak") : down}
      </p>
      {loss.used !== null && limit && down !== null ? (
        <div className="mrd-v5limit" role="meter" aria-label={t("loss.meter")} aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={Math.round(loss.used * 100)} aria-valuetext={t("loss.meter_value", { percent: down, limit })}>
          <i style={{ width: `${loss.used * 100}%` }} />
        </div>
      ) : null}
      <p className="mrd-v5note">{limit ? t("loss.limit", { percent: limit }) : t("loss.no_limit")}</p>
      <p><b className="mrd-v5level">{t(loss.title)}</b> {t(loss.does, { limit: limit ?? "" })}</p>
      <p className="mrd-v5note">{t(loss.book)}</p>
    </div>
  );
}

function Comparison({ series, currency, hidden, t }: ViewProps) {
  const paper = series.source === "PAPER";
  const weight = series.weight;
  const lines = LINES.map((line): ChartSeries => ({ ...line, label: lineName(line.id, paper, t), points: linePoints(series.points, line.id) }));
  return (
    <div className="mrd-v5compare">
      <h3>{t("chart.title")}</h3>
      <Chart series={lines} ariaLabel={t("chart.label")} hint={t("chart.hint")} emptyText={t("chart.empty")}
        formatDate={iso => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })}
        formatHoverDate={iso => dayText(iso, true)} formatPct={value => percentText(value / 100, true)}
        formatBelow={value => t("chart.below", { percent: percentText(value) })} />
      <table className="mrd-v5table">
        <thead><tr><th scope="col">{t("table.name")}</th><th scope="col">{t("table.earned")}</th><th scope="col">{t("table.return")}</th><th scope="col">{t("table.below")}</th></tr></thead>
        <tbody>
          {resultRows(series).map(row => {
            const line = LINES.find(item => item.id === row.id)!;
            return (
              <tr key={row.id} data-series={row.id}>
                <th scope="row">
                  <svg width="16" height="4" aria-hidden="true"><line x1="0" x2="16" y1="2" y2="2" stroke={`var(${line.color})`} strokeWidth="3" strokeDasharray={line.dash} /></svg>
                  {lineName(row.id, paper, t)}
                  {row.id === "mix" && weight !== null ? <small>{t("chart.mix_detail", { qqq: shareText(weight), bonds: shareText(1 - weight) })}</small> : null}
                </th>
                <td>{moneyText(row.earned, currency, { hidden, signed: true, digits: 0 })}</td>
                <td>{percentText(row.ratio, true)}</td>
                <td>{percentText(row.below)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mrd-v5note">{t("chart.explain")}</p>
    </div>
  );
}

function Booked({ series, session, currency, hidden, t }: ViewProps & { session: string | null }) {
  const rows = recentBookings(series, session);
  const date = session ? dayText(session) : t("booked.last_day");
  const trades = series.pilot.manual_trades;
  const flowsKnown = series.booked !== null && series.booked.flow !== null;
  const today = rows.some(row => row.date === session);
  const money = (value: number) => moneyText(value, currency, { hidden, digits: wholeDigits(value) });
  const notes = [
    flowsKnown ? null : t("booked.flows_unknown", { date }),
    trades ? `${date}: ${trades === 1 ? t("booked.trades_one") : t("booked.trades", { count: trades })}` : null,
    flowsKnown && !today && !trades ? t(trades === null ? "booked.flows_none" : "booked.none", { date }) : null,
    trades === null ? t("booked.trades_unknown") : null,
  ];
  return (
    <div className="mrd-v5booked">
      <h3>{t("booked.title")}</h3>
      <ul>
        {rows.map(row => (
          <li key={row.date}>{dayText(row.date)}: {[
            row.deposit > 0 ? t("booked.deposit", { amount: money(row.deposit) }) : null,
            row.withdrawal > 0 ? t("booked.withdrawal", { amount: money(row.withdrawal) }) : null,
          ].filter(Boolean).join(" · ")}</li>
        ))}
        {notes.map(note => note ? <li key={note}>{note}</li> : null)}
      </ul>
    </div>
  );
}

/** A portfolio without values: what is missing, what happens next, and the practice run when there is one. */
function NotStarted({ series, phase, paper, t, onPaper }: Pick<ViewProps, "series" | "t"> & {
  phase: "unread" | "none" | "waiting"; paper: PortfolioSeries | undefined; onPaper: () => void;
}) {
  const title = phase === "unread" ? "start.unread_title" : series.source === "PAPER" ? "start.paper_title" : "start.live_title";
  const text = phase === "none" && series.source === "PAPER" ? "none_paper" : phase;
  const ratio = paper?.points.at(-1)?.index ?? null;
  return (
    <div className="mrd-v5start">
      <h3>{t(title)}</h3>
      <dl>
        <div><dt>{t("start.missing")}</dt><dd>{t(`start.${text}`)}</dd></div>
        <div><dt>{t("start.next")}</dt><dd>{t(`start.${text}_next`)}</dd></div>
      </dl>
      {series.source === "LIVE" && ratio !== null ? (
        <p className="mrd-v5practice">
          <span>{t("start.paper_line", { result: percentText(ratio - 1, true) })}</span>
          <button type="button" className="mrd-v5pill" onClick={onPaper}>{t("start.paper_open")}</button>
        </p>
      ) : null}
    </div>
  );
}

function Notices({ series, t }: Pick<ViewProps, "series" | "t">): ReactNode {
  const gaps = series.gaps === 1 ? t("report.gap_one") : t("report.gaps", { count: series.gaps });
  return <>
    {!series.current && series.as_of ? <p className="mrd-v5stale" role="status">{t("report.delayed", { date: dayText(series.as_of) })}</p> : null}
    {series.restarts > 0 && series.start ? <p className="mrd-v5note">{t("report.restarted", { date: dayText(series.start, true) })}</p> : null}
    {series.gaps > 0 ? <p className="mrd-v5note">{gaps}</p> : null}
  </>;
}

export function PortfolioReport({ load, onRetry, hidden, t }: {
  load: Loadable<DeskResult<Report>>;
  onRetry: () => void;
  hidden: boolean;
  t: DeskTranslate;
}) {
  const [source, setSource] = useState<Source>("LIVE");
  const paper = source === "PAPER";
  const report = load.state === "ready" ? load.result.data : null;
  const series = report?.portfolios.find(item => item.source === source);
  const name = t(paper ? "report.paper" : "report.live");
  const phase = series ? reportPhase(series) : null;
  const body = () => {
    if (load.state === "loading") return <CaseLoading t={t} label={t("report.title")} startedAt={load.startedAt} onRetry={onRetry} />;
    if (load.state === "failed") return <CaseLoading t={t} label={t("report.title")} failed contract={load.kind === "contract"} message={t("report.error")} onRetry={onRetry} />;
    if (!series || !phase || !report) return <p role="status">{t("report.absent", { name })}</p>;
    if (phase === "unread" || phase === "none" || phase === "waiting") {
      return <NotStarted series={series} phase={phase} paper={report.portfolios.find(item => item.source === "PAPER")} t={t} onPaper={() => setSource("PAPER")} />;
    }
    const view = { series, currency: report.currency, hidden, t };
    return <>
      <Notices series={series} t={t} />
      <div className="mrd-v5pair"><Result {...view} phase={phase} /><Loss series={series} t={t} /></div>
      {phase === "first" ? null : <Comparison {...view} />}
      <Booked {...view} session={paper && series.current ? series.as_of : report.session} />
    </>;
  };
  return (
    <section className="mrd-v5report" aria-labelledby="mrd-home-report" data-source={source}>
      <div className="mrd-v5report-top">
        <h2 id="mrd-home-report" className="mrd-v5sec">{t("report.title")}</h2>
        <div className="mrd-v5seg mrd-v5source" role="group" aria-label={t("report.switch")}>
          {(["LIVE", "PAPER"] as const).map(item => (
            <button key={item} type="button" aria-pressed={source === item} onClick={() => setSource(item)}>{t(item === "PAPER" ? "report.paper" : "report.live")}</button>
          ))}
        </div>
      </div>
      {paper ? <p className="mrd-v5paperband">{t("report.paper_banner")}</p> : null}
      {load.state === "ready" && load.result.source === "mock" ? <p className="mrd-v5sample" data-sample="true">{sampleLabel()}</p> : null}
      {body()}
    </section>
  );
}

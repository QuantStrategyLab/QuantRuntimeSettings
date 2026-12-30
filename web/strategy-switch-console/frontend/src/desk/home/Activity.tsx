import type { AlertDelivery } from "../contract/types";
import type { N1BookRow, N1Overview, N1Ribbon } from "../contract/n1";
import type { PortfolioReport } from "../contract/portfolio";
import type { DeskTranslate } from "../i18n/index.ts";
import { readValue } from "../api/n1.ts";
import { formatZonedHm, formatZonedTime, zoneLabel } from "../format.ts";
import { upcomingRun } from "../components/stateModel.ts";
import { zonedDate } from "./asOf.ts";
import { Sample } from "./Loading";
import { channelName } from "./Connections";
import { accountName, accountRoleBadge, hasRetiredRuntime, resolvedFleetMode, switchRole } from "./model.ts";
import { dayText, moneyText, recentBookings, wholeDigits } from "./portfolioModel.ts";

interface ActivityProps {
  t: DeskTranslate;
  ribbon: N1Ribbon | null;
  totals: N1Overview["totals"] | null;
  book: readonly N1BookRow[];
  delivery: AlertDelivery | null;
  report: PortfolioReport | null;
  hidden: boolean;
  /** The run state came from the sample fixtures. */
  sample: boolean;
  nowIso?: string;
  timeZone?: string;
}

/** Timed events listed at most; the older ones give way. */
const MOST = 10;
const RUN_TEXT = { filled: "act.filled", no_op: "act.no_op", error: "act.error" } as const;

/** One thing that happened: at an instant, or on a market day without a time. */
interface Event { date: string; at: string | null; text: string; failed?: boolean }

/** The newest runs and notifications, latest first. A planned run is no event yet. */
function runs({ t, ribbon, book, delivery, nowIso = "", timeZone }: ActivityProps): Event[] {
  const events = (ribbon ? readValue(ribbon.tape) ?? [] : []).filter(entry => !(Date.parse(entry.at) > Date.parse(nowIso))).map(entry => {
    const row = book.find(item => item.target_id === entry.target_id);
    const known = RUN_TEXT[entry.outcome as keyof typeof RUN_TEXT];
    return { at: entry.at, failed: entry.outcome === "error",
      text: `${row ? accountName(row) : entry.label}: ${t(known ?? (entry.state === "done" ? "act.done" : "act.other"))}` };
  });
  const channel = channelName(delivery) ?? t("act.channel");
  const last = delivery?.last_delivery;
  const sent = last?.at ? [{ at: last.at, failed: last.outcome !== "ok", text: t(last.outcome === "ok" ? "act.sent" : "act.failed", { channel }) }]
    : delivery?.digest?.last_composed_at ? [{ at: delivery.digest.last_composed_at, failed: false, text: t("act.digest", { targets: delivery.digest.targets, runs: delivery.digest.runs }) }] : [];
  return [...events, ...sent].filter(event => Number.isFinite(Date.parse(event.at)))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, MOST).map(event => ({ ...event, date: zonedDate(event.at, timeZone) }));
}

/** What the daily closes noticed: money moved in or out, manual trades, and the start. */
function booked({ t, report, hidden }: ActivityProps): Event[] {
  return (report?.portfolios ?? []).flatMap(series => {
    const money = (value: number) => moneyText(value, report?.currency ?? "", { hidden, digits: wholeDigits(value) });
    const own = (text: string) => series.source === "PAPER" ? t("act.practice", { text }) : text;
    const trades = series.pilot.manual_trades ?? 0;
    const events: Event[] = recentBookings(series, report?.session ?? null, 12).flatMap(({ date, deposit, withdrawal }) => [
      ...(deposit > 0 ? [{ date, at: null, text: own(t("act.deposit", { amount: money(deposit) })) }] : []),
      ...(withdrawal > 0 ? [{ date, at: null, text: own(t("act.withdrawal", { amount: money(withdrawal) })) }] : []),
    ]);
    if (trades && report?.session) events.push({ date: report.session, at: null, text: own(trades === 1 ? t("act.trades_one") : t("act.trades", { count: trades })) });
    if (series.start && series.points.length) events.push({ date: series.start, at: null, text: own(t("act.start", { amount: money(series.points[0].value) })) });
    return events;
  });
}

/** Events per day, newest first. Inside a day the timed ones lead, latest first. */
function byDay(events: readonly Event[]): [string, Event[]][] {
  const days = new Map<string, Event[]>();
  for (const event of [...events].sort((a, b) => b.date.localeCompare(a.date) || Number(a.at === null) - Number(b.at === null))) {
    days.set(event.date, [...(days.get(event.date) ?? []), event]);
  }
  return [...days];
}

function nextRun({ t, ribbon, book, nowIso = "", timeZone }: ActivityProps): string {
  // A partial read may miss an earlier run, so its candidate is not "the next run".
  const next = ribbon && ribbon.next_run.status !== "partial" ? upcomingRun(ribbon.next_run, nowIso) : null;
  if (next) {
    const row = book.find(item => item.target_id === next.target_id);
    return [formatZonedTime(next.due_at, timeZone) ?? "—", row ? accountName(row) : null].filter(Boolean).join(", ");
  }
  const session = ribbon?.sessions?.find(item => item.market === "US");
  if (session?.state !== "closed") return t("act.unknown");
  const opens = session.next_change_at && !(Date.parse(session.next_change_at) <= Date.parse(nowIso)) ? formatZonedTime(session.next_change_at, timeZone) : null;
  return opens ? t("act.next_closed", { time: opens }) : t("act.next_closed_unknown");
}

function runsToday({ t, totals }: ActivityProps): string {
  const read = totals?.runs_today;
  const runs = read && read.status !== "unknown" && read.status !== "stale" ? read.value : null;
  if (!runs || runs.done === null) return t("act.unknown");
  if (read?.status !== "known") return t("act.runs_partial", { done: runs.done });
  return runs.expected === null ? t("act.runs_done", { done: runs.done }) : t("act.runs_of", { done: runs.done, expected: runs.expected });
}

function notifications({ t, delivery, timeZone }: ActivityProps): string {
  if (!delivery) return t("act.unknown");
  if (delivery.source?.read_status === "not_connected") return t("act.alerts_untracked");
  const last = delivery.last_delivery;
  return last?.at ? t(last.outcome === "ok" ? "act.alerts_ok" : "act.alerts_failed", { time: formatZonedTime(last.at, timeZone) ?? "—" }) : t("act.unknown");
}

function roles({ t, book, ribbon }: ActivityProps): string {
  const counts = { managed: 0, paused: 0, observe: 0, retired: 0, unknown: 0, paper: 0 };
  for (const row of book) {
    const kind = accountRoleBadge(row).kind;
    if (hasRetiredRuntime(row) && row.pilot_stop === undefined && kind !== "paper") {
      counts.retired++;
      continue;
    }
    const role = switchRole(row);
    counts[kind === "paper" ? "paper" : row.pilot_stop !== undefined && !role ? "unknown"
      : role === "paused" ? "paused" : role === "snapshot_only" || role === "archived" ? "observe" : kind] += 1;
  }
  const parts = (Object.keys(counts) as (keyof typeof counts)[]).flatMap(key => counts[key] ? [t(`act.role.${key}`, { count: counts[key] })] : []);
  const mode = resolvedFleetMode(ribbon);
  return parts.join(", ") || (mode?.status === "known" ? t(`mode.${mode.value}`) : t("act.unknown"));
}

function differing({ t, totals }: ActivityProps): string {
  const drift = totals?.config_drift;
  if (!drift || drift.status === "unknown") return t(drift?.reason === "source_unavailable" ? "act.detail.unchecked" : "act.unknown");
  const { count } = drift.value;
  if (drift.status === "known" && count !== null) return count > 0 ? String(count) : t("act.detail.none");
  return drift.status === "partial" && count ? t("act.detail.partial", { count }) : t("act.unknown");
}

function Days({ title, days, timeZone }: { title: string; days: readonly [string, Event[]][]; timeZone?: string }) {
  return (
    <section className="mrd-set">
      <h2>{title}</h2>
      <dl className="mrd-days">
        {days.map(([date, events]) => (
          <div key={date}>
            <dt><time dateTime={date}>{dayText(date, "short")}</time></dt>
            <dd>{events.map((event, i) => <p key={i} className={event.failed ? "mrd-warn" : undefined}>{event.text}{event.at ? <small> {formatZonedHm(event.at, timeZone)}</small> : null}</p>)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** What the system did, per day and newest first. What it does next and the technical facts stand around it. */
export function Activity(props: ActivityProps) {
  const { t, ribbon, sample, nowIso, timeZone } = props;
  const days = byDay([...runs(props), ...booked(props)]);
  const weekAgo = zonedDate(new Date((nowIso ? Date.parse(nowIso) : Date.now()) - 7 * 86_400_000).toISOString(), timeZone);
  const week = days.filter(([date]) => date > weekAgo), earlier = days.filter(([date]) => date <= weekAgo);
  const unread = !ribbon || ribbon.tape.status === "unknown";
  const facts = [[t("act.next"), nextRun(props)], [t("act.runs"), runsToday(props)], [t("act.alerts"), notifications(props)], [t("act.detail.fleet"), roles(props)], [t("act.detail.differs"), differing(props)]];
  return <>
    <header className="mrd-head">
      <h1>{t("act.title")}</h1>
      <div>
        {sample ? <Sample /> : null}
        <p>{t("act.times", { zone: zoneLabel(timeZone) })}</p>
        {unread ? <p className="mrd-warn" data-unknown="true">{t("act.recent_unread")}</p> : !days.length ? <p>{t("act.recent_none")}</p> : null}
      </div>
    </header>
    {week.length ? <Days title={t("act.week")} days={week} timeZone={timeZone} /> : null}
    {earlier.length ? <Days title={t("act.earlier")} days={earlier} timeZone={timeZone} /> : null}
    <details className="mrd-fold">
      <summary>{t("act.details")}</summary>
      <dl className="mrd-facts">{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
    </details>
  </>;
}

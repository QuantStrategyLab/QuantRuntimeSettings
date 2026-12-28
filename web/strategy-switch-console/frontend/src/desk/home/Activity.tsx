import type { AlertDelivery } from "../contract/types";
import type { N1BookRow, N1Overview, N1Ribbon } from "../contract/n1";
import type { DeskTranslate } from "../i18n/index.ts";
import { readValue } from "../api/n1.ts";
import { formatZonedHm, formatZonedTime, resolveTimeZone, zoneLabel } from "../format.ts";
import { upcomingRun } from "../components/stateModel.ts";
import { accountName, accountRoleBadge, resolvedFleetMode, sampleLabel, switchRole } from "./model.ts";

interface ActivityProps {
  t: DeskTranslate;
  ribbon: N1Ribbon | null;
  totals: N1Overview["totals"] | null;
  book: readonly N1BookRow[];
  delivery: AlertDelivery | null;
  /** The run state came from the sample fixtures. */
  sample: boolean;
  nowIso?: string;
  timeZone?: string;
}

const RUN_TEXT = { filled: "act.filled", no_op: "act.no_op", error: "act.error" } as const;

/** Runs and notifications, newest first. */
function recent({ t, ribbon, book, delivery }: ActivityProps): { at: string; text: string; tone: "ok" | "attn" }[] {
  const runs = (ribbon ? readValue(ribbon.tape) ?? [] : []).map(entry => {
    const row = book.find(item => item.target_id === entry.target_id);
    const known = RUN_TEXT[entry.outcome as keyof typeof RUN_TEXT];
    return { at: entry.at, tone: entry.outcome === "error" ? "attn" as const : "ok" as const,
      text: `${row ? accountName(row) : entry.label}: ${t(known ?? (entry.state === "done" ? "act.done" : "act.other"))}` };
  });
  const channel = delivery?.channel?.name || t("act.channel");
  const last = delivery?.last_delivery;
  const sent = last?.at ? [{ at: last.at, tone: last.outcome === "ok" ? "ok" as const : "attn" as const, text: t(last.outcome === "ok" ? "act.sent" : "act.failed", { channel }) }]
    : delivery?.digest?.last_composed_at ? [{ at: delivery.digest.last_composed_at, tone: "ok" as const, text: t("act.digest", { targets: delivery.digest.targets, runs: delivery.digest.runs }) }] : [];
  const instant = (iso: string) => Date.parse(iso) || Number.NEGATIVE_INFINITY;
  return [...runs, ...sent].sort((a, b) => instant(b.at) - instant(a.at)).slice(0, 10);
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
  const counts = { managed: 0, paused: 0, observe: 0, unknown: 0, paper: 0 };
  for (const row of book) {
    const kind = accountRoleBadge(row).kind;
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

const Facts = ({ rows }: { rows: readonly (readonly [string, string])[] }) => (
  <dl className="mrd-v5kv">{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
);

/** What the system does and did: the next run, today's runs, notifications and the latest events. */
export function Activity(props: ActivityProps) {
  const { t, ribbon, sample } = props;
  const zone = resolveTimeZone(props.timeZone);
  const items = recent(props);
  const unread = !ribbon || ribbon.tape.status === "unknown";
  return (
    <>
      <section className="mrd-panel" aria-labelledby="desk-now">
        <div className="mrd-panel-head"><h2 id="desk-now">{t("act.now")}</h2></div>
        {sample ? <p className="mrd-v5sample" data-sample="true">{sampleLabel()}</p> : null}
        <Facts rows={[[t("act.next"), nextRun(props)], [t("act.runs"), runsToday(props)], [t("act.alerts"), notifications(props)]]} />
        <details className="mrd-fold">
          <summary>{t("act.details")}</summary>
          <Facts rows={[[t("act.detail.fleet"), roles(props)], [t("act.detail.differs"), differing(props)]]} />
        </details>
      </section>
      <section className="mrd-panel" aria-labelledby="desk-recent">
        <div className="mrd-panel-head"><h2 id="desk-recent">{t("act.recent")}</h2></div>
        {!items.length ? <p className="mrd-v5note" data-unknown={unread ? "true" : undefined}>{t(unread ? "act.recent_unread" : "act.recent_none")}</p> : (
          <ol className="mrd-v5feed">
            {items.map((item, index) => (
              <li key={index}><time dateTime={item.at}>{formatZonedHm(item.at, zone) ?? "—"}</time><span className={item.tone === "attn" ? "mrd-v5warn" : undefined}>{item.text}</span></li>
            ))}
          </ol>
        )}
        <p className="mrd-v5note">{t("acct.times", { zone: zoneLabel(zone) })}</p>
      </section>
    </>
  );
}

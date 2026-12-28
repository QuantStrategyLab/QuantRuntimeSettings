// The pilot conclusion and next step stay visible. Routine evidence folds; an unknown or a problem never does.
import { formatAge, formatAgo } from "../format";
import { explainReason, monitorQuiet, monitorText } from "./pilot-reasons";
import { display, pilotFreshness, type Controls, type Delivery, type PilotRecord, type StatusProps } from "./pilot-status";

type Status = PilotRecord["status"];
type Call = NonNullable<Status["calls"]>[number];
type Decision = Status["decisions"][number];
type Ago = (at: string | null | undefined) => string;

export const approvalSteps = "Approve = add owner-approved once in the GitHub app, then squash merge unchanged after checks pass.";
const resetReminder = "Reset the broker PAPER account. Verify flat positions, cash and net value before capture.";

export function agoFrom(nowIso: string): Ago {
  return at => at && formatAgo((Date.parse(nowIso) - Date.parse(at)) / 1000) || "unknown";
}

const fields = [
  ["working_orders", "Working orders"], ["pilot_working_orders", "Pilot orders"],
  ["pending_reservations", "Pending reservations"], ["unknown_attempts", "Unknown attempts"],
  ["unresolved_attempts", "Unresolved attempts"], ["daily_locked", "Daily lock"],
  ["cumulative_locked", "Cumulative lock"], ["review_required", "Review required"],
  ["lease_state", "Lease"], ["halted", "Halted"],
] as const;
// Open orders and a held lease are normal while the pilot runs.
const routine: readonly string[] = ["working_orders", "pilot_working_orders", "pending_reservations", "lease_state"];

function snapshotRows({ fields: values, reasons }: Status["snapshot"]) {
  return fields.filter(([key]) => Object.hasOwn(values, key)).map(([key, label]) => {
    const value = values[key];
    return { key, label, text: display(value) + (value === null && reasons[key] ? ` (${reasons[key]})` : ""),
      attention: value === null || (!routine.includes(key) && !!value) };
  });
}

export function deliveryProblem(value?: Delivery) {
  return !value || value.failed > 0 || value.overdue > 0
    || (value.pending > 0 && (value.oldest_pending_seconds === null || value.oldest_pending_seconds >= 600));
}

function DeliveryHealth({ value }: { value?: Delivery }) {
  if (!value) return <div>Alert delivery unknown</div>;
  const { pending, failed, oldest_pending_seconds: seconds, overdue } = value;
  const late = overdue > 0 || (seconds !== null && seconds >= 600);
  return <div className={late || failed ? "mrd-pilot-warn" : undefined} role={late ? "alert" : undefined}>
    Alert delivery · {pending} pending · {failed} failed · {overdue} overdue at start
    {pending > 0 && ` · Oldest pending ${formatAge(seconds) ?? "age unknown"}`}
    {late && " · Delivery overdue. Verify alerts independently."}
  </div>;
}

function Heartbeat({ value }: { value: NonNullable<PilotRecord["heartbeat"]> }) {
  return <div>Heartbeat {value.checked_at}<DeliveryHealth value={value.delivery} /></div>;
}

// Anything outside the known quiet outcomes stays visible, so a new outcome cannot hide.
export function callNeedsCheck({ outcome, reasons, orders }: Call) {
  const quiet = ["completed", "busy", "skipped_not_session"].includes(outcome) || (outcome === "blocked" && reasons.length > 0);
  return !quiet || orders.includes("unknown") || reasons.some(code => explainReason(code).owner);
}

/** The newest call and every call to check. Identical calls share one row with a count. */
export function visibleCalls(calls: Call[]) {
  const rows = new Map<string, { call: Call; count: number }>();
  calls.forEach((call, index) => {
    if (index && !callNeedsCheck(call)) return;
    const key = JSON.stringify([call.outcome, call.reasons, call.orders]);
    const row = rows.get(key);
    if (row) row.count += 1;
    else rows.set(key, { call, count: 1 });
  });
  return [...rows.values()];
}

function CallRow({ call, when, count = 1 }: { call: Call; when: string; count?: number }) {
  return <div>
    <time dateTime={call.at}>{when}</time> · {call.outcome.replaceAll("_", " ")} · Orders {call.orders.join(", ")}
    {count > 1 && ` · Same result in ${count} recent calls`}
    {call.reasons.map(code => {
      const { owner, text } = explainReason(code);
      return <div key={code} className={owner ? "mrd-pilot-warn" : undefined}>
        {owner ? "Needs you" : "Retries by itself"} · {text} ({code})
      </div>;
    })}
  </div>;
}

function DecisionRow({ item: { action, result, reason, at }, when }: { item: Decision; when: string }) {
  return <div className={result === "unknown" ? "mrd-pilot-warn" : undefined}>
    {action} · {result} · {reason} · <time dateTime={at}>{when}</time>
    {result === "unknown" && " · Investigate before any retry."}
    {result === "opened" && ` · ${approvalSteps} Check the PR expiry.`}
  </div>;
}

function CurrentState({ record, controls, available, pending, paper, ago }: {
  record: PilotRecord; controls?: Controls; available: boolean; pending: boolean; paper: boolean; ago: Ago;
}) {
  const { current } = record.status;
  if (!available || (paper && !controls)) return <div className="mrd-pilot-warn">
    {!pending && <strong>Current state unknown</strong>}
    <div>{paper && "Permit unknown · "}Jobs unknown · Last evidence {ago(record.status.controls?.as_of ?? record.generated_at)}</div>
  </div>;
  if (!controls) return <div>{current?.permit && `Permit ${current.permit.replaceAll("_", " ")} · `}Scheduler paused · {display(current?.jobs_paused)} · {ago(current?.jobs_at)}</div>;
  return <div className={["may_be_enabled", "unknown"].includes(controls.permit) ? "mrd-pilot-warn" : undefined}>
    <strong>Permit {controls.permit.replaceAll("_", " ")} · Jobs {controls.jobs}</strong>
    {controls.awaiting && <div>Awaiting {controls.awaiting}</div>}
  </div>;
}

function Monitor({ monitor, ago }: { monitor: Status["monitor"]; ago: Ago }) {
  return <div>Monitor {ago(monitor.last_run_at)} · {monitorText(monitor)}</div>;
}

function DecisionSummary({ status: { decisions, decisions_complete }, ago }: { status: Status; ago: Ago }) {
  if (!decisions.length && decisions_complete !== false) return <div>Decision history unavailable or empty</div>;
  return <>
    {decisions_complete === false && <div className="mrd-pilot-warn">Next step · Unknown · Decision history is incomplete.</div>}
    {decisions.map((item, index) => (index === 0 || item.result === "unknown")
      && <DecisionRow key={index} item={item} when={ago(item.at)} />)}
  </>;
}

/** Facts that are wrong or unknown now. Healthy ones appear only in the evidence. */
function Attention({ record, historical, paper, ago }: { record: PilotRecord; historical: boolean; paper: boolean; ago: Ago }) {
  const { snapshot, run, monitor, stop, calls } = record.status;
  const delivery = monitor.delivery ?? record.heartbeat?.delivery;
  const flagged = historical ? [] : snapshotRows(snapshot).filter(row => row.attention);
  return <>
    {flagged.length > 0 && <div className="mrd-pilot-warn">{flagged.map(row => `${row.label}: ${row.text}`).join(" · ")}</div>}
    {deliveryProblem(delivery) && <DeliveryHealth value={delivery} />}
    {monitor.delivery && record.heartbeat?.delivery && deliveryProblem(record.heartbeat.delivery) && <Heartbeat value={record.heartbeat} />}
    {!monitorQuiet(monitor) && <Monitor monitor={monitor} ago={ago} />}
    {!run.registered && <div>Registration at sync · {display(run.registered)}</div>}
    {["stop_unconfirmed", "not_confirmed"].includes(stop.last_result ?? "") && !record.status.stops?.length && <div className="mrd-pilot-warn">Last {stop.last_kind ?? "stop"} · stop unconfirmed · {ago(stop.at)}</div>}
    {calls?.length ? visibleCalls(calls).map(({ call, count }) =>
      <CallRow key={call.at + call.outcome} call={call} count={count} when={`Call ${ago(call.at)}`} />)
      : <div>Call history unavailable or empty. Verify orders independently.</div>}
    {paper && <DecisionSummary status={record.status} ago={ago} />}
  </>;
}

function Evidence({ record, historical, paper, ago }: { record: PilotRecord; historical: boolean; paper: boolean; ago: Ago }) {
  const { snapshot, current, controls, run, approval, monitor, decisions, stop, calls } = record.status;
  const delivery = monitor.delivery ?? record.heartbeat?.delivery;
  return <details className="mrd-pilot-evidence">
    <summary>Evidence and times</summary>
    <div>As of {controls?.as_of ?? record.generated_at} · Source {display(current?.source)} · {display(current?.at)}</div>
    <div>Scheduler read · {display(current?.jobs_at)}</div>
    {!deliveryProblem(delivery) && <DeliveryHealth value={delivery} />}
    {monitor.delivery && record.heartbeat?.delivery && !deliveryProblem(record.heartbeat.delivery) && <Heartbeat value={record.heartbeat} />}
    {monitorQuiet(monitor) && <Monitor monitor={monitor} ago={ago} />}
    {run.registered && <div>Registration at sync · yes</div>}
    <div>Approval valid until · {display(approval.valid_until)}</div>
    <div>Stop history · {display(stop.last_kind)} · {display(stop.at)}</div>
    {!!calls?.length && <><strong>Recent calls ({calls.length})</strong>
      {calls.map((call, index) => <CallRow key={index} call={call} when={call.at} />)}</>}
    {paper && decisions.length > 0 && <><strong>Recent decisions ({decisions.length})</strong>
      {decisions.map((item, index) => <DecisionRow key={index} item={item} when={item.at} />)}</>}
    <strong>{historical ? "Historical snapshot" : "Snapshot"} · {display(snapshot.sampled_at)}</strong>
    <dl>{snapshotRows(snapshot).map(row => <div key={row.key}><dt>{row.label}</dt><dd>{row.text}</dd></div>)}</dl>
  </details>;
}

export function PilotStatus(props: StatusProps & { service: string; available: boolean; pending: boolean }) {
  const { record, nowIso, session, available, pending } = props;
  if (!record) return <p className="mrd-v5note">{record === undefined ? "Reading the trading status…" : "Trading status unknown"}</p>;
  const { snapshot, current, decisions, approval: { days_left: days } } = record.status;
  const ago = agoFrom(nowIso);
  const freshness = pilotFreshness(props);
  const paper = props.service === "paper";
  const controls = available ? record.status.controls : undefined;
  const shared = { record, paper, ago, historical: !available || !current || current.snapshot_historical };
  const resetComplete = controls?.awaiting === "registration"
    && (current?.source === "reset-paper" || decisions.some(item => item.action === "reset-paper" && item.result === "completed"));
  return <div className="mrd-pilot-status">
    <CurrentState {...shared} controls={controls} available={available} pending={pending} />
    {resetComplete && <strong>{resetReminder}</strong>}
    <div>
      {freshness.kind === "read" && freshness.data_status === "stale" && <strong className="mrd-pilot-warn">Stale · </strong>}
      Generated {ago(record.generated_at)} · Sampled {ago(snapshot.sampled_at)}
      {session === "unknown" && " · Session unknown"}
      {" · Approval "}<span className={days !== null && days <= 14 ? "mrd-pilot-warn" : undefined}>
        {days === null ? "unknown" : days < 0 ? "Expired" : `${days} day${days === 1 ? "" : "s"} left`}
      </span>
    </div>
    <Attention {...shared} />
    <Evidence {...shared} />
  </div>;
}

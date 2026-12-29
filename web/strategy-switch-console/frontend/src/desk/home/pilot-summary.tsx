// Each part gets one plain sentence. Whatever needs a person stays in sight; the evidence behind it folds.
import type { ReactNode } from "react";
import { formatAge, formatAgo } from "../format";
import type { ProgramBrief } from "./headlineModel.ts";
import { explainReason, monitorText } from "./pilot-reasons";
import {
  display, pilotFreshness, pilotNotStarted, sampleFields,
  type CardProps, type Controls, type Delivery, type Operations, type PilotRecord, type StopReceipt, type StopResult, type StopState,
} from "./pilot-status";

type Status = PilotRecord["status"];
type Call = NonNullable<Status["calls"]>[number];
type Decision = Status["decisions"][number];
type Ago = (at: string | null | undefined) => string;
export type StopRow = { stop: StopReceipt; result?: StopResult; historical: boolean };
export type Facts = Pick<CardProps, "service" | "record" | "ops" | "nowIso" | "session" | "unreported"> & {
  available: boolean; pending: boolean; state: StopState | null; controls?: Controls;
};

export const approvalSteps = "Approve = add owner-approved once in the GitHub app, then squash merge unchanged after checks pass.";
const resetReminder = "Reset the broker PAPER account. Verify flat positions, cash and net value before capture.";
const REQUESTS: Record<string, string> = { resume: "resume", "reset-paper": "reset", register: "registration", "register-capture": "registration" };

export function agoFrom(nowIso: string): Ago {
  return at => at && formatAgo((Date.parse(nowIso) - Date.parse(at)) / 1000) || "at an unknown time";
}

/** The time of a request sent from this page. It can be ahead of the page's clock, which moves in steps. */
export const sentFrom = (nowIso: string, at: string) => Date.parse(at) > Date.parse(nowIso) ? "just now" : agoFrom(nowIso)(at);

const fields = [
  ["working_orders", "Working orders"], ["pilot_working_orders", "Pilot orders"],
  ["pending_reservations", "Pending reservations"], ["unknown_attempts", "Unknown attempts"],
  ["unresolved_attempts", "Unresolved attempts"], ["daily_locked", "Daily lock"],
  ["cumulative_locked", "Cumulative lock"], ["review_required", "Review required"],
  ["lease_state", "Lease"], ["halted", "Halted"],
] as const;

const many = (count: number, one: string, more: string) => count === 1 ? `1 ${one}` : `${count} ${more}`;
const CHECK_ORDERS = "Check open orders in the broker app.";

function snapshotWarnings({ fields: values }: Status["snapshot"], unknown: Set<string>) {
  if (fields.some(([key]) => values[key] === null)) unknown.add("parts of the account records");
  const attempts = Math.max(Number(values.unknown_attempts ?? 0), Number(values.unresolved_attempts ?? 0));
  return [
    values.cumulative_locked && "The total loss limit was reached. The system does not buy.",
    values.daily_locked && "The daily loss limit was reached. The system does not buy until this clears.",
    values.halted && "The central stop is on, so no orders are sent.",
    values.review_required && "The records need a review before trading goes on. Check orders and positions in the broker app.",
    attempts > 0 && `${many(attempts, "order has", "orders have")} no confirmed result. ${CHECK_ORDERS}`,
  ];
}

export function deliveryProblem(value?: Delivery) {
  return !value || value.failed > 0 || value.overdue > 0
    || (value.pending > 0 && (value.oldest_pending_seconds === null || value.oldest_pending_seconds >= 600));
}

function deliveryWarning(value: Delivery | undefined, unknown: Set<string>) {
  if (!value) { unknown.add("whether alerts reach you"); return null; }
  if (!deliveryProblem(value)) return null;
  if (value.overdue > 0 || Number(value.oldest_pending_seconds) >= 600) return "Alerts are overdue, so a warning may not reach you. Check Telegram and the broker app yourself.";
  if (value.failed > 0) return `${many(value.failed, "alert", "alerts")} could not be delivered. Check Telegram and the broker app yourself.`;
  unknown.add("how long alerts have been waiting");
  return null;
}

function monitorWarnings(monitor: Status["monitor"], unknown: Set<string>) {
  const { counter_state, missing_calls: missing, failed_calls: failed, alerts_today: alerts } = monitor;
  if (counter_state === "not_checked") return [];
  if (counter_state !== "checked") { unknown.add("today's runs"); return []; }
  return [
    missing && `${many(missing, "planned run", "planned runs")} did not happen today. Check today's orders in the broker app.`,
    failed && `${many(failed, "run", "runs")} failed today. Check today's orders in the broker app.`,
    alerts && `${many(alerts, "alert was", "alerts were")} raised today. Read them in Telegram.`,
  ];
}

// Anything outside the known quiet outcomes stays visible, so a new outcome cannot hide.
export function callNeedsCheck({ outcome, reasons, orders }: Call) {
  const quiet = ["completed", "busy", "skipped_not_session"].includes(outcome) || (outcome === "blocked" && reasons.length > 0);
  return !quiet || orders.includes("unknown") || reasons.some(code => explainReason(code).owner);
}

/** One text per kind of problem in the recent runs, with the newest time and how often it came. */
function callWarnings(calls: Call[], ago: Ago) {
  const seen = new Map<string, { at: string; count: number }>();
  for (const call of calls.filter(callNeedsCheck)) {
    const texts = call.reasons.map(explainReason).filter(reason => reason.owner).map(reason => reason.text);
    if (call.orders.includes("unknown")) texts.push(`A run could not confirm what happened to an order. ${CHECK_ORDERS}`);
    if (!texts.length) texts.push("A run ended with a problem. Check today's orders in the broker app.");
    for (const text of texts) seen.set(text, { at: seen.get(text)?.at ?? call.at, count: (seen.get(text)?.count ?? 0) + 1 });
  }
  return [...seen].map(([text, { at, count }]) => `${text} (${ago(at)}${count > 1 ? `, ${count} times` : ""})`);
}

function decisionWarnings({ decisions, decisions_complete }: Status) {
  return [
    decisions_complete === false && "The list of requests is incomplete, so the next step is not known. Look in the GitHub Telegram bot before you ask for anything again.",
    ...decisions.map(({ action, result }, index) => {
      const name = REQUESTS[action] ?? "last";
      if (result === "unknown") return `The result of the ${name} request is not known. Check it on GitHub before you ask again.`;
      return result === "opened" && index === 0 && `The ${name} request waits for your approval. Open the card in the GitHub Telegram bot before it expires.`;
    }),
  ];
}

function approvalWarning(days: number | null, unknown: Set<string>) {
  if (days === null) { unknown.add("how long the trading approval lasts"); return null; }
  if (days < 0) return "The trading approval has expired. Renew it before trading can go on.";
  return days <= 14 && (days === 0 ? "The trading approval ends today. Renew it now." : `The trading approval ends in ${many(days, "day", "days")}. Renew it before then.`);
}

/** Everything wrong or unknown now, each with what to do about it. */
export function pilotWarnings(facts: Facts): string[] {
  const { record, service, available, pending, controls, nowIso, ops, state } = facts;
  const newer = pending && state !== "stop_sent" && "A newer request is still being processed. Treat trading as possibly on until it is confirmed.";
  if (!record) return newer ? [newer] : [];
  const { snapshot, current, monitor, approval, run, stop, stops, calls } = record.status;
  const ago = agoFrom(nowIso);
  const unknown = new Set<string>();
  const historical = !available || !current || current.snapshot_historical;
  const delivery = monitor.delivery ?? record.heartbeat?.delivery;
  const freshness = pilotFreshness(facts);
  const age = !pending && freshness.kind === "read" && freshness.data_status === "stale" ? formatAge(freshness.age_seconds) ?? "of unknown age" : null;
  const warnings = [
    newer,
    age && `The data is old (${age}). Refresh the status. If it stays old, check the broker app.`,
    controls?.open_emergency && "The emergency stop is still open. Run Cancel All in the broker app and confirm it here.",
    controls?.zero_check_pending && "It is not proven yet that no order is open. Check open orders in the broker app.",
    ...(historical ? [] : snapshotWarnings(snapshot, unknown)),
    ["stop_unconfirmed", "not_confirmed"].includes(stop.last_result ?? "") && !stops?.length
      && `The last ${stop.last_kind === "emergency" ? "emergency stop" : "stop"} is not confirmed (${ago(stop.at)}). Check the broker app.`,
    ...callWarnings(calls ?? [], ago),
    ...(service === "paper" ? decisionWarnings(record.status) : []),
    approvalWarning(approval.days_left, unknown),
    deliveryWarning(delivery, unknown),
    monitor.delivery && record.heartbeat?.delivery && deliveryWarning(record.heartbeat.delivery, unknown),
    ...monitorWarnings(monitor, unknown),
  ];
  if (run.registered === null) unknown.add("the registration");
  if (!calls?.length) unknown.add("recent runs");
  if (service === "live" && ops && ops.runtime === null) unknown.add("the server's stop switch");
  if (unknown.size) warnings.push(`Could not be checked: ${[...unknown].join(", ")}. Check the broker app if you need to be sure.`);
  return [...new Set(warnings.filter(text => typeof text === "string"))];
}

/** Next steps and quiet facts: worth reading, but nothing is wrong. */
export function pilotNotes({ record, controls, state }: Facts): string[] {
  if (!record) return [];
  const { current, decisions, run, monitor } = record.status;
  const resetDone = controls?.awaiting === "registration"
    && (current?.source === "reset-paper" || decisions.some(item => item.action === "reset-paper" && item.result === "completed"));
  return [
    resetDone && resetReminder,
    !resetDone && (controls?.awaiting === "registration" || run.registered === false) && "Trading is not registered yet.",
    (state === "stopped" || controls?.permit === "disabled") && decisions[0]?.result === "refused" && `The last ${REQUESTS[decisions[0].action] ?? ""} request was refused.`,
    monitor.counter_state === "not_checked" && "No run was due today, so none was checked.",
  ].filter(text => typeof text === "string");
}

const STOPS: Record<StopState, string> = {
  stop_sent: "Stopping, not finished yet. Treat trading as possibly on until it is confirmed.",
  draining: "Stopping, not finished yet. An order that was already sent can still go through.",
  stopped: "Stopped.",
  not_confirmed: "Stop not confirmed. Act now: check the broker app, send a new stop here, or use the backup stop on GitHub.",
};

export type Sentence = { text: string; tone: "good" | "quiet" | "warn" | "block" };

/** On or off, but only when the permission, the planned runs and the server's switch all say so. */
function pilotPower({ record, ops, service, available, controls }: Facts): "on" | "off" | null {
  if (!available) return null;
  const { current } = record?.status ?? {};
  if (service === "paper") {
    return controls?.permit === "enabled" && controls.jobs === "enabled" ? "on" : controls?.permit === "disabled" && controls.jobs === "paused" ? "off" : null;
  }
  if (current?.permit === "enabled" && current.jobs_paused === false && ops?.runtime?.enabled === true) return "on";
  return current?.permit === "disabled" && current.jobs_paused === true && ops?.runtime?.enabled !== true ? "off" : null;
}

/** No practice run was approved at the last report, and nobody asked for anything since. Real money needs current evidence. */
function practiceNotStarted({ service, record, pending }: Facts): boolean {
  return service === "paper" && !pending && record?.status.run.registered === false;
}

/** The same evidence as one word for the headline of the page. */
export function programState(facts: Facts, warned: boolean): ProgramBrief["state"] {
  const { record, controls, state } = facts;
  if (state === "not_confirmed") return "unconfirmed";
  // Also from an older report: only newer evidence closes an emergency.
  const steps = record?.status.controls;
  if (steps?.open_emergency || steps?.zero_check_pending) return "emergency";
  if (state) return state === "stopped" ? "stopped" : "stopping";
  if (record === undefined) return "loading";
  if (!facts.pending && pilotNotStarted(facts)) return "not_started";
  const power = pilotPower(facts);
  if (power !== "on" && practiceNotStarted(facts)) return "not_started";
  if (power === "off") return controls?.awaiting === "registration" || record?.status.run.registered === false ? "not_started" : "stopped";
  return power === "on" ? warned ? "warned" : "running" : "unknown";
}

/** One sentence. Only complete, current and matching evidence may say that trading is on or off. */
export function pilotSentence(facts: Facts, warned: boolean): Sentence {
  const { record, ops, state } = facts;
  if (state) {
    const kind = ops?.stops[0]?.kind ?? record?.status.stops?.[0]?.kind;
    return { text: state === "stopped" && kind === "pause" ? "Paused." : STOPS[state], tone: state === "stopped" ? "quiet" : state === "not_confirmed" ? "block" : "warn" };
  }
  if (record === undefined) return { text: "Reading the trading status…", tone: "quiet" };
  if (!facts.pending && pilotNotStarted(facts)) return { text: "Not started yet. No trading program has ever reported here.", tone: "quiet" };
  const power = pilotPower(facts);
  if (power !== "on" && practiceNotStarted(facts)) return { text: "Not started yet.", tone: "quiet" };
  if (power === "on") return warned ? { text: "Running, but something needs a look.", tone: "warn" } : { text: "Running normally.", tone: "good" };
  if (power === "off") return { text: "Paused.", tone: "quiet" };
  return { text: "State unknown. It may still be trading.", tone: "warn" };
}

/** The sentence of one part and when it was last checked. */
export function Now({ text, tone, checked }: Sentence & { checked?: string | null }) {
  return <div className="mrd-pilot-now" data-tone={tone} role={tone === "block" ? "alert" : "status"}>
    <strong>{text}</strong>{checked && <small>{checked}</small>}
  </div>;
}

export function Warnings({ texts }: { texts: string[] }) {
  return texts.length ? <ul className="mrd-pilot-warns">{texts.map(text => <li key={text}>{text}</li>)}</ul> : null;
}

function DeliveryHealth({ value }: { value?: Delivery }) {
  if (!value) return <div>Alert delivery unknown</div>;
  return <div>
    Alert delivery: {value.pending} pending, {value.failed} failed, {value.overdue} overdue at start
    {value.pending > 0 && `, Oldest pending ${formatAge(value.oldest_pending_seconds) ?? "age unknown"}`}
  </div>;
}

function CallRow({ call }: { call: Call }) {
  return <div>
    <time dateTime={call.at}>{call.at}</time>, {call.outcome.replaceAll("_", " ")}, Orders {call.orders.join(", ")}
    {call.reasons.map(code => {
      const { owner, text } = explainReason(code);
      return <div key={code}>{owner ? "Needs you" : "Retries by itself"}, {text} ({code})</div>;
    })}
  </div>;
}

function DecisionRow({ item: { action, result, reason, at } }: { item: Decision }) {
  return <div>{action}, {result}, {reason}, <time dateTime={at}>{at}</time></div>;
}

function readback({ permit_disabled, jobs_paused }: StopResult) {
  return `Permit disabled ${display(permit_disabled)}, Jobs paused ${display(jobs_paused)}`;
}

function StopEvidence({ row: { stop, result, historical } }: { row: StopRow }) {
  const { requested_at, confirmed_at, check, kind, phase } = stop;
  const evidence = result?.check;
  return <div>
    <strong>{kind === "emergency" ? "Emergency stop" : "Pause"}, Relay {phase === "rejected" ? "refused" : phase}{historical && ", History"}</strong>
    <div>Requested {requested_at}{confirmed_at && `, Cancel All confirmed ${confirmed_at}`}</div>
    {check && <div>Zero check: Relay {check.phase === "rejected" ? "refused" : check.phase}, {check.requested_at}</div>}
    {result && <div>Readback {result.at}, {readback(result)}</div>}
    {evidence && <div>
      {!evidence.check_id ? "Automatic samples" : evidence.check_id === check?.request_id ? "Requested samples" : "Other check, historical"}
      {evidence.samples.map((sample, index) => <div key={index}>Sample {index + 1}, {sample.sampled_at}
        <dl>{sampleFields.map(key => <div key={key}><dt>{key.replaceAll("_", " ")}</dt>
          <dd>{display(sample[key])}, {sample.reasons[key] ?? "no reason"}</dd></div>)}</dl>
      </div>)}
    </div>}
  </div>;
}

function Requests({ ops, stops }: { ops?: Operations; stops: StopRow[] }) {
  return <>
    {stops.map(row => <StopEvidence key={row.stop.request_id} row={row} />)}
    {ops && !ops.complete && <div>Recent stops only, Older requests omitted</div>}
    {!!ops?.decisions?.length && <div>
      <strong>Recent decision requests ({ops.decisions.length})</strong>
      {ops.decisions.map(row => <div key={row.request_id}>{row.operation}, Relay {row.phase === "rejected" ? "refused" : row.phase}, {row.requested_at}</div>)}
      {approvalSteps} Check PR expiry (up to 24 hours, or session close for registration).
    </div>}
  </>;
}

/** The technical evidence, unchanged in content, for whoever has to look closer. */
export function PilotDetails({ stops, children, ...facts }: Facts & { stops: StopRow[]; children?: ReactNode }) {
  const { record, ops, service, available, controls, session } = facts;
  if (!record) return ops?.stops.length || ops?.decisions?.length ? <details className="mrd-pilot-evidence mrd-pilot-status">
    <summary>Details</summary><Requests ops={ops} stops={stops} />
  </details> : null;
  const { snapshot, current, run, approval, monitor, decisions, stop, calls } = record.status;
  const delivery = monitor.delivery ?? record.heartbeat?.delivery;
  const historical = !available || !current || current.snapshot_historical;
  return <details className="mrd-pilot-evidence mrd-pilot-status">
    <summary>Details</summary>
    {service === "paper" ? <div>Permit {(controls?.permit ?? "unknown").replaceAll("_", " ")}, Jobs {controls?.jobs ?? "unknown"}{controls?.awaiting && `, Awaiting ${controls.awaiting}`}</div>
      : <div>Permit {(available && current?.permit || "unknown").replaceAll("_", " ")}, Scheduler paused {display(available ? current?.jobs_paused : null)}</div>}
    <div>As of {record.status.controls?.as_of ?? record.generated_at}, Source {display(current?.source)}, {display(current?.at)}</div>
    <div>Generated {record.generated_at}, Sampled {display(snapshot.sampled_at)}, Scheduler read {display(current?.jobs_at)}{session === "unknown" && ", Session unknown"}</div>
    <DeliveryHealth value={delivery} />
    {record.heartbeat && <div>Heartbeat {record.heartbeat.checked_at}{monitor.delivery && record.heartbeat.delivery && <DeliveryHealth value={record.heartbeat.delivery} />}</div>}
    <div>Monitor {monitor.last_run_at}, {monitorText(monitor)}</div>
    <div>Registration at sync: {display(run.registered)}</div>
    <div>Approval valid until: {display(approval.valid_until)}</div>
    <div>Stop history: {display(stop.last_kind)}, {display(stop.last_result)}, {display(stop.at)}</div>
    {controls?.open_emergency && !controls.zero_check_pending && <div>No pending zero check reported by QIO.</div>}
    <Requests ops={ops} stops={stops} />
    <strong>Recent calls ({calls?.length ?? 0})</strong>
    {calls?.length ? calls.map((call, index) => <CallRow key={index} call={call} />) : <div>Call history unavailable or empty</div>}
    {service === "paper" && <><strong>Recent decisions ({decisions.length})</strong>
      {decisions.length ? decisions.map((item, index) => <DecisionRow key={index} item={item} />) : <div>Decision history unavailable or empty</div>}</>}
    <strong>{historical ? "Historical snapshot" : "Snapshot"}: {display(snapshot.sampled_at)}</strong>
    <dl>{fields.filter(([key]) => Object.hasOwn(snapshot.fields, key)).map(([key, label]) => <div key={key}><dt>{label}</dt>
      <dd>{display(snapshot.fields[key])}{snapshot.fields[key] === null && snapshot.reasons[key] && ` (${snapshot.reasons[key]})`}</dd></div>)}</dl>
    {children}
  </details>;
}

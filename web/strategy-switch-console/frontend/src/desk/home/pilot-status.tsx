import { useEffect, useState } from "react";
import { pilotObservation, pilotTimestamp, validPilotRecord } from "../../../../contracts/pilot-status.js";
import { getJson } from "../../api/client";
import type { FreshnessChipState } from "../components/stateModel.ts";
import type { MarketSessionState } from "../contract/types";
import { formatAge, formatAgo } from "../format";
import { explainReason } from "./pilot-reasons";

export type Service = "paper" | "live";
export type Receipt = {
  request_id: string;
  requested_at: string;
  kind: "pause" | "emergency";
  operation: "stop" | "zero-check" | "open-resume" | "reset-paper" | "register-capture" | "reconcile-reset";
  phase: "reserved" | "accepted" | "unknown" | "rejected";
  workflow_run_id: string | null;
};
export type StopReceipt = Receipt & { confirmed_at: string | null; check: Receipt | null };
type Operations = {
  stops: StopReceipt[];
  complete: boolean;
  latest_request_at: string | null;
  decisions?: Receipt[];
};
type Delivery = { pending: number; failed: number; oldest_pending_seconds: number | null; overdue: number };
export const sampleFields = ["working_orders", "pilot_working_orders", "pending_reservations"] as const;
type Field = typeof sampleFields[number];
type Sample = Record<Field, number | null> & { sampled_at: string; reasons: Record<Field, string | null> };
export type StopResult = {
  request_id: string; kind: string; result: string; at: string;
  permit_disabled: true | null; permit_generation: string | null; jobs_paused: boolean | null;
  check: { check_id: string | null; samples: Sample[] } | null;
};
export type Controls = {
  as_of: string;
  permit: "enabled" | "disabled" | "may_be_enabled" | "unknown";
  jobs: "paused" | "enabled" | "mixed" | "unknown";
  resume_allowed: boolean;
  reset_allowed: boolean;
  reconcile_reset_allowed: boolean;
  cancel_all_required: boolean;
  open_emergency: boolean;
  zero_check_pending: boolean;
  awaiting: "registration" | "resume" | "reset" | "reconcile" | null;
};
type PilotRecord = {
  generated_at: string;
  heartbeat?: { checked_at: string; delivery?: Delivery };
  status: {
    controls?: Controls;
    snapshot: {
      sampled_at: string | null;
      fields: Record<string, boolean | number | string | null>;
      reasons: Record<string, string>;
    };
    run: { registered: boolean | null; awaiting: string | null };
    approval: { valid_until: string | null; days_left: number | null };
    monitor: { last_run_at: string; missing_calls: number; failed_calls: number; alerts_today: number;
      counter_state?: string; delivery?: Delivery };
    decisions: { at: string; action: string; result: string; reason: string }[];
    stop: { last_kind: string | null; last_result: string | null; at: string | null };
    stops?: StopResult[];
    current?: { source: string | null; at: string | null; permit: string | null; jobs_paused: boolean | null;
      jobs_at: string | null; snapshot_historical: boolean };
    calls?: { at: string; outcome: string; reasons: string[]; orders: string[] }[];
  };
};
type PilotRead = {
  services: Record<Service, PilotRecord | null>;
  ops?: Record<Service, Operations> | null;
  stop_repository?: string | null;
};
export type StatusProps = { record: PilotRecord | null | undefined; nowIso: string; session: MarketSessionState; ops?: Operations };
export type CardProps = StatusProps & { service: Service; repository?: string | null; reload: () => void };

const id = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
function validReceipt(row: Receipt) {
  return row && id(row.request_id) && pilotTimestamp(row.requested_at) && ["emergency", "pause"].includes(row.kind)
    && (row.phase === "accepted" ? typeof row.workflow_run_id === "string" && /^[1-9][0-9]*$/.test(row.workflow_run_id)
      : ["reserved", "rejected", "unknown"].includes(row.phase) && row.workflow_run_id === null);
}

function validOps(ops: Operations, service: Service) {
  return Array.isArray(ops?.stops) && ops.stops.length <= 4 && typeof ops.complete === "boolean"
    && (ops.latest_request_at === null || pilotTimestamp(ops.latest_request_at))
    && ops.stops.every(stop => validReceipt(stop) && stop.operation === "stop"
      && (stop.confirmed_at === null || pilotTimestamp(stop.confirmed_at))
      && (stop.check === null || (validReceipt(stop.check) && stop.check.operation === "zero-check")))
    && (service === "live" || (Array.isArray(ops.decisions) && ops.decisions.length <= 5 && ops.decisions.every(row =>
        validReceipt(row) && ["open-resume", "reset-paper", "register-capture", "reconcile-reset"].includes(row.operation))));
}

export function usePilotStatus(refreshToken: number) {
  const [read, setRead] = useState<PilotRead>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    let timer: number;
    async function load() {
      const next: PilotRead = { services: { paper: null, live: null } };
      try {
        const result = await getJson<PilotRead & { ok: boolean; schema_version: string }>("/api/desk/pilot/status");
        if (result.ok === true && result.schema_version === "qsl.desk.pilot_status.v1") {
          for (const service of ["paper", "live"] as const) {
            const record = result.services[service];
            if (validPilotRecord(service, record)) next.services[service] = record;
          }
          if (result.ops && validOps(result.ops.paper, "paper") && validOps(result.ops.live, "live")) next.ops = result.ops;
          if (typeof result.stop_repository === "string" && /^[\w-]+\/[\w-][\w.-]*$/.test(result.stop_repository)) {
            next.stop_repository = result.stop_repository;
          }
        }
      } catch {
        // Drop old observations on a failed read. Never retry a command from a poll.
      }
      if (active) {
        setRead(previous => ({ stop_repository: previous?.stop_repository, ...next }));
        timer = window.setTimeout(load, 60_000);
      }
    }
    void load();
    return () => { active = false; window.clearTimeout(timer); };
  }, [refreshToken, revision]);
  return { read, reload: () => setRevision(value => value + 1) };
}

export function pilotFreshness({ record, nowIso, session, ops }: StatusProps): FreshnessChipState {
  if (record === undefined) return { kind: "loading" };
  // No record can mean not deployed, never synced or a failed read. None of these is healthy, so the
  // top bar turns unknown; with a stop on file the missing evidence blocks.
  if (!record) return ops?.stops?.length
    ? { kind: "read", data_status: "unavailable", age_seconds: null } : { kind: "failed", source: "pilot" };
  const age = (at: string) => Math.floor((Date.parse(nowIso) - Date.parse(at)) / 1000);
  const { monitor, snapshot, current } = record.status;
  const syncAge = Math.max(age(record.generated_at), age(monitor.last_run_at));
  const observation = pilotObservation(record, ops?.latest_request_at, nowIso);
  const age_seconds = session === "open" && snapshot.sampled_at && !current?.snapshot_historical
    ? Math.max(syncAge, age(snapshot.sampled_at)) : syncAge;
  const stale = observation.pending || observation.stale || age_seconds > 900;
  return { kind: "read", data_status: stale ? "stale" : "ready", age_seconds };
}

const fields = [
  ["working_orders", "Working orders"], ["pilot_working_orders", "Pilot orders"],
  ["pending_reservations", "Pending reservations"], ["unknown_attempts", "Unknown attempts"],
  ["unresolved_attempts", "Unresolved attempts"], ["daily_locked", "Daily lock"],
  ["cumulative_locked", "Cumulative lock"], ["review_required", "Review required"],
  ["lease_state", "Lease"], ["halted", "Halted"],
];

export function display(value: boolean | number | string | null | undefined) {
  if (typeof value === "boolean") return value ? "yes" : "no";
  return value ?? "unknown";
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

export const approvalSteps = "Approve = add owner-approved once in the GitHub app, then squash merge unchanged after checks pass.";
export const resetReminder = "Reset the broker PAPER account. Verify flat positions, cash and net value before capture.";

export function PilotStatus(props: StatusProps & { available: boolean; pending: boolean }) {
  const { record, nowIso, session } = props;
  if (!record) return <p className="mrd-v5note">{record === undefined ? "Loading pilot status…" : "Pilot status unknown"}</p>;
  const { snapshot, current, run, approval, monitor, decisions, stop, calls } = record.status;
  const ago = (at: string | null) => at && formatAgo((Date.parse(nowIso) - Date.parse(at)) / 1000) || "unknown";
  const freshness = pilotFreshness(props);
  const days = approval.days_left;
  const paper = Object.hasOwn(snapshot.fields, "permit_enabled");
  const controls = props.available ? record.status.controls : undefined;
  const historical = !props.available || current?.snapshot_historical || !current;
  const resetComplete = controls?.awaiting === "registration"
    && (current?.source === "reset-paper" || decisions.some(item => item.action === "reset-paper" && item.result === "completed"));
  return <div className="mrd-pilot-status">
    <div>
      {freshness.kind === "read" && freshness.data_status === "stale" && <strong className="mrd-pilot-warn">Stale · </strong>}
      Generated {ago(record.generated_at)} · Sampled {ago(snapshot.sampled_at)}
      {session === "unknown" && " · Session unknown"}
    </div>
    {(!props.available || (paper && !controls)) ? <div className="mrd-pilot-warn">
      {!props.pending && <strong>Current state unknown</strong>}
      <div>{paper && "Permit unknown · "}Jobs unknown · Last evidence {record.status.controls?.as_of ?? record.generated_at}</div>
      {current?.at && <div>Last readback · {current.at} · Scheduler {display(current.jobs_at)}</div>}
    </div> : controls ? <div className={controls.permit === "may_be_enabled" ? "mrd-pilot-warn" : undefined}>
      <strong>Permit {controls.permit.replaceAll("_", " ")} · Jobs {controls.jobs}</strong>
      <div>As of {controls.as_of} · Source {display(current?.source)} · {display(current?.at)}</div>
      {controls.awaiting && <div>Awaiting {controls.awaiting}</div>}
    </div> : <div>Scheduler paused · {display(current?.jobs_paused)} · {display(current?.jobs_at)}</div>}
    {resetComplete && <strong>{resetReminder}</strong>}
    <DeliveryHealth value={monitor.delivery ?? record.heartbeat?.delivery} />
    {monitor.delivery && record.heartbeat?.delivery && <div>Heartbeat {record.heartbeat.checked_at}
      <DeliveryHealth value={record.heartbeat.delivery} />
    </div>}
    <div>Monitor {ago(monitor.last_run_at)} · {monitor.counter_state === "checked"
      ? `Missing calls ${monitor.missing_calls} · Failed calls ${monitor.failed_calls} · Alerts today ${monitor.alerts_today}`
      : monitor.counter_state === "read_failed" ? "Counters read failed" : "Counters not checked"}</div>
    <div>Registration at sync · {display(run.registered)}</div>
    <div>Approval · <span className={days !== null && days <= 14 ? "mrd-pilot-warn" : undefined}>
      {days === null ? "unknown" : days < 0 ? "Expired" : `${days} day${days === 1 ? "" : "s"} left`}
    </span> {approval.valid_until}</div>
    <div>Stop history · {display(stop.last_kind)} · {stop.last_result?.replaceAll("_", " ") ?? "unknown"} · {ago(stop.at)}
      {!paper && " · scheduler only — verify the runtime stop separately"}
    </div>
    {calls?.length ? <details open>
      <summary>Recent calls ({calls.length})</summary>
      {calls.map(({ at, outcome, reasons, orders }, index) => <div key={index}>
        <time>{at}</time> · {outcome} · Orders {orders.join(", ")}
        {reasons.map(code => {
          const { owner, text } = explainReason(code);
          return <div key={code} className={owner ? "mrd-pilot-warn" : undefined}>
            {owner ? "Needs you" : "Retries by itself"} · {text} ({code})
          </div>;
        })}
      </div>)}
    </details> : <div>Call history unavailable or empty. Verify orders independently.</div>}
    {paper && (decisions.length === 0 ? <div>Decision history unavailable or empty</div> : <details open>
      <summary>Recent decisions ({decisions.length})</summary>
      {decisions.map(({ action, result, reason, at }, index) =>
        <div key={index}>{action} · {result} · {reason} · <time dateTime={at}>{ago(at)}</time>
          {result === "unknown" && " · Investigate before any retry."}
          {result === "opened" && ` · ${approvalSteps} Check the PR expiry.`}
        </div>)}
    </details>)}
    <details open={!historical}>
      <summary>{historical ? "Historical snapshot" : "Snapshot"} · {display(snapshot.sampled_at)}</summary>
      <dl>{fields.map(([key, label]) => {
        if (!Object.hasOwn(snapshot.fields, key)) return null;
        const value = snapshot.fields[key];
        const reason = snapshot.reasons[key];
        return <div key={key}><dt>{label}</dt><dd>{display(value)}{value === null && reason && ` (${reason})`}</dd></div>;
      })}</dl>
    </details>
  </div>;
}

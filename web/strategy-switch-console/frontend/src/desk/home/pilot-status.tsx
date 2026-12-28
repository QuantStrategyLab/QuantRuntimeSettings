import { useEffect, useState } from "react";
import { pilotObservation, pilotTimestamp, pilotTimeKey, pilotZeroPair, validPilotRecord } from "../../../../contracts/pilot-status.js";
import { getJson } from "../../api/client";
import type { FreshnessChipState } from "../components/stateModel.ts";
import type { MarketSessionState } from "../contract/types";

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
export type Operations = {
  runtime?: { service: Service; request_id: string; runtime_request_id: string; kind: string; enabled: boolean; stop_revision: number } | null;
  stops: StopReceipt[];
  complete: boolean;
  latest_request_at: string | null;
  decisions?: Receipt[];
};
export type Delivery = { pending: number; failed: number; oldest_pending_seconds: number | null; overdue: number };
export const sampleFields = ["working_orders", "pilot_working_orders", "pending_reservations"] as const;
type Field = typeof sampleFields[number];
type Sample = Record<Field, number | null> & { sampled_at: string; reasons: Record<Field, string | null> };
export type StopResult = {
  request_id: string; kind: string; result: string; at: string;
  runtime_revision?: number | null; settle_until?: string;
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
/** The intraday part reports with PAPER. Its times stand still outside its session. */
export type Intraday = {
  mode: "shadow" | "paper" | "live"; state: string; paused: boolean | null; stop_request_id: string | null;
  sampled_at: string | null; generated_at: string;
  position_value: number | null; today: number | null; since_start: number | null; last_problem: string | null;
  last_trade: { at: string; symbol: string; side: "buy" | "sell"; quantity: number; price: number } | null;
};
export type PilotRecord = {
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
    monitor: { last_run_at: string; missing_calls: number | null; failed_calls: number | null; alerts_today: number | null;
      counter_state?: string; delivery?: Delivery };
    decisions_complete?: boolean;
    decisions: { at: string; action: string; result: string; reason: string }[];
    stop: { last_kind: string | null; last_result: string | null; at: string | null };
    stops?: StopResult[];
    current?: { source: string | null; at: string | null; permit: string | null; jobs_paused: boolean | null;
      jobs_at: string | null; snapshot_historical: boolean };
    calls?: { at: string; outcome: string; reasons: string[]; orders: string[] }[];
    /** Null when it could not be read; absent when nothing reports it. */
    intraday?: Intraday | null;
  };
};
type PilotRead = {
  services: Record<Service, PilotRecord | null>;
  ops?: (Record<Service, Operations> & { intraday?: Operations }) | null;
  stop_repository?: string | null;
  /** Services that have never sent a status. Absent from an older Worker. */
  unreported?: Service[];
};
export type StatusProps = { record: PilotRecord | null | undefined; nowIso: string; session: MarketSessionState; ops?: Operations; unreported?: boolean };
export type CardProps = StatusProps & { service: Service; repository?: string | null; reload: () => void; readOnly?: boolean; masked?: boolean };

const id = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
function validReceipt(row: Receipt) {
  return row && id(row.request_id) && pilotTimestamp(row.requested_at) && ["emergency", "pause"].includes(row.kind)
    && (row.phase === "accepted" ? typeof row.workflow_run_id === "string" && /^[1-9][0-9]*$/.test(row.workflow_run_id)
      : ["reserved", "rejected", "unknown"].includes(row.phase) && row.workflow_run_id === null);
}

function validOps(ops: Operations, service: Service | "intraday") {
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
          if (result.ops && validOps(result.ops.paper, "paper") && validOps(result.ops.live, "live")) {
            const { paper, live, intraday } = result.ops;
            // An older Worker sends no intraday requests, and unreadable ones must not cost PAPER and LIVE theirs.
            next.ops = { paper, live, ...(intraday && validOps(intraday, "intraday") && { intraday }) };
          }
          if (Array.isArray(result.unreported)) next.unreported = result.unreported;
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

/** Real-money trading that has not begun: no status was ever stored, no request was sent and the server holds no stop switch for it. */
export function pilotNotStarted({ record, ops, unreported }: Pick<StatusProps, "record" | "ops" | "unreported">): boolean {
  return record === null && unreported === true && ops?.complete === true && ops.runtime === undefined && !ops.stops.length && ops.latest_request_at === null;
}

export function pilotFreshness(props: StatusProps): FreshnessChipState {
  const { record, nowIso, session, ops } = props;
  if (record === undefined) return { kind: "loading" };
  if (pilotNotStarted(props)) return { kind: "read", data_status: "ready", age_seconds: null };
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

// The monitor owns drain verification. Older "stopped" records only cover immediate controls.
export function stopState({ service, ops, record, nowIso }: Omit<CardProps, "reload">, available: boolean) {
  const status = record?.status;
  const row = status?.stops?.[0];
  const latest = ops?.stops[0];
  const retired = service === "paper" && available && latest && row && row.request_id !== latest.request_id
    && ((status.stops?.length === 3 && status.stops.every(item => pilotTimeKey(item.at) > pilotTimeKey(latest.requested_at)))
      || (latest.confirmed_at && status.controls && !status.controls.open_emergency
        && (status.controls.resume_allowed || status.controls.awaiting === "registration")));
  const receipt = retired ? undefined : latest;
  const runtime = ops?.runtime;
  const live = service === "live";
  const runtimeMatches = (request: Receipt | StopResult) => runtime?.service === "live" && runtime.enabled === false
    && runtime.request_id === request.request_id && runtime.kind === request.kind
    && Number.isSafeInteger(runtime.stop_revision) && runtime.stop_revision > 0;
  const matches = row && (!receipt || (row.request_id === receipt.request_id && row.kind === receipt.kind)
    || (live && runtimeMatches(row) && runtime?.request_id === runtime?.runtime_request_id
      && pilotTimeKey(row.at) > pilotTimeKey(receipt.requested_at)));
  if (!receipt && !row) {
    if (runtime?.enabled === false && runtime.request_id !== runtime.runtime_request_id) return "not_confirmed";
    return status?.stop.last_result && status.current?.permit !== "enabled" ? "not_confirmed" : null;
  }
  if (matches && available && (status?.current?.source === "resume" || runtime?.enabled)
      && status?.current?.permit === "enabled") return null;
  if (matches && ["not_confirmed", "stop_unconfirmed"].includes(row.result)) return "not_confirmed";
  if (!matches || !available || row.result === "stop_sent") {
    if (receipt && receipt.phase === "accepted" && (!live || runtimeMatches(receipt))
        && Date.parse(nowIso) - Date.parse(receipt.requested_at) < 180_000) return "stop_sent";
    return "not_confirmed";
  }
  if (!["draining", "stopped"].includes(row.result) || !row.permit_disabled || !row.permit_generation
      || (live && !runtimeMatches(row)) || (status?.current?.permit && status.current.permit !== "disabled")
      || (status?.controls && status.controls.permit !== "disabled")) return "not_confirmed";
  if (row.result === "draining" || !Object.hasOwn(row, "runtime_revision")) return "draining";
  if (row.jobs_paused !== true || !row.check || !pilotZeroPair(row.check, row.at)
      || (live && runtime?.stop_revision !== row.runtime_revision)
      || (record && pilotTimeKey(row.check.samples[1].sampled_at) > pilotTimeKey(record.generated_at))
      || status?.current?.jobs_paused === false || (status?.controls && status.controls.jobs !== "paused")
      || status?.stop.last_result !== "stopped" || status.stop.last_kind !== row.kind || status.stop.at !== row.at) {
    return "not_confirmed";
  }
  return "stopped";
}

export type StopState = NonNullable<ReturnType<typeof stopState>>;

/** A stop on file still needs a person: it is unconfirmed, or its emergency steps are open. */
export function stopNeedsOwner(card: Omit<CardProps, "reload">): boolean {
  const observation = pilotObservation(card.record, card.ops?.latest_request_at, card.nowIso);
  const available = observation.available && !observation.pending;
  const controls = card.record?.status.controls;
  return stopState(card, available) === "not_confirmed" || Boolean(controls?.open_emergency || controls?.zero_check_pending);
}

export function display(value: boolean | number | string | null | undefined) {
  if (typeof value === "boolean") return value ? "yes" : "no";
  return value ?? "unknown";
}

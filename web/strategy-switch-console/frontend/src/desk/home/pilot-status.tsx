import { useEffect, useState } from "react";
import { pilotObservation, pilotTimestamp, validPilotRecord } from "../../../../contracts/pilot-status.js";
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
type Operations = {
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
  };
};
type PilotRead = {
  services: Record<Service, PilotRecord | null>;
  ops?: Record<Service, Operations> | null;
  stop_repository?: string | null;
};
export type StatusProps = { record: PilotRecord | null | undefined; nowIso: string; session: MarketSessionState; ops?: Operations };
export type CardProps = StatusProps & { service: Service; repository?: string | null; reload: () => void; readOnly?: boolean };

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

export function display(value: boolean | number | string | null | undefined) {
  if (typeof value === "boolean") return value ? "yes" : "no";
  return value ?? "unknown";
}

import { useEffect, useState } from "react";
import { validPilotRecord } from "../../../../contracts/pilot-status.js";
import { getJson } from "../../api/client";
import type { MarketSessionState } from "../contract/types";
import { formatAgo } from "../format";

export type Service = "paper" | "live";
type PilotRecord = {
  generated_at: string;
  status: {
    snapshot: {
      sampled_at: string | null;
      fields: Record<string, boolean | number | string | null>;
      reasons: Record<string, string>;
    };
    run: { registered: boolean | null; awaiting: string | null };
    approval: { valid_until: string | null; days_left: number | null };
    monitor: { last_run_at: string; missing_calls: number; failed_calls: number; alerts_today: number };
    decisions: { at: string; action: string; result: string; reason: string }[];
    stop: { last_kind: string | null; last_result: string | null; at: string | null;
      zero_checks?: Array<{ sampled_at: string; all_zero: boolean | null }> };
  };
};
type Services = Record<Service, PilotRecord | null>;
export type StatusProps = { record: PilotRecord | null | undefined; nowIso: string; session: MarketSessionState };

export function usePilotStatus(refreshToken: number) {
  const [services, setServices] = useState<Services>();
  useEffect(() => {
    let active = true;
    let timer: number;
    async function load() {
      let next: Services = { paper: null, live: null };
      try {
        const result = await getJson<{ ok: boolean; schema_version: string; services: Services }>("/api/desk/pilot/status");
        if (result.ok === true && result.schema_version === "qsl.desk.pilot_status.v1") {
          const { paper, live } = result.services;
          next = { paper: validPilotRecord("paper", paper) ? paper : null, live: validPilotRecord("live", live) ? live : null };
        }
      } catch {
        // Drop old observations on a failed read. Relay actions have their own lifecycle.
      }
      if (active) {
        setServices(next);
        timer = window.setTimeout(load, 60_000);
      }
    }
    void load();
    return () => { active = false; window.clearTimeout(timer); };
  }, [refreshToken]);
  return services;
}

const fields = [
  ["working_orders", "Working orders"], ["pilot_working_orders", "Pilot orders"],
  ["pending_reservations", "Pending reservations"], ["unknown_attempts", "Unknown attempts"],
  ["unresolved_attempts", "Unresolved attempts"], ["daily_locked", "Daily lock"],
  ["cumulative_locked", "Cumulative lock"], ["review_required", "Review required"],
  ["lease_state", "Lease"], ["permit_enabled", "Permit enabled"], ["halted", "Halted"],
  ["stop_revision", "Stop revision"],
];

function display(value: boolean | number | string | null) {
  if (typeof value === "boolean") return value ? "yes" : "no";
  return value ?? "unknown";
}

export function PilotStatus({ record, nowIso, session }: StatusProps) {
  if (!record) return <p className="mrd-v5note">{record === undefined ? "Loading pilot status…" : "Pilot status unknown"}</p>;
  const { snapshot, run, approval, monitor, decisions, stop } = record.status;
  const now = Date.parse(nowIso);
  const age = (at: string | null) => at ? (now - Date.parse(at)) / 1000 : NaN;
  const ago = (at: string | null) => formatAgo(age(at)) ?? "unknown";
  const stale = session === "open" && (age(record.generated_at) > 900 || age(snapshot.sampled_at) > 900);
  const days = approval.days_left;
  return <div className="mrd-pilot-status">
    <div>
      {stale && <strong className="mrd-pilot-warn">Stale · </strong>}
      Generated {ago(record.generated_at)} · Sampled {ago(snapshot.sampled_at)}
      {session === "unknown" && " · Session unknown"}
    </div>
    <dl>
      {fields.map(([key, label]) => {
        if (!Object.hasOwn(snapshot.fields, key)) return null;
        const value = snapshot.fields[key];
        const reason = snapshot.reasons[key];
        return <div key={key}><dt>{label}</dt><dd>{display(value)}{value === null && reason && ` (${reason})`}</dd></div>;
      })}
      <div><dt>Registered</dt><dd>{display(run.registered)}</dd></div>
      <div><dt>Awaiting</dt><dd>{display(run.awaiting)}</dd></div>
      <div><dt>Approval</dt><dd title={approval.valid_until ?? undefined} className={days !== null && days <= 14 ? "mrd-pilot-warn" : undefined}>
        {days === null ? "unknown" : days < 0 ? "Expired" : days === 0 ? "Expires today" : `${days} day${days === 1 ? "" : "s"} left`}
      </dd></div>
    </dl>
    <div>Last stop · {display(stop.last_kind)} · {stop.last_result?.replaceAll("_", " ") ?? "unknown"} · {ago(stop.at)}</div>
    {stop.zero_checks && <div>Zero checks · {stop.zero_checks.length < 2 ? "incomplete" : stop.zero_checks.every(c => c.all_zero === true) ? "both zero" : stop.zero_checks.some(c => c.all_zero === false) ? "not zero" : "unknown"} · {stop.zero_checks.map(c => ago(c.sampled_at)).join(", ")}</div>}
    <div>Monitor {ago(monitor.last_run_at)} · Missing calls {monitor.missing_calls} · Failed calls {monitor.failed_calls} · Alerts today {monitor.alerts_today}</div>
    {decisions.length === 0 ? <div>No recent decisions</div> : <details>
      <summary>Recent decisions ({decisions.length})</summary>
      {decisions.map(({ action, result, reason, at }, index) =>
        <div key={index}>{action} · {result} · {reason} · <time dateTime={at}>{ago(at)}</time></div>)}
    </details>}
  </div>;
}

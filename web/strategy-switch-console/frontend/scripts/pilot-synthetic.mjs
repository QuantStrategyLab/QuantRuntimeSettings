// Made-up trading states for the synthetic server. Times follow its clock, so nothing here looks old.
const PAUSE = "00000000-0000-4000-8000-000000000001";
const STOP = "00000000-0000-4000-8000-000000000002";
const RESUME = "00000000-0000-4000-8000-000000000003";

export const pilotScenarios = ["pilot-running", "pilot-intraday-paused", "pilot-intraday-shadow", "pilot-intraday-unreadable", "pilot-live-unconfirmed"];

export function pilotFixture(name, now) {
  const ago = minutes => new Date(Date.parse(now) - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
  const checked = ago(1);
  const accepted = { phase: "accepted", workflow_run_id: "1" };
  const fields = {
    working_orders: 0, pilot_working_orders: 0, pending_reservations: 0, unknown_attempts: 0, unresolved_attempts: 0,
    daily_locked: false, cumulative_locked: false, review_required: false, lease_state: "free", stop_revision: 1,
  };
  const status = own => ({
    snapshot: { sampled_at: checked, fields: { ...fields, ...own }, reasons: {} },
    run: { registered: true, awaiting: null },
    approval: { valid_until: ago(-60 * 24 * 60), days_left: 60 },
    monitor: { last_run_at: checked, missing_calls: 0, failed_calls: 0, alerts_today: 0, counter_state: "checked",
      delivery: { pending: 0, failed: 0, oldest_pending_seconds: null, overdue: 0 } },
    decisions: [],
    stop: { last_kind: null, last_result: null, at: null },
    stops: [],
    current: { source: "resume", at: checked, permit: "enabled", jobs_paused: false, jobs_at: checked, snapshot_historical: false },
    calls: [{ at: ago(4), outcome: "completed", reasons: [], orders: ["terminal"] }],
  });
  const paused = name === "pilot-intraday-paused";
  const paper = {
    ...status({ permit_enabled: true }),
    controls: { as_of: checked, permit: "enabled", jobs: "enabled", awaiting: null, resume_allowed: false, reset_allowed: false,
      reconcile_reset_allowed: false, cancel_all_required: false, open_emergency: false, zero_check_pending: false },
    intraday: name === "pilot-intraday-unreadable" ? null : {
      mode: name === "pilot-intraday-shadow" ? "shadow" : "paper", state: paused ? "stopped" : "held", paused,
      stop_request_id: paused ? PAUSE : null, sampled_at: checked, generated_at: checked,
      position_value: paused ? 0 : 812.4, today: 6.35, since_start: -14.2, last_problem: null,
      last_trade: { at: ago(paused ? 9 : 5), symbol: "DEMO", side: paused ? "sell" : "buy", quantity: 10, price: 81.24 },
    },
  };
  const ops = {
    paper: { stops: [], complete: true, latest_request_at: null, decisions: [] },
    live: { stops: [], complete: true, latest_request_at: null,
      runtime: { service: "live", request_id: RESUME, runtime_request_id: RESUME, kind: "resume", enabled: true, stop_revision: 1 } },
    intraday: { stops: [], complete: true, latest_request_at: null, decisions: [] },
  };
  const receipt = (request_id, kind, minutes) => ({ ...accepted, request_id, kind, operation: "stop", requested_at: ago(minutes), confirmed_at: null, check: null });
  if (paused) ops.intraday = { ...ops.intraday, stops: [receipt(PAUSE, "pause", 10)], latest_request_at: ago(10) };
  // GitHub accepted the stop, but no report has confirmed it since.
  if (name === "pilot-live-unconfirmed") ops.live = { ...ops.live, stops: [receipt(STOP, "emergency", 12)], latest_request_at: ago(12),
    runtime: { service: "live", request_id: STOP, runtime_request_id: STOP, kind: "emergency", enabled: false, stop_revision: 2 } };
  const record = value => ({ generated_at: checked, status: value });
  return {
    ok: true, schema_version: "qsl.desk.pilot_status.v1", generated_at: now, complete: true,
    services: { paper: record(paper), live: record(status({ halted: false })) }, ops, stop_repository: null,
  };
}

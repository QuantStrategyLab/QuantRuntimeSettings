export const stopId = "00000000-0000-4000-8000-000000000001";
export const checkId = "00000000-0000-4000-8000-000000000002";
export const delivery = { pending: 2, failed: 1, oldest_pending_seconds: 720, overdue: 1 };
export const confirmedAt = "2030-01-08T14:55:00Z";
const sample = sampled_at => ({
  working_orders: 0, pilot_working_orders: 0, pending_reservations: 0, sampled_at,
  reasons: { working_orders: null, pilot_working_orders: null, pending_reservations: null },
});
export function phoneSummary(base) {
  const result = structuredClone(base);
  const paper = result.services.paper;
  result.heartbeat = { checked_at: result.generated_at, delivery: { ...delivery } };
  Object.assign(paper.monitor, { counter_state: "checked", delivery: { ...delivery } });
  paper.controls = {
    as_of: result.generated_at, permit: "disabled", jobs: "paused",
    resume_allowed: false, reset_allowed: true, reconcile_reset_allowed: false,
    cancel_all_required: true, open_emergency: true, zero_check_pending: false, awaiting: "reset",
  };
  paper.current = { source: "stop", at: confirmedAt, permit: "disabled", jobs_paused: true,
    jobs_at: confirmedAt, snapshot_historical: true };
  paper.stops = [{
    request_id: stopId, kind: "emergency", at: confirmedAt, result: "stopped", permit_disabled: true,
    permit_generation: "123", jobs_paused: true, check: { check_id: checkId,
      samples: [sample("2030-01-08T14:55:00.000000001Z"), sample("2030-01-08T14:56:00.000000001Z")] },
  }];
  paper.run.awaiting = "reset";
  paper.stop = { last_kind: "emergency", last_result: "stopped", at: confirmedAt };
  paper.calls = [{ at: confirmedAt, outcome: "blocked", reasons: ["PILOT_SMOKE_REVIEW"],
    orders: ["submitted", "cancel_requested", "terminal", "unknown"] }];
  return result;
}

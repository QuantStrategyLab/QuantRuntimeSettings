import type { PilotRecord } from "./pilot-status";

type Monitor = PilotRecord["status"]["monitor"];

export function monitorText({ counter_state, missing_calls, failed_calls, alerts_today }: Monitor) {
  if (counter_state === "read_failed") return "Unknown. The monitor could not read the call counts.";
  if (counter_state === "not_checked") return "Unknown. No call check was due.";
  if (counter_state !== "checked" || missing_calls === null || failed_calls === null || alerts_today === null) {
    return "Unknown. The monitor did not report whether it checked calls.";
  }
  return `Missing calls ${missing_calls}, Failed calls ${failed_calls}, Alerts today ${alerts_today}`;
}

export const monitorQuiet = (monitor: Monitor) => monitor.counter_state === "checked"
  && monitor.missing_calls === 0 && monitor.failed_calls === 0 && monitor.alerts_today === 0;

// "auto" clears on a later call without action. "owner" needs the Owner to check or decide.
type Reason = readonly ["auto" | "owner", string];

const reasons: Record<string, Reason> = {
  BROKER_HEARTBEAT: ["auto", "The broker or market data link was slow or down."],
  CENTRAL_HALT: ["owner", "The central halt is on, so no orders are sent."],
  FUSE_LEVEL_BLOCKED: ["owner", "The risk fuse tripped. Check the loss locks."],
  FUSE_READBACK_STALE_FAIL_CLOSED: ["auto", "The risk fuse report was too old. If it repeats, check the FUSE job."],
  FUSE_SESSION_BLOCKED: ["auto", "The market was not open for this call."],
  MAX_LOSS_REACHED: ["owner", "The total loss limit was reached, so buying stopped. The first time, a lower risk tier starts at the next rebalance. The second time, the run ends."],
  NOT_A_SESSION: ["auto", "The market was closed."],
  PILOT_ACK_UNAVAILABLE: ["owner", "The broker did not confirm an order. Check open orders in the broker app."],
  PILOT_ATTEMPT_UNRESOLVED: ["owner", "An earlier order has no confirmed result. Check it in the broker app."],
  PILOT_BASELINE_OWNER_REVIEW_REQUIRED: ["owner", "The daily baseline could not be confirmed. Pause and review. On PAPER, reset if it persists."],
  PILOT_BROKER_ORDER_TERMINAL: ["owner", "The broker cancelled or rejected an order. Check the reason in the broker app."],
  PILOT_CAP_LIMIT: ["owner", "The approved capital limit left no room for this order."],
  PILOT_CHILD_LIMIT: ["owner", "One symbol used all its order attempts for today."],
  PILOT_CLOCK_INVALID: ["auto", "The clock check failed."],
  PILOT_CLOCK_SKEW: ["auto", "The server and broker clocks differed too much."],
  PILOT_CONTROL_UNAVAILABLE: ["auto", "The trading permit could not be confirmed."],
  PILOT_DAILY_LOSS_LATCHED: ["owner", "The daily loss lock is on. Buying stays stopped until it clears."],
  PILOT_DAILY_LOSS_LIMIT: ["owner", "The daily loss limit was reached."],
  PILOT_DAILY_TURNOVER_LIMIT: ["auto", "The daily trading limit was reached. No more orders today."],
  PILOT_EXECUTION_CLAIM_DENIED: ["owner", "This order step was already used. Check today's orders."],
  PILOT_FACTS_INCOMPLETE: ["owner", "Account data was incomplete. If later calls stay blocked, pause and review."],
  PILOT_FLEX_UNAVAILABLE: ["auto", "The IBKR account report was not ready."],
  PILOT_LIMIT_DEVIATION: ["auto", "The price moved too far from the order limit."],
  PILOT_MAX_LOSS_LIMIT: ["owner", "The total loss limit was reached, so buying stopped. The first time, a lower risk tier starts at the next rebalance. The second time, the run ends."],
  PILOT_ORDER_IDENTITY_CONFLICT: ["owner", "An order did not match the records. Pause and check the broker app."],
  PILOT_ORDER_KEYS_UNAVAILABLE: ["owner", "Order records could not be matched. Check the broker app."],
  PILOT_ORDER_LIMIT: ["owner", "An order was larger than the approved size and was not sent."],
  PILOT_PLACEMENT_WINDOW_CLOSED: ["auto", "New orders stop 30 minutes before the close."],
  PILOT_QUOTE_CHANGED: ["auto", "Prices changed before sending, so the order was held back."],
  PILOT_QUOTE_INVALID: ["auto", "A price was not usable."],
  PILOT_QUOTE_PACING: ["auto", "Market data was requested again too soon."],
  PILOT_QUOTE_SPREAD: ["auto", "The gap between buy and sell prices was too wide."],
  PILOT_QUOTE_TIME: ["auto", "A price was more than the allowed age."],
  PILOT_QUOTE_UNAVAILABLE: ["auto", "Live prices were not available."],
  PILOT_REASON_REDACTED: ["owner", "The full reason is only in the protected receipt."],
  PILOT_RECONCILIATION_REQUIRED: ["owner", "Records and broker evidence need review. Check orders and positions. On PAPER, reset if it persists."],
  PILOT_REQUOTE_LIMIT: ["owner", "An order was repriced three times without filling. Check it in the broker app."],
  PILOT_REQUOTE_PENDING: ["auto", "An unfilled order is being cancelled so it can be repriced."],
  PILOT_RISK_UNAVAILABLE: ["owner", "Risk limits could not be checked."],
  PILOT_RUN_LEASE_UNAVAILABLE: ["owner", "Another run holds the account. If this repeats, pause. On PAPER, reset."],
  PILOT_SETTLED_CASH: ["auto", "There was not enough settled cash."],
  PILOT_SIGNAL_HISTORY_UNAVAILABLE: ["auto", "Price history for the strategy was not available."],
  PILOT_SIGNAL_STATE_UNAVAILABLE: ["auto", "Today's strategy record was not ready."],
  PILOT_SMOKE_REVIEW: ["owner", "The one-share test order was not confirmed filled. Check the broker app. On PAPER, reset to start again."],
  PILOT_STATE_UNAVAILABLE: ["owner", "The risk record could not be read."],
  PILOT_STOP_ACTIVE: ["owner", "A stop is active."],
  PILOT_TARGET_LIMIT: ["owner", "The planned allocation exceeded an approved limit."],
  PILOT_TARGET_MISMATCH: ["auto", "The order no longer matched the plan, so it was held back."],
  PILOT_WORKING_ORDER_OPEN: ["auto", "An earlier order is still open."],
  PILOT_WRITER_AUTHORITY_UNAVAILABLE: ["owner", "This service could not prove it may write to the account records."],
  receipt_publish_failed: ["owner", "The run record could not be saved. Check today's orders in the broker app."],
};

export function explainReason(code: string) {
  const [kind, text] = reasons[code] ?? ["owner", "No description is available."];
  return { owner: kind === "owner", text };
}

export const describedReasons = Object.keys(reasons);

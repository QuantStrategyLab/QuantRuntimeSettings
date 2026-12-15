// Session-aware data freshness. A stored observation stays current until the next expected
// XNYS session close after it, plus a grace period for the producer to publish that close.
// So a Friday-evening snapshot is still current on Sunday; the flat age rule it replaces called
// it stale after 36 hours. Outside the verified calendar coverage there is no deadline (null) and
// the caller keeps its flat age limit.
import { resolveNextTradingDate, resolvePriorCloseSession, resolveSession } from "./xnys_calendar.js";

/** Time the producer has after a session close to publish the data for it. */
export const SESSION_DATA_GRACE_SECONDS = 6 * 3600;

/** Epoch ms after which an observation made at `observedMs` is stale, or null when the calendar cannot say. */
export function sessionDataDeadlineMs(observedMs, graceSeconds = SESSION_DATA_GRACE_SECONDS) {
  if (!Number.isFinite(observedMs)) return null;
  const prior = resolvePriorCloseSession(new Date(observedMs).toISOString());
  if (!prior || prior.session_state === "unknown" || !prior.trade_date) return null;
  const nextDate = resolveNextTradingDate(prior.trade_date);
  if (!nextDate) return null;
  const next = resolveSession("XNYS", nextDate);
  const closeMs = Date.parse(next?.close_utc ?? "");
  return Number.isFinite(closeMs) ? closeMs + graceSeconds * 1000 : null;
}

import { pilotTimestamp } from "../../../../contracts/pilot-status.js";
import { HttpError, postJson } from "../../api/client";
import type { Receipt, Service } from "./pilot-status";

const operations = {
  pause: "stop", emergency: "stop", resume: "open-resume", reset: "reset-paper", capture: "register-capture",
  reconcile: "reconcile-reset", confirm: "cancel-all", check: "zero-check",
} as const;

export type Action = keyof typeof operations;
export type Prompt = { action: Action; target?: string };
export type Attempt = { action: Action; id: string; started: string; message?: string };
type CommandResult = Receipt & {
  service: Service | "intraday"; runtime_applied?: boolean; confirmed_at?: string; check_id?: string; stop_request_id?: string;
  reset_decision_id?: string; cancel_all?: boolean;
};

/** GitHub took the request. That alone never proves a stop. */
export const ACCEPTED = "Request sent. Waiting for confirmation.";
const CARD = "Request sent. The approval card arrives in the GitHub Telegram bot.";
const UNKNOWN = "It is not known whether the request arrived. Refresh the status.";

function refusal(code: string) {
  switch (code) {
    case "pilot_paper_pause_required": return "A newer pause or emergency stop exists.";
    case "pilot_paper_stop_required": return "There is a newer PAPER stop, or trading is not confirmed as off.";
    case "pilot_cancel_all_required": return "Confirm Cancel All in the broker app first.";
    case "pilot_request_conflict": return "It conflicts with an earlier request.";
    case "pilot_controls_unavailable": return "The newest state is not known yet. Wait a few minutes.";
    default: return "Check the earlier request.";
  }
}

/** Sends one command and returns what is known about it, in plain words. */
export async function send(service: Service | "intraday", { action, target }: Prompt, id: string, cancelAll = false) {
  const operation = operations[action];
  const path = "/api/desk/pilot/" + (action === "resume" ? "resume-paper" : operation);
  const body = action === "pause" || action === "emergency" ? { service, kind: action, request_id: id }
    : action === "confirm" ? { request_id: target }
    : action === "check" ? { request_id: target, check_id: id }
    : action === "capture" ? { decision_id: id }
    : action === "reconcile" ? { decision_id: id, reset_decision_id: target, cancel_all: cancelAll }
    : { ...(service === "intraday" && { service }), decision_id: id, stop_request_id: target, ...(action === "reset" && { cancel_all: cancelAll }) };
  try {
    const row = await postJson<CommandResult>(path, body);
    if (action === "confirm") return row.request_id === target && pilotTimestamp(row.confirmed_at) ? "Confirmation recorded." : UNKNOWN;
    const matches = action === "check" ? row.request_id === target && row.check_id === id : row.request_id === id;
    if (!matches || row.service !== service || row.operation !== operation
        || (operation === "stop" && row.kind !== action)
        || (["resume", "reset"].includes(action) && row.stop_request_id !== target)
        || (action === "reconcile" && row.reset_decision_id !== target)
        || (["reset", "reconcile"].includes(action) && row.cancel_all !== cancelAll)) return UNKNOWN;
    if (operation === "stop" && service === "live" && !row.runtime_applied) return "The stop is not confirmed.";
    if (row.phase !== "accepted" || !/^[1-9][0-9]*$/.test(row.workflow_run_id ?? "")) return UNKNOWN;
    return operation === "stop" || action === "check" ? ACCEPTED : CARD;
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.status === 409 || error.status === 400) return `Refused. ${refusal(error.message)} Refresh the status.`;
      const rejected = error.payload as CommandResult;
      if (error.status === 502 && rejected?.phase === "rejected"
          && (action === "check" ? rejected.request_id === target && rejected.check_id === id : rejected.request_id === id)) {
        return "The request was refused. Try again.";
      }
    }
    return UNKNOWN;
  }
}

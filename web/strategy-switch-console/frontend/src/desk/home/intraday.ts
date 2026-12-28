/** What is known about the intraday part, read from its last report and the requests sent from this console. */
import type { MarketSessionState } from "../contract/types";
import type { Intraday, Operations, PilotRecord } from "./pilot-status";

export type IntradayPhase = "loading" | "absent" | "unread" | "running" | "closing" | "stopped"
  | "sent" | "sent_overnight" | "pausing" | "paused" | "unconfirmed" | "unknown";
export interface IntradayView {
  phase: IntradayPhase;
  report: Intraday | null;
  /** The pause that a resume request answers; null while the newest known state is not a pause. */
  resume: string | null;
  /** A resume request that is still open. */
  asked: { at: string; clear: boolean } | null;
  problem: string | null;
}

const RUNNING = ["flat", "entering", "entry_sent", "uncovered", "covered", "held", "holding"];
const CLOSING = ["closing", "exiting"];
/** Without this evidence the reported state proves nothing. */
const BLIND = ["One or both jobs missed startup", "Job progress stopped", "Complete broker read overdue", "Monitoring evidence unavailable"];
const PROBLEMS: Record<string, string> = {
  "One or both jobs missed startup": "It did not start on time. Check the position in the broker app. Pause it if this stays.",
  "Job progress stopped": "It stopped reporting. Check the position in the broker app and pause it.",
  "Complete broker read overdue": "Its broker data is late. Check the position in the broker app.",
  "Order attempt unresolved": "An order has no confirmed result. Check open orders in the broker app.",
  "Review required": "It stopped itself because something did not match. Check the position and orders in the broker app.",
  "Broker requests throttled": "The broker is limiting its requests. Pause it if this stays.",
  "Position still open after close": "It still holds a position after the close. Check it in the broker app now.",
  "Flat receipts missing": "It is not proven that the position was closed at the end of the day. Check the broker app.",
  "Broker token expires within seven days": "Its broker login ends within 7 days. Renew the login token before then.",
  "Entry permit expires within seven days": "Its permission to trade ends within 7 days. To renew it, pause it and request a resume.",
  "Monitoring evidence unavailable": "The independent check could not read its data. Check the position in the broker app.",
};

const clock = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function newYork(at: string) {
  const part = Object.fromEntries(clock.formatToParts(new Date(at)).map(item => [item.type, item.value]));
  return { day: `${part.year}-${part.month}-${part.day}`, minute: Number(part.hour) * 60 + Number(part.minute), weekend: ["Sat", "Sun"].includes(part.weekday) };
}
export const tradingDay = (at: string) => newYork(at).day;

export function intradayView({ record, ops, nowIso, session }: {
  record: PilotRecord | null | undefined; ops?: Operations; nowIso: string; session: MarketSessionState;
}): IntradayView {
  const report = record?.status.intraday;
  const stop = ops?.stops.find(row => row.phase !== "rejected");
  const none = { report: report ?? null, resume: null, asked: null, problem: null };
  if (record === undefined) return { ...none, phase: "loading" };
  if (record && report === undefined && !stop) return { ...none, phase: "absent" };

  const age = (at: string) => (Date.parse(nowIso) - Date.parse(at)) / 1000;
  const now = newYork(nowIso);
  // It samples on weekdays from 09:19 to 16:10 New York time. A market that is closed today expects no report.
  const sampling = !now.weekend && now.minute >= 9 * 60 + 19 && now.minute < 16 * 60 + 10;
  const overdue = (at: string | null, limit: number) => sampling && !(session === "closed" && (!at || tradingDay(at) !== now.day))
    && (!at || age(at) > limit);

  const request = ops?.decisions?.find(row => row.operation === "open-resume" && row.phase !== "rejected");
  const answered = !!request && (!stop || Date.parse(request.requested_at) > Date.parse(stop.requested_at));
  const reported = !!report && (!stop || Date.parse(report.generated_at) > Date.parse(stop.requested_at));
  const problem = report?.last_problem ? PROBLEMS[report.last_problem] ?? "It reported a problem. Check the position in the broker app." : null;

  function phaseOf(): IntradayPhase {
    if (stop && !reported) {
      if (stop.phase !== "accepted") return "unconfirmed";
      return overdue(stop.requested_at, 180) ? "unconfirmed" : sampling ? "sent" : "sent_overnight";
    }
    if (!record || !report) return "unread";
    if (!ops || age(record.generated_at) > 900 || overdue(report.sampled_at, 900)) return "unknown";
    if (report.paused) return report.state === "stopped" ? "paused" : "pausing";
    if (report.paused === null) return "unknown";
    // A report that says "on" after a pause means the pause failed, unless a resume came in between.
    if (stop && !answered) return age(stop.requested_at) <= 180 ? "sent" : "unconfirmed";
    if (!report.sampled_at || (report.last_problem && BLIND.includes(report.last_problem))) return "unknown";
    return RUNNING.includes(report.state) ? "running" : CLOSING.includes(report.state) ? "closing" : report.state === "stopped" ? "stopped" : "unknown";
  }

  const phase = phaseOf();
  const target = phase === "sent_overnight" ? stop?.request_id : phase === "paused" ? report?.stop_request_id ?? stop?.request_id : undefined;
  // An approval card lives for at most 24 hours.
  const open = answered && age(request.requested_at) < 86_400 && ["paused", "pausing", "sent_overnight"].includes(phase);
  const asked = open ? { at: request.requested_at, clear: request.phase === "accepted" } : null;
  const waiting = asked?.clear && target === stop?.request_id;
  return { phase, report: report ?? null, resume: target && !waiting ? target : null, asked, problem };
}

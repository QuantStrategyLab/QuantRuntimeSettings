/** The state of the system in one sentence. The first state in `ORDER` that holds is the one that is said. */
import type { PortfolioSeries } from "../contract/portfolio";
import type { IntradayPhase } from "./intraday.ts";

/** What the stop controls know about one program. */
export interface ProgramBrief {
  state: "loading" | "not_started" | "running" | "warned" | "stopped" | "stopping" | "unconfirmed" | "emergency" | "unknown";
  /** When the latest stop was requested. */
  at: string | null;
}
export interface IntradayBrief {
  phase: IntradayPhase;
  shadow: boolean;
  at?: string | null;
  /** It runs, but reported a problem. */
  warned?: boolean;
}
export interface TradingBrief { paper?: ProgramBrief; live?: ProgramBrief; intraday?: IntradayBrief }

/** A stop on file still needs a person. */
export function stopIsOpen({ paper, live, intraday }: TradingBrief): boolean {
  return [paper, live].some(program => program?.state === "unconfirmed" || program?.state === "emergency") || intraday?.phase === "unconfirmed";
}

export interface HeadlineFacts {
  overview: "loading" | "failed" | "contract" | "ready";
  report: "loading" | "failed" | "ready";
  /** The portfolio on screen. */
  series: PortfolioSeries | null;
  /** Null when this sign-in does not see the trading controls. */
  trading: TradingBrief | null;
  stopOpen: boolean;
  todo: number | null;
  /** A source of the to-do list or another read could not be checked. */
  unchecked: boolean;
  /** The server calls some data on the page old. */
  late: boolean;
}

export type HeadlineId = "unconfirmed" | "emergency" | "stopping" | "loading" | "contract" | "unread" | "todo" | "warned" | "unknown"
  | "stopped" | "stopped_live" | "stopped_paper" | "limit" | "ended" | "result_unread" | "late" | "unchecked" | "not_started" | "running" | "ready";

const INTRADAY_STOPPING: readonly IntradayPhase[] = ["sent", "sent_overnight", "pausing"];
const INTRADAY_UNKNOWN: readonly IntradayPhase[] = ["unknown", "unread"];

const programs = ({ trading }: HeadlineFacts) => [trading?.live, trading?.paper].filter(item => item !== undefined);
const any = (facts: HeadlineFacts, ...states: ProgramBrief["state"][]) => programs(facts).some(item => states.includes(item.state));
const intradayIs = (facts: HeadlineFacts, phases: readonly IntradayPhase[]) => {
  const phase = facts.trading?.intraday?.phase;
  // Without a PAPER program there is no intraday part that could trade.
  return phase !== undefined && !["not_started", "loading"].includes(facts.trading?.paper?.state ?? "loading") && phases.includes(phase);
};
const started = (facts: HeadlineFacts) => facts.trading ? any(facts, "running") : (facts.series?.points.length ?? 0) > 0;

const ORDER: readonly [HeadlineId, (facts: HeadlineFacts) => boolean][] = [
  ["emergency", facts => any(facts, "emergency") && !any(facts, "unconfirmed") && facts.trading?.intraday?.phase !== "unconfirmed"],
  ["unconfirmed", facts => facts.stopOpen || any(facts, "unconfirmed") || facts.trading?.intraday?.phase === "unconfirmed"],
  ["stopping", facts => any(facts, "stopping") || intradayIs(facts, INTRADAY_STOPPING)],
  ["contract", facts => facts.overview === "contract"],
  ["unread", facts => facts.overview === "failed"],
  ["todo", facts => (facts.todo ?? 0) > 0],
  ["unknown", facts => any(facts, "unknown") || intradayIs(facts, INTRADAY_UNKNOWN)],
  ["warned", facts => any(facts, "warned") || intradayIs(facts, ["stopped"])
    || (facts.trading?.intraday?.warned === true && intradayIs(facts, ["running"]))],
  ["loading", facts => facts.overview === "loading" || facts.report === "loading"
    || (facts.trading !== null && (!facts.trading.live || !facts.trading.paper || any(facts, "loading")))],
  ["stopped_live", facts => facts.trading?.live?.state === "stopped" && facts.trading.paper?.state === "running"],
  ["stopped_paper", facts => facts.trading?.paper?.state === "stopped" && facts.trading.live?.state === "running"],
  ["stopped", facts => any(facts, "stopped")],
  ["ended", facts => facts.series?.pilot.level === "ended"],
  ["limit", facts => facts.series?.pilot.level === "full"],
  ["result_unread", facts => facts.report === "failed" || facts.series?.accounts === null],
  ["late", facts => facts.late || Boolean(facts.series?.points.length && !facts.series.current)],
  ["unchecked", facts => facts.unchecked || facts.todo === null || Boolean(facts.series?.points.length && facts.series.pilot.level === "unavailable")],
  ["not_started", facts => !started(facts)],
  ["running", facts => facts.trading !== null],
];

export function headlineId(facts: HeadlineFacts): HeadlineId {
  return ORDER.find(([, holds]) => holds(facts))?.[0] ?? "ready";
}

/** The stop a headline talks about: the newest one that is not settled. */
export function openStopAt({ trading }: HeadlineFacts): string | null {
  const open = [trading?.live, trading?.paper].flatMap(item => item && ["unconfirmed", "emergency", "stopping", "stopped"].includes(item.state) && item.at ? [item.at] : []);
  const part = trading?.intraday;
  if (part?.at && ["unconfirmed", ...INTRADAY_STOPPING].includes(part.phase)) open.push(part.at);
  return open.sort().at(-1) ?? null;
}

// Made-up variations of the desk fixtures, so every state of the page can be opened with ?qa=<name>.
import { pilotFixture } from "./pilot-synthetic.mjs";

const known = value => ({ status: "known", value });
const points = (body, source, change) => ({ ...body, portfolios: body.portfolios.map(series => series.source === source ? { ...series, ...change(series) } : series) });
const empty = { points: [], booked: null, as_of: null, start: null, weekly: null, holdings: null };

/** Nothing waits, every login is healthy and every read is current. */
const quiet = {
  "/api/desk/overview": body => ({ ...body, needs_you: { ...body.needs_you, ...known([]) } }),
  "/api/desk/credentials": body => ({ ...body, items: body.items.slice(0, 2).map(item => ({ ...item, phase: "not_due", requires_action: false, renewal: undefined, expiry: { status: "known", at: "2027-06-01T00:00:00Z", source: "platform" } })), credential_calendar: undefined }),
};
const unstarted = now => ({
  ok: true, schema_version: "qsl.desk.pilot_status.v1", generated_at: now, complete: true, services: { paper: null, live: null }, unreported: ["paper", "live"],
  ops: Object.fromEntries(["paper", "live", "intraday"].map(name => [name, { stops: [], complete: true, latest_request_at: null, ...(name === "live" ? {} : { decisions: [] }) }])), stop_repository: null,
});

const SPLITS = { "ibkr/soxl": [0.62, 0.18, 0, 0, 0.2], "ibkr/tqqq": [0.455, 0.195, 0.1, 0.05, 0.2], "schwab/core": [0.4, 0.3, 0.1, 0, 0.2] };
const GROUPS = [["stocks", "Stocks and gold", "a"], ["dividend", "Dividend stocks", "b"], ["trend", "Trend", "c"], ["intraday", "Intraday", "open"], ["bonds", "Short-term bonds", "hatched"]];

/** Adds what each account holds; the other accounts do not report it. */
export const withHoldings = body => ({ ...body, book: { ...body.book, value: body.book.value.map(row => SPLITS[row.target_id] && row.nav.amount ? { ...row,
  holdings: { date: row.nav.observed_at.slice(0, 10), currency: row.nav.currency,
    groups: GROUPS.flatMap(([id, label, tone], i) => SPLITS[row.target_id][i] ? [{ id, label, tone, value: row.nav.amount * SPLITS[row.target_id][i] }] : []) } } : row) } });

const VARIANTS = {
  "desk-running": quiet,
  "desk-not-started": { ...quiet, "/api/desk/portfolio": body => ({ ...points(points(body, "LIVE", () => ({ ...empty, accounts: 0 })), "PAPER", () => empty) }) },
  "desk-first-close": { ...quiet, "/api/desk/portfolio": body => points(points(body, "LIVE", () => ({ ...empty, accounts: 0 })), "PAPER", series => ({
    points: [{ ...series.points[0], drawdown: 0 }], start: series.points[0].date ,
    holdings: { ...series.holdings, date: series.points[0].date, groups: series.holdings.groups.map(group => ({ ...group, value: group.value * series.points[0].value / series.points.at(-1).value })) } })) },
  "desk-loss": { ...quiet, "/api/desk/portfolio": body => points(body, "LIVE", series => ({ pilot: { ...series.pilot, level: "two thirds" },
    points: series.points.map(({ iwm, ...point }, i) => i < series.points.length - 1 ? point : { ...point, dia: null, drawdown: 0.223 }) })) },
  "desk-long-names": { "/api/desk/overview": body => ({ ...body, book: { ...body.book, value: body.book.value.map((row, i) =>
    ({ ...row, platform: `broker-${i + 1}`, platform_label: `A very long broker name for retirement savings ${i + 1}` })) } }) },
  "desk-result-fail": { ...quiet, "/api/desk/portfolio": () => null },
};
export const deskVariants = Object.keys(VARIANTS);

/** The changed answer; null stands for a source that does not answer. Other scenarios pass through. */
export function deskVariant(name, pathname, body) {
  const change = VARIANTS[name]?.[pathname];
  return change ? change(body) : body;
}
export const deskPilot = (name, now) => name === "desk-not-started" ? unstarted(now) : pilotFixture("pilot-running", now);

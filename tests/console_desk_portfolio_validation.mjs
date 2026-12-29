// The result chart, the money bars and the account list: guard, the rules behind every sentence, and the
// rendered states (running, PAPER, not started, late, failed, hidden amounts). Synthetic fixtures only.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { isPortfolio } from "../web/strategy-switch-console/frontend/src/desk/api/portfolio.ts";
import { deskText, deskTranslate as t } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";
import {
  accountLines, accountsTotal, isEarlierDay, lossState, moneyText, percentText, recentBookings, reportPhase, shownSeries,
} from "../web/strategy-switch-console/frontend/src/desk/home/portfolioModel.ts";
import { daySteps, growth, percentScale, placeLabels, runs } from "../web/strategy-switch-console/frontend/src/desk/home/chartModel.ts";
import { headlineId, openStopAt } from "../web/strategy-switch-console/frontend/src/desk/home/headlineModel.ts";
import { ok as overviewOk } from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/overview.ts";
import { portfolioFixture } from "./helpers/portfolio-fixture.mjs";

const seriesOf = (report, source) => report.portfolios.find(item => item.source === source);
const live = () => seriesOf(portfolioFixture("ok"), "LIVE");
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: ${actual} vs ${expected}`);

// ---------------------------------------------------------------- guard
assert.ok(isPortfolio(portfolioFixture("ok")));
assert.ok(isPortfolio(portfolioFixture("degraded")));
for (const [name, change] of [
  ["another schema version", r => { r.schema_version = "qsl.desk.portfolio.v1"; }],
  ["an unknown field", r => { r.extra = 1; }],
  ["a missing field", r => { delete r.portfolios[0].gaps; }],
  ["a number as text", r => { r.portfolios[0].points[0].value = "1"; }],
  ["an unknown level", r => { r.portfolios[0].pilot.level = "fine"; }],
  ["an unknown source", r => { r.portfolios[0].source = "DEMO"; }],
  ["two portfolios of one source", r => { r.portfolios[1].source = "LIVE"; }],
  ["a budget above 100%", r => { r.portfolios[0].budget = 30; }],
  ["an unknown fill", r => { r.portfolios[0].holdings.groups[0].tone = "gold"; }],
  ["a holding without a value", r => { r.portfolios[0].holdings.groups[0].value = null; }],
  ["a comparison without its index", r => { delete r.portfolios[0].points[0].dia.index; }],
]) {
  const report = portfolioFixture("ok");
  change(report);
  assert.equal(isPortfolio(report), false, `${name} is refused`);
}
assert.equal(isPortfolio(null), false);
{
  const older = portfolioFixture("ok");
  for (const series of older.portfolios) {
    delete series.holdings;
    for (const point of series.points) { delete point.dia; delete point.iwm; }
  }
  assert.ok(isPortfolio(older), "a server without holdings and the two newer comparisons still works");
  assert.deepEqual(growth(seriesOf(older, "LIVE").points).missing, ["dia", "iwm"], "and what it does not send is named, not drawn");
}

// ---------------------------------------------------------------- phases
const empty = accounts => ({ ...live(), accounts, points: [] });
assert.equal(reportPhase(empty(null)), "unread");
assert.equal(reportPhase(empty(0)), "none");
assert.equal(reportPhase(empty(2)), "waiting");
assert.equal(reportPhase({ ...live(), points: live().points.slice(0, 1) }), "first");
assert.equal(reportPhase(live()), "running");
const broken = live();
broken.points.at(-1).earned = null;
assert.equal(reportPhase(broken), "broken", "an unconfirmed flow never shows a result");

// ---------------------------------------------------------------- which portfolio is on screen
{
  const report = portfolioFixture("ok"), [first, second] = ["LIVE", "PAPER"].map(source => seriesOf(report, source));
  assert.deepEqual(shownSeries(report, null), { series: first, choice: true }, "real money comes first");
  assert.equal(shownSeries(report, "PAPER").series, second);
  const before = { ...report, portfolios: [{ ...first, points: [] }, second] };
  assert.deepEqual(shownSeries(before, "LIVE"), { series: second, choice: false }, "practice stands in until real money has values");
  assert.equal(shownSeries({ ...report, portfolios: [] }, null).series, null);
}

// ---------------------------------------------------------------- returns, breaks, scale and labels
{
  const points = live().points, last = points.at(-1), data = growth(points);
  assert.deepEqual(data.lines.map(line => line.id), ["me", "qqq", "spy", "dia", "iwm"]);
  near(data.lines[0].end, last.index - 1, "own return");
  near(data.lines[1].end, last.qqq.index - 1, "comparison return");
  assert.equal(data.lines[0].values[0], 0, "every line starts at zero");
  last.spy = null;
  points[3].dia = null;
  const partial = growth(points);
  assert.deepEqual([partial.lines.map(line => line.id), partial.missing], [["me", "qqq", "dia", "iwm"], ["spy"]], "a comparison without a last value is named, not drawn");
  assert.equal(partial.lines[2].values[3], null, "a missing value stays unknown, not zero");
}
{
  const { breaks, dates } = growth(seriesOf(portfolioFixture("degraded"), "PAPER").points);
  assert.equal(breaks.length, 1, "the hole in the closes is one break");
  const [from, to] = breaks[0], steps = daySteps(dates);
  assert.ok(steps[to] - steps[from] > 1, "a break keeps its width");
}
assert.deepEqual(daySteps(["2026-10-30", "2026-11-02", "2026-11-04"]), [0, 1, 3], "a weekend takes no width");
assert.deepEqual(runs([0, 1, null, 3, 4, 5], [[3, 4]]), [[0, 1], [3], [4, 5]], "nothing is drawn across a missing value or a break");
for (const values of [[0, 0.0001], [0, 0.17, -0.02], [0, -0.4], [0, 3.2]]) {
  const { low, high, ticks } = percentScale([{ id: "me", values, end: values.at(-1) }]);
  assert.ok(ticks.length && ticks.length <= 5 && ticks.includes(0), `zero is on the scale: ${ticks}`);
  assert.ok(values.every(value => value > low && value < high) && ticks.every(tick => tick >= low && tick <= high));
}
{
  const wanted = [40, 41, 39, 200, 199].map(y => ({ y, size: { up: 12, down: 8 } }));
  const placed = placeLabels(wanted, 205), order = [...placed].sort((a, b) => a - b);
  assert.ok(order.every((y, i) => !i || y - order[i - 1] >= 20 - 1e-9), "labels never overlap");
  assert.ok(order[0] >= 12 && order.at(-1) <= 197, "and stay inside the picture");
  assert.ok(placed[2] < placed[0] && placed[0] < placed[1], "in the order of their lines");
}

// ---------------------------------------------------------------- the first sentence
{
  const run = state => ({ state, at: null });
  const calm = { overview: "ready", report: "ready", series: { ...live(), current: true }, stopOpen: false, todo: 0, unchecked: false, late: false,
    trading: { paper: run("running"), live: run("running"), intraday: { phase: "running", shadow: false } } };
  const says = (id, over, why) => assert.equal(headlineId({ ...calm, ...over }), id, why ?? id);
  const trading = over => ({ trading: { ...calm.trading, ...over } });
  says("running", {});
  says("unconfirmed", { ...trading({ live: run("unconfirmed") }), todo: 3, overview: "failed" }, "an unconfirmed stop goes before everything");
  says("unconfirmed", { stopOpen: true, trading: null }, "also when the sign-in does not see the controls");
  says("unconfirmed", trading({ intraday: { phase: "unconfirmed", shadow: false } }));
  says("emergency", trading({ live: run("emergency") }));
  says("stopping", trading({ paper: run("stopping") }));
  says("unread", { overview: "failed" });
  says("contract", { overview: "contract" });
  says("todo", { todo: 1 });
  says("unknown", trading({ live: run("unknown") }));
  says("warned", trading({ paper: run("warned") }));
  says("warned", trading({ intraday: { phase: "running", shadow: false, warned: true } }), "an intraday problem is never \"nothing to do\"");
  says("loading", trading({ live: undefined }), "a program that was not read yet is not running");
  says("stopped_live", trading({ live: run("stopped") }));
  says("stopped_paper", trading({ paper: run("stopped") }));
  says("stopped", trading({ live: run("stopped"), paper: run("stopped") }));
  says("result_unread", { report: "failed" });
  says("late", { late: true });
  says("late", { series: { ...live(), current: false } });
  says("unchecked", { unchecked: true });
  says("unchecked", { todo: null }, "an unknown to-do list is not an empty one");
  says("limit", { series: { ...live(), current: true, pilot: { ...live().pilot, level: "full" } } });
  says("not_started", trading({ paper: run("not_started"), live: run("not_started") }));
  says("ready", { trading: null }, "without the controls the page does not claim that anything runs");
  const at = "2026-11-02T10:00:00Z", later = "2026-11-02T11:00:00Z";
  assert.equal(openStopAt({ ...calm, ...trading({ paper: { state: "stopped", at }, live: { state: "stopping", at: later } }) }), later);
}

// ---------------------------------------------------------------- loss state, every level
const loss = (level, over = {}) => lossState({ ...live(), ...over, pilot: { level, book: "full", manual_trades: 0 } });
for (const [level, id, tone] of [
  ["normal", "normal", "ok"], ["one third", "one_third", "attn"], ["two thirds", "two_thirds", "attn"], ["full", "full", "block"],
  ["second stage (15% tier)", "second", "attn"], ["ended", "ended", "block"], ["unavailable", "unavailable", "unknown"],
]) {
  const state = loss(level);
  assert.equal(state.tone, tone, `${level}: tone`);
  assert.equal(state.does, `loss.does.${id}`);
  assert.equal(state.limit, id === "second" ? 0.15 : 0.3, `${level}: limit`);
}
assert.match(t("loss.does.unavailable"), /Do not read this as normal/);
assert.match(t("loss.does.full"), /does not sell everything/, "a reached limit is not sold as a liquidation");
assert.equal(loss("normal", { budget: null }).used, null, "no limit, no meter");
assert.equal(loss("normal", { points: [] }).drawdown, null);
{
  const deep = live();
  deep.points.at(-1).drawdown = 0.5;
  assert.equal(lossState(deep).used, 1, "the meter never runs over");
}

{
  const deep = live(), last = deep.points.at(-1);
  Object.assign(last, { value: 900, drawdown: 0.1 });
  const { below, most } = lossState({ ...deep, budget: 0.3 });
  near(below, 100, "below the highest value, in money");
  near(most, 300, "the most it may be, in money");
}

// ---------------------------------------------------------------- bookings
{
  const series = live(), rows = recentBookings(series, "2026-10-30");
  assert.deepEqual(rows.map(row => row.date), ["2026-10-30", "2026-10-01", "2026-08-03"], "newest first, each day once");
  assert.deepEqual(rows[1], { date: "2026-10-01", deposit: 0, withdrawal: 4000 });
  const pending = recentBookings({ ...series, points: [], booked: { flow: 50, deposit: 50, withdrawal: 0 } }, "2026-11-02");
  assert.deepEqual(pending, [{ date: "2026-11-02", deposit: 50, withdrawal: 0 }], "a booked day counts before its balance is complete");
}

// ---------------------------------------------------------------- number text
assert.equal(moneyText(null, "USD"), "—");
assert.equal(moneyText(1234.5, "USD", { signed: true }), "+$1,234.50");
assert.equal(moneyText(-1234.5, "USD", { digits: 0, hidden: true }), "••••");
assert.equal(percentText(null), "—");
assert.equal(percentText(0.0123, true), "+1.2%");
assert.equal(percentText(-0.0123), "−1.2%");
assert.equal(percentText(-0.0001, true), "0.0%", "a value that rounds to zero has no sign");
assert.equal(isEarlierDay("2026-10-30T20:00:00Z", "2026-10-31T01:00:00Z", "America/New_York"), false, "days follow the display zone");
assert.equal(isEarlierDay("2026-10-29T20:00:00Z", "2026-10-31T01:00:00Z", "America/New_York"), true);

// ---------------------------------------------------------------- accounts: any platform, PAPER apart, missing is not zero
const known = (id, amount, currency) => ({ ...overviewOk.book[0], target_id: id, nav: { status: "known", amount, currency, usd: null, observed_at: "2026-11-02T14:00:00Z" } });
const book = [
  known("newbroker/a", "1000.00", "USD"), known("newbroker/b", "7800.00", "HKD"), known("other/c", "5.00", "JPY"),
  known("other/paper", "99999.00", "USD"), { ...known("other/d", "1", "USD"), nav: { status: "unknown", reason: "read_failed" } },
];
const dormant = [{ platform: "third", platform_label: "Third Broker", count: 2, last_nav: [{ amount: "200.00", currency: "USD", observed_at: "2026-10-01T00:00:00Z" }] }];
const lines = accountLines(book, dormant, "USD", { HKD: "0.128205" }, { name: row => row.target_id, isPaper: row => row.target_id.endsWith("/paper") });
assert.equal(lines.length, 7, "every account has a line, whatever the platform");
{
  const { total, count, missing } = accountsTotal(lines);
  assert.equal(count, 6, "PAPER is not a real account");
  assert.equal(missing, 3, "no rate, failed read and no balance are missing");
  assert.ok(Math.abs(total - 2200) < 1, `the total holds real accounts only: ${total}`);
}
{
  const twice = shared_account => accountsTotal(accountLines(
    [known("broker/a", "1000.00", "USD"), { ...known("broker/b", "900.00", "USD"), shared_account }], [], "USD", {},
    { name: row => row.target_id, isPaper: () => false }));
  assert.deepEqual(twice("duplicate"), { total: 1000, count: 1, missing: 0 }, "one broker account counts once");
  assert.deepEqual(twice("conflict"), { total: 1000, count: 2, missing: 1 }, "a disputed value is missing");
}
assert.deepEqual(accountsTotal([]), { total: null, count: 0, missing: 0 }, "no account is not a zero total");
assert.equal(lines[4].reason, "read_failed");

// ---------------------------------------------------------------- rendering
const frontend = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
const require = createRequire(join(frontend, "package.json"));
const h = require("react").createElement;
const { renderToStaticMarkup: render } = require("react-dom/server");
const code = require("esbuild").buildSync({
  stdin: { resolveDir: join(frontend, "src"), loader: "tsx", contents: `
    export { Overview } from "./desk/home/Overview";
    export { Parts } from "./desk/home/Parts";
    export { Accounts } from "./desk/home/Accounts";` },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
  external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
}).outputFiles[0].text;
const mod = { exports: {} };
new Function("require", "module", "exports", code)(require, mod, mod.exports);
const { Overview, Parts, Accounts } = mod.exports;
const noRaw = (html, name) => assert.equal(/\bnull\b|undefined|NaN|\[object/.test(html), false, `${name}: no raw value in the page`);
const page = (load, over = {}) => {
  const html = render(h(Overview, { load, onRetry() {}, wanted: null, onWanted() {}, hidden: false, ribbon: null, book: [], t, ...over }));
  noRaw(html, load.state);
  return html;
};
const ready = (data, source = "live") => ({ state: "ready", result: { data, source } });
const only = (series, base = portfolioFixture("ok")) => ({ ...base, portfolios: [series] });

const count = (html, text) => html.split(text).length - 1;

{
  const html = page(ready(portfolioFixture("ok")));
  for (const text of ["Where the money is", "Below the highest value", "Real money", "Practice", "Nasdaq 100", t("facts.title")]) {
    assert.ok(html.includes(text), `the running result says "${text}"`);
  }
  assert.ok(html.includes('role="meter"'), "the loss has a meter");
  assert.equal(html.includes('data-sample="true"'), false, "live data has no sample marker");
  assert.ok(page(ready(portfolioFixture("ok"), "mock")).includes('data-sample="true"'), "sample data is marked");
  const hidden = page(ready(portfolioFixture("ok")), { hidden: true });
  assert.equal(/\$\d/.test(hidden), false, "hidden amounts print no money at all");
  assert.ok(/\d\.\d%/.test(hidden), "percentages stay");
  const bare = page(ready(only({ ...live(), holdings: null })));
  assert.equal(bare.includes("Where the money is"), false, "without reported holdings there is no bar");
}
{
  const html = page(ready(only({ ...empty(0), source: "PAPER", holdings: null })));
  assert.match(html, /data-phase="none"/);
  assert.equal(/role="meter"|\$0|0\.0%/.test(html), false, "before the start there is no zero result");
  const late = page(ready(only(seriesOf(portfolioFixture("degraded"), "PAPER"))));
  assert.match(late, new RegExp(t("chart.gap").replace(/[.?]/g, "\\$&")), "a break in the closes is named");
}
{
  const unavailable = { ...live(), pilot: { level: "unavailable", book: "unavailable", manual_trades: null } };
  assert.match(page(ready(only(unavailable))), /data-tone="unknown".*Do not read this as normal/s, "unavailable never reads as fine");
  assert.match(page(ready(only(empty(null)))), new RegExp(t("start.unread")));
  assert.ok(page(ready(only(broken))).includes(t("result.broken")), "a broken result says so");
  const first = page(ready(only({ ...live(), points: live().points.slice(0, 1), weekly: null })));
  assert.ok(first.includes(t("start.first")));
  assert.equal(/0\.0%/.test(first.split('role="meter"')[0].split("Where the money is")[0]), false, "the first close shows no zero return");
}
assert.match(page({ state: "failed", kind: "http" }), /The chart and the amounts cannot be shown.*<button/s, "a failed read offers a retry");
assert.ok(page(ready({ ...portfolioFixture("ok"), portfolios: [] })).includes(t("report.absent")));

{
  const parts = over => render(h(Parts, { t, report: portfolioFixture("ok"), intraday: null, ...over }));
  const html = parts();
  assert.equal(/<button|<input|role="switch"/.test(html), false, "a part without a route has no control");
  assert.equal(count(html, 'data-unknown="true"'), 2, "intraday and trend are not reported, not off");
  assert.match(parts({ intraday: { phase: "unread", shadow: false } }), /State unknown/, "an unread part is not called on");
  noRaw(html + parts({ report: null }), "parts");
}

{
  const at = "2026-11-02T14:00:00Z";
  const list = over => render(h(Accounts, { t, lines, unread: false, base: "USD", credentials: [], credentialsReadAt: at, hidden: false, stale: false, sample: null, nowIso: at, timeZone: "UTC", ...over }));
  const html = list();
  assert.match(html, /<h1[^>]*>.*\$2,200.*<\/h1>/s, "the total holds real accounts only");
  const paper = html.indexOf("$99,999");
  assert.ok(paper > html.indexOf(t("acct.paper_note")), "PAPER sits in its own block");
  assert.ok(html.includes("Third Broker, account 2 of 2"), "an account the system does not follow still has a row");
  assert.ok(html.includes("No exchange rate, not in the total"));
  assert.ok(html.includes("3 accounts have no usable value"), "the list says what the sum leaves out");
  assert.ok(html.includes("Split not reported"), "an unreported split is named");
  assert.ok(list({ stale: true }).includes(t("acct.stale")));
  assert.match(html, /as of 00:00 UTC on 1 October/, "an old balance names its day");
  assert.equal(/\$\d/.test(list({ hidden: true })), false, "hidden amounts stay hidden, also in titles");
  const unread = list({ lines: [], unread: true });
  assert.match(unread, /could not be read/);
  assert.equal(/\$0/.test(unread), false, "an unread list is not a zero total");
  noRaw(html, "accounts");
}

// Fixture alerts carry a text key; server text passes through untouched.
assert.match(deskText("alerts.mock.config_drift.title"), /US Core Combo/);
assert.equal(deskText("Saved value differs"), "Saved value differs");

console.log("console_desk_portfolio_validation: PASS (guard, returns, first sentence, loss levels, bookings, total, rendered states; synthetic only)");

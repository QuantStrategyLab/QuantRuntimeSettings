// The result report and the account total: guard, rules behind every sentence, and the rendered
// states (running, PAPER, not started, late, failed, hidden amounts). Synthetic fixtures only.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { isPortfolio } from "../web/strategy-switch-console/frontend/src/desk/api/portfolio.ts";
import { deskText, deskTranslate as t } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";
import {
  accountLines, accountsTotal, isEarlierDay, linePoints, lossState, moneyText, percentText, recentBookings, reportPhase, resultRows,
} from "../web/strategy-switch-console/frontend/src/desk/home/portfolioModel.ts";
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
]) {
  const report = portfolioFixture("ok");
  change(report);
  assert.equal(isPortfolio(report), false, `${name} is refused`);
}
assert.equal(isPortfolio(null), false);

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

// ---------------------------------------------------------------- results after the same deposits
{
  const series = live(), last = series.points.at(-1), rows = resultRows(series);
  assert.deepEqual(rows.map(row => row.id), ["me", "mix", "qqq", "spy"]);
  near(rows[0].earned, last.earned, "own result");
  near(rows[0].ratio, last.index - 1, "own return");
  const paid = last.value - last.earned;
  for (const row of rows.slice(1)) near(row.earned, last[row.id].value - paid, `${row.id} is measured from the same deposits`);
  assert.ok(rows.every(row => row.below >= 0 && row.below < 1), "distance from the peak is a fraction");
  last.qqq = null;
  assert.deepEqual(resultRows(series)[2], { id: "qqq", earned: null, ratio: null, below: null }, "a missing comparison stays unknown");
  assert.deepEqual(resultRows(empty(0)), []);
}

// ---------------------------------------------------------------- lines and breaks
{
  const points = seriesOf(portfolioFixture("degraded"), "PAPER").points;
  const line = linePoints(points, "me");
  assert.equal(line.length, points.length);
  assert.equal(line[0].value, 100, "every line starts at 100");
  assert.equal(line.filter(point => point.gap).length, 1, "the hole in the closes is marked once");
  points[5].mix = null;
  const mix = linePoints(points, "mix");
  assert.equal(mix.length, points.length - 1, "a missing value is left out, not drawn as zero");
  assert.equal(mix[5].gap, true, "and the next value is marked as a break");
  assert.equal(mix[5].peak, undefined, "only the portfolio carries its peak");
}

// ---------------------------------------------------------------- loss state, every level
const loss = (level, over = {}) => lossState({ ...live(), ...over, pilot: { level, book: "full", manual_trades: 0 } });
for (const [level, id, tone] of [
  ["normal", "normal", "ok"], ["one third", "one_third", "attn"], ["two thirds", "two_thirds", "attn"], ["full", "full", "block"],
  ["second stage (15% tier)", "second", "attn"], ["ended", "ended", "block"], ["unavailable", "unavailable", "unknown"],
]) {
  const state = loss(level);
  assert.equal(state.tone, tone, `${level}: tone`);
  assert.equal(state.title, `loss.level.${id}`);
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
    export { PortfolioReport } from "./desk/home/PortfolioReport";
    export { Parts } from "./desk/home/Parts";
    export { Total } from "./desk/home/Total";
    export { Accounts } from "./desk/home/Accounts";` },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
  external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
}).outputFiles[0].text;
const mod = { exports: {} };
new Function("require", "module", "exports", code)(require, mod, mod.exports);
const { PortfolioReport, Parts, Total, Accounts } = mod.exports;
const noRaw = (html, name) => assert.equal(/\bnull\b|undefined|NaN|\[object/.test(html), false, `${name}: no raw value in the page`);
const page = (load, over = {}) => {
  const html = render(h(PortfolioReport, { load, onRetry() {}, hidden: false, t, ...over }));
  noRaw(html, load.state);
  return html;
};
const ready = (data, source = "live") => ({ state: "ready", result: { data, source } });
// Only the LIVE side is on screen first; a report with the sources swapped shows the PAPER data rules.
const only = (series, base = portfolioFixture("ok")) => ({ ...base, portfolios: [series] });

{
  const html = page(ready(portfolioFixture("ok")));
  for (const text of ["Result since", "the comparison mix by", "Below the peak", "signed limit", "QQQ", "S&amp;P 500", "1 manual trade", "Deposit $5,000"]) {
    assert.ok(html.includes(text), `the running report says "${text}"`);
  }
  // On its own day the weekly mark repeats the line above it; from the next day on it says something else.
  const weekly = value => page(ready(only({ ...live(), weekly: value && { ...live().weekly, ...value } })));
  assert.equal(weekly({}).includes("Weekly mark"), false, "the same result is not said twice");
  assert.ok(weekly({ pp: live().weekly.pp + 1 }).includes("Weekly mark") && weekly({ dollars: live().weekly.dollars + 100 }).includes("Weekly mark"));
  assert.match(weekly(null), /weekly mark/i, "a missing mark is named");
  assert.ok(html.includes('role="meter"'), "the loss has a meter");
  assert.equal(html.includes('data-sample="true"'), false, "live data has no sample marker");
  assert.ok(page(ready(portfolioFixture("ok"), "mock")).includes('data-sample="true"'), "sample data is marked");
  const hidden = page(ready(portfolioFixture("ok")), { hidden: true });
  assert.equal(/\$\d/.test(hidden), false, "hidden amounts print no money at all");
  assert.ok(/\d\.\d%/.test(hidden), "percentages stay");
}
{
  const html = page(ready(portfolioFixture("degraded")));
  for (const text of ["Real-money results have not started", "What is missing", "What happens next", "Not real money", "Show PAPER practice"]) {
    assert.ok(html.includes(text), `before the start the page says "${text}"`);
  }
  assert.equal(html.includes('role="meter"'), false);
  const late = page(ready(only({ ...seriesOf(portfolioFixture("degraded"), "PAPER"), source: "LIVE" })));
  assert.match(late, /Delayed\. The last complete day is Oct 27/);
  assert.match(late, /1 break in the daily balances/);
  assert.match(late, /not confirmed yet/, "unconfirmed flows are named");
}
{
  const html = page(ready(only({ ...live(), pilot: { level: "unavailable", book: "unavailable", manual_trades: null } })));
  assert.match(html, /data-tone="unknown"/);
  assert.match(html, /Loss level not available/);
  assert.equal(html.includes("follows its plan without changes"), false, "unavailable never reads as fine");
  const unread = page(ready(only(empty(null))));
  assert.match(unread, /could not be confirmed/);
  assert.match(page(ready(only(broken))), /Not available/);
  const first = page(ready(only({ ...live(), points: live().points.slice(0, 1), weekly: null })));
  assert.match(first, /The first result comes after the next market close/);
  assert.equal(first.includes("<table"), false, "the first day has no table of zeros");
}
assert.match(page({ state: "failed", kind: "http" }), /Account values are not affected/);
assert.match(page({ state: "failed", kind: "http" }), /<button/, "a failed read offers a retry");
assert.match(page(ready({ ...portfolioFixture("ok"), portfolios: [] })), /sent no Real money portfolio/);

{
  const html = render(h(Parts, { t, report: portfolioFixture("ok") }));
  assert.equal(/<button|<input|role="switch"/.test(html), false, "a part without a route has no control");
  assert.equal((html.match(/data-unknown="true"/g) ?? []).length, 2, "intraday and trend are not reported, not off");
  noRaw(html + render(h(Parts, { t, report: null })), "parts");
}

const asOf = { at: "2026-11-02T14:00:00Z", ageSeconds: 60, status: "ready" };
{
  const total = over => render(h(Total, { t, lines, base: "USD", unread: false, sample: false, hidden: false, asOf, timeZone: "UTC", ...over }));
  assert.match(total(), /\$2,200/);
  assert.match(total(), /3 accounts have no usable value/);
  assert.equal(/\$\d/.test(total({ hidden: true })), false);
  const unread = total({ lines: [], unread: true });
  assert.match(unread, /could not be read/);
  assert.equal(/\$0/.test(unread), false, "an unread list is not a zero total");
  assert.match(total({ asOf: { ...asOf, status: "stale" } }), /data-stale="true"/);
}
{
  const list = over => render(h(Accounts, { t, lines, base: "USD", credentials: [], credentialsReadAt: asOf.at, hidden: false, asOf, nowIso: asOf.at, timeZone: "UTC", ...over }));
  const html = list();
  const [real, paper] = html.split('id="desk-paper"');
  assert.ok(paper.includes("$99,999") && !real.includes("$99,999"), "PAPER sits in its own block");
  assert.ok(real.includes("Third Broker, account 2 of 2"), "an account the system does not follow still has a row");
  assert.ok(real.includes("No exchange rate, not in the total"));
  assert.ok(real.includes("3 accounts have no usable value"), "the list says what the sum leaves out");
  const gap = list({ asOf: { ...asOf, status: "unavailable" } });
  assert.equal(gap.includes("Data is unavailable"), false, "one missing account does not call all values unavailable");
  assert.match(list({ lines: [], asOf: { ...asOf, status: "unavailable" } }), /Data is unavailable/);
  assert.match(real, /as of Oct 1|as of 2026-10-01/, "an old balance names its day");
  assert.equal(/\$\d/.test(list({ hidden: true })), false, "hidden amounts stay hidden, also in titles");
  noRaw(html, "accounts");
}

// Fixture alerts carry a text key; server text passes through untouched.
assert.match(deskText("alerts.mock.config_drift.title"), /US Core Combo/);
assert.equal(deskText("Saved value differs"), "Saved value differs");

console.log("console_desk_portfolio_validation: PASS (guard, results, loss levels, bookings, total, rendered states; synthetic only)");

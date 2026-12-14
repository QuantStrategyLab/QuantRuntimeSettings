// Desk (Meridian) mock layer: fixtures match schemas/desk (BE-0), guards accept them and reject
// corrupted shapes, and the live/mock switch behaves. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import * as session from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/session.ts";
import * as ribbon from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/ribbon.ts";
import * as overview from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/overview.ts";
import * as accounts from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/accounts.ts";
import * as credentials from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/credentials.ts";
import * as switchTargets from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/switchTargets.ts";
import * as switchStrategies from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/switchStrategies.ts";
import { days } from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/shared.ts";
import {
  isAccounts, isCredentials, isOverview, isRead, isRibbon, isSession, isSwitchStrategies, isSwitchTargets,
} from "../web/strategy-switch-console/frontend/src/desk/api/guards.ts";
import { MOCK_FAILURE, loadMock, resolveMockScenario } from "../web/strategy-switch-console/frontend/src/desk/api/mock.ts";
import { DESK_PAGE_ENDPOINTS, DESK_SHELL_ENDPOINTS, DESK_SOURCES, DeskContractError, createDeskApi, fixtureExposure } from "../web/strategy-switch-console/frontend/src/desk/api/endpoints.ts";
import { HttpError } from "../web/strategy-switch-console/frontend/src/api/client.ts";

// 1. Fixtures validate against the BE-0 JSON schemas (Ajv comes from the Worker package, as in desk_contract_validation).
const require = createRequire(new URL("../web/strategy-switch-console/package.json", import.meta.url));
const Ajv2020 = require("ajv/dist/2020").default;
const addFormats = require("ajv-formats");
const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false });
addFormats(ajv);
const schemaDir = new URL("../schemas/desk/", import.meta.url);
const ids = {};
for (const file of readdirSync(schemaDir).filter(f => f.endsWith(".json") && f !== "manifest.json")) {
  const schema = JSON.parse(readFileSync(new URL(file, schemaDir), "utf8"));
  ajv.addSchema(schema);
  ids[file.slice(0, -5)] = schema.$id;
}
const validate = (name, value, label) => {
  const check = ajv.getSchema(ids[name]);
  assert.ok(check(value), `${label}: ${ajv.errorsText(check.errors)}`);
};
const fixtures = { session, ribbon, overview };
for (const [name, module] of Object.entries(fixtures)) {
  for (const scenario of ["ok", "degraded"]) validate(name, module[scenario], `${name}.${scenario}`);
}
const schemaFixtures = [
  ["accounts", accounts],
  ["switch-targets", switchTargets],
  ["switch-strategies", switchStrategies],
];
for (const [schemaName, module] of schemaFixtures) {
  for (const scenario of ["ok", "degraded", "empty"]) validate(schemaName, module[scenario], `${schemaName}.${scenario}`);
}
validate("error", MOCK_FAILURE, "fail scenario body");

// 2. Guards accept every fixture and reject shapes the UI must not render.
for (const scenario of ["ok", "degraded"]) {
  assert.ok(isSession(session[scenario]), `session.${scenario}`);
  assert.ok(isRibbon(ribbon[scenario]), `ribbon.${scenario}`);
  assert.ok(isOverview(overview[scenario]), `overview.${scenario}`);
  assert.ok(isAccounts(accounts[scenario]), `accounts.${scenario}`);
  assert.ok(isCredentials(credentials[scenario]), `credentials.${scenario}`);
  assert.ok(isSwitchTargets(switchTargets[scenario]), `switchTargets.${scenario}`);
  assert.ok(isSwitchStrategies(switchStrategies[scenario]), `switchStrategies.${scenario}`);
}
for (const scenario of ["empty"]) {
  assert.ok(isAccounts(accounts[scenario]), `accounts.${scenario}`);
  assert.ok(isCredentials(credentials[scenario]), `credentials.${scenario}`);
  assert.ok(isSwitchTargets(switchTargets[scenario]), `switchTargets.${scenario}`);
  assert.ok(isSwitchStrategies(switchStrategies[scenario]), `switchStrategies.${scenario}`);
}
const clone = value => structuredClone(value);
assert.equal(isRead({ status: "unknown", reason: "read_failed", value: "0" }), false, "unknown never carries a value");
assert.equal(isRead({ status: "known", value: "x" }), false, "known needs observed_at");
assert.equal(isRead({ status: "unknown", reason: "made_up" }), false, "reason enum");
assert.equal(isRead({ status: "stale", value: 1, observed_at: "2026-11-02T14:00:00Z" }), false, "stale needs age");
assert.equal(isRead({ status: "known", value: "stopped", observed_at: "2026-11-02T14:00:00Z" }, v => v === "running"), false, "value guard");
let bad = clone(overview.ok); bad.totals.nav = 1189800; assert.equal(isOverview(bad), false, "money must be a decimal string");
bad = clone(overview.ok); bad.book[0].runtime = { status: "unknown", reason: "read_failed", value: "stopped" }; assert.equal(isOverview(bad), false, "unknown runtime cannot claim stopped");
bad = clone(overview.ok); bad.needs_you = Array(6).fill(overview.ok.needs_you[0]); assert.equal(isOverview(bad), false, "needs_you max 5");
bad = clone(overview.ok); bad.equity_curve.portfolio.indexed.pop(); assert.equal(isOverview(bad), false, "curve arrays align");
bad = clone(overview.ok); bad.schema_version = "qsl.desk.overview.v2"; assert.equal(isOverview(bad), false, "schema version pinned");
bad = clone(ribbon.ok); bad.console_state.gateways = { status: "unknown", reason: "read_failed", value: "down" }; assert.equal(isRibbon(bad), false, "unknown gateway is not down");
bad = clone(session.ok); delete bad.server_time; assert.equal(isSession(bad), false, "session needs server_time");

// Calendar-invalid times must fail at every trusted live/mock boundary.
for (const invalid of [
  "2026-99-99T99:99:99Z", "2026-02-29T12:00:00Z", "2026-04-31T12:00:00Z",
  "2026-01-00T12:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:60:00Z",
  "2026-01-01T00:00:60Z", "2026-01-01T00:00:00.Z", "2026-01-01T00:00:00+00:00",
]) {
  for (const status of ["known", "stale", "unknown"]) {
    const read = status === "unknown" ? { status, reason: "read_failed", observed_at: invalid }
      : { status, value: "all_reachable", observed_at: invalid, age_seconds: 1 };
    assert.equal(isRead(read), false, `${status} rejects calendar-invalid time`);
  }
  const badSession = clone(session.ok); badSession.server_time = invalid;
  assert.equal(isSession(badSession), false, "session rejects impossible server time");
  const badRibbon = clone(ribbon.ok); badRibbon.generated_at = invalid;
  assert.equal(isRibbon(badRibbon), false, "envelope rejects impossible generation time");
  badRibbon.generated_at = ribbon.ok.generated_at;
  badRibbon.console_state.gateways.observed_at = invalid;
  assert.equal(isRibbon(badRibbon), false, "gateway rejects impossible observation time");
  const live = createDeskApi({ forcedScenario: null, sources: { ribbon: "live" }, delayMs: 0, fetchJson: async () => badRibbon });
  await assert.rejects(live.ribbon(), DeskContractError, "live endpoint rejects malformed time");
}
for (const valid of ["2024-02-29T23:59:59Z", "2000-02-29T00:00:00.123456Z", "2026-12-31T23:59:59.001Z"]) {
  assert.equal(isRead({ status: "known", value: 1, observed_at: valid }), true, "valid UTC calendar time");
}

for (const invalid of ["24:00", "12:60", "99:99", "1:30"]) {
  const badClock = clone(ribbon.ok); badClock.sessions[0].open_utc = invalid;
  assert.equal(isRibbon(badClock), false, "market clock rejects impossible UTC time");
}

// Invalid calendar/time fields must fail at every trusted timestamp boundary.
for (const at of ["2026-99-99T99:99:99Z", "2026-02-29T12:00:00Z", "2026-04-31T00:00:00Z",
  "2026-01-00T00:00:00Z", "2026-00-01T00:00:00Z", "2026-11-02T24:00:00Z",
  "2026-11-02T12:60:00Z", "2026-11-02T12:00:60Z", "2026-11-02T12:00:00+00:00"]) {
  assert.equal(isSession({ ...session.ok, server_time: at }), false, "invalid session time");
  for (const status of ["known", "stale"]) {
    const read = { status, value: "all_reachable", observed_at: at, age_seconds: 1 };
    assert.equal(isRead(read), false, "invalid observation time");
    const payload = clone(ribbon.ok); payload.console_state.gateways = read;
    const api = createDeskApi({ forcedScenario: null, delayMs: 0, sources: { ribbon: "live" }, fetchJson: async () => payload });
    await assert.rejects(api.ribbon(), DeskContractError);
  }
  assert.equal(isRibbon({ ...ribbon.ok, generated_at: at }), false, "invalid envelope time");
}
for (const at of ["2024-02-29T23:59:59Z", "2026-11-02T00:00:00.123456Z", "0099-01-01T00:00:00Z"]) {
  assert.ok(isRead({ status: "known", value: 1, observed_at: at }), "valid leap/fractional/early-year time");
}

// 3. Fixtures are internally consistent and synthetic.
const cents = text => BigInt(text.replace(".", ""));
const usd = overview.ok.book.reduce((sum, row) => sum + cents(row.nav.usd), 0n);
assert.equal(usd, cents(overview.ok.totals.nav), "ok totals equal the sum of book USD");
const dayChange = overview.ok.book.reduce((sum, row) => sum + cents(row.day_change.amount), 0n);
assert.equal(dayChange, cents(overview.ok.totals.day_change.amount), "day change adds up");
const included = overview.degraded.book.filter(row => row.nav.status === "known" && row.nav.usd !== null);
assert.equal(included.length, overview.degraded.totals.coverage.included, "partial coverage counts included accounts");
assert.equal(included.reduce((sum, row) => sum + cents(row.nav.usd), 0n), cents(overview.degraded.totals.nav), "partial total is not silent");
for (const scenario of ["ok", "degraded"]) for (const row of overview[scenario].book) {
  const spark = row.sparkline_30d;
  if (spark.points.length) {
    const span = days(spark.dates_from, Math.round((Date.parse(spark.dates_to) - Date.parse(spark.dates_from)) / 86400000) + 1);
    assert.equal(spark.points.length, span.length - spark.gap_dates.length, `${row.target_id}: points = days − gaps`);
    for (const gap of spark.gap_dates) assert.ok(span.includes(gap), `${row.target_id}: gap inside range`);
  } else {
    assert.equal(spark.dates_from, null, "no history has no dates");
  }
  assert.match(row.account_ref, /^[A-Z]{1,2}•••000[1-6]$/, "fake masked refs only");
  assert.equal(row.account_ref.slice(-4), row.account_suffix);
}
for (const scenario of ["ok", "degraded"]) {
  for (const broker of accounts[scenario].brokers) {
    for (const target of broker.targets) assert.match(target.account_ref, /^[A-Z]{1,2}•••000[1-6]$/, "fake masked refs only");
  }
  for (const target of switchTargets[scenario].targets) assert.match(target.account_ref, /^[A-Z]{1,2}•••000[1-6]$/, "fake masked refs only");
  for (const item of credentials[scenario].items) {
    assert.notEqual(item.phase, "14", "the desk reminder enum has no 14");
    assert.ok(["unknown", "not_due", "30", "7", "1", "expired"].includes(item.phase), `credential phase ${item.phase}`);
  }
}
const allFixtures = { session, ribbon, overview, accounts, credentials, switchTargets, switchStrategies };
// The offered runbook is public product documentation, never account data.
// Exempt only this exact URL and only in the runbook field; keep all other host checks.
const publicRunbook = "https://github.com/QuantStrategyLab/QuantRuntimeSettings/blob/main/docs/credential-maintenance.zh-CN.md";
// Broker portals are public official product pages, never account or cloud-console URLs.
const publicBrokerPortals = new Set(["https://portal.interactivebrokers.com/", "https://open.longportapp.com/"]);
const fixtureText = fixtures => JSON.stringify(fixtures, (key, value) => key === "runbook" && value === publicRunbook ? "repository-runbook"
  : key === "broker_portal" && publicBrokerPortals.has(value) ? "public-broker-portal" : value);
const text = fixtureText(allFixtures);
for (const fixtures of [
  { runbook: "https://private.example.invalid/runbook" },
  { runbook: `${publicRunbook}?account=fake-account` },
  { links: { broker_portal: "https://private.example.invalid/portal" } },
  { credential_host: publicRunbook },
  { login: "fake@example.invalid" },
]) assert.match(fixtureText(fixtures), /@|https?:\/\/(?!example)/, "all non-runbook hosts and emails remain rejected");
assert.doesNotMatch(text, /@|https?:\/\/(?!example)/, "no emails or real hosts");
const coreText = JSON.stringify({ session, ribbon, overview });
for (const match of coreText.matchAll(/"(\d{4}-\d{2}-\d{2})T/g)) assert.ok(match[1] >= "2026-09-01" && match[1] <= "2026-11-03", `synthetic time ${match[1]}`);
// Expiry fixtures may sit in the future; they are still synthetic.
const extraText = JSON.stringify({ accounts, credentials, switchTargets, switchStrategies });
for (const match of extraText.matchAll(/"(\d{4}-\d{2}-\d{2})T/g)) assert.ok(match[1] >= "2026-09-01" && match[1] <= "2026-12-31", `synthetic time ${match[1]}`);

// 4. Mock switch: ?mock= beats storage; 0/unknown values turn it off.
assert.equal(resolveMockScenario("", null), null);
assert.equal(resolveMockScenario("?mock=1", null), "ok");
assert.equal(resolveMockScenario("?mock=degraded", "fail"), "degraded");
assert.equal(resolveMockScenario("?mock=0", "ok"), null);
assert.equal(resolveMockScenario("?page=overview", "fail"), "fail");
assert.equal(resolveMockScenario("?mock=<script>", null), null);

// 5. Endpoint sources: session, credentials, the switch target list, alert delivery and the
//    five N1 read projections (ribbon, overview, accounts, switch strategies, performance)
//    are live; the alerts list and logs have no backend and stay mock.
assert.deepEqual(DESK_SOURCES, {
  session: "live", ribbon: "live", overview: "live", accounts: "live", credentials: "live",
  switchTargets: "live", switchStrategies: "live", performance: "live",
  alerts: "not_connected", alertDelivery: "live", logs: "not_connected",
});
const n1Golden = name => JSON.parse(readFileSync(new URL(`./fixtures/desk/n1-${name}.ok.json`, import.meta.url), "utf8"));
const calls = [];
const fetchJson = async path => {
  calls.push(path);
  if (path === "/api/desk/credentials") return structuredClone(credentials.ok);
  if (path === "/api/desk/switch/targets") return structuredClone(switchTargets.ok);
  if (path.startsWith("/api/desk/ribbon")) return n1Golden("ribbon");
  if (path === "/api/desk/accounts") return n1Golden("accounts");
  if (path.startsWith("/api/desk/switch/targets/")) return { ...n1Golden("switch-strategies"), target_id: "schwab/core" };
  return structuredClone(session.ok);
};
const api = createDeskApi({ forcedScenario: null, delayMs: 0, fetchJson });
const s = await api.session();
assert.deepEqual([s.source, s.scenario, calls], ["live", null, ["/api/session"]]);
const r = await api.ribbon("2026-11-02");
assert.deepEqual([r.source, r.scenario], ["live", null]);
assert.match(calls.at(-1), /^\/api\/desk\/ribbon\?date=\d{4}-\d{2}-\d{2}$/, "a valid UTC day is passed through");
assert.equal(r.data.schema_version, "qsl.desk.ribbon.v2");
const acc = await api.accounts();
assert.deepEqual([acc.source, acc.scenario], ["live", null]);
// N1: live reads accept only the strict v2 projection and pass it through unchanged.
assert.deepEqual(acc.data, n1Golden("accounts"));
const cred = await api.credentials();
assert.deepEqual([cred.source, cred.scenario, calls.at(-1)], ["live", null, "/api/desk/credentials"]);
assert.ok(cred.data.items.some(item => item.phase === "7"), "fixture covers the 7-day phase");
const st = await api.switchTargets();
assert.deepEqual([st.source, st.scenario], ["live", null]);
assert.equal(st.data.targets[0].target_id, "ibkr/tqqq");
const sc = await api.switchStrategies("schwab/core");
assert.deepEqual([sc.source, sc.scenario], ["live", null]);
assert.equal(calls.at(-1), "/api/desk/switch/targets/schwab%2Fcore/strategies", "the target id is encoded once");
assert.equal(sc.data.schema_version, "qsl.desk.switch_strategies.v2");
assert.equal(sc.data.target_id, "schwab/core");
assert.deepEqual(calls.filter(path => !path.startsWith("/api/desk/ribbon")), [
  "/api/session", "/api/desk/accounts", "/api/desk/credentials", "/api/desk/switch/targets",
  "/api/desk/switch/targets/schwab%2Fcore/strategies",
], "each live read hits its own route once");
assert.equal(calls.length, 6);
// Mock (?mock=): v1 fixtures, normalised to N1, never on the network, and copies.
const mocked = createDeskApi({ forcedScenario: "ok", delayMs: 0, fetchJson });
calls.length = 0;
const mr = await mocked.ribbon();
assert.deepEqual([mr.source, mr.scenario], ["mock", "ok"]);
const macc = await mocked.accounts();
assert.equal(macc.data.schema_version, "qsl.desk.accounts.v2");
assert.equal(macc.data.brokers.status, "known");
assert.equal(macc.data.brokers.value.length, 5);
const msc = await mocked.switchStrategies("schwab/core");
assert.deepEqual([msc.source, msc.scenario], ["mock", "ok"]);
assert.equal(msc.data.schema_version, "qsl.desk.switch_strategies.v2");
assert.deepEqual(msc.data.domain.value, "us_equity");
assert.equal(msc.data.catalog_revision.status, "unknown", "a fixture label is not a projection fingerprint");
assert.equal(calls.length, 0, "mock endpoints never hit the network");
mr.data.tape.value.length = 0;
assert.ok((await mocked.ribbon()).data.tape.value.length > 0, "mock responses are copies");
const forced = createDeskApi({ forcedScenario: "degraded", delayMs: 0, fetchJson });
assert.equal((await forced.session()).source, "mock");
assert.equal((await forced.overview()).data.totals.status, "partial");
calls.length = 0;
assert.equal((await forced.credentials()).source, "mock", "a forced scenario overrides the live sources");
assert.equal((await forced.switchTargets()).source, "mock", "a forced scenario overrides the target list too");
assert.equal(calls.length, 0, "a forced scenario never hits the network");
const failing = createDeskApi({ forcedScenario: "fail", delayMs: 0, fetchJson });
await assert.rejects(failing.overview(), error => error instanceof HttpError && error.status === 503 && error.payload.error === "store_unavailable");
await assert.rejects(failing.switchStrategies("ibkr/tqqq"), HttpError);
const n1Overview = JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8"));
let liveOverview = overview.ok;
const allLive = createDeskApi({ forcedScenario: null, delayMs: 0, sources: { session: "live", ribbon: "live", overview: "live" },
  fetchJson: async path => { calls.push(path); return path.startsWith("/api/desk/ribbon") ? { ok: true } : structuredClone(liveOverview); } });
await assert.rejects(allLive.ribbon("2026-11-02&x=1"), error => error instanceof DeskContractError && error.endpoint === "ribbon", "a bad live shape is rejected");
assert.equal(calls.at(-1), "/api/desk/ribbon", "a malformed date is dropped, not passed through");
// A live v1 payload is never upgraded: only the strict v2 projection is accepted.
await assert.rejects(allLive.overview(), error => error instanceof DeskContractError && error.endpoint === "overview", "live v1 is a contract mismatch");
liveOverview = n1Overview;
assert.equal((await allLive.overview()).source, "live");
await assert.rejects(loadMock("overview", "fail", 0), HttpError);

// 7. A page's fixture chip follows every endpoint it renders, not just the two
//    global reads. A page mixing live reads and fixtures must never look real.
assert.deepEqual(Object.keys(DESK_PAGE_ENDPOINTS).sort(),
  ["accounts", "alerts", "home", "logs", "overview", "performance", "switch"]);
for (const [page, endpoints] of Object.entries(DESK_PAGE_ENDPOINTS)) {
  assert.ok(endpoints.length > 0, `${page} declares its data sources`);
  for (const endpoint of endpoints) assert.ok(endpoint in DESK_SOURCES, `${page}: ${endpoint} is a real endpoint`);
}
// The five N1 areas are live, so their pages (and the shell ribbon) carry no fixture chip.
for (const page of ["overview", "accounts", "switch", "performance"]) {
  assert.equal(fixtureExposure(page, null), "none", `${page} reads live projections only`);
}
assert.equal(fixtureExposure("alerts", null), "none", "alerts are not connected: no fixture is shown");
assert.equal(fixtureExposure("logs", null), "none", "logs are not connected: no fixture is shown");
for (const scenario of ["ok", "degraded", "fail"]) {
  assert.equal(fixtureExposure("accounts", scenario), "all", "?mock= forces every endpoint");
}
// The shell chrome (gateway chip, alert badge) renders the global ribbon read on
// every page, so a page only looks fully live once that read is live too.
assert.deepEqual([...DESK_SHELL_ENDPOINTS], ["ribbon"]);
const originalSources = { ...DESK_SOURCES };
DESK_SOURCES.ribbon = "mock";
assert.equal(fixtureExposure("accounts", null), "partial", "a fixture ribbon in the shell keeps the chip");
assert.equal(fixtureExposure("performance", null), "partial", "single-endpoint page with a fixture shell");
assert.equal(fixtureExposure("logs", null), "partial", "a fixture ribbon is the only fixture next to a not-connected logs source");
// Flipping a source back to live retires the chip for that page.
DESK_SOURCES.ribbon = "live";
assert.equal(fixtureExposure("accounts", null), "none");
DESK_SOURCES.overview = "mock";
assert.equal(fixtureExposure("overview", null), "partial", "overview fixture with a live ribbon");
Object.assign(DESK_SOURCES, originalSources);

// The single page names its fixtures in one small line, and the dictionaries keep the fixture copy.
// The per-page labels (LogsPage, AlertsPage, StrategiesPage) were deleted with those pages.
{
  const home = readFileSync(new URL("../web/strategy-switch-console/frontend/src/desk/home/HomePage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(home, /mrd-v5sample/, "the page banner is gone; the top bar carries the sample-data badge");
  for (const file of ["zh-CN.ts", "en.ts"]) {
    const messages = readFileSync(new URL(`../web/strategy-switch-console/frontend/src/desk/i18n/${file}`, import.meta.url), "utf8");
    for (const key of ["mock.badge_partial", "mock.title_partial", "strategies.catalog_mock_note"]) {
      assert.ok(messages.includes(`"${key}"`), `${file} has ${key}`);
    }
  }
}
// Live overview with mock logs/alerts: the sample marker sits on each mock activity row, not only on the page.
{
  const frontendDir = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
  const feRequire = createRequire(frontendDir + "package.json");
  const h = feRequire("react").createElement;
  const compiled = feRequire("esbuild").buildSync({
    stdin: { resolveDir: frontendDir + "src", loader: "tsx", contents: `export { RunDrawer } from "./desk/home/Drawers";` },
    bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
    external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
  }).outputFiles[0].text;
  const mod = { exports: {} };
  new Function("require", "module", "exports", compiled)(feRequire, mod, mod.exports);
  const logsFixture = await import("../web/strategy-switch-console/frontend/src/desk/api/fixtures/logs.ts");
  const logsData = { ...structuredClone(logsFixture.ok), items: [{ id: "l1", at: "2030-01-07T14:30:03Z", level: "info", source: "binance/spot", run_id: "r", message: "DCA order filled: 1 fill, 0.0012 BTC" }] };
  const view = (extra, language = "en") => feRequire("react-dom/server").renderToStaticMarkup(h(mod.exports.RunDrawer, {
    open: true, ribbon: null, totals: null, accounts: [], alerts: null, logs: logsData, language, timeZone: "UTC", onClose() {}, ...extra,
  }));
  for (const language of ["zh", "en"]) {
    const marker = language === "zh" ? "示例数据 / Sample data" : "Sample data";
    const mockRow = view({ logsMock: true }, language).match(/<li>.*?<\/li>/s)?.[0] ?? "";
    assert.ok(mockRow.includes(language === "zh" ? "定投订单已成交" : "DCA order filled"), `${language}: the mock activity row renders`);
    assert.ok(mockRow.includes(marker) && mockRow.includes('data-sample="true"'), `${language}: the marker is inside the mock activity row`);
    const liveRow = view({ logsMock: false }, language).match(/<li>.*?<\/li>/s)?.[0] ?? "";
    assert.ok(liveRow.includes(language === "zh" ? "定投订单已成交" : "DCA order filled") && !liveRow.includes("Sample data"), `${language}: live activity carries no marker`);
  }
  const home = readFileSync(new URL("../web/strategy-switch-console/frontend/src/desk/home/HomePage.tsx", import.meta.url), "utf8");
  assert.match(home, /alertDeliveryMock=\{alertDelivery\.load\.state === "ready" && alertDelivery\.load\.result\.source === "mock"\}/, "HomePage passes the alertDelivery source, independent of overview");
  assert.doesNotMatch(home, /api\.logs\(\)|api\.alerts\(\)/, "HomePage does not pull mock alerts/logs fixtures into the live run drawer");
}
// The real HomePage wiring: a live overview with mock logs marks the run drawer's activity row, and a mock
// overview marks the approvals drawer. useDeskLoad is replaced by a synchronous stub so the page renders in SSR.
{
  const frontendDir = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
  const feRequire = createRequire(frontendDir + "package.json");
  const h = feRequire("react").createElement;
  const stubLoad = { name: "stub-use-desk-load", setup(build) {
    build.onResolve({ filter: /useDeskLoad\.ts$/ }, () => ({ path: "useDeskLoad", namespace: "stub" }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ loader: "js", contents: `
      export function useDeskLoad(loader) {
        // The page's api is a probe: each endpoint call returns its own name, which keys the stub result.
        const endpoint = loader();
        globalThis.__deskCalls.push(endpoint);
        return { load: { state: "ready", result: globalThis.__deskResults[endpoint] }, reload() {} };
      }` }));
  } };
  const compiled = (await feRequire("esbuild").build({
    stdin: { resolveDir: frontendDir + "src", loader: "tsx", contents: `export { HomePage } from "./desk/home/HomePage";` },
    bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
    plugins: [stubLoad], external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
  })).outputFiles[0].text;
  const mod = { exports: {} };
  new Function("require", "module", "exports", compiled)(feRequire, mod, mod.exports);
  const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/desk/${name}.json`, import.meta.url), "utf8"));
  const alertDeliveryFixture = await import("../web/strategy-switch-console/frontend/src/desk/api/fixtures/alertDelivery.ts");
  const deliveryData = structuredClone(alertDeliveryFixture.ok);
  const needs = { id: "alr_demo_0001", kind: "config_drift", severity: "critical", target_id: null, title: "Alert title", detail: "Alert detail", action: { label: "Go", route: "/accounts" } };
  const overviewData = structuredClone(fixture("n1-overview.ok"));
  overviewData.needs_you = { ...overviewData.needs_you, status: "known", value: [needs] };
  const ribbonNoTape = { ...structuredClone(fixture("n1-ribbon.ok")), tape: { status: "known", value: [], observed_at: "2030-01-08T14:30:00Z", coverage: { state: "verified_empty", included: 0, total: 0, reasons: [] } } };
  const page = ({ overviewSource, deliverySource, drawer }) => {
    globalThis.__deskCalls = [];
    globalThis.__deskResults = {
      overview: { data: overviewData, source: overviewSource, scenario: overviewSource === "mock" ? "ok" : null },
      credentials: { data: { ok: true, schema_version: "qsl.desk.credentials.v1", generated_at: "2030-01-08T15:00:00Z", items: [] }, source: "live", scenario: null },
      performance: { data: fixture("n1-performance.ok"), source: "live", scenario: null },
      ribbon: { data: ribbonNoTape, source: "live", scenario: null },
      alertDelivery: { data: deliveryData, source: deliverySource, scenario: deliverySource === "mock" ? "ok" : null },
      overviewFx: {},
    };
    const probe = Object.fromEntries(Object.keys(globalThis.__deskResults).map(name => [name, () => name]));
    globalThis.document = { documentElement: { dataset: {} } };
    const html = feRequire("react-dom/server").renderToStaticMarkup(h(mod.exports.HomePage, {
      api: probe, t: (key) => key, language: "en", masked: false, drawer, drawerAccount: null, timeZone: "UTC", nowIso: "2030-01-08T15:00:00Z",
      onDrawer() {}, onCloseDrawer() {}, onTheme() {}, onLanguage() {}, onApprovals() {},
    }));
    assert.deepEqual([...globalThis.__deskCalls].sort(), ["alertDelivery", "credentials", "overview", "overviewFx", "performance", "ribbon"], "HomePage reads exactly the live desk endpoints (five reads plus the FX rates)");
    return html;
  };
  const row = html => html.match(/<li>.*?<\/li>/s)?.[0] ?? "";
  const mockDelivery = row(page({ overviewSource: "live", deliverySource: "mock", drawer: "run" }));
  assert.ok(mockDelivery.includes("Notification sent"), "the live-overview page renders the mock delivery activity row when alertDelivery is mocked");
  assert.ok(mockDelivery.includes("Sample data") && mockDelivery.includes('data-sample="true"'), "the marker sits inside the mock activity row although the overview is live");
  const liveDelivery = row(page({ overviewSource: "live", deliverySource: "live", drawer: "run" }));
  assert.ok(liveDelivery.includes("Notification sent") && !liveDelivery.includes("Sample data"), "live alertDelivery carries no marker");
  const mockApprovals = page({ overviewSource: "mock", deliverySource: "live", drawer: "appr" });
  assert.ok(mockApprovals.includes("Alert title"), "the approvals drawer lists the mock need");
  assert.ok(mockApprovals.includes('data-sample="true"'), "the approvals drawer carries its own sample marker for mock needs");
  const liveApprovals = page({ overviewSource: "live", deliverySource: "live", drawer: "appr" });
  assert.ok(liveApprovals.includes("Alert title") && !liveApprovals.includes('data-sample="true"'), "live needs carry no marker");
  // Risk level: sample data neither fabricates a saved tier nor offers a change; the reason is the sample wording.
  const mockRisk = page({ overviewSource: "mock", logsSource: "live", drawer: null }).match(/<section[^>]*mrd-v5risk[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.ok(mockRisk.includes("Sample data"), "the risk card gives the sample-data reason");
  assert.equal(/aria-checked="true"/.test(mockRisk), false, "no saved tier is invented for sample data");
  assert.equal((mockRisk.match(/<button[^>]*disabled=""/g) ?? []).length, 3, "every tier is disabled for sample data");
  delete globalThis.document;
}

// Per-account risk gate, the per-account reason on the card, and the pending approvals count.
{
  const frontendDir = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
  const feRequire = createRequire(frontendDir + "package.json");
  const h = feRequire("react").createElement;
  const compiled = feRequire("esbuild").buildSync({
    stdin: { resolveDir: frontendDir + "src", loader: "tsx", contents: `export { RiskCard } from "./desk/home/SideCards"; export { readRiskSettings, pendingApprovals } from "./desk/home/model";
      export { loadRiskState, saveRiskTier, riskBlockedReason } from "./desk/home/risk";
      export { RiskChangeDrawer, ApprovalsDrawer, approvalDestination, hideNeed } from "./desk/home/Drawers";` },
    bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
    external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
  }).outputFiles[0].text;
  const mod = { exports: {} };
  new Function("require", "module", "exports", compiled)(feRequire, mod, mod.exports);
  const { RiskCard, readRiskSettings, pendingApprovals, loadRiskState, saveRiskTier, riskBlockedReason, RiskChangeDrawer, ApprovalsDrawer, approvalDestination, hideNeed } = mod.exports;
  const results = [
    ["ibkr/a", { operations: { save_risk_preference: true }, risk: { preference: "BALANCED_COMPOUNDING", revision: 3 }, identity: { k: 1 } }],
    ["schwab/b", { operations: { save_risk_preference: false }, risk: { preference: "GROWTH_COMPOUNDING", revision: 1 }, identity: { k: 2 } }],
    ["binance/c", null],
  ];
  const parsed = readRiskSettings(results);
  assert.deepEqual(parsed.allowed, { "ibkr/a": true, "schwab/b": false }, "the gate is tracked per account; an unreadable account is not allowed");
  assert.deepEqual(parsed.saved, { "ibkr/a": "BALANCED_COMPOUNDING", "schwab/b": "GROWTH_COMPOUNDING" });
  const overview = JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8"));
  const book = overview.book.value;
  const card = (language, extra) => feRequire("react-dom/server").renderToStaticMarkup(h(RiskCard, { book, selected: book[0].target_id, tiers: {}, gateOpen: true, totals: overview.totals, language, onPick() {}, ...extra }));
  for (const [language, reason] of [["zh", "该账户不允许修改风险等级"], ["en", "Risk level changes are not allowed for this account"]]) {
    const blocked = card(language, { blockedReason: reason });
    assert.ok(blocked.includes(reason), `${language}: the card says why`);
    assert.equal((blocked.match(/<button[^>]*disabled=""/g) ?? []).length, 3, `${language}: a not-allowed account cannot pick a tier`);
    assert.equal((card(language, {}).match(/<button[^>]*disabled=""/g) ?? []).length, 0, `${language}: an allowed account can`);
  }
  const home = readFileSync(new URL("../web/strategy-switch-console/frontend/src/desk/home/HomePage.tsx", import.meta.url), "utf8");
  // Mock mode: the load path itself yields no saved tier and no permission (restoring a fabricated tier fails here).
  const never = async () => { throw Error("sample data reads no settings"); };
  const sample = await loadRiskState(["ibkr/a", "schwab/b"], true, never);
  assert.deepEqual([sample.saved, sample.allowed], [{}, {}], "mock mode invents no saved tier and allows no account");
  // The real load path: per-account permission from each account's own settings.
  const settingsOf = { "a": results[0][1], "b": results[1][1] };
  const liveLoad = async (platform, key) => { if (key === "c") throw Error("unreadable"); return settingsOf[key]; };
  const live = await loadRiskState(["ibkr/a", "schwab/b", "binance/c"], false, liveLoad);
  assert.deepEqual(live.allowed, { "ibkr/a": true, "schwab/b": false });
  // The selected account's permission reaches the card buttons.
  const buttons = html => (html.match(/<button[^>]*disabled=""/g) ?? []).length;
  for (const [target, disabled] of [["ibkr/a", 0], ["schwab/b", 3], ["binance/c", 3]]) {
    const reason = riskBlockedReason({ mock: false, target, allowed: live.allowed, loading: false, zh: false });
    assert.equal(buttons(card("en", { selected: target, blockedReason: reason })), disabled, `${target}: the card follows that account's permission`);
  }
  assert.equal(riskBlockedReason({ mock: false, target: "ibkr/a", allowed: live.allowed, loading: true, zh: false }), "Loading account settings", "fails closed while settings are still being read");
  assert.equal(riskBlockedReason({ mock: false, target: "ibkr/a", allowed: live.allowed, loading: true, zh: true }), "正在读取账户设置");
  assert.equal(riskBlockedReason({ mock: true, target: "ibkr/a", allowed: { "ibkr/a": true }, loading: false, zh: false }), "Sample data");
  // saveTier with a stub: a disallowed account with identity and revision present never posts.
  const posts = [];
  const post = async (path, body) => { posts.push([path, body]); };
  const base = { tier: "GROWTH_COMPOUNDING", mock: false, zh: false, post, loadSettings: liveLoad };
  const refused = await saveRiskTier({ ...base, target: "schwab/b", risk: live });
  assert.equal(refused.ok, false);
  assert.ok(refused.risk.error.includes("not allowed"), "the refusal says why");
  assert.equal(live.identity["schwab/b"] !== undefined && live.revision["schwab/b"] !== undefined, true, "the account has identity and revision");
  assert.equal(posts.length, 0, "no request for a disallowed account");
  assert.equal((await saveRiskTier({ ...base, mock: true, target: "ibkr/a", risk: live })).ok, false);
  assert.equal(posts.length, 0, "no request in mock mode");
  // After a save the re-read refreshes permission: a flip to false blocks the second confirm.
  let settings = structuredClone(results[0][1]);
  const flipping = async () => structuredClone(settings);
  const flippingPost = async (path, body) => { posts.push([path, body]); settings = { ...settings, operations: { save_risk_preference: false }, risk: { preference: body.risk_preference, revision: 4 } }; };
  const first = await saveRiskTier({ ...base, post: flippingPost, loadSettings: flipping, target: "ibkr/a", risk: live });
  assert.equal(first.ok, true);
  assert.equal(posts.length, 1);
  assert.equal(first.risk.allowed["ibkr/a"], false, "the re-read refreshed the permission");
  assert.equal(first.risk.revision["ibkr/a"], 4);
  const second = await saveRiskTier({ ...base, post: flippingPost, loadSettings: flipping, target: "ibkr/a", risk: first.risk });
  assert.equal(second.ok, false);
  assert.equal(posts.length, 1, "the second confirm makes no postJson call");
  // A failed re-read after a save fails closed: the spent revision and the permission are dropped.
  const failingPosts = [];
  const failingRead = async () => { throw new Error("settings read failed"); };
  const okPost = async (path, body) => { failingPosts.push([path, body]); };
  const saved = await saveRiskTier({ ...base, post: okPost, loadSettings: failingRead, target: "ibkr/a", risk: live });
  assert.equal(saved.ok, true);
  assert.equal(saved.risk.allowed["ibkr/a"], false, "unknown permission after a failed re-read");
  assert.equal(saved.risk.revision["ibkr/a"], undefined, "the spent revision is not reused");
  const again = await saveRiskTier({ ...base, post: okPost, loadSettings: failingRead, target: "ibkr/a", risk: saved.risk });
  assert.equal(again.ok, false);
  assert.equal(failingPosts.length, 1, "no second POST with a stale revision");
  assert.match(home, /saveRiskTierSafely\(\{ target: drawerTarget,/, "the page saves exactly the account the drawer names, through the tested path");
  assert.match(home, /const drawerTarget = pending \? pending\.target : \(drawerAccount \?\? selected\);/, "a pending change keeps its own target, even an explicit all-accounts null");
  assert.match(home, /target: routeTarget/, "a route-opened drawer targets the account named in the route");
  // A drawer opened by route in mock mode shows the sample reason and cannot be confirmed.
  for (const language of ["zh", "en"]) {
    const reason = language === "zh" ? "示例数据 / Sample data" : "Sample data";
    const props = { open: true, targetName: "Fake", from: null, to: "BALANCED_COMPOUNDING", language, busy: false, error: null, onClose() {}, onConfirm() {} };
    const blocked = feRequire("react-dom/server").renderToStaticMarkup(h(RiskChangeDrawer, { ...props, blockedReason: reason }));
    assert.ok(blocked.includes(reason) && blocked.includes('data-blocked="true"'), `${language}: the drawer shows the sample-data reason`);
    assert.match(blocked, /<input type="checkbox"[^>]*disabled=""/, `${language}: the acknowledgement cannot be ticked`);
    assert.match(blocked, /<button[^>]*disabled=""[^>]*>[^<]*(下一步|Next)/, `${language}: Next stays disabled`);
    assert.doesNotMatch(feRequire("react-dom/server").renderToStaticMarkup(h(RiskChangeDrawer, props)), /data-blocked/, `${language}: no reason when allowed`);
  }
  // Confirm and Decline targets, through the URL builder the click handlers use.
  const link = { label: "Go", route: "/?page=decisions&decision=decision-42" };
  assert.deepEqual(approvalDestination({ id: "alr_demo_0001", action: link }, "decision-42"), { kind: "url", url: "/?page=decisions&decision=decision-42" }, "a pending decision goes to its decision id");
  assert.deepEqual(approvalDestination({ id: "alr_demo_0001", action: { label: "Go", route: "/accounts" } }), { kind: "url", url: "/?page=decisions&decision=alr_demo_0001" }, "an alert keeps its existing target");
  assert.deepEqual(approvalDestination({ id: "credential:ibkr:flex_token", action: { label: "Go", route: "#/desk/accounts?tab=credentials" } }), { kind: "credentials" }, "a credential item opens the credentials drawer");
  // Hide for now: the click handler tells the page, and the badge count follows.
  const heard = [];
  let hidden = new Set();
  const hideEntry = id => { hidden = new Set(hidden).add(id); };
  const needsList = [{ id: "a" }, { id: "b" }];
  hideNeed("a", () => {}, id => { heard.push(id); hideEntry(id); });
  assert.deepEqual(heard, ["a"], "Hide for now calls onHide");
  assert.equal(pendingApprovals(needsList, hidden), 1, "the badge count drops");
  const calls = [];
  hideNeed("b", id => calls.push(["local", id]), undefined);
  assert.deepEqual(calls, [["local", "b"]], "the drawer still hides locally without a page callback");
  const drawerSource = readFileSync(new URL("../web/strategy-switch-console/frontend/src/desk/home/Drawers.tsx", import.meta.url), "utf8");
  assert.match(drawerSource, /onClick=\{\(\) => hideNeed\(item\.id, .*, onHide\)\}/, "the Hide button goes through hideNeed with the page callback");
  // Pending approvals: a hidden item leaves the count; unknown stays unknown.
  const needs = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.equal(pendingApprovals(needs, new Set()), 3);
  assert.equal(pendingApprovals(needs, new Set(["b"])), 2, "Hide for now lowers the badge count");
  assert.equal(pendingApprovals(needs, new Set(["a", "b", "c"])), 0);
  assert.equal(pendingApprovals(null, new Set()), null, "an unreadable list is unknown, not zero");
  assert.match(home, /const approvalCount = pendingApprovals\(needsRead, dismissedNeeds\)/, "the page reports the visible count");
  assert.match(home, /onHide=\{id => setDismissedNeeds/, "hiding in the drawer updates the same set");
}
// Rendered credential links are https only; the fixtures obey the same rule as the schema.
for (const scenario of ["ok", "degraded"]) {
  for (const item of credentials[scenario].items) {
    for (const url of Object.values(item.links ?? {})) assert.ok(url === null || /^https:\/\//.test(url), `credentials.${scenario}: link is https`);
  }
}

console.log("console_desk_mock_validation: PASS (session/ribbon/overview/accounts/credentials/switch fixtures vs schemas/desk, guards, totals, gaps, mock switch, per-page fixture exposure; synthetic only)");

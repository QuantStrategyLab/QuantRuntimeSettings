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
import * as portfolio from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/portfolio.ts";
import * as switchTargets from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/switchTargets.ts";
import * as switchStrategies from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/switchStrategies.ts";
import { days } from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/shared.ts";
import {
  isAccounts, isCredentials, isOverview, isRead, isRibbon, isSession, isSwitchStrategies, isSwitchTargets,
} from "../web/strategy-switch-console/frontend/src/desk/api/guards.ts";
import { isPortfolio } from "../web/strategy-switch-console/frontend/src/desk/api/portfolio.ts";
import { MOCK_FAILURE, loadMock, resolveMockScenario } from "../web/strategy-switch-console/frontend/src/desk/api/mock.ts";
import { DESK_PAGE_ENDPOINTS, DESK_SHELL_ENDPOINTS, DESK_SOURCES, DeskContractError, createDeskApi, fixtureExposure } from "../web/strategy-switch-console/frontend/src/desk/api/endpoints.ts";
import { deskTranslate } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";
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
  assert.ok(isPortfolio(portfolio[scenario]), `portfolio.${scenario}`);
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
const allFixtures = { session, ribbon, overview, portfolio, accounts, credentials, switchTargets, switchStrategies };
// The offered runbook is public product documentation, never account data.
// Exempt only this exact URL and only in the runbook field; keep all other host checks.
const publicRunbook = "https://github.com/QuantStrategyLab/QuantRuntimeSettings/blob/main/docs/credential-maintenance.md";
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
assert.equal(resolveMockScenario(""), null);
assert.equal(resolveMockScenario("?mock=1"), "ok");
assert.equal(resolveMockScenario("?mock=degraded"), "degraded");
assert.equal(resolveMockScenario("?mock=0"), null);
assert.equal(resolveMockScenario("?page=overview"), null, "nothing stored can force fixtures");
assert.equal(resolveMockScenario("?mock=<script>"), null);

// 5. Endpoint sources: session, credentials, the switch target list, alert delivery and the
//    five N1 read projections (ribbon, overview, accounts, switch strategies, performance)
//    are live; the alerts list and logs have no backend and stay mock.
assert.deepEqual(DESK_SOURCES, {
  session: "live", ribbon: "live", overview: "live", portfolio: "live", accounts: "live", credentials: "live",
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
assert.equal(macc.data.brokers.value.length, 4);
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

// The bar carries the sample-data badge, and the dictionary keeps its copy.
{
  for (const file of ["en.ts"]) {
    const messages = readFileSync(new URL(`../web/strategy-switch-console/frontend/src/desk/i18n/${file}`, import.meta.url), "utf8");
    for (const key of ["mock.badge_partial", "mock.title_partial"]) {
      assert.ok(messages.includes(`"${key}"`), `${file} has ${key}`);
    }
  }
}
// The real HomePage wiring: a live overview with a mock delivery read marks the activity area, and a mock
// overview marks the total. useDeskLoad is replaced by a synchronous stub so the page renders in SSR.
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
        const result = globalThis.__deskResults[endpoint];
        return { load: result === "failed" ? { state: "failed", kind: "other" } : { state: "ready", result }, reload() {} };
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
  const page = ({ overviewSource, deliverySource }) => {
    globalThis.__deskCalls = [];
    globalThis.__deskResults = {
      overview: { data: overviewData, source: overviewSource, scenario: overviewSource === "mock" ? "ok" : null },
      credentials: { data: { ok: true, schema_version: "qsl.desk.credentials.v1", generated_at: "2030-01-08T15:00:00Z", items: [] }, source: "live", scenario: null },
      portfolio: "failed",
      ribbon: { data: ribbonNoTape, source: "live", scenario: null },
      alertDelivery: { data: deliveryData, source: deliverySource, scenario: deliverySource === "mock" ? "ok" : null },
      accounts: { data: fixture("n1-accounts.ok"), source: "live", scenario: null },
      overviewFx: {},
    };
    const probe = Object.fromEntries(Object.keys(globalThis.__deskResults).map(name => [name, () => name]));
    globalThis.document = { documentElement: { dataset: {} } };
    const html = feRequire("react-dom/server").renderToStaticMarkup(h(mod.exports.HomePage, {
      api: probe, t: deskTranslate, masked: false, theme: "light", route: { area: "overview", focus: null, account: null, decision: null }, timeZone: "UTC", nowIso: "2030-01-08T15:00:00Z",
      onRoute() {}, onTheme() {}, onTodo() {}, onToggleMask() {},
    }));
    assert.deepEqual([...globalThis.__deskCalls].sort(), ["accounts", "alertDelivery", "credentials", "overview", "overviewFx", "portfolio", "ribbon"], "HomePage reads exactly the live desk endpoints (six reads plus the FX rates)");
    return html;
  };
  const area = (html, id) => html.split(/(?=<div class="mrd-area"|<dialog)/).find(part => part.includes(`data-area="${id}"`));
  const marker = 'data-sample="true"';
  const mockDelivery = page({ overviewSource: "live", deliverySource: "mock" });
  assert.ok(area(mockDelivery, "activity").includes("notification sent") && area(mockDelivery, "activity").includes(marker), "the activity area is marked although the overview is live");
  assert.equal(area(mockDelivery, "overview").includes(marker), false);
  const live = page({ overviewSource: "live", deliverySource: "live" });
  assert.ok(live.includes("notification sent") && live.includes("Alert title") && !live.includes(marker), "live reads carry no marker");
  const mock = page({ overviewSource: "mock", deliverySource: "live" });
  assert.ok(area(mock, "overview").includes("Alert title") && area(mock, "overview").includes(marker), "mock totals and to-do items are marked");
  // Loss setting: sample data neither fabricates a saved level nor offers a change; the reason is the sample wording.
  const mockLoss = area(mock, "settings");
  assert.match(mockLoss, /data-blocked="true">Sample data</, "the setting gives the sample-data reason");
  assert.equal(/<input type="radio"[^>]*checked/.test(mockLoss), false, "no saved level is invented for sample data");
  assert.equal((mockLoss.match(/<input type="radio"[^>]*disabled=""/g) ?? []).length, 3, "every level is disabled for sample data");
  delete globalThis.document;
}

// Per-account risk gate and the per-account reason in the setting.
{
  const frontendDir = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
  const feRequire = createRequire(frontendDir + "package.json");
  const h = feRequire("react").createElement;
  const compiled = feRequire("esbuild").buildSync({
    stdin: { resolveDir: frontendDir + "src", loader: "tsx", contents: `export { LossSetting } from "./desk/home/LossSetting"; export { readRiskSettings } from "./desk/home/model";
      export { loadRiskState, saveRiskTier, riskBlockedReason } from "./desk/home/risk";
      export { RiskChangeDrawer } from "./desk/home/RiskChangeDrawer"; export { todoPlace } from "./desk/home/links";` },
    bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
    external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
  }).outputFiles[0].text;
  const mod = { exports: {} };
  new Function("require", "module", "exports", compiled)(feRequire, mod, mod.exports);
  const { LossSetting, readRiskSettings, loadRiskState, saveRiskTier, riskBlockedReason, RiskChangeDrawer, todoPlace } = mod.exports;
  const results = [
    ["ibkr/a", { operations: { save_risk_preference: true }, risk: { preference: "BALANCED_COMPOUNDING", revision: 3 }, identity: { k: 1 } }],
    ["schwab/b", { operations: { save_risk_preference: false }, risk: { preference: "GROWTH_COMPOUNDING", revision: 1 }, identity: { k: 2 } }],
    ["firstrade/c", null],
  ];
  const parsed = readRiskSettings(results);
  assert.deepEqual(parsed.allowed, { "ibkr/a": true, "schwab/b": false }, "the gate is tracked per account; an unreadable account is not allowed");
  assert.deepEqual(parsed.saved, { "ibkr/a": "BALANCED_COMPOUNDING", "schwab/b": "GROWTH_COMPOUNDING" });
  const overview = JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8"));
  const home = readFileSync(new URL("../web/strategy-switch-console/frontend/src/desk/home/HomePage.tsx", import.meta.url), "utf8");
  // Mock mode: the load path itself yields no saved tier and no permission (restoring a fabricated tier fails here).
  const never = async () => { throw Error("sample data reads no settings"); };
  const sample = await loadRiskState(["ibkr/a", "schwab/b"], true, never);
  assert.deepEqual([sample.saved, sample.allowed], [{}, {}], "mock mode invents no saved tier and allows no account");
  // The real load path: per-account permission from each account's own settings.
  const settingsOf = { "a": results[0][1], "b": results[1][1] };
  const liveLoad = async (platform, key) => { if (key === "c") throw Error("unreadable"); return settingsOf[key]; };
  const live = await loadRiskState(["ibkr/a", "schwab/b", "firstrade/c"], false, liveLoad);
  assert.deepEqual(live.allowed, { "ibkr/a": true, "schwab/b": false });
  // The chosen account's permission reaches the choices, with the reason.
  const setting = (target, risk) => feRequire("react-dom/server").renderToStaticMarkup(h(LossSetting, { t: deskTranslate, account: target, onAccount() {}, risk, mock: false, report: null, hidden: false, onReview() {},
    book: ["ibkr/a", "schwab/b", "firstrade/c"].map(target_id => ({ ...overview.book.value[0], target_id, platform: target_id.split("/")[0] })) }));
  for (const [target, disabled] of [["ibkr/a", 0], ["schwab/b", 3], ["firstrade/c", 3]]) {
    const html = setting(target, live);
    assert.equal((html.match(/<input type="radio"[^>]*disabled=""/g) ?? []).length, disabled, `${target}: the choices follow that account's permission`);
    assert.equal(html.includes("Risk level changes are not allowed for this account"), disabled > 0, "a blocked account says why");
  }
  assert.equal(riskBlockedReason({ mock: false, target: "ibkr/a", allowed: live.allowed, loading: true }), "Loading account settings", "fails closed while settings are still being read");
  assert.equal(riskBlockedReason({ mock: true, target: "ibkr/a", allowed: { "ibkr/a": true }, loading: false }), "Sample data");
  // saveTier with a stub: a disallowed account with identity and revision present never posts.
  const posts = [];
  const post = async (path, body) => { posts.push([path, body]); };
  const base = { tier: "GROWTH_COMPOUNDING", mock: false, post, loadSettings: liveLoad };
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
  assert.match(home, /saveRiskTierSafely\(\{ target: pending\.target,/, "the page saves exactly the account the review names, through the tested path");
  // A drawer opened by route in mock mode shows the sample reason and cannot be confirmed.
  {
    const reason = "Sample data";
    const props = { open: true, targetName: "Fake", from: null, to: "BALANCED_COMPOUNDING", busy: false, error: null, onClose() {}, onConfirm() {} };
    const blocked = feRequire("react-dom/server").renderToStaticMarkup(h(RiskChangeDrawer, { ...props, blockedReason: reason }));
    assert.ok(blocked.includes(reason) && blocked.includes('data-blocked="true"'), `the drawer shows the sample-data reason`);
    assert.match(blocked, /<input type="checkbox"[^>]*disabled=""/, `the acknowledgement cannot be ticked`);
    assert.match(blocked, /<button[^>]*disabled=""[^>]*>[^<]*Next/, `Next stays disabled`);
    assert.doesNotMatch(feRequire("react-dom/server").renderToStaticMarkup(h(RiskChangeDrawer, props)), /data-blocked/, `no reason when allowed`);
  }
  // Review goes to a place in this console, or there is no Review.
  const need = (target_id, route) => todoPlace({ target_id, action: { label: "Go", route } }, [{ target_id: "acct-1" }]);
  assert.deepEqual(need("acct-1", "/?page=decisions&decision=dormant%3Aacct-1"), { kind: "account", target: "acct-1" });
  assert.deepEqual(need(null, "#/desk/accounts?tab=credentials"), { kind: "credentials" });
  assert.equal(need("not-listed", "/accounts"), null);
  assert.equal(need(null, "/?page=decisions&decision=decision-42"), null);
  assert.match(home, /onHide=\{id => setHiddenNeeds/, "hiding an item lowers the same count the bar shows");
}
// Rendered credential links are https only; the fixtures obey the same rule as the schema.
for (const scenario of ["ok", "degraded"]) {
  for (const item of credentials[scenario].items) {
    for (const url of Object.values(item.links ?? {})) assert.ok(url === null || /^https:\/\//.test(url), `credentials.${scenario}: link is https`);
  }
}

console.log("console_desk_mock_validation: PASS (session/ribbon/overview/accounts/credentials/switch fixtures vs schemas/desk, guards, totals, gaps, mock switch, per-page fixture exposure; synthetic only)");

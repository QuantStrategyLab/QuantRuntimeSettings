// Console UX rules: one status dot for the whole page, a data time per block, honest contract errors,
// a refresh on return to the tab, distinct action buttons, visible controls and the mobile layout. Synthetic values only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as stateModel from "../web/strategy-switch-console/frontend/src/desk/components/stateModel.ts";
import { classifySessionFailure, deskAccess } from "../web/strategy-switch-console/frontend/src/desk/shell/access.ts";
import { DESK_SOURCES, DeskContractError, DeskNotConnectedError, createDeskApi } from "../web/strategy-switch-console/frontend/src/desk/api/endpoints.ts";
import { mockRibbonFreshness, ribbonFromMock } from "../web/strategy-switch-console/frontend/src/desk/api/n1.ts";
import { resolveMockScenario } from "../web/strategy-switch-console/frontend/src/desk/api/mock.ts";
import * as ribbonFixtures from "../web/strategy-switch-console/frontend/src/desk/api/fixtures/ribbon.ts";
import { accountsFreshness, brokersFreshness, effectiveRibbonFreshness, needsRefreshPrompt, shouldRefreshOnVisible } from "../web/strategy-switch-console/frontend/src/desk/home/freshnessModel.ts";
import { nextText, whenText } from "../web/strategy-switch-console/frontend/src/desk/home/asOf.ts";
import { liveHref } from "../web/strategy-switch-console/frontend/src/desk/shell/liveHref.ts";

const frontend = new URL("../web/strategy-switch-console/frontend/src/", import.meta.url);
const src = path => readFileSync(new URL(path, frontend), "utf8");
const read = (status, age = null) => ({ kind: "read", data_status: status, age_seconds: age });

// 1. The dead 15-minute rule is gone; the worst read wins and unknown is never fresh.
assert.equal("FRESHNESS_STALE_SECONDS" in stateModel, false);
assert.equal("freshnessFromAge" in stateModel, false);
assert.doesNotMatch(src("desk/components/stateModel.ts"), /900/, "no browser-side age threshold");
const { worstFreshness } = stateModel;
assert.deepEqual(worstFreshness([read("ready", 60), read("stale", 140_400), read("ready", 5)]), read("stale", 140_400));
assert.equal(worstFreshness([read("ready", 60), { kind: "loading" }]).kind, "loading", "a read still loading is not fresh");
assert.equal(worstFreshness([read("stale", 100), read("unavailable", null)]).data_status, "unavailable");
assert.deepEqual(worstFreshness([read("stale", 100), read("stale", 900)]), read("stale", 900), "the oldest stale read names the gap");
assert.equal(worstFreshness([read("ready", 1), read("ready", 2)]).data_status, "ready");
assert.equal(needsRefreshPrompt(read("stale", 1)), true);
assert.equal(needsRefreshPrompt(read("ready", 1)), false);
assert.equal(needsRefreshPrompt({ kind: "failed" }), false, "an unknown read is not a stale prompt");
const brokers = value => ({ brokers: { status: "known", value } });
assert.equal(brokersFreshness(brokers([{ platform: "ibkr", data_freshness: { data_status: "ready", age_seconds: 5 } }, { platform: "schwab", data_freshness: { data_status: "stale", age_seconds: 9 } }])).data_status, "stale", "one stale broker makes the accounts block stale");
assert.equal(brokersFreshness(brokers([{ platform: "ibkr", data_freshness: { data_status: "ready", age_seconds: 5 } }, { platform: "binance", data_freshness: { data_status: "unavailable", age_seconds: null } }])).data_status, "ready", "retired binance does not degrade active broker freshness");
assert.equal(
  accountsFreshness(
    { state: "ready", result: { data: brokers([{ platform: "ibkr", data_freshness: { data_status: "ready", age_seconds: 120 } }, { platform: "schwab", data_freshness: { data_status: "stale", age_seconds: 9000 } }, { platform: "binance", data_freshness: { data_status: "unavailable", age_seconds: null } }]) } },
    { state: "ready", result: { data: { freshness: { data_status: "ready", age_seconds: 120 }, dormant: [], book: { status: "known", value: [{ platform: "ibkr", observation_role: "paused", nav: { status: "known" } }, { platform: "schwab", observation_role: "paused", nav: { status: "stale" } }, { platform: "binance", observation_role: "snapshot_only", nav: { status: "unknown" } }] } } } },
  ).data_status,
  "ready",
  "retired binance snapshot_only row does not force accounts block unavailable",
);
assert.equal(brokersFreshness({ brokers: { status: "unknown", reason: "read_failed" } }).kind, "failed");
assert.equal(
  effectiveRibbonFreshness({
    state: "ready",
    result: { data: { freshness: { data_status: "unavailable", age_seconds: null }, tape: { status: "unknown", reason: "time_basis_unavailable", coverage: { state: "unavailable", included: 0, total: 0, reasons: ["time_basis_unavailable"] } } } },
  }).data_status,
  "ready",
  "empty all-paused ribbon (total=0, time_basis_unavailable) does not trigger a false stale banner",
);
assert.equal(
  effectiveRibbonFreshness({
    state: "ready",
    result: { data: { freshness: { data_status: "stale", age_seconds: 27683 }, tape: { status: "unknown", reason: "coverage_incomplete", coverage: { state: "unavailable", included: 0, total: 0, reasons: ["coverage_incomplete", "time_basis_unavailable"] } } } },
  }).data_status,
  "ready",
  "old rows of paused accounts do not make the page late",
);
const partialTape = reasons => ({ state: "ready", result: { data: { freshness: { data_status: "stale", age_seconds: 90177 }, tape: { status: "partial", value: [], coverage: { state: "partial", included: 0, total: 0, reasons } } } } });
assert.equal(effectiveRibbonFreshness(partialTape(["coverage_incomplete", "time_basis_unavailable"])).data_status, "ready", "some readable old rows of paused accounts do not make the page late");
assert.equal(effectiveRibbonFreshness(partialTape(["coverage_incomplete", "read_failed"])).data_status, "stale", "a failed read among them still does");
assert.equal(
  effectiveRibbonFreshness({
    state: "ready",
    result: { data: { freshness: { data_status: "unavailable", age_seconds: null }, tape: { status: "unknown", reason: "read_failed", coverage: { state: "unavailable", included: 0, total: 0, reasons: ["read_failed"] } } } },
  }).data_status,
  "unavailable",
  "ribbon read failure still reports unavailable",
);
assert.equal(
  effectiveRibbonFreshness({
    state: "ready",
    result: { data: { freshness: { data_status: "unavailable", age_seconds: null }, tape: { status: "unknown", reason: "time_basis_unavailable", coverage: { state: "unavailable", included: 0, total: 2, reasons: ["time_basis_unavailable"] } } } },
  }).data_status,
  "unavailable",
  "ribbon with active scheduled targets (total>0) still reports unavailable",
);

// 2. The mock ribbon carries real freshness: degraded is stale, a fully observed ribbon is ready.
assert.equal(mockRibbonFreshness(ribbonFixtures.ok).data_status, "ready");
assert.equal(mockRibbonFreshness(ribbonFixtures.degraded).data_status, "stale");
assert.equal(ribbonFromMock(ribbonFixtures.degraded).freshness.data_status, "stale");
assert.ok(ribbonFromMock(ribbonFixtures.degraded).freshness.age_seconds > 0);

// 3. A time is given in the console zone, with its day unless that is today; an unknown time is said, never guessed.
assert.equal(whenText("2026-11-02T14:26:00Z", "2026-11-02T14:32:07Z", "America/New_York"), "09:26 ET");
assert.equal(whenText("2026-11-01T02:26:00Z", "2026-11-02T14:32:07Z", "America/New_York"), "22:26 ET on 31 October");
assert.equal(whenText(null, "2026-11-02T14:32:07Z"), "an unknown time");
assert.equal(whenText("yesterday", "2026-11-02T14:32:07Z"), "an unknown time");
assert.equal(nextText("2026-11-02T20:55:00Z", "2026-11-02T14:32:07Z", "America/New_York"), "Today, 15:55 ET");
assert.equal(nextText("2026-11-05T14:30:00Z", "2026-11-02T14:32:07Z", "America/New_York"), "Thursday 5 November, 09:30 ET");

// 4. Contract errors are neither a sign-in problem nor a network problem.
assert.equal(classifySessionFailure(new DeskContractError("session")), "contract");
assert.equal(classifySessionFailure({ status: 401 }), "unauthorized");
assert.equal(classifySessionFailure({ status: 403 }), "forbidden");
assert.equal(classifySessionFailure(new Error("Failed to fetch")), "network");
assert.equal(deskAccess({ state: "failed", failure: "contract" }), "contract");
assert.equal(deskAccess({ state: "failed", failure: "network" }), "error");
assert.match(src("desk/i18n/en-status.ts"), /"access.contract_title": "Unexpected server response"/);
assert.match(src("desk/components/useDeskLoad.ts"), /DeskContractError \? "contract" : "other"/, "page reads keep the contract cause");

// 5. Live mode never renders fixtures: no source is "mock", nothing stored forces one, unrouted reads stay unconnected.
assert.deepEqual(Object.entries(DESK_SOURCES).filter(([, source]) => source === "mock"), []);
assert.equal(DESK_SOURCES.alerts, "not_connected");
assert.equal(DESK_SOURCES.logs, "not_connected");
assert.equal(resolveMockScenario(""), null);
assert.equal(resolveMockScenario("?mock=degraded"), "degraded");
assert.doesNotMatch(src("desk/DeskApp.tsx"), /localStorage|MOCK_STORAGE_KEY/, "a stored value cannot switch fixtures on");
const unconnected = createDeskApi({ forcedScenario: null, delayMs: 0, sources: { ...DESK_SOURCES, overview: "not_connected", switchStrategies: "not_connected" }, fetchJson: async () => { throw new Error("must not fetch"); } });
await assert.rejects(unconnected.overview(), DeskNotConnectedError, "an unconnected N1 read never fetches or falls back to a fixture");
await assert.rejects(unconnected.switchStrategies("x/y"), DeskNotConnectedError);

// 6. The refresh policy: coming back to the tab reloads unless the data is moments old.
assert.equal(shouldRefreshOnVisible(0, 29_000), false);
assert.equal(shouldRefreshOnVisible(0, 30_000), true);
assert.equal(shouldRefreshOnVisible(Number.NaN, 1), true);
const app = src("desk/DeskApp.tsx");
assert.match(app, /addEventListener\("visibilitychange"/);
assert.match(app, /document\.visibilityState === "visible"/);
assert.match(app, /onRefresh=\{access === "open" && needsRefreshPrompt\(freshness\)/, "a stale page prompts for a refresh");
assert.match(app, /worstFreshness\(\[ribbonFreshness, \.\.\.pageFreshness, \.\.\.\(showPilot \? pilotFreshness : \[\]\)\]\)/, "the dot includes pilot sync for live admins");

// 7. Controls: no control is visually hidden, and saving a level, resuming and stopping look different.
const topBar = src("desk/shell/TopBar.tsx");
assert.doesNotMatch(topBar, /page=decisions/, "no link that reloads the page to reach the to-do list");
assert.doesNotMatch(topBar, /className="mrd-sr-only"[^>]* (href|onClick)/, "no interactive control is visually hidden");
assert.match(src("desk/home/RiskChangeDrawer.tsx"), /confirmClass="mrd-v5act-tier"/);
assert.match(src("desk/home/RiskChangeDrawer.tsx"), /This does not change trading weights or place orders\./, "the last step states the consequences");
assert.match(src("desk/home/AccountMode.tsx"), /confirmClass="mrd-v5act-resume"/);
const css = src("desk/home/home.css");
const frame = src("desk/styles/desk.css");
assert.match(frame, /\.mrd-v5act-stop \{[^}]*background: var\(--mrd-stop\)/, "stopping has the stop colour");
assert.match(frame, /\.mrd-v5act-tier, \.mrd-v5act-resume \{[^}]*background: var\(--mrd-a\)/, "resuming and saving never do");
assert.match(css, /data-mode="paused"\]\[aria-pressed="true"\] \{[^}]*var\(--mrd-stop\)/);
assert.match(css, /data-mode="active"\]\[aria-pressed="true"\] \{ background: var\(--mrd-a\)/);
assert.match(src("desk/styles/desk.css"), /\.mrd :focus-visible \{ outline: 2px solid var\(--mrd-a\)/, "one visible focus ring");

// 8. A phone is the base layout: the areas and the stop link are always there, and everything to press is at least 44 px high.
for (const name of ["mrd-areas a", "mrd-stoplink", "mrd-v5pill", "mrd-link", "mrd-fold > summary"]) {
  const height = Number(frame.match(new RegExp(`\\.${name} \\{[^}]*min-height: (\\d+)px`))?.[1]);
  assert.ok(height >= 44, `${name} is ${height}px high`);
}
assert.doesNotMatch(frame, /\.mrd-(areas|stoplink)[^{]*\{[^}]*display: none/);
assert.doesNotMatch(frame + css, /max-width: 860px/, "no second phone layout");

// 9. The mock-data banner and its way back to live data.
assert.equal(liveHref("?mock=degraded&drawer=risk", "/v2/", "#/desk"), "/v2/?drawer=risk#/desk");
assert.equal(liveHref("?mock=1", "/v2/", ""), "/v2/");
const shell = src("desk/shell/DeskShell.tsx");
assert.match(shell, /<MockBanner t=\{props\.t\}/);
assert.match(src("desk/i18n/en-status.ts"), /"mock.banner": "These figures are made-up sample data/);
console.log("console_desk_ux_validation: PASS");

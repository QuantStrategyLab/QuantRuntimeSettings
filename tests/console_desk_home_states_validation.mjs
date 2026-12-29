// Desk single page states, rendered through the real HomePage (useDeskLoad replaced by a synchronous stub):
// a failed credentials read is unknown (never an empty list), each endpoint carries its own sample marker,
// a save whose account cannot be re-read pauses changes visibly, and the page copy is English with no raw keys.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { en as DESK_EN } from "../web/strategy-switch-console/frontend/src/desk/i18n/en.ts";
import { portfolioFixture } from "./helpers/portfolio-fixture.mjs";
import { deskTranslate } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";

const frontendDir = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
const feRequire = createRequire(frontendDir + "package.json");
const h = feRequire("react").createElement;
const renderToStaticMarkup = feRequire("react-dom/server").renderToStaticMarkup;
const stubLoad = { name: "stub-use-desk-load", setup(build) {
  build.onResolve({ filter: /useDeskLoad\.ts$/ }, () => ({ path: "useDeskLoad", namespace: "stub" }));
  build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ loader: "js", contents: `
    export function useDeskLoad(loader) {
      const endpoint = loader();
      const result = globalThis.__deskResults[endpoint];
      return { load: result === "failed" ? { state: "failed", kind: "other" } : { state: "ready", result }, reload() {} };
    }` }));
} };
const compiled = (await feRequire("esbuild").build({
  stdin: { resolveDir: frontendDir + "src", loader: "tsx", contents: `
    export { HomePage } from "./desk/home/HomePage";
    export { LossSetting } from "./desk/home/LossSetting";
    export { loadRiskState, saveRiskTierSafely, riskBlockedReason } from "./desk/home/risk";` },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
  plugins: [stubLoad], external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
})).outputFiles[0].text;
const mod = { exports: {} };
new Function("require", "module", "exports", compiled)(feRequire, mod, mod.exports);
const { HomePage, LossSetting, loadRiskState, saveRiskTierSafely, riskBlockedReason } = mod.exports;

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/desk/${name}.json`, import.meta.url), "utf8"));
const NOW = "2030-01-08T15:00:00Z";
const need = { id: "alr_demo_0001", kind: "config_drift", severity: "critical", target_id: null, title: "overview.needs.credential.title", detail: "overview.needs.credential.detail_known", action: { label: "Go", route: "/accounts" } };
const overviewData = structuredClone(fixture("n1-overview.ok"));
overviewData.needs_you = { ...overviewData.needs_you, status: "known", value: [need] };
const credentialsOk = { ok: true, schema_version: "qsl.desk.credentials.v1", generated_at: NOW, items: [{
  id: "cred_x", credential_id: "cred_x", platform: "ibkr", label: "IBKR Flex", kind: "flex_token", expiry: { status: "known", at: "2030-01-12T00:00:00Z", source: "platform" },
  limit_days: 365, phase: "7", requires_action: true, rotation: { supported: true, route: null }, runbook: null, last_rotated_at: null,
}] };
const live = data => ({ data, source: "live", scenario: null });
const mock = data => ({ data, source: "mock", scenario: "ok" });
const baseResults = () => ({
  overview: live(overviewData), credentials: live(credentialsOk), portfolio: live(portfolioFixture()),
  ribbon: live(fixture("n1-ribbon.ok")), accounts: live(fixture("n1-accounts.ok")), alertDelivery: live({ ok: true, schema_version: "qsl.desk.alert_delivery.v1", generated_at: NOW, channel: { name: "Telegram", status: { status: "unknown", reason: "never_read", observed_at: null } }, last_delivery: null, digest: null }), overviewFx: {},
});
const page = ({ results = {}, route = {}, stopOpen = false } = {}) => {
  globalThis.__deskResults = { ...baseResults(), ...results };
  const probe = Object.fromEntries(Object.keys(globalThis.__deskResults).map(name => [name, () => name]));
  globalThis.document = { documentElement: { dataset: {} } };
  const html = renderToStaticMarkup(h(HomePage, {
    api: probe, t: deskTranslate, masked: false, theme: "light", timeZone: "UTC", nowIso: NOW, stopOpen,
    route: { area: "overview", focus: null, account: null, decision: null, ...route },
    onRoute() {}, onTheme() {}, onTodo() {}, onToggleMask() {}, onSignOut() {},
  }));
  delete globalThis.document;
  return html;
};
/** One area of the page; every area is rendered, only the chosen one is visible. */
const area = (html, id) => html.split(/(?=<div class="mrd-area"|<dialog)/).find(part => part.includes(`data-area="${id}"`)) ?? "";
const tokens = html => { const part = area(html, "settings"); return part.slice(part.indexOf('id="desk-tokens"')); };

// 1. A failed credentials read is unknown in the token section and in the to-do list, never an empty list.
{
  const unknown = "The state of the login tokens is not known right now.";
  const failed = page({ results: { credentials: "failed" } });
  assert.ok(tokens(failed).includes(unknown) && tokens(failed).includes('data-unknown="true"'), "the token section says unknown");
  assert.equal(tokens(failed).includes("No login tokens to show"), false, "it is not an empty list");
  assert.ok(area(failed, "overview").includes(DESK_EN["head.todo"]) && area(failed, "overview").includes(DESK_EN["todo.partial_more"]), "the to-do list says it is incomplete");
  const ok = page();
  assert.equal(ok.includes(unknown), false, "a good read shows no unknown state");
  assert.ok(tokens(ok).includes("IBKR Flex"));
}

// 1b. Exactly one area is visible, each keeps its heading, and a failed overview read has one retry per area that needs it.
{
  for (const id of ["overview", "accounts", "settings", "activity"]) {
    const html = page({ route: { area: id } });
    assert.deepEqual([...html.matchAll(/<div class="mrd-area" data-area="(\w+)"(?! hidden)/g)].map(match => match[1]), [id]);
    assert.equal(html.match(/<h1/g).length, 4);
  }
  const failed = page({ results: { overview: "failed" } });
  for (const id of ["overview", "accounts", "settings"]) assert.equal(area(failed, id).split("Retry").length - 1, 1, `${id} offers one retry`);
  assert.match(area(failed, "overview"), /data-line="me"/, "the result still shows");
  assert.doesNotMatch(area(failed, "overview"), /Nothing for you to do|Running\./, "and the headline does not call that good");
  assert.match(area(failed, "settings"), /Sign out/, "signing out still works");
}

// 2. Each endpoint carries its own sample marker, even while the overview is live.
{
  const marker = 'data-sample="true"', label = "Sample data";
  assert.equal(page().includes(marker), false, "all live: no marker anywhere");
  const marked = (results, where) => {
    const html = page({ results });
    assert.equal(html.split(marker).length - 1, 1, "only the block that holds sample data is marked");
    assert.ok(where(html).includes(marker) && where(html).includes(label));
  };
  marked({ portfolio: mock(portfolioFixture()) }, html => area(html, "overview"));
  marked({ credentials: mock(credentialsOk) }, tokens);
  marked({ ribbon: mock(fixture("n1-ribbon.ok")) }, html => area(html, "activity"));
  marked({ alertDelivery: mock({ ...baseResults().alertDelivery.data }) }, html => area(html, "activity"));
}

// 3. After a successful save, anything wrong with the re-read pauses changes and says so; a failed POST is a plain failed save.
{
  const settings = { operations: { save_risk_preference: true }, risk: { preference: "BALANCED_COMPOUNDING", revision: 3 }, identity: { k: 1 } };
  const state = await loadRiskState(["ibkr/a"], false, async () => structuredClone(settings));
  const book = [{ ...fixture("n1-overview.ok").book.value[0], target_id: "ibkr/a", platform: "ibkr" }];
  const cardOf = risk => renderToStaticMarkup(h(LossSetting, { t: deskTranslate, book, account: "ibkr/a", onAccount() {}, risk, mock: false, report: null, hidden: false, onReview() {} }));
  const save = (risk, post, loadSettings) => saveRiskTierSafely({ target: "ibkr/a", tier: "GROWTH_COMPOUNDING", risk, mock: false, post, loadSettings });
  const rereads = {
    "the re-read rejects": async () => { throw Error("read failed"); },
    "the re-read returns null": async () => null,
    "the re-read returns {}": async () => ({}),
    "the re-read lacks the revision": async () => ({ operations: { save_risk_preference: true }, risk: { preference: "GROWTH_COMPOUNDING" }, identity: { k: 1 } }),
    "the re-read lacks the permission": async () => ({ risk: { preference: "GROWTH_COMPOUNDING", revision: 4 }, identity: { k: 1 } }),
    "reading the re-read throws after the save": async () => ({ get operations() { throw Error("boom"); } }),
  };
  for (const [name, loadSettings] of Object.entries(rereads)) {
    let posts = 0;
    const post = async () => { posts += 1; };
    const paused = await save(state, post, loadSettings);
    assert.equal(paused.ok, true, `${name}: the save itself succeeded`);
    assert.equal(paused.risk.notices["ibkr/a"], "saved_unread", `${name}: the page is told the account could not be re-read`);
    assert.equal(paused.risk.allowed["ibkr/a"], false, `${name}: changes are paused`);
    assert.equal(paused.risk.revision["ibkr/a"], undefined, `${name}: the spent revision is dropped`);
    assert.equal(paused.risk.identity["ibkr/a"], undefined, `${name}: the identity is dropped`);
    const again = await save(paused.risk, post, async () => structuredClone(settings));
    assert.equal(again.ok, false, `${name}: no retry while paused`);
    assert.equal(posts, 1, `${name}: no second POST after a save that went through`);
  }
  // A POST that fails is simply not saved: the state is untouched and the operator may try again.
  {
    let posts = 0;
    const failing = async () => { posts += 1; throw Error("rejected"); };
    const failed = await save(state, failing, async () => structuredClone(settings));
    assert.equal(failed.ok, false);
    assert.equal(failed.risk.notices["ibkr/a"], "save_failed");
    assert.equal(failed.risk.error, "The change was not saved; try again.");
    assert.deepEqual([failed.risk.allowed, failed.risk.revision], [state.allowed, state.revision], "nothing changed, so a retry is possible");
    await save(failed.risk, failing, async () => structuredClone(settings));
    assert.equal(posts, 2, "a failed POST may be retried");
  }
  // A good re-read clears the notice and keeps saving possible.
  const good = await save(state, async () => {}, async () => ({ ...structuredClone(settings), risk: { preference: "GROWTH_COMPOUNDING", revision: 4 } }));
  assert.deepEqual([good.ok, good.risk.notices["ibkr/a"], good.risk.allowed["ibkr/a"], good.risk.revision["ibkr/a"]], [true, undefined, true, 4]);
  // The notice is a code that renders as the saved-but-unread copy.
  const paused = await save(state, async () => {}, rereads["the re-read returns {}"]);
  assert.ok(cardOf(paused.risk).includes("Saved, but the account settings could not be re-read; changes are paused"));
  const failedCard = cardOf((await save(state, async () => { throw Error("x"); }, async () => structuredClone(settings))).risk);
  assert.ok(failedCard.includes("The change was not saved; try again."), "the failed-save notice renders");
}

// 3b. The notice belongs to its account: B shows none while A is paused, and B's save leaves A's notice alone.
{
  const settingsFor = revision => ({ operations: { save_risk_preference: true }, risk: { preference: "BALANCED_COMPOUNDING", revision }, identity: { k: revision } });
  const two = await loadRiskState(["ibkr/a", "schwab/b"], false, async (platform) => settingsFor(platform === "ibkr" ? 3 : 5));
  const book = ["ibkr/a", "schwab/b"].map(target_id => ({ ...fixture("n1-overview.ok").book.value[0], target_id, platform: target_id.split("/")[0] }));
  const card = (risk, account) => renderToStaticMarkup(h(LossSetting, { t: deskTranslate, book, account, onAccount() {}, risk, mock: false, report: null, hidden: false, onReview() {} }));
  const savedUnread = "Saved, but the account settings could not be re-read";
  const a = await saveRiskTierSafely({ target: "ibkr/a", tier: "GROWTH_COMPOUNDING", risk: two, mock: false, post: async () => {}, loadSettings: async () => ({}) });
  assert.equal(a.risk.allowed["schwab/b"], true, "B is still allowed");
  assert.ok(card(a.risk, "ibkr/a").includes(savedUnread), "A shows its pause");
  assert.equal(card(a.risk, "schwab/b").includes(savedUnread), false, "B shows no notice");
  const b = await saveRiskTierSafely({ target: "schwab/b", tier: "GROWTH_COMPOUNDING", risk: a.risk, mock: false, post: async () => {}, loadSettings: async () => settingsFor(6) });
  assert.equal(b.ok, true);
  assert.ok(card(b.risk, "ibkr/a").includes(savedUnread), "A still shows its notice after B saved");
  assert.equal(card(b.risk, "schwab/b").includes(savedUnread), false);
}

// 6. English copy: no dictionary key is left untranslated.
// Rendered text nodes and the attribute values a screen reader may speak (aria-label, title, alt, placeholder, ...)
// are scanned for dictionary keys: any value that contains a dictionary key, or that is itself shaped like a key
// ("area.some_name"), counts as untranslated, even when no dictionary defines it.
const KEY_SHAPE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const spokenValues = html => [
  ...html.split(/<[^>]*>/).map(part => part.trim()).filter(Boolean),
  ...[...html.matchAll(/\s(?:aria-[a-z-]+|title|alt|placeholder|label|value)="([^"]*)"/g)].map(match => match[1].trim()),
];
const leakedKeys = (html) => {
  const known = Object.keys(DESK_EN).filter(key => key.includes("."));
  return [...new Set(spokenValues(html).flatMap(value => KEY_SHAPE.test(value) ? [value] : known.filter(key => value.includes(key))))];
};
{
  const sampleKey = "read.reason.other";
  const undefinedKey = "overview.never.defined_key";
  assert.ok(sampleKey in DESK_EN && !(undefinedKey in DESK_EN), "probe keys: one defined, one not");
  {
    for (const key of [sampleKey, undefinedKey]) {
      assert.deepEqual(leakedKeys(`<button aria-label="${key}">×</button>`), [key], `${key} in aria-label is caught`);
      assert.deepEqual(leakedKeys(`<img title="${key}" alt="x"/>`), [key], `${key} in title is caught`);
      assert.deepEqual(leakedKeys(`<input placeholder="${key}"/>`), [key], `${key} in placeholder is caught`);
      assert.deepEqual(leakedKeys(`<p><b>${key}</b></p>`), [key], `${key} in text is caught`);
    }
    assert.deepEqual(leakedKeys("<p>Nothing needs attention</p><i>0.0012 BTC</i><b>alr_demo_0001</b>"), [], `ordinary copy is not flagged`);
  }
  // End to end: a need whose key no dictionary defines is rendered raw by the page, and the scan reports it.
  const rawNeed = { ...need, id: "alr_raw", title: undefinedKey };
  const withRaw = structuredClone(overviewData);
  withRaw.needs_you = { ...withRaw.needs_you, value: [rawNeed] };
  {
    assert.deepEqual(leakedKeys(page({ results: { overview: live(withRaw) } })), [undefinedKey], `a key missing from both dictionaries is reported`);
  }
}
{
  const literals = ["Every bar uses the same scale", "Where the money is", "Connections", "How much may it fall for a while?", "What the system did."];
  const target = overviewData.book.value[0].target_id;
  const html = page();
  for (const text of literals) assert.ok(html.includes(text), `the page shows "${text}"`);
  const pages = { plain: {}, account: { route: { area: "accounts", account: target } }, "unknown account": { route: { area: "accounts", account: "x/y" } }, stop: { stopOpen: true },
    ...Object.fromEntries(["overview", "portfolio", "credentials", "ribbon", "accounts", "alertDelivery"].map(name => [`${name} failed`, { results: { [name]: "failed" } }])),
    "not started": { results: { portfolio: mock(portfolioFixture("degraded")) } } };
  for (const [name, options] of Object.entries(pages)) assert.deepEqual(leakedKeys(page(options)), [], `${name}: no raw dictionary key is rendered`);
  {
    const expected = DESK_EN["overview.needs.credential.title"];
    assert.ok(typeof expected === "string" && expected !== "overview.needs.credential.title", `the dictionary defines the needs-you copy`);
    assert.ok(page().includes(expected), `the needs-you key renders the dictionary copy`);
    const worker = readFileSync(new URL("../web/strategy-switch-console/application/desk/overview.js", import.meta.url), "utf8");
    const sent = [...worker.matchAll(/"(overview\.needs\.[a-z_.]+\.(?:title|detail\w*))"/g)].map(match => match[1]);
    assert.ok(sent.length >= 3 && sent.every(key => DESK_EN[key]), "every text key that the Worker sends has copy");
  }
}

console.log("console_desk_home_states_validation: PASS (credentials unknown, per-endpoint sample markers, save re-read notice, English home copy; synthetic only)");

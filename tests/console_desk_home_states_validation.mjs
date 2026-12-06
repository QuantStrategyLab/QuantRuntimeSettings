// Desk single page states, rendered through the real HomePage (useDeskLoad replaced by a synchronous stub):
// a failed credentials read is unknown (never an empty list), each endpoint carries its own sample marker,
// a save whose account cannot be re-read pauses changes visibly, and the page copy is bilingual with no raw keys.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DESK_MESSAGES, deskTranslator } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";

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
      return { load: result === "failed" ? { state: "failed" } : { state: "ready", result }, reload() {} };
    }` }));
} };
const compiled = (await feRequire("esbuild").build({
  stdin: { resolveDir: frontendDir + "src", loader: "tsx", contents: `
    export { HomePage } from "./desk/home/HomePage";
    export { RiskCard } from "./desk/home/SideCards";
    export { loadRiskState, saveRiskTierSafely, riskBlockedReason } from "./desk/home/risk";` },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent", loader: { ".css": "empty" },
  plugins: [stubLoad], external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"], write: false,
})).outputFiles[0].text;
const mod = { exports: {} };
new Function("require", "module", "exports", compiled)(feRequire, mod, mod.exports);
const { HomePage, RiskCard, loadRiskState, saveRiskTierSafely, riskBlockedReason } = mod.exports;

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
  overview: live(overviewData), credentials: live(credentialsOk), performance: live(fixture("n1-performance.ok")),
  ribbon: live(fixture("n1-ribbon.ok")), alertDelivery: live({ ok: true, schema_version: "qsl.desk.alert_delivery.v1", generated_at: NOW, channel: { name: "Telegram", status: { status: "unknown", reason: "never_read", observed_at: null } }, last_delivery: null, digest: null }), overviewFx: {},
});
const page = ({ results = {}, drawer = null, language = "en" } = {}) => {
  globalThis.__deskResults = { ...baseResults(), ...results };
  const probe = Object.fromEntries(Object.keys(globalThis.__deskResults).map(name => [name, () => name]));
  globalThis.document = { documentElement: { dataset: {} } };
  const html = renderToStaticMarkup(h(HomePage, {
    api: probe, t: deskTranslator(language), language, masked: false, theme: "light", drawer, drawerAccount: null, timeZone: "UTC", nowIso: NOW,
    onDrawer() {}, onCloseDrawer() {}, onTheme() {}, onLanguage() {}, onApprovals() {},
  }));
  delete globalThis.document;
  return html;
};
const section = (html, marker) => html.match(new RegExp(`<section[^>]*${marker}[\\s\\S]*?</section>`))?.[0] ?? "";
const count = (html, needle) => html.split(needle).length - 1;

// 1. A failed credentials read is unknown on the token card, the account list and the credentials drawer.
for (const [language, unknown] of [["zh", "凭据状态未知"], ["en", "Credential status unknown"]]) {
  const failed = page({ results: { credentials: "failed" }, drawer: "cred", language });
  assert.ok(section(failed, "mrd-v5tokens").includes(unknown) && section(failed, "mrd-v5tokens").includes('data-unknown="true"'), `${language}: the token card says unknown`);
  assert.equal(section(failed, "mrd-v5tokens").includes(language === "zh" ? "都不需要处理" : "Nothing needs attention"), false, `${language}: not "nothing needs attention"`);
  assert.ok(section(failed, "mrd-v5accounts").includes(unknown), `${language}: the account list says unknown`);
  const drawer = failed.match(/<dialog[\s\S]*?<\/dialog>/g)?.find(part => part.includes(language === "zh" ? "令牌本身不会在这里显示" : "Tokens themselves are never shown")) ?? "";
  assert.ok(drawer.includes(unknown), `${language}: the credentials drawer says unknown`);
  assert.equal(drawer.includes(language === "zh" ? "没有可显示的登录令牌" : "No login tokens to show"), false, `${language}: the drawer is not an empty list`);
  assert.equal(count(failed, 'data-unknown="true"'), 3, `${language}: exactly the three credential surfaces`);
  const ok = page({ drawer: "cred", language });
  assert.equal(ok.includes(unknown), false, `${language}: a good read shows no unknown state`);
}

// 2. Each endpoint carries its own sample marker, even while the overview is live.
{
  const marker = 'data-sample="true"';
  assert.equal(page({ drawer: "run" }).includes(marker), false, "all live: no marker anywhere");
  for (const language of ["zh", "en"]) {
    const label = language === "zh" ? "示例数据 / Sample data" : "Sample data";
    const perf = page({ results: { performance: mock(fixture("n1-performance.ok")) }, language });
    assert.ok(section(perf, "mrd-v5hero").includes(marker) && section(perf, "mrd-v5hero").includes(label), `${language}: the hero chart is marked for a mock performance read`);
    assert.equal(section(perf, "mrd-v5tokens").includes(marker), false, `${language}: and only the hero`);
    const cred = page({ results: { credentials: mock(credentialsOk) }, drawer: "cred", language });
    assert.ok(section(cred, "mrd-v5tokens").includes(marker), `${language}: the credentials card is marked`);
    const credDrawer = cred.match(/<dialog[\s\S]*?<\/dialog>/g)?.find(part => part.includes(language === "zh" ? "令牌本身不会在这里显示" : "Tokens themselves are never shown")) ?? "";
    assert.ok(credDrawer.includes(marker) && credDrawer.includes(label), `${language}: the marker is inside the credentials drawer element`);
    assert.equal(cred.replace(credDrawer, "").includes(marker), true, `${language}: and separately on the card outside the drawer`);
    assert.equal(section(cred, "mrd-v5hero").includes(marker), false, `${language}: not the hero`);
    const run = page({ results: { ribbon: mock(fixture("n1-ribbon.ok")) }, drawer: "run", language });
    const runDrawer = run.match(/<dialog[\s\S]*?<\/dialog>/g)?.find(part => part.includes(language === "zh" ? "运行情况" : "How it is running")) ?? "";
    assert.ok(runDrawer.includes(marker) && runDrawer.includes(label), `${language}: the run drawer's ribbon area is marked`);
    assert.equal(section(run, "mrd-v5hero").includes(marker), false, `${language}: not the hero`);
  }
}

// 3. After a successful save, anything wrong with the re-read pauses changes and says so; a failed POST is a plain failed save.
{
  const settings = { operations: { save_risk_preference: true }, risk: { preference: "BALANCED_COMPOUNDING", revision: 3 }, identity: { k: 1 } };
  const state = await loadRiskState(["ibkr/a"], false, async () => structuredClone(settings));
  const book = fixture("n1-overview.ok").book.value;
  const totals = fixture("n1-overview.ok").totals;
  const cardOf = (risk, language) => renderToStaticMarkup(h(RiskCard, { book, selected: "ibkr/a", tiers: {}, gateOpen: true, notice: risk.notices["ibkr/a"] ?? null, totals, language, onPick() {},
    blockedReason: riskBlockedReason({ mock: false, target: "ibkr/a", allowed: risk.allowed, loading: false, zh: language === "zh" }) }));
  const save = (risk, post, loadSettings, zh = false) => saveRiskTierSafely({ target: "ibkr/a", tier: "GROWTH_COMPOUNDING", risk, mock: false, zh, post, loadSettings });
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
  // The notice is a code, so a language switch re-renders it: same state, both languages.
  const paused = await save(state, async () => {}, rereads["the re-read returns {}"]);
  assert.ok(cardOf(paused.risk, "en").includes("Saved, but the account settings could not be re-read; changes are paused"));
  const switched = cardOf(paused.risk, "zh");
  assert.ok(switched.includes("已保存，但未能重新读取账户设置，暂不能再次修改") && switched.includes('data-notice="true"'), "after a language switch the notice is in zh");
  assert.equal(switched.includes("Saved, but"), false, "no stale English text");
  const failedCard = cardOf((await save(state, async () => { throw Error("x"); }, async () => structuredClone(settings))).risk, "zh");
  assert.ok(failedCard.includes("没有保存成功，请再试一次。"), "the failed-save notice is localised too");
}

// 3b. The notice belongs to its account: B shows none while A is paused, and B's save leaves A's notice alone.
{
  const settingsFor = revision => ({ operations: { save_risk_preference: true }, risk: { preference: "BALANCED_COMPOUNDING", revision }, identity: { k: revision } });
  const two = await loadRiskState(["ibkr/a", "schwab/b"], false, async (platform) => settingsFor(platform === "ibkr" ? 3 : 5));
  const book = fixture("n1-overview.ok").book.value;
  const totals = fixture("n1-overview.ok").totals;
  const card = (risk, selected) => renderToStaticMarkup(h(RiskCard, { book, selected, tiers: {}, gateOpen: true, notice: selected ? risk.notices[selected] ?? null : null, totals, language: "en", onPick() {} }));
  const savedUnread = "Saved, but the account settings could not be re-read";
  const a = await saveRiskTierSafely({ target: "ibkr/a", tier: "GROWTH_COMPOUNDING", risk: two, mock: false, zh: false, post: async () => {}, loadSettings: async () => ({}) });
  assert.equal(a.risk.allowed["schwab/b"], true, "B is still allowed");
  assert.ok(card(a.risk, "ibkr/a").includes(savedUnread), "A shows its pause");
  assert.equal(card(a.risk, "schwab/b").includes(savedUnread), false, "B shows no notice");
  assert.equal(card(a.risk, null).includes(savedUnread), false, "the all-accounts view shows none");
  const b = await saveRiskTierSafely({ target: "schwab/b", tier: "GROWTH_COMPOUNDING", risk: a.risk, mock: false, zh: false, post: async () => {}, loadSettings: async () => settingsFor(6) });
  assert.equal(b.ok, true);
  assert.ok(card(b.risk, "ibkr/a").includes(savedUnread), "A still shows its notice after B saved");
  assert.equal(card(b.risk, "schwab/b").includes(savedUnread), false);
}

// 6. Bilingual copy: literal zh-CN next to the English, and no dictionary key is left untranslated.
// Rendered text nodes and the attribute values a screen reader may speak (aria-label, title, alt, placeholder, ...)
// are scanned for dictionary keys: any value that contains a dictionary key, or that is itself shaped like a key
// ("area.some_name"), counts as untranslated, even when no dictionary defines it.
const KEY_SHAPE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const spokenValues = html => [
  ...html.split(/<[^>]*>/).map(part => part.trim()).filter(Boolean),
  ...[...html.matchAll(/\s(?:aria-[a-z-]+|title|alt|placeholder|label|value)="([^"]*)"/g)].map(match => match[1].trim()),
];
const leakedKeys = (html, language) => {
  const known = Object.keys(DESK_MESSAGES[language]).filter(key => key.includes("."));
  return [...new Set(spokenValues(html).flatMap(value => KEY_SHAPE.test(value) ? [value] : known.filter(key => value.includes(key))))];
};
{
  const sampleKey = "read.reason.other";
  const undefinedKey = "overview.never.defined_key";
  assert.ok(sampleKey in DESK_MESSAGES.en && sampleKey in DESK_MESSAGES.zh && !(undefinedKey in DESK_MESSAGES.en) && !(undefinedKey in DESK_MESSAGES.zh), "probe keys: one defined in both dictionaries, one in neither");
  for (const language of ["zh", "en"]) {
    for (const key of [sampleKey, undefinedKey]) {
      assert.deepEqual(leakedKeys(`<button aria-label="${key}">×</button>`, language), [key], `${language}: ${key} in aria-label is caught`);
      assert.deepEqual(leakedKeys(`<img title="${key}" alt="x"/>`, language), [key], `${language}: ${key} in title is caught`);
      assert.deepEqual(leakedKeys(`<input placeholder="${key}"/>`, language), [key], `${language}: ${key} in placeholder is caught`);
      assert.deepEqual(leakedKeys(`<p><b>${key}</b></p>`, language), [key], `${language}: ${key} in text is caught`);
    }
    assert.deepEqual(leakedKeys("<p>Nothing needs attention</p><i>0.0012 BTC</i><b>alr_demo_0001</b>", language), [], `${language}: ordinary copy is not flagged`);
  }
  // End to end: a need whose key no dictionary defines is rendered raw by the page, and the scan reports it.
  const rawNeed = { ...need, id: "alr_raw", title: undefinedKey };
  const withRaw = structuredClone(overviewData);
  withRaw.needs_you = { ...withRaw.needs_you, value: [rawNeed] };
  for (const language of ["zh", "en"]) {
    assert.deepEqual(leakedKeys(page({ language, drawer: "appr", results: { overview: live(withRaw) } }), language), [undefinedKey], `${language}: a key missing from both dictionaries is reported`);
  }
}
{
  const literals = { zh: ["全部账户", "风险等级", "登录令牌", "账户", "回撤预算"], en: ["All accounts", "Risk level", "Login tokens", "Accounts", "Budget"] };
  const drawers = [null, "acct", "cred", "appr", "run", "pref", "risk"];
  for (const language of ["zh", "en"]) {
    const html = page({ language });
    for (const text of literals[language]) assert.ok(html.includes(text), `${language}: the home page shows "${text}"`);
    for (const drawer of drawers) {
      const rendered = page({ language, drawer, results: { credentials: mock(credentialsOk), logs: mock({ ok: true, items: [] }) } });
      const leaked = leakedKeys(rendered, language);
      assert.deepEqual(leaked, [], `${language} ${drawer}: no raw dictionary key is rendered`);
    }
  }
  for (const language of ["zh", "en"]) {
    const expected = DESK_MESSAGES[language]["overview.needs.credential.title"];
    assert.ok(typeof expected === "string" && expected !== "overview.needs.credential.title", `${language}: the dictionary defines the needs-you copy`);
    assert.ok(page({ language, drawer: "appr" }).includes(expected), `${language}: the needs-you key renders the dictionary copy`);
  }
}

console.log("console_desk_home_states_validation: PASS (credentials unknown, per-endpoint sample markers, save re-read notice, bilingual home copy; synthetic only)");

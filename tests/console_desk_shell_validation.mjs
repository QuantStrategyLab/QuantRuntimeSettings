// Desk (Meridian) shell: hash routes, hotkeys, review overrides, the fail-closed access gate,
// zh-CN/en copy parity and token-only styling. Synthetic inputs only.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../web/strategy-switch-console/frontend/node_modules/esbuild/lib/main.js";
import { readFileSync } from "node:fs";
import { DESK_PAGES, bootsLegacyConsole, closedDrawerLocation, deskHash, hotkeyPage, isDeskHash, parseDeskHash, searchDrawer, urlOverrides } from "../web/strategy-switch-console/frontend/src/desk/router.ts";
import { deskAccess } from "../web/strategy-switch-console/frontend/src/desk/shell/access.ts";
import { DESK_MESSAGES, deskTranslate, resolveDeskLanguage } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";

const src = path => readFileSync(new URL(`../web/strategy-switch-console/frontend/src/${path}`, import.meta.url), "utf8");

// 1. Routes: six pages, Accounts and Logs are their own destinations.
assert.deepEqual([...DESK_PAGES], ["home"]);
for (const page of DESK_PAGES) {
  assert.equal(parseDeskHash(deskHash(page)).page, page);
  assert.ok(isDeskHash(deskHash(page)));
}
assert.equal(parseDeskHash("#/desk").page, "home");
assert.equal(parseDeskHash("#/desk/").page, "home");
assert.equal(parseDeskHash("#/desk/strategy").drawer, "pref");
assert.equal(parseDeskHash("#/desk/ACCOUNTS").drawer, "acct");
assert.equal(parseDeskHash("#/desk/nope").drawer, null);
assert.equal(parseDeskHash("#/desk/accounts?target=fake-broker/demo").account, "fake-broker/demo");
assert.equal(parseDeskHash("#/desk/alerts").drawer, "appr");
assert.equal(parseDeskHash("#/desk/logs").drawer, "run");
assert.equal(parseDeskHash("#/desk?drawer=cred").drawer, "cred");
// Closing a drawer clears the drawer parameters from both the query and the hash, so a reload does not reopen it.
for (const [search, hash] of [["?drawer=run", ""], ["", "#/desk?drawer=run"], ["?mock=ok&drawer=acct&acctd=ibkr/a", "#/desk/accounts?target=ibkr/a"], ["?tier=1&final=risk", "#/desk"], ["?adv=1", "#/desk/strategy"], ["", "#/overview?drawer=run"], ["?mock=ok", "#/overview?drawer=acct&acctd=ibkr/a"], ["", "#/alerts?tier=1"]]) {
  const closed = closedDrawerLocation(search, hash);
  assert.equal(searchDrawer(closed.search).drawer, null, `${search}${hash}: the query no longer opens a drawer`);
  assert.equal(parseDeskHash(closed.hash).drawer, null, `${search}${hash}: the hash no longer opens a drawer`);
}
assert.deepEqual(closedDrawerLocation("?mock=ok&drawer=run&lang=en", "#/desk?drawer=run"), { search: "?mock=ok&lang=en", hash: "#/desk" }, "other parameters survive");
assert.equal(closedDrawerLocation("", "#/overview?drawer=run&x=1").hash, "#/overview?x=1", "a legacy hash keeps its path and other parameters");
assert.deepEqual(closedDrawerLocation("", "#other"), { search: "", hash: "#other" }, "a foreign hash is left alone");
for (const hash of ["", "#", "#/desktop", "#/deskx", "#desk", "#/overview"]) assert.equal(isDeskHash(hash), false, hash);
// The Desk is the sole entry: retired legacy ?page= and ?workspace= deep links never boot the old console,
// and ?page= links map directly to the matching Meridian Desk drawer.
for (const [search, hash] of [["", ""], ["", "#"], ["", "#/overview"], ["", "#/desktop"], ["?page=overview", ""], ["?page=nope", ""],
  ["?theme=dark", ""], ["?page=health", "#/desk/accounts"], ["?page=nope&workspace=research", ""],
  ["?page=health", "#credential-rotation"], ["?page=decisions&decision=fake-1", ""], ["?page=accounts", "#/desktop"],
  ["?page=performance", ""], ["?page=strategies", ""], ["?workspace=research", ""], ["?workspace=accounts", ""]]) {
  assert.equal(bootsLegacyConsole(search, hash), false, `${search}${hash}`);
}
assert.equal(searchDrawer("?page=health").drawer, "cred", "?page=health maps to cred drawer");
assert.equal(searchDrawer("?page=decisions&decision=fake-1").drawer, "appr", "?page=decisions maps to appr drawer");
assert.equal(searchDrawer("?page=decisions&decision=fake-1").decision, "fake-1", "?page=decisions preserves decision id");
assert.equal(searchDrawer("?page=accounts").drawer, "acct", "?page=accounts maps to acct drawer");
assert.equal(searchDrawer("?page=strategies").drawer, "pref", "?page=strategies maps to pref drawer");
assert.doesNotMatch(src("main.tsx"), /from "\.\/app\/App"/, "main.tsx no longer imports retired legacy App");
assert.doesNotMatch(src("main.tsx"), /startsInDesk/);
// The static shell title is the Desk's, not the old overview's.
const indexHtml = readFileSync(new URL("../web/strategy-switch-console/frontend/index.html", import.meta.url), "utf8");
assert.match(indexHtml, /<title>工作台 · QuantStrategyLab<\/title>/);
assert.doesNotMatch(indexHtml, /<title>总览/);

// 2. Hotkeys 1-6 follow dock order; ignored with modifiers or while typing.
const key = (k, extra = {}) => ({ key: k, altKey: false, ctrlKey: false, metaKey: false, target: { tagName: "BODY" }, ...extra });
for (const k of ["1", "2", "3", "4", "5", "6", "0", "7", "a", "1.5", " 1", "Enter"]) assert.equal(hotkeyPage(key(k)), null, k);
assert.equal(hotkeyPage(key("2", { target: null })), null, "a single page has no number hotkeys");

// 3. Review overrides accept only known values.
assert.deepEqual(urlOverrides("?theme=dark&lang=en"), { theme: "dark", language: "en" });
assert.deepEqual(urlOverrides("?theme=light&lang=zh-CN"), { theme: "light", language: "zh" });
assert.deepEqual(urlOverrides("?theme=sepia&lang=fr"), { theme: null, language: null });

// 4. Access gate fails closed: only a read, authenticated, allowed session opens the desk.
const ready = data => ({ state: "ready", result: { data } });
assert.equal(deskAccess({ state: "loading" }), "loading");
assert.equal(deskAccess({ state: "failed" }), "error");
assert.equal(deskAccess({ state: "weird" }), "error");
assert.equal(deskAccess(ready(null)), "error");
assert.equal(deskAccess(ready({ authenticated: true, allowed: true })), "open");
assert.equal(deskAccess(ready({ authenticated: true, allowed: false })), "denied");
assert.equal(deskAccess(ready({ authenticated: true })), "denied");
assert.equal(deskAccess(ready({ authenticated: true, allowed: "true" })), "denied");
assert.equal(deskAccess(ready({ authenticated: false, allowed: true })), "login");
assert.equal(deskAccess(ready({})), "login");
const app = src("desk/DeskApp.tsx");
assert.match(app, /access === "open" \? \(/, "page content renders only when the gate is open");
assert.match(app, /<HomePage api=\{api\}/, "the home page is the only page");
// A failed ribbon refresh must not keep an old gateway/alert read on screen.
assert.match(app, /\(\) => alive && setRibbon\(\{ state: "failed" \}\)/, "failed ribbon refresh drops the stale read");
assert.doesNotMatch(app, /previous\.state === "ready" \? previous/, "no keep-last-good fallback for the ribbon");

// 4b. Desk locks cleanly on runtime session invalidation and drops the ribbon; api/client.ts dispatches it on window.
assert.equal(deskAccess({ state: "failed", failure: "unauthorized" }), "login");
assert.equal(deskAccess({ state: "failed", failure: "forbidden" }), "denied");
assert.match(app, /window\.addEventListener\("qsl-private-session-invalid",\s*onSessionInvalid\)/, "DeskApp listens on window for session invalidation");
assert.match(app, /setSession\(\{\s*state:\s*"failed",\s*failure:\s*status === 403 \? "forbidden" : "unauthorized"\s*\}\)/, "session invalidation distinguishes 403 forbidden from 401 unauthorized");
assert.match(app, /const signOut = useCallback/, "DeskApp defines signOut handler");
assert.match(src("api/client.ts"), /new CustomEvent\("qsl-private-session-invalid",\s*\{\s*detail:\s*\{\s*status\s*\}\s*\}\)/, "shared API client dispatches status-tagged session-invalid event");
assert.match(src("desk/api/endpoints.ts"), /from "\.\.\/\.\.\/api\/client\.ts"/, "Desk endpoints read through shared API client");
assert.ok(Boolean(DESK_MESSAGES.zh["access.signout"]) && Boolean(DESK_MESSAGES.en["access.signout"]), "access.signout copy exists in both locales");

// 4c. Production Desk copy never leaks internal design/PR placeholders.
for (const [lang, table] of Object.entries(DESK_MESSAGES)) {
  for (const [key, value] of Object.entries(table)) {
    assert.doesNotMatch(value, /open question Q\d+|待决问题 Q\d+|decision needed \(Q\d+\)|需要负责人决策（Q\d+）|#1044/, `leaked internal note in ${lang}:${key}`);
  }
}

// 4d. The old dock is gone, and no orphaned dock counter rule survives.
assert.doesNotMatch(src("desk/styles/desk.css"), /\.mrd-dock\b/, "the deleted dock leaves no CSS");
assert.doesNotMatch(src("desk/styles/desk.css"), /(?:^|\n)\.mrd-badge\s*\{[^}]*position:\s*absolute;/, "base .mrd-badge must not be absolute-positioned");

// 5. Copy: zh-CN primary, en complete, same keys and placeholders, nothing empty.
const zh = DESK_MESSAGES.zh, en = DESK_MESSAGES.en;
assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
const holes = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(",");
for (const k of Object.keys(zh)) {
  assert.ok(zh[k].trim() && en[k].trim(), `empty copy: ${k}`);
  assert.equal(holes(en[k]), holes(zh[k]), `placeholder mismatch: ${k}`);
}
for (const page of DESK_PAGES) {
  for (const part of ["nav", "page.%.headline", "page.%.body", "page.%.parts"]) {
    const k = part === "nav" ? `nav.${page}` : part.replace("%", page);
    assert.ok(k in zh, `missing ${k}`);
  }
}
assert.match(deskTranslate("zh", "nav.overview"), /[一-鿿]/);
assert.equal(deskTranslate("en", "nav.accounts"), "Accounts");
assert.equal(deskTranslate("en", "stub.eyebrow", {}), en["stub.eyebrow"], "unknown placeholder stays visible");
assert.equal(resolveDeskLanguage(null, ["fr-FR"]), "en");
assert.equal(resolveDeskLanguage(null, ["en-GB", "zh-CN"]), "en");
assert.equal(resolveDeskLanguage("en", ["zh-CN"]), "en");
assert.equal(resolveDeskLanguage("garbage", []), "en");

// 6. desk.css uses tokens only, and every --mrd-* it reads is defined for light and dark.
const css = src("desk/styles/desk.css");
assert.equal((css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g) || []).length, 0, "raw colours in desk.css");
const tokens = src("app/tokens.css");
const local = new Set([...css.matchAll(/(--mrd-[\w-]+)\s*:/g)].map(m => m[1]));
const used = new Set([...css.matchAll(/var\((--mrd-[\w-]+)/g)].map(m => m[1]).filter(n => !local.has(n)));
const blocks = tokens.split(/\[data-theme=["']?dark["']?\]/);
assert.equal(blocks.length, 2, "tokens.css has one dark block");
const themeIndependent = new Set(["--mrd-font-serif", "--mrd-radius"]);
for (const name of used) {
  assert.ok(blocks[0].includes(`${name}:`), `${name} missing (light)`);
  if (!themeIndependent.has(name)) assert.ok(blocks[1].includes(`${name}:`), `${name} missing (dark)`);
}


// Render the actual status element: stale health must be distinguishable without colour.
const directory = await mkdtemp(join(tmpdir(), "desk-gateway-ui-"));
try {
  const outfile = join(directory, "render.cjs");
  const root = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
  await build({ stdin: { resolveDir: root, contents: `
    import { createElement as h } from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { TopBar } from './src/desk/shell/TopBar';
    import { deskTranslate } from './src/desk/i18n';
    export const render = (language, gateway) => renderToStaticMarkup(h(TopBar, {
      page: 'overview', language, gateway, t: (key, params) => deskTranslate(language, key, params),
      theme: 'light', nowIso: '2026-11-03T00:00:00Z', serverClock: true, mock: null,
      freshness: { kind: 'read', data_status: 'ready', age_seconds: 60 },
      mode: { status: 'known', value: 'dry_run' },
      onLanguage() {}, onTheme() {},
    }));
  ` }, bundle: true, platform: "node", format: "cjs", outfile, jsx: "automatic", logLevel: "silent" });
  const { render } = createRequire(import.meta.url)(outfile);
  const statusText = html => html.match(/role="status">([\s\S]*?)<\/span>/)[1].replace(/<[^>]*>/g, "");
  for (const language of ["zh", "en"]) {
    for (const value of ["all_reachable", "degraded", "down"]) {
      const read = { status: "stale", value, observed_at: "2026-11-02T00:00:00Z", age_seconds: 86400 };
      const text = statusText(render(language, { kind: "read", read }));
      assert.match(text, language === "zh" ? /已过期/ : /stale/i, "status must name stale evidence");
      assert.match(text, /1/, "status includes observation age");
      assert.ok(!text.includes(deskTranslate(language, `gateway.${value}`)), "old values never assert current health");
    }
    const current = statusText(render(language, { kind: "read", read: { status: "known", value: "all_reachable", observed_at: "2026-11-03T00:00:00Z" } }));
    assert.ok(current.startsWith(deskTranslate(language, "status.all_good")), "the dot uses the short all-good label");
    assert.ok(current.includes(deskTranslate(language, "gateway.all_reachable")), "the readable detail keeps the gateway fact");
    for (const gateway of [{ kind: "failed" }, { kind: "loading" }, { kind: "read", read: { status: "unknown", reason: "read_failed", observed_at: null } }]) {
      const text = statusText(render(language, gateway));
      assert.ok(!text.includes(deskTranslate(language, "gateway.all_reachable")));
    }
  }
} finally { await rm(directory, { recursive: true, force: true }); }

console.log("console desk shell validation passed (including rendered stale gateway status)");

{
// 7. Render the actual status chip: stale reachability cannot sound current.
const { createRequire } = await import("node:module");
const { fileURLToPath } = await import("node:url");
const { join } = await import("node:path");
const frontend = fileURLToPath(new URL("../web/strategy-switch-console/frontend/", import.meta.url));
const require = createRequire(join(frontend, "package.json"));
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { buildSync } = require("esbuild");
const compiled = buildSync({
  stdin: { contents: 'export { TopBar } from "./desk/shell/TopBar"; export { DeskShell } from "./desk/shell/DeskShell";', resolveDir: join(frontend, "src"), loader: "tsx" },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic",
  external: ["react", "react-dom", "react/jsx-runtime"], write: false, logLevel: "silent",
}).outputFiles[0].text;
const component = { exports: {} };
new Function("require", "module", "exports", compiled)(require, component, component.exports);
const gatewayStatus = (gateway, language) => {
  const html = renderToStaticMarkup(React.createElement(component.exports.TopBar, {
    page: "overview", t: (key, values) => deskTranslate(language, key, values), language,
    theme: "light", gateway, nowIso: "2026-11-02T14:00:00Z", serverClock: true,
    mock: null,
    freshness: { kind: "read", data_status: "ready", age_seconds: 60 },
    mode: { status: "known", value: "dry_run" },
    onLanguage() {}, onTheme() {},
  }));
  return html.match(/role="status"[^>]*>([\s\S]*?)<\/span>/)?.[1].replace(/<[^>]*>/g, "");
};
for (const language of ["en", "zh"]) {
  for (const value of ["all_reachable", "degraded", "down"]) {
    const stale = gatewayStatus({ kind: "read", read: { status: "stale", value,
      observed_at: "2026-11-01T14:00:00Z", age_seconds: 86400 } }, language);
    assert.match(stale, language === "en" ? /stale|unknown/i : /过期|未知/);
    assert.doesNotMatch(stale, /Gateways reachable|网关可达/);
  }
  const currentStatus = gatewayStatus({ kind: "read", read: { status: "known", value: "all_reachable",
    observed_at: "2026-11-02T14:00:00Z" } }, language);
  assert.ok(currentStatus.startsWith(deskTranslate(language, "status.all_good")));
  assert.ok(currentStatus.includes(deskTranslate(language, "gateway.all_reachable")));
  for (const gateway of [{ kind: "failed" }, { kind: "loading" }, { kind: "read", read: { status: "unknown", reason: "read_failed" } }]) {
    assert.doesNotMatch(gatewayStatus(gateway, language), /Gateways reachable|网关可达/);
  }
}
// 8. A page mixing live reads and fixtures shows a partial-mock chip; a fully
//    live page shows none. Both the badge and its explanation are localized.
const mockChip = (language, mock, mockPartial) => renderToStaticMarkup(React.createElement(component.exports.TopBar, {
  page: "overview", t: (key, values) => deskTranslate(language, key, values), language,
  theme: "light", gateway: { kind: "loading" }, nowIso: "2026-11-02T14:00:00Z", serverClock: true,
  freshness: { kind: "read", data_status: "ready", age_seconds: 60 },
  mode: { status: "known", value: "dry_run" },
  mock, mockPartial, onLanguage() {}, onTheme() {},
}));
for (const language of ["en", "zh"]) {
  assert.doesNotMatch(mockChip(language, null, false), /mrd-chip-mock/, `${language} has no old fixture chip in the top bar`);
  assert.doesNotMatch(mockChip(language, "ok", true), /mrd-chip-mock/, `${language} has no fixture chip in the top bar even with fixtures shown`);
}
// The sample-data indicator lives in the bar (one badge, partial wording when only some reads are fixtures);
// the page no longer repeats it as a banner of its own.
for (const language of ["en", "zh"]) {
  const t = (key, values) => deskTranslate(language, key, values);
  const full = mockChip(language, "ok", false);
  assert.ok(full.includes('class="mrd-v5pill mrd-v5mockbadge"') && full.includes(t("mock.badge")) && !full.includes(t("mock.badge_partial")), `${language}: the bar shows the sample-data badge`);
  const partial = mockChip(language, "ok", true);
  assert.ok(partial.includes(t("mock.badge_partial")) && partial.includes('data-mock="partial"'), `${language}: the bar shows the partial wording`);
  assert.equal(mockChip(language, null, false).includes("mrd-v5mockbadge"), false, `${language}: no badge when nothing is fixture data`);
}
assert.doesNotMatch(src("desk/home/HomePage.tsx"), /mrd-v5sample/, "the page does not repeat the bar's sample-data badge");
// 9. DeskShell forwards userLogin & onSignOut to TopBar when unlocked, and hides both when locked.
const unlockedShell = renderToStaticMarkup(React.createElement(component.exports.DeskShell, {
  page: "overview", t: (key, values) => deskTranslate("zh", key, values), language: "zh",
  theme: "light", gateway: { kind: "loading" }, alertCount: null, nowIso: "2026-11-02T14:00:00Z", serverClock: true,
  mock: null, lock: null, userLogin: "synthetic-operator", onSignOut() {}, onNavigate() {}, onLanguage() {}, onTheme() {},
}, React.createElement("div", null, "body")));
assert.ok(unlockedShell.match(/class="mrd-shell-bar/), "unlocked DeskShell renders sticky top-nav wrapper");
assert.ok(unlockedShell.match(/class="mrd-tools-primary/), "unlocked DeskShell renders primary top-nav controls");
assert.ok(unlockedShell.match(/class="mrd-tools-meta/), "unlocked DeskShell renders quiet secondary status strip");
assert.ok(unlockedShell.includes('href="/?page=decisions"'), "unlocked DeskShell links to governance");
assert.ok(unlockedShell.includes("synthetic-operator"), "unlocked DeskShell forwards userLogin to TopBar");
assert.ok(unlockedShell.includes(deskTranslate("zh", "access.signout")), "unlocked DeskShell renders localized sign-out label");
const lockedShell = renderToStaticMarkup(React.createElement(component.exports.DeskShell, {
  page: "overview", t: (key, values) => deskTranslate("zh", key, values), language: "zh",
  theme: "light", gateway: { kind: "loading" }, alertCount: null, nowIso: "2026-11-02T14:00:00Z", serverClock: true,
  mock: null, lock: { crumb: "access.title", chip: "access.chip.login" }, userLogin: "synthetic-operator", onSignOut() {}, onNavigate() {}, onLanguage() {}, onTheme() {},
}, React.createElement("div", null, "body")));
assert.ok(lockedShell.match(/class="mrd-shell-bar/), "locked DeskShell keeps sticky top-nav wrapper");
assert.ok(lockedShell.match(/class="mrd-tools-primary/), "locked DeskShell keeps primary controls wrapper");
assert.ok(!lockedShell.match(/class="mrd-tools-meta/), "locked DeskShell omits runtime meta strip");
assert.ok(!lockedShell.includes('href="/?page=decisions"'), "locked DeskShell hides governance link");
assert.ok(!lockedShell.includes("synthetic-operator"), "locked DeskShell hides user and sign-out");

// 10. Every --mrd-* token referenced by broker monogram badges is defined in both light and dark themes.
const tokensCss = src("app/tokens.css");
for (const token of ["--mrd-on-accent", "--mrd-unknown", "--mrd-violet", "--mrd-coral", "--mrd-mint", "--mrd-sky", "--mrd-amber"]) {
  const defs = tokensCss.match(new RegExp(`${token}\\s*:`, "g")) || [];
  assert.ok(defs.length >= 2, `${token} must be defined for both light and dark themes in app/tokens.css`);
}
// 11. DeskShell pairs skip-link #mrd-main with <main id="mrd-main">, and DeskApp wires CommandPalette + Cmd/Ctrl+K.
assert.ok(unlockedShell.includes('class="mrd-skip-link" href="#mrd-main"'), "DeskShell renders skip-link targeting #mrd-main");
assert.ok(unlockedShell.includes('id="mrd-main"'), "DeskShell renders #mrd-main landmark target");
assert.match(src("desk/DeskApp.tsx"), /<CommandPalette\b/, "DeskApp mounts CommandPalette");
assert.match(src("desk/DeskApp.tsx"), /event\.key\.toLowerCase\(\)\s*===\s*"k"/, "DeskApp binds Cmd/Ctrl+K shortcut");
assert.doesNotMatch(src("desk/shell/CommandPalette.tsx"), /role="listbox"|role="option"/, "CommandPalette avoids nesting buttons inside role=option");
console.log("desk gateway rendering validation passed");

}

// Desk (Meridian) shell: hash routes, review overrides, the fail-closed access gate,
// English copy and token-only styling. Synthetic inputs only.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../web/strategy-switch-console/frontend/node_modules/esbuild/lib/main.js";
import { readFileSync } from "node:fs";
import { DESK_AREAS, deskHash, isDeskHash, parseRoute, urlOverrides } from "../web/strategy-switch-console/frontend/src/desk/router.ts";
import { deskAccess } from "../web/strategy-switch-console/frontend/src/desk/shell/access.ts";
import { en } from "../web/strategy-switch-console/frontend/src/desk/i18n/en.ts";
import { deskTranslate } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";

const src = path => readFileSync(new URL(`../web/strategy-switch-console/frontend/src/${path}`, import.meta.url), "utf8");

// 1. Routes: one page with four areas. The hash names the area, a place in it and the account.
assert.deepEqual([...DESK_AREAS], ["overview", "accounts", "settings", "activity"]);
const place = (hash, search = "") => { const { area, focus } = parseRoute(hash, search); return focus ? `${area}/${focus}` : area; };
for (const area of DESK_AREAS) {
  assert.equal(place(deskHash(area)), area);
  assert.ok(isDeskHash(deskHash(area)));
}
for (const focus of ["todo", "controls", "tokens", "loss"]) {
  const area = place(`#/desk/${focus}`).split("/")[0];
  assert.equal(place(deskHash(area, { focus })), `${area}/${focus}`, `${focus} survives its own link`);
}
for (const [hash, expected] of [["", "overview"], ["#/desk", "overview"], ["#/desk/", "overview"], ["#/desk/nope", "overview"], ["#/desk/ACCOUNTS", "accounts"],
  ["#/desk/strategy", "settings"], ["#/desk/alerts", "overview/todo"], ["#/desk/logs", "activity"], ["#/desk?drawer=cred", "accounts/tokens"],
  ["#/desk/accounts?tab=credentials&credential=x", "accounts/tokens"], ["#/desk?drawer=risk&tier=1", "settings/loss"], ["#/desk/performance", "overview"], ["#mrd-main", "overview"]]) {
  assert.equal(place(hash), expected, hash);
}
assert.equal(parseRoute(deskHash("accounts", { account: "fake-broker/demo" })).account, "fake-broker/demo");
assert.equal(parseRoute("#/desk/accounts?target=fake-broker/demo").account, "fake-broker/demo");
assert.equal(parseRoute("#/desk/accounts").account, null);
// Closing an account goes to the plain area link, so a reload does not reopen it, whatever the query string says.
assert.equal(parseRoute(deskHash("accounts"), "?drawer=acct&acctd=ibkr/a").account, null);
assert.equal(place(deskHash("activity"), "?drawer=cred"), "activity", "a hash that names a place wins over the query");
for (const hash of ["", "#", "#/desktop", "#/deskx", "#desk", "#/overview"]) assert.equal(isDeskHash(hash), false, hash);
// Links of the retired consoles keep working and never boot anything else.
for (const [search, expected] of [["?page=health", "accounts/tokens"], ["?page=decisions&decision=fake-1", "overview/todo"], ["?page=accounts", "accounts"], ["?page=strategies", "settings"],
  ["?page=performance", "overview"], ["?page=nope&workspace=research", "overview"], ["?drawer=run", "activity"], ["?drawer=appr", "overview/todo"], ["?tier=1", "settings/loss"], ["?final=risk", "settings/loss"],
  ["?adv=1", "settings"], ["?page=accounts&drawer=cred", "accounts/tokens"]]) assert.equal(place("", search), expected, search);
assert.equal(parseRoute("", "?page=decisions&decision=fake-1").decision, "fake-1", "a notification link keeps its decision id");
assert.equal(parseRoute("", "?drawer=risk&tier=1&acctd=ibkr/a").account, "ibkr/a");
assert.doesNotMatch(src("main.tsx"), /from "\.\/app\/App"/, "main.tsx no longer imports retired legacy App");
assert.doesNotMatch(src("main.tsx"), /startsInDesk/);
// The static shell title is the Desk's, not the old overview's.
const indexHtml = readFileSync(new URL("../web/strategy-switch-console/frontend/index.html", import.meta.url), "utf8");
assert.match(indexHtml, /<title>Workbench · QuantStrategyLab<\/title>/);
assert.match(indexHtml, /<html lang="en"/);

// 2. Every area and focus link in the source uses the one hash builder; no second drawer or palette state exists.
assert.doesNotMatch(src("desk/DeskApp.tsx"), /drawer|CommandPalette|history\.(push|replace)State/i);

// 3. Review overrides accept only known values.
assert.deepEqual(urlOverrides("?theme=dark&lang=en"), { theme: "dark" });
assert.deepEqual(urlOverrides("?theme=light&lang=zh-CN"), { theme: "light" });
assert.deepEqual(urlOverrides("?theme=sepia&lang=fr"), { theme: null });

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
assert.match(app, /error => alive && setRibbon\(\{ state: "failed", failure: classifySessionFailure\(error\) \}\)/, "failed ribbon refresh drops the stale read");
assert.doesNotMatch(app, /previous\.state === "ready" \? previous/, "no keep-last-good fallback for the ribbon");

// 4b. Desk locks cleanly on runtime session invalidation and drops the ribbon; api/client.ts dispatches it on window.
assert.equal(deskAccess({ state: "failed", failure: "unauthorized" }), "login");
assert.equal(deskAccess({ state: "failed", failure: "forbidden" }), "denied");
assert.match(app, /window\.addEventListener\("qsl-private-session-invalid",\s*onSessionInvalid\)/, "DeskApp listens on window for session invalidation");
assert.match(app, /setSession\(\{\s*state:\s*"failed",\s*failure:\s*status === 403 \? "forbidden" : "unauthorized"\s*\}\)/, "session invalidation distinguishes 403 forbidden from 401 unauthorized");
assert.match(app, /const signOut = useCallback/, "DeskApp defines signOut handler");
assert.match(src("api/client.ts"), /new CustomEvent\("qsl-private-session-invalid",\s*\{\s*detail:\s*\{\s*status\s*\}\s*\}\)/, "shared API client dispatches status-tagged session-invalid event");
assert.match(src("desk/api/endpoints.ts"), /from "\.\.\/\.\.\/api\/client\.ts"/, "Desk endpoints read through shared API client");
assert.ok(Boolean(en["access.signout"]), "access.signout copy exists");

// 4c. Production Desk copy never leaks internal design/PR placeholders.
for (const [key, value] of Object.entries(en)) {
  assert.doesNotMatch(value, /open question Q\d+|decision needed \(Q\d+\)|#1044/, `leaked internal note in ${key}`);
  assert.doesNotMatch(value, /[\u3400-\u9fff]/, `Chinese copy in ${key}`);
}

// 4d. The old dock is gone, and no orphaned dock counter rule survives.
assert.doesNotMatch(src("desk/styles/desk.css"), /\.mrd-dock\b/, "the deleted dock leaves no CSS");
assert.doesNotMatch(src("desk/styles/desk.css"), /(?:^|\n)\.mrd-badge\s*\{[^}]*position:\s*absolute;/, "base .mrd-badge must not be absolute-positioned");

// 5. Copy: nothing empty.
for (const k of Object.keys(en)) assert.ok(en[k].trim(), `empty copy: ${k}`);
for (const area of DESK_AREAS) assert.ok(en[`area.${area}`], `missing area.${area}`);
assert.equal(deskTranslate("area.accounts"), "Accounts");
assert.equal(deskTranslate("area.todo_count", {}), en["area.todo_count"], "a missing value stays visible");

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
    export const render = (gateway) => renderToStaticMarkup(h(TopBar, {
      gateway, t: (key, params) => deskTranslate(key, params),
      nowIso: '2026-11-03T00:00:00Z', mock: null,
      freshness: { kind: 'read', data_status: 'ready', age_seconds: 60 },
      mode: { status: 'known', value: 'dry_run' },
    }));
  ` }, bundle: true, platform: "node", format: "cjs", outfile, jsx: "automatic", logLevel: "silent" });
  const { render } = createRequire(import.meta.url)(outfile);
  const statusText = html => html.match(/role="status">([\s\S]*?)<\/span>/)[1].replace(/<[^>]*>/g, "");
  {
    for (const value of ["all_reachable", "degraded", "down"]) {
      const read = { status: "stale", value, observed_at: "2026-11-02T00:00:00Z", age_seconds: 86400 };
      const text = statusText(render({ kind: "read", read }));
      assert.match(text, /stale/i, "status must name stale evidence");
      assert.match(text, /1/, "status includes observation age");
      assert.ok(!text.includes(deskTranslate(`gateway.${value}`)), "old values never assert current health");
    }
    const current = statusText(render({ kind: "read", read: { status: "known", value: "all_reachable", observed_at: "2026-11-03T00:00:00Z" } }));
    assert.ok(current.startsWith(deskTranslate("status.all_good")), "the dot uses the short all-good label");
    assert.ok(current.includes(deskTranslate("gateway.all_reachable")), "the readable detail keeps the gateway fact");
    for (const gateway of [{ kind: "failed" }, { kind: "loading" }, { kind: "read", read: { status: "unknown", reason: "read_failed", observed_at: null } }]) {
      const text = statusText(render(gateway));
      assert.ok(!text.includes(deskTranslate("gateway.all_reachable")));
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
const gatewayStatus = (gateway, freshness = { kind: "read", data_status: "ready", age_seconds: 60 }) => {
  const html = renderToStaticMarkup(React.createElement(component.exports.TopBar, {
    t: (key, values) => deskTranslate(key, values),
    gateway, nowIso: "2026-11-02T14:00:00Z",
    mock: null, freshness,
    mode: { status: "known", value: "dry_run" },
  }));
  return html.match(/role="status"[^>]*>([\s\S]*?)<\/span>/)?.[1].replace(/<[^>]*>/g, "");
};
{
  for (const value of ["all_reachable", "degraded", "down"]) {
    const stale = gatewayStatus({ kind: "read", read: { status: "stale", value,
      observed_at: "2026-11-01T14:00:00Z", age_seconds: 86400 } });
    assert.match(stale, /stale|unknown/i);
    assert.doesNotMatch(stale, /Gateways reachable/);
  }
  const currentStatus = gatewayStatus({ kind: "read", read: { status: "known", value: "all_reachable",
    observed_at: "2026-11-02T14:00:00Z" } });
  assert.ok(currentStatus.startsWith(deskTranslate("status.all_good")));
  assert.ok(currentStatus.includes(deskTranslate("gateway.all_reachable")));
  // A missing pilot record is named when it is the only unknown; another unknown read keeps the general label.
  const pilot = { kind: "failed", source: "pilot" };
  const reachable = { kind: "read", read: { status: "known", value: "all_reachable", observed_at: "2026-11-02T14:00:00Z" } };
  assert.match(gatewayStatus(reachable, pilot), /^Trading unconfirmed/);
  assert.match(gatewayStatus(reachable, { kind: "failed" }), /^Partly unknown/);
  assert.match(gatewayStatus({ kind: "failed" }, pilot), /^Partly unknown/);
  for (const gateway of [{ kind: "failed" }, { kind: "loading" }, { kind: "read", read: { status: "unknown", reason: "read_failed" } }]) {
    assert.doesNotMatch(gatewayStatus(gateway), /Gateways reachable/);
  }
}
// 8. A page mixing live reads and fixtures shows a partial-mock chip; a fully
//    live page shows none. Both the badge and its explanation are localized.
const mockChip = (mock, mockPartial) => renderToStaticMarkup(React.createElement(component.exports.TopBar, {
  t: (key, values) => deskTranslate(key, values),
  gateway: { kind: "loading" }, nowIso: "2026-11-02T14:00:00Z",
  freshness: { kind: "read", data_status: "ready", age_seconds: 60 },
  mode: { status: "known", value: "dry_run" },
  mock, mockPartial,
}));
{
  assert.doesNotMatch(mockChip(null, false), /mrd-chip-mock/, `has no old fixture chip in the top bar`);
  assert.doesNotMatch(mockChip("ok", true), /mrd-chip-mock/, `has no fixture chip in the top bar even with fixtures shown`);
}
// The sample-data indicator lives in the bar (one badge, partial wording when only some reads are fixtures);
// the page no longer repeats it as a banner of its own.
{
  const t = (key, values) => deskTranslate(key, values);
  const full = mockChip("ok", false);
  assert.ok(full.includes('class="mrd-mockbadge"') && full.includes(t("mock.badge")) && !full.includes(t("mock.badge_partial")), `the bar shows the sample-data badge`);
  const partial = mockChip("ok", true);
  assert.ok(partial.includes(t("mock.badge_partial")) && partial.includes('data-mock="partial"'), `the bar shows the partial wording`);
  assert.equal(mockChip(null, false).includes("mrd-mockbadge"), false, `no badge when nothing is fixture data`);
}
assert.doesNotMatch(src("desk/home/HomePage.tsx"), /mrd-v5sample/, "the page does not repeat the bar's sample-data badge");
// 9. The open shell shows the four areas and the way to the stop controls; the locked one shows neither.
const shell = extra => renderToStaticMarkup(React.createElement(component.exports.DeskShell, {
  t: (key, values) => deskTranslate(key, values), gateway: { kind: "loading" }, nowIso: "2026-11-02T14:00:00Z",
  mock: null, lock: null, area: "accounts", todo: 2, showStop: true, ...extra,
}, React.createElement("div", null, "body")));
const unlockedShell = shell();
assert.match(unlockedShell, /class="mrd-shell-bar"/);
for (const area of DESK_AREAS) assert.ok(unlockedShell.includes(`href="${deskHash(area)}"`), `the bar links to ${area}`);
assert.deepEqual([...unlockedShell.matchAll(/<a [^>]*aria-current="page"[^>]*data-area="(\w+)"/g)].map(match => match[1]), ["accounts"], "one area is marked");
assert.match(unlockedShell, /class="mrd-stoplink" href="#\/desk\/overview\?focus=controls"/, "stopping is one step away in every area");
assert.doesNotMatch(shell({ showStop: false }), /mrd-stoplink/, "without the controls there is no link to them");
assert.match(unlockedShell, /<button type="button" class="mrd-eye" aria-pressed="false"/, "amounts can be hidden from every area");
const lockedShell = shell({ lock: { crumb: "access.title", chip: "access.chip.login" } });
assert.match(lockedShell, /class="mrd-shell-bar"/);
assert.match(lockedShell, /data-access="locked"/);
assert.doesNotMatch(lockedShell, /mrd-areas|mrd-stoplink|mrd-eye|mrd-status/, "nothing of the account side shows behind the lock");
// The sign-in name and sign-out live in the settings area, which only mounts behind the open gate.
assert.match(src("desk/DeskApp.tsx"), /onSignOut=\{signOut\} userLogin=\{viewer\?\.login \?\? null\}/);

// 10. Every --mrd-* token referenced by broker monogram badges is defined in both light and dark themes.
const tokensCss = src("app/tokens.css");
for (const token of ["--mrd-on-accent", "--mrd-unknown", "--mrd-violet", "--mrd-coral", "--mrd-mint", "--mrd-sky", "--mrd-amber"]) {
  const defs = tokensCss.match(new RegExp(`${token}\\s*:`, "g")) || [];
  assert.ok(defs.length >= 2, `${token} must be defined for both light and dark themes in app/tokens.css`);
}
// 11. DeskShell pairs the skip link with the main landmark; the link is not a route.
assert.ok(unlockedShell.includes('class="mrd-skip-link" href="#mrd-main"'));
assert.ok(unlockedShell.includes('id="mrd-main"'));
console.log("desk gateway rendering validation passed");

}

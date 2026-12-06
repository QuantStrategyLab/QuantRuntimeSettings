// Desk (Meridian) acceptance for the single page: the retained ordering and
// rotation models, the aggregate status dot and the locked shell. The credential
// calendar and the drawers are in console_desk_drawers_validation.mjs.
// Synthetic fixtures only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  credentialAction, credentialSummary, flexCredential, sortCredentials, urgencyKey,
} from "../web/strategy-switch-console/frontend/src/desk/credentials/table.ts";
import { flexPanelRead, maintenancePhase } from "../web/strategy-switch-console/frontend/src/desk/credentials/rotation.ts";
import { DESK_MESSAGES, deskTranslate, deskTranslator } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";

const src = path => readFileSync(new URL(`../web/strategy-switch-console/frontend/src/desk/${path}`, import.meta.url), "utf8");
const copy = (language, key, params) => deskTranslate(language, key, params);

// ------------------------------------------------------------------ retained ordering model
const READ_AT = "2026-11-03T12:00:00Z";
const DAY = 86_400_000;
const at = days => new Date(Date.parse(READ_AT) + days * DAY).toISOString();

const credential = (id, over = {}) => ({
  id,
  platform: "fake-broker",
  label: `Credential ${id}`,
  kind: "api_key",
  expiry: { status: "known", at: at(60), source: "platform" },
  limit_days: 90,
  phase: "not_due",
  requires_action: false,
  rotation: { supported: true, route: "#/desk/accounts?tab=credentials" },
  runbook: null,
  last_rotated_at: "2026-08-01T12:00:00Z",
  ...over,
});

const FLEX = credential("cred_fake_flex", {
  platform: "fake-flex",
  kind: "flex_token",
  phase: "7",
  requires_action: true,
  expiry: { status: "known", at: at(5), source: "flex_metadata" },
});
const UNREADABLE = credential("cred_fake_unreadable", {
  phase: "unknown",
  rotation: { supported: false, route: null },
  expiry: { status: "unknown", reason: "read_failed" },
});
const NEVER = credential("cred_fake_never", {
  kind: "password",
  rotation: { supported: false, route: null },
  expiry: { status: "none" },
});
const UNREADABLE_FLEX = credential("cred_fake_flex_unreadable", {
  platform: "fake-flex",
  kind: "flex_token",
  phase: "unknown",
  rotation: { supported: false, route: null },
  expiry: { status: "unknown", reason: "read_failed" },
});
const ITEMS = [
  credential("cred_fake_far", { expiry: { status: "known", at: at(90), source: "platform" } }),
  UNREADABLE,
  credential("cred_fake_expired", { phase: "expired", requires_action: true, expiry: { status: "known", at: at(-4), source: "platform" } }),
  NEVER,
  credential("cred_fake_tomorrow", { kind: "oauth_refresh", phase: "1", requires_action: true, expiry: { status: "known", at: at(1), source: "platform" } }),
  FLEX,
];

assert.deepEqual(sortCredentials(ITEMS).map(item => item.id), [
  "cred_fake_expired", "cred_fake_tomorrow", "cred_fake_flex", "cred_fake_far", "cred_fake_unreadable", "cred_fake_never",
], "most urgent first, and never fixture order");
assert.equal(sortCredentials(ITEMS).length, ITEMS.length, "ordering never hides a credential");
assert.deepEqual(urgentKey(ITEMS), "cred_fake_expired");
assert.deepEqual(ITEMS.map(item => item.id)[0], "cred_fake_far", "the input array is not mutated");
// Equal instants keep the backend's order.
assert.deepEqual(sortCredentials([credential("a", { phase: "30" }), credential("b", { phase: "30" })]).map(item => item.id), ["a", "b"]);
function urgentKey(items) { return sortCredentials(items)[0].id; }
assert.deepEqual(urgencyKey(credential("x", { expiry: { status: "known", at: "not-a-time", source: "platform" } })),
  { group: "unreadable", at: null }, "a known expiry with no usable instant is unreadable, not distant");
assert.deepEqual(urgencyKey(credential("x", { expiry: { status: "none" } })), { group: "none", at: null });
assert.deepEqual(urgencyKey(credential("x", { expiry: { status: "unknown", reason: "never_read" } })), { group: "unreadable", at: null });
assert.deepEqual(urgencyKey(FLEX), { group: "known", at: Date.parse(at(5)) });
assert.deepEqual(credentialSummary(ITEMS), { brokers: 2, total: 6, due: 3, known: 4, none: 1, unknown: 1 });
assert.deepEqual(credentialSummary([]), { brokers: 0, total: 0, due: 0, known: 0, none: 0, unknown: 0 });
assert.equal(credentialSummary([credential("a", { phase: "30" }), UNREADABLE, credential("b", { phase: "not_due" })]).due, 0,
  "30 days, unknown and not-due are not due");
assert.equal(credentialSummary([credential("a", { phase: "14" })]).due, 0, "the legacy 14 bucket is not a reminder");
assert.deepEqual(credentialAction(FLEX), { kind: "rotate", label: "credentials.action.rotate" });
assert.deepEqual(credentialAction(credential("x", { rotation: { supported: true, route: null } })), { kind: "blocked", reason: "no_route" });
assert.deepEqual(credentialAction(credential("x", { rotation: { supported: false, route: "#/desk/health" } })), { kind: "blocked", reason: "no_route" });
assert.deepEqual(credentialAction(NEVER), { kind: "blocked", reason: "nothing_to_rotate" });
assert.equal(flexCredential(ITEMS).id, FLEX.id);
assert.equal(flexCredential([credential("x")]), null);

// ------------------------------------------------------------------ retained rotation model
assert.equal(maintenancePhase("1"), "7", "the panel has no 1-day bucket");
for (const phase of ["not_due", "30", "7", "expired", "unknown"]) assert.equal(maintenancePhase(phase), phase);
assert.deepEqual(flexPanelRead([credential("x")], READ_AT), { kind: "absent" });
assert.deepEqual(flexPanelRead([], READ_AT), { kind: "absent" });
const unreadableRead = flexPanelRead([UNREADABLE, UNREADABLE_FLEX], READ_AT);
assert.equal(unreadableRead.kind, "unreadable");
assert.equal(unreadableRead.item.kind, "flex_token", "the Flex credential is the one reported unreadable");
assert.equal("maintenance" in unreadableRead, false);
assert.equal("envelope" in unreadableRead, false, "an unreadable credential gets no fabricated envelope");
const ready = flexPanelRead(ITEMS, READ_AT);
assert.equal(ready.kind, "ready");
assert.equal(ready.envelope.metadata.name, FLEX.id);
assert.equal(ready.envelope.metadata.last_rotated_at, FLEX.last_rotated_at);
assert.equal(ready.envelope.metadata.expires_at, FLEX.expiry.at);
assert.equal(ready.maintenance.id, FLEX.id);
assert.equal(ready.maintenance.expires_at, FLEX.expiry.at);
assert.equal(ready.maintenance.phase, "7", "the desk phase reaches the panel unchanged");
assert.equal(ready.maintenance.requires_action, FLEX.requires_action);
assert.equal(ready.envelope.server_time, READ_AT, "the panel clock is the read's own instant");
assert.equal(ready.envelope.operation, null, "the desk offers no rotation write");
assert.deepEqual(ready.envelope.allowed_actions, []);
// Fail-before: the panel used to carry its own invented 30-day state.
assert.equal(flexPanelRead([credential("cred_fake_flex", { kind: "flex_token", phase: "not_due" })], READ_AT).maintenance.phase, "not_due");
assert.equal(flexPanelRead([credential("cred_fake_flex", { kind: "flex_token", expiry: { status: "none" } })], READ_AT).envelope.metadata.expires_at, null,
  "an explicit no-expiry stays a fact, not an unknown");
assert.equal(ready.maintenance.delivery, "unknown", "the credentials read has no delivery dimension");

// ------------------------------------------------------------------ bundle the shell components once
const frontend = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
const require = createRequire(join(frontend, "package.json"));
const h = require("react").createElement;
const renderToStaticMarkup = require("react-dom/server").renderToStaticMarkup;
const compiled = require("esbuild").buildSync({
  stdin: {
    resolveDir: join(frontend, "src"),
    loader: "tsx",
    contents: `
      export { TopBar } from "./desk/shell/TopBar";
      export { AuthPage } from "./desk/pages/AuthPage";
    `,
  },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent",
  loader: { ".css": "empty" },
  external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"],
  write: false,
}).outputFiles[0].text;
const desk = { exports: {} };
new Function("require", "module", "exports", compiled)(require, desk, desk.exports);
const { TopBar, AuthPage } = desk.exports;
const render = element => renderToStaticMarkup(element);
const t = deskTranslator("en");

// ------------------------------------------------------------------ aggregate status + locked shell
const gateway = { kind: "read", read: { status: "known", value: "all_reachable", observed_at: "2026-11-03T12:00:00Z" } };
const base = {
  t: t, language: "en", gateway,
  nowIso: "2026-11-03T12:00:00Z", mock: "ok",
  freshness: { kind: "read", data_status: "ready", age_seconds: 60 },
  mode: { status: "known", value: "dry_run" },
  onLanguage: () => {}, onTheme: () => {},
};
const allGood = render(h(TopBar, base));
assert.ok(allGood.includes(copy("en", "status.all_good")), "all four reads known: all good");
for (const [name, over] of [
  ["freshness missing", { freshness: null }],
  ["freshness loading", { freshness: { kind: "loading" } }],
  ["mode unknown", { mode: { status: "unknown", reason: "read_failed" } }],
  ["gateway unknown", { gateway: { kind: "read", read: { status: "unknown", reason: "read_failed" } } }],
]) {
  const html = render(h(TopBar, { ...base, ...over }));
  assert.ok(html.includes(copy("en", "status.partly_unknown")), `${name}: partly unknown`);
  assert.equal(html.includes(copy("en", "status.all_good")), false, `${name}: never all good`);
  assert.match(html, /mrd-status-dot" data-tone="unknown"/, `${name}: neutral tone`);
}
// A mode read alone drives both the pill and the dot; no second prop can drift.
const modeUnknown = render(h(TopBar, { ...base, mode: { status: "unknown", reason: "read_failed" } }));
assert.match(modeUnknown, /data-mode="unknown"/, "the pill is derived from the mode read");
assert.match(modeUnknown, /mrd-status-dot" data-tone="unknown"/, "and the dot follows it");

for (const [kind, lock] of [
  ["login", { crumb: "access.title", chip: "access.chip.login" }],
  ["denied", { crumb: "access.denied_title", chip: "access.chip.denied" }],
  ["error", { crumb: "access.error_title", chip: "access.chip.error" }],
]) {
  const locked = render(h(TopBar, { ...base, lock }));
  assert.match(locked, new RegExp(`data-locked="${lock.chip}"`));
  assert.ok(locked.includes(copy("en", lock.chip)));
  assert.ok(locked.includes(copy("en", lock.crumb)), `${kind}: the crumb names the state`);
  assert.equal(locked.includes(copy("en", "gateway.all_reachable")), false, `${kind}: no gateway claim`);
  assert.equal(locked.includes("data-freshness"), false, `${kind}: no freshness claim`);
  assert.equal(locked.includes("mrd-clock"), false, `${kind}: no clock data`);
  assert.equal(locked.includes("mrd-chip-mock"), false, `${kind}: no mock badge`);
  assert.equal(locked.includes("mrd-v5mockbadge"), false, `${kind}: no sample-data badge behind the lock`);
  assert.equal(locked.includes("mrd-v5count"), false, `${kind}: no approvals count`);
  assert.equal(locked.match(/role="status"/g).length, 1, `${kind}: exactly one status`);
}

// The locked bar in zh-CN.
{
  const zhT = deskTranslator("zh");
  const lockedZh = render(h(TopBar, { ...base, t: zhT, language: "zh", lock: { crumb: "access.title", chip: "access.chip.login" } }));
  assert.ok(lockedZh.includes(copy("zh", "access.chip.login")) && lockedZh.includes(copy("zh", "access.title")), "zh: the locked bar names the state");
  assert.equal(lockedZh.includes("mrd-clock") || lockedZh.includes("data-freshness") || lockedZh.includes("mrd-v5count"), false, "zh: no data claims behind the lock");
  assert.equal(lockedZh.match(/role="status"/g).length, 1, "zh: exactly one status");
}

const denied = render(h(AuthPage, { kind: "forbidden", t: t, onRetry: () => {}, onSignOut: () => {} }));
assert.match(denied, /<button type="button" class="mrd-button" data-action="sign-out"/);
const login = render(h(AuthPage, { kind: "unauthorized", t: t, onRetry: () => {}, onSignOut: () => {} }));
assert.match(login, /href="\/login"/);
assert.equal(login.includes('data-action="sign-out"'), false);
assert.ok(login.includes("<li>"));
assert.equal(render(h(AuthPage, { kind: "error", t: t, onRetry: () => {}, onSignOut: () => {} })).includes("<li>"), false);

const app = src("DeskApp.tsx");
assert.match(app, /const lock: ShellLock \| null = access === "login"/);
assert.match(app, /freshness=\{lock \? null : freshness\}/);
assert.doesNotMatch(app, /hotkeyPage/, "the single page has no number hotkeys");
assert.match(app, /<HomePage api=\{api\}/, "the home page is the only page");
const shell = src("shell/DeskShell.tsx");
assert.match(shell, /data-access=\{lock \? "locked" : "open"\}/);
assert.doesNotMatch(shell, /<Dock/, "the single-page shell renders no dock");
assert.doesNotMatch(src("styles/desk.css"), /\.mrd-split\s*\{/, "the old split-column rule is gone");

for (const key of ["credentials.calendar.no_action", "credentials.calendar.expiry_unavailable", "credentials.calendar.not_read",
  "credentials.renewal.failed", "status.all_good", "status.partly_unknown",
  "access.chip.denied", "access.chip.error", "access.signout", "access.login.list", "access.forbidden.list"]) {
  for (const language of ["zh", "en"]) assert.ok(DESK_MESSAGES[language][key], `missing ${language} ${key}`);
}

console.log("console_desk_p1_acceptance_validation: PASS (ordering/rotation models, aggregate status, locked shell; synthetic only)");

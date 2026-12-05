// Desk (Meridian) acceptance for the single page: the retained ordering and
// rotation models, the credential-calendar merge rendered in the drawer, the
// aggregate status dot and the locked shell. Synthetic fixtures only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  credentialAction, credentialSummary, flexCredential, sortCredentials, urgencyKey,
} from "../web/strategy-switch-console/frontend/src/desk/credentials/table.ts";
import { flexPanelRead, maintenancePhase } from "../web/strategy-switch-console/frontend/src/desk/credentials/rotation.ts";
import {
  calendarState, credentialItemsFromCalendar, effectiveCredentialItems, renewalLine, renewalHidesControls,
} from "../web/strategy-switch-console/frontend/src/desk/home/calendar.ts";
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

// ------------------------------------------------------------------ calendar merge
const legacyIbkr = credential("legacy_ibkr_row", {
  credential_id: "cred_ibkr_flex_live_a1",
  platform: "ibkr",
  label: "IBKR Flex",
  kind: "flex_token",
  phase: "7",
  requires_action: true,
  expiry: { status: "known", at: "2026-11-09T14:00:00Z", source: "operator_provided" },
  limit_days: 365,
  rotation: { supported: true, route: "/?page=health#credential-rotation" },
  runbook: "https://github.com/QuantStrategyLab/QuantRuntimeSettings/blob/main/docs/credential-maintenance.zh-CN.md",
  links: { broker_portal: "https://portal.interactivebrokers.com/", secret_version: "https://console.example/secrets/1" },
  renewal: { mode: "auto", last_success_at: null, last_error: "token refresh failed for account 12345678" },
});
const calendarRecord = (over = {}) => ({
  credential_id: "cred_ibkr_flex_live_a1",
  platform: "ibkr",
  credential_type: "ibkr_flex_token",
  environment: "read_only",
  account_slot: "ibkr:live:a1",
  renewal_runbook_ref: "runbook:cred:ibkr-flex-token:v1",
  applicability: "applicable",
  evidence_source: "operator_declared",
  phase: "due_7d",
  days_remaining: 7,
  requires_action: true,
  expires_at: "2026-11-09T14:00:00Z",
  observed_at: "2026-11-02T14:32:07Z",
  label: "IBKR Flex",
  kind: "flex_token",
  limit_days: 365,
  ...over,
});
const CALENDAR = {
  schema_version: "qsl.credential_calendar.v1",
  projection_version: "c-sa-26-v1",
  evaluated_at: READ_AT,
  platforms_supported: ["schwab", "firstrade", "ibkr", "longbridge", "binance"],
  platforms_present: ["schwab", "firstrade", "ibkr", "longbridge", "binance"],
  counts: { total: 4 },
  records: [
    calendarRecord(),
    calendarRecord({
      credential_id: "cred_binance_live_dormant", platform: "binance", credential_type: "binance_api_key_dormant",
      environment: "live", applicability: "not_applicable", evidence_source: "operator_declared",
      phase: "not_applicable", days_remaining: null, requires_action: false, expires_at: null,
      suppression_reason: "platform_dormant_under_v2", label: "Binance", kind: "api_key", limit_days: null,
    }),
    calendarRecord({
      credential_id: "cred_firstrade_live_main", platform: "firstrade", credential_type: "firstrade_session_credential",
      environment: "live", applicability: "unsupported", evidence_source: "operator_declared",
      phase: "unsupported", days_remaining: null, requires_action: false, expires_at: null,
      suppression_reason: "no_automated_credential_api", label: "Firstrade", kind: "session", limit_days: null,
    }),
    calendarRecord({
      credential_id: "cred_schwab_live_main", platform: "schwab", credential_type: "schwab_oauth_refresh_token",
      environment: "live", applicability: "applicable", evidence_source: "unobserved",
      phase: "unknown", days_remaining: null, requires_action: true, expires_at: null,
      label: "Schwab", kind: "oauth_refresh", limit_days: 7,
    }),
  ],
};
const payload = { ok: true, schema_version: "qsl.desk.credentials.v1", generated_at: READ_AT, items: [legacyIbkr], credential_calendar: CALENDAR };
const merged = effectiveCredentialItems(payload);
assert.equal(merged.length, 4, "calendar records become the cards, suppressed ones included");
const ibkr = merged.find(item => item.id === "cred_ibkr_flex_live_a1");
assert.equal(ibkr.credential_id, "cred_ibkr_flex_live_a1");
assert.equal(ibkr.runbook, legacyIbkr.runbook, "runbook survives a legacy/calendar id mismatch");
assert.deepEqual(ibkr.links, legacyIbkr.links, "links survive a legacy/calendar id mismatch");
assert.deepEqual(ibkr.renewal, legacyIbkr.renewal, "renewal survives a legacy/calendar id mismatch");
assert.equal(ibkr.label, "IBKR Flex", "server label wins");
assert.equal(ibkr.kind, "flex_token");
assert.equal(ibkr.limit_days, 365);
assert.equal(ibkr.phase, "7");
assert.equal(ibkr.requires_action, true);

const t = deskTranslator("en");
const dormant = merged.find(item => item.id === "cred_binance_live_dormant");
const unsupported = merged.find(item => item.id === "cred_firstrade_live_main");
const unobserved = merged.find(item => item.id === "cred_schwab_live_main");
assert.deepEqual(calendarState(dormant, t, "en"), { label: "No action needed", note: "Platform is dormant", tone: "none" });
assert.deepEqual(calendarState(unsupported, t, "en"), { label: "Expiry not available", note: "No automatic read from this platform", tone: "unknown" });
assert.deepEqual(calendarState(unobserved, t, "en"), { label: "Not read yet", note: null, tone: "unknown" });
assert.equal(calendarState(ibkr, t, "en"), null, "an ordinary due record keeps the day count");
const failure = renewalLine(ibkr, t, "en");
assert.deepEqual(failure, { tone: "error", text: "Auto-renewal failed", manual: true });
assert.equal(failure.text.includes("token refresh failed"), false, "raw server text is never rendered");
assert.equal(renewalLine(unobserved, t, "en"), null);
assert.equal(renewalLine(dormant, t, "en"), null);

// A type the UI has never seen still renders its server label, never the raw id.
const novel = credentialItemsFromCalendar({ ...CALENDAR, records: [calendarRecord({
  credential_id: "cred_future", platform: "future", credential_type: "future_type", label: "Future token", kind: "access_token", limit_days: null,
})] });
assert.equal(novel[0].label, "Future token");
assert.equal(novel[0].kind, "access_token");
assert.equal(novel[0].label.includes("future_type"), false);

// A malformed additive block is dropped, never fatal; the legacy list wins.
for (const broken of [
  { ...payload, credential_calendar: { records: "not-an-array" } },
  { ...payload, credential_calendar: { records: [{ credential_id: "cred_x", platform: "ibkr" }] } },
]) {
  assert.deepEqual(effectiveCredentialItems(broken), [legacyIbkr], "malformed calendar falls back to legacy items");
}

// An empty but well-formed calendar must not blank the drawer: the legacy items still show.
{
  const deskRequire = createRequire(new URL("../web/strategy-switch-console/package.json", import.meta.url));
  const ajv = new (deskRequire("ajv/dist/2020").default)({ strict: false });
  deskRequire("ajv-formats")(ajv);
  for (const name of ["common", "credentials", "error"]) ajv.addSchema(JSON.parse(readFileSync(new URL(`../schemas/desk/${name}.json`, import.meta.url), "utf8")));
  const check = ajv.getSchema("https://schemas.example.invalid/qsl/desk/credentials.json");
  const counts = Object.fromEntries(["total", "expired", "due_7d", "due_14d", "due_30d", "not_due", "unknown", "not_applicable", "unsupported", "action_required", "investigation_required"].map(key => [key, 0]));
  const emptyCalendar = { ...payload, credential_calendar: { ...CALENDAR, counts, records: [] } };
  assert.ok(check(emptyCalendar), `the empty calendar is well-formed: ${ajv.errorsText(check.errors)}`);
  assert.deepEqual(effectiveCredentialItems(emptyCalendar), [legacyIbkr], "an empty calendar falls back to the legacy items");
  assert.deepEqual(effectiveCredentialItems({ ...payload, credential_calendar: { records: [] } }), [legacyIbkr], "a bare empty records block falls back too");
}

// Dropping a malformed calendar keeps `items` and a valid block (the guard, then the endpoint step).
{
  const guards = await import("../web/strategy-switch-console/frontend/src/desk/api/guards.ts");
  const good = structuredClone(payload);
  const bad = { ...structuredClone(payload), credential_calendar: { records: "not-an-array" } };
  assert.ok(guards.isCredentials(good) && guards.isCredentials(bad), "a malformed additive block never fails the read");
  assert.equal("credential_calendar" in guards.withValidCalendar(bad), false, "the malformed calendar is dropped from the value");
  assert.deepEqual(guards.withValidCalendar(bad).items, bad.items, "items are kept");
  assert.equal(guards.withValidCalendar(good), good, "a valid calendar is kept as is");
}

// ------------------------------------------------------------------ bundle the components once
const frontend = new URL("../web/strategy-switch-console/frontend/", import.meta.url).pathname;
const require = createRequire(join(frontend, "package.json"));
const h = require("react").createElement;
const renderToStaticMarkup = require("react-dom/server").renderToStaticMarkup;
const compiled = require("esbuild").buildSync({
  stdin: {
    resolveDir: join(frontend, "src"),
    loader: "tsx",
    contents: `
      export { AccountDrawer, ApprovalsDrawer, decisionIdOf, CredentialsDrawer, RiskChangeDrawer, SettingsDrawer, safeHttpsUrl } from "./desk/home/Drawers";
      export { Drawer } from "./desk/home/Drawer";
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
const { AccountDrawer, ApprovalsDrawer, decisionIdOf, CredentialsDrawer, RiskChangeDrawer, SettingsDrawer, safeHttpsUrl, Drawer, TopBar, AuthPage } = desk.exports;
const render = element => renderToStaticMarkup(element);

for (const language of ["zh", "en"]) {
  const localT = deskTranslator(language);
  const html = render(h(CredentialsDrawer, {
    open: true, items: merged, readAt: READ_AT, language, onClose: () => {},
  }));
  for (const id of ["cred_ibkr_flex_live_a1", "cred_binance_live_dormant", "cred_firstrade_live_main", "cred_schwab_live_main"]) {
    assert.ok(html.includes(`data-credential-id="${id}"`), `${language}: ${id} rendered`);
  }
  assert.ok(html.includes(localT("credentials.calendar.no_action")), `${language}: suppressed card is labelled`);
  assert.ok(html.includes(localT("credentials.calendar.reason.platform_dormant_under_v2")), `${language}: suppression reason is visible`);
  assert.ok(html.includes(localT("credentials.calendar.expiry_unavailable")), `${language}: unsupported card is labelled`);
  assert.ok(html.includes(localT("credentials.calendar.not_read")), `${language}: unobserved card is labelled`);
  assert.ok(html.includes(localT("credentials.renewal.failed")), `${language}: failed renewal is plain copy`);
  assert.equal(html.includes("token refresh failed"), false, `${language}: no raw renewal error`);
  assert.ok(html.includes("https://portal.interactivebrokers.com/"), `${language}: failed renewal keeps the broker link`);
}

// Day counts come from the read instant, never from the machine clock; one helper serves every view.
{
  const { signedDaysLeft } = await import("../web/strategy-switch-console/frontend/src/desk/credentials/table.ts");
  assert.equal(signedDaysLeft(at(2), READ_AT), 2);
  assert.equal(signedDaysLeft(at(-1), READ_AT), -1, "an expired credential has a negative count");
  assert.equal(signedDaysLeft(at(0.5), READ_AT), 0, "a part day rounds down");
  assert.equal(signedDaysLeft("not-a-time", READ_AT), null);
  assert.equal(signedDaysLeft(at(3), "not-a-time"), null);
  const home = ["home/AccountsList.tsx", "home/Drawers.tsx"].map(src).join("\n");
  assert.equal((home.match(/Date\.now\(\)/g) ?? []).length, 1, "only the relative 'minutes ago' label reads the device clock");
  assert.match(src("home/AccountsList.tsx"), /signedDaysLeft\(/);
  assert.doesNotMatch(src("home/AccountsList.tsx"), /function daysLeft/, "no second day-difference helper");
  assert.doesNotMatch(src("home/Drawers.tsx"), /86_400_000/, "no inline day arithmetic in the drawers");
}

// External links render only for https: URLs; javascript: and data: never become a button.
assert.equal(safeHttpsUrl("https://portal.example.test/reset"), "https://portal.example.test/reset");
for (const bad of ["javascript:alert(1)", "data:text/html,<b>x</b>", "http://portal.example.test/", "//portal.example.test/", "not a url", "", null, undefined, 7]) {
  assert.equal(safeHttpsUrl(bad), null, `${String(bad)} is not a safe link`);
}
for (const language of ["zh", "en"]) {
  for (const bad of ["javascript:alert(1)", "data:text/html,<b>x</b>"]) {
    const unsafe = [{ ...legacyIbkr, links: { broker_portal: bad, secret_version: bad } }];
    const html = render(h(CredentialsDrawer, { open: true, items: unsafe, readAt: READ_AT, language, onClose: () => {} }));
    assert.equal(/Reset at broker|Add new version in cloud|去券商后台重置|去云端粘贴新版本/.test(html), false, `${language}: ${bad.slice(0, 10)} renders no broker or secret button`);
    assert.equal(/href="(?:javascript|data):/.test(html), false, `${language}: ${bad.slice(0, 10)} is never an href`);
    assert.equal(html.includes(bad), false, `${language}: the URL is not printed anywhere`);
  }
  const safe = [{ ...legacyIbkr, renewal: undefined, links: { broker_portal: "https://portal.example.test/reset", secret_version: "https://cloud.example.test/v1" } }];
  const safeHtml = render(h(CredentialsDrawer, { open: true, items: safe, readAt: READ_AT, language, onClose: () => {} }));
  assert.ok(safeHtml.includes('href="https://portal.example.test/reset"') && safeHtml.includes('href="https://cloud.example.test/v1"'), `${language}: https links render`);
}

// Account drawer: the day count follows the credentials read instant and never prints NaN.
{
  const row = JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8")).book.value[0];
  const cred = (expiryAt, platform = row.platform) => ({ ...legacyIbkr, platform, phase: "7", expiry: { status: "known", at: expiryAt, source: "platform" } });
  const drawer = (credentials, readAt, language = "en") => render(h(AccountDrawer, { open: true, row, credentials, readAt, language, timeZone: "UTC", onClose: () => {}, onOpenCred: () => {} }));
  assert.ok(drawer([cred(at(5))], READ_AT).includes("5 d"), "days are counted from the read instant");
  assert.equal(drawer([cred("not-a-time")], READ_AT).includes("NaN"), false, "an unparseable expiry never renders NaN");
  assert.equal(drawer([cred(at(5))], "not-a-time").includes("NaN"), false, "an unparseable read instant never renders NaN");
}

// Approvals: Decline only for an item with a resolvable decision id, and it routes with that id; Defer is a labelled local hide.
for (const language of ["zh", "en"]) {
  const decline = language === "zh" ? "拒绝" : "Decline";
  // The item id is an alert id; only the link carries the decision id the decisions page resolves.
  const decision = { id: "alr_demo_0001", kind: "decision_pending", severity: "warning", target_id: null, title: "Item", detail: "Detail", action: { label: "Go", route: "/?page=decisions&decision=decision-42" } };
  const noLink = { ...decision, id: "alr_demo_0009", action: { label: "Go", route: "#/decision" } };
  const alert = { id: "alr_demo_0001", kind: "config_drift", severity: "critical", target_id: null, title: "Alert", detail: "Detail", action: { label: "Go", route: "/accounts" } };
  const credentialAlert = { id: "credential:ibkr:flex_token", kind: "credential_expiring", severity: "warning", target_id: null, title: "Cred", detail: "Detail", action: { label: "Go", route: "#/desk/accounts?tab=credentials" } };
  const card = item => render(h(ApprovalsDrawer, { open: true, needs: [item], language, onClose: () => {}, onOpenCred: () => {} })).match(new RegExp(`<article[^>]*data-kind="${item.kind}"[\\s\\S]*?</article>`))?.[0] ?? "";
  assert.ok(card(decision).includes(`>${decline}<`), `${language}: a pending decision can be declined`);
  const confirm = language === "zh" ? "确认" : "Confirm";
  const hide = language === "zh" ? "暂时隐藏" : "Hide for now";
  assert.ok(card(decision).includes(`>${confirm}<`), `${language}: a resolvable pending decision can be confirmed`);
  for (const item of [alert, credentialAlert]) {
    assert.ok(card(item).includes(`>${confirm}<`), `${language}: ${item.kind} keeps Confirm`);
  }
  assert.equal(card(noLink).includes(`>${confirm}<`), false, `${language}: a pending decision without a decision id has no Confirm`);
  assert.ok(card(noLink).includes(hide), `${language}: it keeps Hide for now`);
  for (const item of [alert, credentialAlert, noLink]) {
    const html = card(item);
    assert.ok(html.includes(hide), `${language}: ${item.kind} keeps Hide for now`);
    assert.equal(html.includes(`>${decline}<`), false, `${language}: ${item.kind} has no id the decisions page resolves, so no Decline`);
  }
  const html = render(h(ApprovalsDrawer, { open: true, needs: [decision], language, onClose: () => {}, onOpenCred: () => {} }));
  assert.ok(html.includes(language === "zh" ? "暂时隐藏" : "Hide for now"), `${language}: Defer is labelled as a local hide`);
  assert.ok(html.includes(language === "zh" ? "重新加载后会再次出现" : "reappears after a reload"), `${language}: the tooltip says it comes back`);
  assert.equal(html.includes(language === "zh" ? "暂缓" : ">Defer<"), false);
}
{
  const link = { label: "Go", route: "/?page=decisions&decision=decision-42" };
  assert.equal(decisionIdOf({ id: "alr_demo_0001", kind: "decision_pending", action: link }), "decision-42", "the decision id comes from the link, not the item id");
  assert.equal(decisionIdOf({ id: "alr_demo_0001", kind: "decision_pending", action: { label: "Go", route: "#/decision" } }), null, "no decision id in the link means no Decline");
  assert.equal(decisionIdOf({ id: "alr_demo_0001", kind: "decision_pending", action: { label: "Go", route: "/?page=accounts&decision=decision-42" } }), null, "a link to another page is not a decision");
  for (const kind of ["config_drift", "credential_expiring", "drawdown_near_limit", "data_stale", "run_missed", "other"]) {
    assert.equal(decisionIdOf({ id: "alr_demo_0001", kind, action: link }), null, `${kind}: only a pending decision can be declined`);
  }
  const drawers = src("home/Drawers.tsx");
  assert.match(drawers, /decide\(item, decisionId \?\? undefined\)/, "Confirm for a pending decision routes with the decision id, not the item id");
  assert.match(drawers, /\{decisionId \? <button[^>]*mrd-v5decline"[^>]*onClick=\{\(\) => decide\(item, decisionId\)\}>\{zh \? "拒绝" : "Decline"\}/, "Decline renders only with a decision id and routes with it");
  assert.doesNotMatch(drawers, /setDone\(prev => new Set\(prev\)\.add\(item\.id\)\)\}>\{zh \? "拒绝"/, "Decline no longer only hides the row");
}

// Settings: no hard-coded value looks like live configuration.
for (const language of ["zh", "en"]) {
  const html = render(h(SettingsDrawer, { open: true, language, theme: "light", onLanguage: () => {}, onTheme: () => {}, onClose: () => {} }));
  assert.ok(html.includes(language === "zh" ? "未接入" : "Not connected"), `${language}: unconnected rows say so`);
  for (const literal of ["± 2.0%", ">5%<", "All off", "全部关闭"]) assert.equal(html.includes(literal), false, `${language}: no invented value ${literal}`);
}

// Risk change: the acknowledgement starts unchecked and gates the next step; the confirm dialog gates on it too.
for (const language of ["zh", "en"]) {
  const html = render(h(RiskChangeDrawer, { open: true, targetName: "Fake", from: null, to: "BALANCED_COMPOUNDING", language, busy: false, error: null, onClose: () => {}, onConfirm: () => {} }));
  assert.doesNotMatch(html, /<input type="checkbox"[^>]*checked/, `${language}: the acknowledgement starts unchecked`);
  assert.match(html, /<button[^>]*disabled=""[^>]*>[^<]*(下一步|Next)/, `${language}: the next step is disabled until ticked`);
}
{
  const drawers = src("home/Drawers.tsx");
  assert.doesNotMatch(drawers, /setChecked\(true\)/, "no path pre-ticks the acknowledgement");
  assert.doesNotMatch(drawers, /initialConfirm/, "the deep link no longer skips the acknowledgement");
  assert.match(src("home/Drawer.tsx"), /confirmDisabled/, "the final confirm can be gated");
}

// The drawer close label follows the app language, not the document attribute.
assert.ok(render(h(Drawer, { open: true, title: "T", language: "zh", onClose: () => {} }, "x")).includes('aria-label="关闭"'));
assert.ok(render(h(Drawer, { open: true, title: "T", language: "en", onClose: () => {} }, "x")).includes('aria-label="Close"'));
assert.doesNotMatch(src("home/Drawer.tsx"), /documentElement/, "no document language lookup");
assert.equal(src("home/Drawer.tsx").match(/typeof dialog\.showModal === "function"/g)?.length, 2, "both dialogs guard showModal");

// An expired credential is never presented as healthy, even when it renews automatically.
{
  const auto = { renewal: { mode: "auto", last_success_at: null, last_error: null } };
  const now = Date.parse("2026-11-03T12:00:00Z");
  assert.equal(renewalHidesControls({ ...auto, phase: "not_due", expiry: { status: "known", at: "2026-12-01T00:00:00Z" } }, now), true, "healthy auto renewal hides controls");
  assert.equal(renewalHidesControls({ ...auto, phase: "not_due", expiry: { status: "known", at: "2026-11-01T00:00:00Z" } }, now), false, "past expiry keeps controls");
  assert.equal(renewalHidesControls({ ...auto, phase: "expired", expiry: { status: "unknown", reason: "never_read" } }, now), false, "expired phase keeps controls");
}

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

console.log("console_desk_p1_acceptance_validation: PASS (ordering/rotation models, calendar merge, aggregate status, locked shell; synthetic only)");

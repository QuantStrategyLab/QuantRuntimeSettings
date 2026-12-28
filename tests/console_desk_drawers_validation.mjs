// Desk (Meridian) acceptance for the credential calendar and the single page's drawers: the calendar
// merge, its rendering in the login token section, safe links, account details, the trading mode, the to-do
// list, the loss setting with its review, and the activity area. Synthetic fixtures only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  calendarState, credentialItemsFromCalendar, effectiveCredentialItems, renewalLine, renewalHidesControls,
} from "../web/strategy-switch-console/frontend/src/desk/home/calendar.ts";
import { overviewProjection } from "../web/strategy-switch-console/application/desk/overview.js";
import { deskTranslate } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";

const src = path => readFileSync(new URL(`../web/strategy-switch-console/frontend/src/desk/${path}`, import.meta.url), "utf8");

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
  runbook: "https://github.com/QuantStrategyLab/QuantRuntimeSettings/blob/main/docs/credential-maintenance.md",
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
  platforms_supported: ["schwab", "firstrade", "ibkr", "longbridge"],
  platforms_present: ["schwab", "firstrade", "ibkr", "longbridge"],
  counts: { total: 3 },
  records: [
    calendarRecord(),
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
assert.equal(merged.length, 3, "calendar records become the cards");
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

const t = deskTranslate;
const unsupported = merged.find(item => item.id === "cred_firstrade_live_main");
const unobserved = merged.find(item => item.id === "cred_schwab_live_main");
assert.deepEqual(calendarState(unsupported, t), { label: "Expiry not available", note: "No automatic read from this platform", tone: "unknown" });
assert.deepEqual(calendarState(unobserved, t), { label: "Not read yet", note: null, tone: "unknown" });
assert.equal(calendarState(ibkr, t), null, "an ordinary due record keeps the day count");
const failure = renewalLine(ibkr, t);
assert.deepEqual(failure, { tone: "error", text: "Auto-renewal failed", manual: true });
assert.equal(failure.text.includes("token refresh failed"), false, "raw server text is never rendered");
assert.equal(renewalLine(unobserved, t), null);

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
      export { AccountDrawer } from "./desk/home/AccountDrawer";
      export { AccountMode, enableConfirmDescription } from "./desk/home/AccountMode";
      export { Accounts } from "./desk/home/Accounts";
      export { Activity } from "./desk/home/Activity";
      export { LoginTokens } from "./desk/home/LoginTokens";
      export { LossSetting } from "./desk/home/LossSetting";
      export { RiskChangeDrawer } from "./desk/home/RiskChangeDrawer";
      export { Todo, todoCount } from "./desk/home/Todo";
      export { decisionIdOf, safeHttpsUrl, safeInternalRoute } from "./desk/home/links";
      export { accountLines } from "./desk/home/portfolioModel";
      export { accountIdentifier, accountName, accountRoleBadge, attentionCredentials, readRiskSettings, resolvedFleetMode, unreadCredentials } from "./desk/home/model";
      export { isPlatformRetired } from "../../platform_adapters.js";
      export { Drawer } from "./desk/home/Drawer";
    `,
  },
  bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent",
  loader: { ".css": "empty" },
  external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"],
  write: false,
}).outputFiles[0].text;
const desk = { exports: {} };
new Function("require", "module", "exports", compiled)(require, desk, desk.exports);
const { AccountDrawer, AccountMode, Accounts, Activity, LoginTokens, LossSetting, RiskChangeDrawer, Todo, todoCount, decisionIdOf, enableConfirmDescription, safeHttpsUrl, safeInternalRoute, accountLines,
  accountIdentifier, accountName, accountRoleBadge, attentionCredentials, readRiskSettings, resolvedFleetMode, unreadCredentials, isPlatformRetired, Drawer } = desk.exports;
const render = element => renderToStaticMarkup(element);
const plain = html => html.replace(/<\/(?:p|li|h\d|small|b|span|dt|dd|summary)>/g, "$& ").replace(/<[^>]*>/g, "").replace(/ +/g, " ");
const tokens = (items, extra = {}) => render(h(LoginTokens, { t, items, readAt: READ_AT, timeZone: "UTC", unknown: false, sample: false, expanded: false, ...extra }));
const accountDrawer = (row, extra = {}) => render(h(AccountDrawer, { t, open: true, row, base: "USD", usdRates: {}, hidden: false, timeZone: "UTC", mode: { busy: false, error: null }, onClose() {}, ...extra }));
const accounts = (book, extra = {}, usdRates = {}, dormant = []) => render(h(Accounts, { t, base: "USD", hidden: false, credentials: [], credentialsReadAt: READ_AT, asOf: null, nowIso: READ_AT, timeZone: "UTC",
  lines: accountLines(book, dormant, "USD", usdRates, { name: accountName, isPaper: row => accountRoleBadge(row).kind === "paper" }), ...extra }));
const activity = extra => render(h(Activity, { t, ribbon: null, totals: null, book: [], delivery: null, sample: false, nowIso: READ_AT, timeZone: "Asia/Shanghai", ...extra }));

{
  const localT = deskTranslate;
  const html = tokens(merged);
  for (const id of ["cred_ibkr_flex_live_a1", "cred_firstrade_live_main", "cred_schwab_live_main"]) {
    assert.ok(html.includes(`data-credential-id="${id}"`), `${id} rendered`);
  }
  assert.ok(html.includes(localT("credentials.calendar.expiry_unavailable")), `unsupported card is labelled`);
  assert.ok(html.includes(localT("credentials.calendar.not_read")), `unobserved card is labelled`);
  assert.ok(html.includes(localT("credentials.renewal.failed")), `failed renewal is plain copy`);
  assert.equal(html.includes("token refresh failed"), false, `no raw renewal error`);
  assert.ok(html.includes("https://portal.interactivebrokers.com/"), `failed renewal keeps the broker link`);
}

// Day counts come from the read instant, never from the machine clock; one helper serves every view.
{
  const { signedDaysLeft } = await import("../web/strategy-switch-console/frontend/src/desk/credentials/table.ts");
  assert.equal(signedDaysLeft(at(2), READ_AT), 2);
  assert.equal(signedDaysLeft(at(-1), READ_AT), -1, "an expired credential has a negative count");
  assert.equal(signedDaysLeft(at(0.5), READ_AT), 0, "a part day rounds down");
  assert.equal(signedDaysLeft("not-a-time", READ_AT), null);
  assert.equal(signedDaysLeft(at(3), "not-a-time"), null);
  const home = ["Accounts.tsx", "accountState.ts", "LoginTokens.tsx", "AccountDrawer.tsx", "Todo.tsx"].map(name => src(`home/${name}`)).join("\n");
  assert.doesNotMatch(home, /Date\.now\(\)|86_400_000|function daysLeft/, "no component counts days on its own or on the device clock");
}

// External links render only for https: URLs; javascript: and data: never become a button.
assert.equal(safeHttpsUrl("https://portal.example.test/reset"), "https://portal.example.test/reset");
for (const bad of ["javascript:alert(1)", "data:text/html,<b>x</b>", "http://portal.example.test/", "//portal.example.test/", "not a url", "", null, undefined, 7]) {
  assert.equal(safeHttpsUrl(bad), null, `${String(bad)} is not a safe link`);
}
{
  for (const bad of ["javascript:alert(1)", "data:text/html,<b>x</b>"]) {
    const unsafe = [{ ...legacyIbkr, links: { broker_portal: bad, secret_version: bad } }];
    const html = tokens(unsafe);
    assert.equal(/Reset at broker|Add new version in cloud/.test(html), false, `${bad.slice(0, 10)} renders no broker or secret button`);
    assert.equal(/href="(?:javascript|data):/.test(html), false, `${bad.slice(0, 10)} is never an href`);
    assert.equal(html.includes(bad), false, `the URL is not printed anywhere`);
  }
  const safe = [{ ...legacyIbkr, renewal: undefined, links: { broker_portal: "https://portal.example.test/reset", secret_version: "https://cloud.example.test/v1" } }];
  const safeHtml = tokens(safe);
  assert.ok(safeHtml.includes('href="https://portal.example.test/reset"') && safeHtml.includes('href="https://cloud.example.test/v1"'), `https links render`);
}

// Account rows: the token day count follows the credentials read instant and never prints NaN.
{
  const row = JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8")).book.value[0];
  const cred = (expiryAt, over = {}) => ({ ...legacyIbkr, platform: row.platform, phase: "7", renewal: undefined, expiry: { status: "known", at: expiryAt, source: "platform" }, ...over });
  const list = (credential, credentialsReadAt = READ_AT) => plain(accounts([row], { credentials: [credential], credentialsReadAt }));
  assert.ok(list(cred(at(5))).includes("Login token ends in 5 days"), "days are counted from the read instant");
  assert.ok(list(cred(at(0.5))).includes("Login token ends in 0 days"), "a token that ends later today still counts down");
  assert.ok(list(cred(at(-1))).includes("Login token expired") && list(cred(at(5), { phase: "expired" })).includes("Login token expired"));
  assert.ok(!list(cred("not-a-time")).includes("NaN") && list(cred("not-a-time")).includes("Login token status unknown"), "an unparseable expiry is unknown");
  assert.equal(list(cred(at(5)), "not-a-time").includes("NaN"), false, "an unparseable read instant never renders NaN");
  // An account with its own healthy token never inherits the warning of a sibling on the same platform.
  const own = { ...cred(at(60)), id: "own", label: accountName(row), phase: "not_due", requires_action: false };
  assert.doesNotMatch(plain(accounts([row], { credentials: [cred(at(5)), own] })), /Login token/);
}

// To-do list: Review appears only when this console has a place to handle the item; hiding is local and says so.
{
  const base = { severity: "warning", title: "Item", detail: "Detail" };
  const drift = { ...base, id: "readback:acct-1", kind: "config_drift", target_id: "acct-1", action: { label: "Go", route: "/?page=decisions&decision=readback%3Aacct-1" } };
  const token = { ...base, id: "credential:ibkr:flex_token", kind: "credential_expiring", target_id: null, action: { label: "Go", route: "#/desk/accounts?tab=credentials" } };
  const decision = { ...base, id: "alr_demo_0001", kind: "decision_pending", target_id: null, action: { label: "Go", route: "/?page=decisions&decision=decision-42" } };
  const known = value => ({ status: "known", value, observed_at: READ_AT, coverage: { state: "complete", included: 1, total: 1, reasons: [] } });
  const todo = (items, extra = {}) => render(h(Todo, { t, needs: known(items), hidden: new Set(), onHide() {}, book: [{ target_id: "acct-1" }], dueTokens: 0, stopOpen: false, decision: null, expanded: true, ...extra }));
  assert.match(todo([drift]), /href="#\/desk\/accounts\?target=acct-1">Review</);
  assert.match(todo([token]), /href="#\/desk\/accounts\?focus=tokens">Review</);
  for (const html of [todo([drift], { book: [] }), todo([decision])]) {
    assert.equal(html.includes(">Review<"), false, "no button that leads back to this list");
    assert.ok(html.includes("There is nothing to press for this in the console."));
  }
  for (const item of [drift, token, decision]) {
    assert.ok(todo([item]).includes("Hide for now") && todo([item]).includes("comes back after a reload"), "hiding is labelled as local");
    assert.doesNotMatch(todo([item]), />(?:Decline|Confirm|Defer|Approve)</, "no control claims to record a decision");
  }
  assert.equal(decisionIdOf(decision), "decision-42", "a deep link still finds its item by the id in the link");
  assert.match(todo([drift, decision], { decision: "decision-42" }), /<li data-kind="decision_pending" data-selected-decision="true">[\s\S]*data-kind="config_drift"/, "the linked item comes first");
  assert.match(todo([drift], { decision: "gone" }), /data-decision-missing="true">Decision gone is no longer waiting\./);
  // On a phone the list folds to one line that still says "Urgent"; an unfinished stop and a linked item keep it open.
  const open = html => /<details[^>]* open=""/.test(html);
  assert.equal(open(todo([drift], { expanded: false })), false);
  const summary = html => /<summary>.*?<\/summary>/s.exec(html)[0];
  assert.ok(summary(todo([{ ...drift, severity: "critical" }], { expanded: false })).includes("Urgent"), "the folded line names an urgent item");
  assert.equal(summary(todo([{ ...drift, severity: "warning" }], { expanded: false })).includes("Urgent"), false);
  assert.equal(open(todo([decision], { expanded: false, decision: "decision-42" })), true, "a linked item is on screen");
  assert.equal(open(todo([], { expanded: false, stopOpen: true })), true, "an unfinished stop is never folded away");
  assert.match(plain(todo([drift], { dueTokens: 2 })), /2 things need your decision.*2 login tokens need renewal/);
  const count = (needs, extra = {}) => todoCount({ needs, hidden: new Set(["b"]), dueTokens: 0, stopOpen: false, ...extra });
  assert.equal(count(known([{ id: "a" }, { id: "b" }])), 1, "a hidden item lowers the count");
  assert.equal(count(known([])), 0);
  assert.equal(count({ status: "unknown", reason: "read_failed", observed_at: null }), null, "an unreadable list is unknown, not zero");
  assert.equal(count(known([]), { dueTokens: 3, stopOpen: true }), 2);
  // Internal names and codes are explained in plain words; the text as it was sent stays in the details.
  const parts = item => { const html = todo([item]); const fold = /<details class="mrd-todo-raw">.*?<\/details>/s; return { seen: plain(html.replace(fold, "")), raw: plain(fold.exec(html)?.[0] ?? "") }; };
  const sent = reason => ({ ...drift, id: "dormant:acct-1", title: "Demo · Dormant target drift", detail: `Detected ${reason}. Review runtime settings for acct-1.` });
  for (const [reason, expected] of [["scheduler enabled", /Demo should be off, but may be trading.*check the broker app/], ["stored role active", /Demo is not in use, but is still saved as/],
    ["conflicting gate sources", /Demo should be off, but this is not certain.*Check the broker app/], ["some new reason", /Demo should be off, but this is not certain/]]) {
    const { seen, raw } = parts(sent(reason));
    assert.match(seen, expected);
    assert.doesNotMatch(seen, /Dormant|Detected|drift/i);
    assert.ok(raw.includes(reason), "the code is in the details");
  }
  for (const kind of ["config_drift", "credential_expiring", "decision_pending", "drawdown_near_limit", "run_missed", "data_stale", "other"]) {
    const { seen, raw } = parts({ ...drift, kind, title: "new_internal_code", detail: "reserved_cash_ratio" });
    assert.doesNotMatch(seen, /_code|reserved_cash|todo\./, kind);
    assert.match(raw, /new_internal_code.*reserved_cash_ratio/);
  }
  // The one item settled in the list: a dormant account whose stored role still says active.
  const dormant = { ...drift, id: "dormant:acct-1", detail: "Stored role active without a runtime" };
  assert.match(todo([dormant], { onSavePaused: async () => {} }), />Save as paused</);
  assert.doesNotMatch(todo([dormant]), />Save as paused</, "without a write route there is no button");
  assert.doesNotMatch(todo([drift], { onSavePaused: async () => {} }), />Save as paused</);
}

// Saving a loss level: the acknowledgement starts unchecked and gates the next step; the confirm dialog gates on it too.
{
  const html = render(h(RiskChangeDrawer, { open: true, targetName: "Fake", from: null, to: "BALANCED_COMPOUNDING", busy: false, error: null, onClose: () => {}, onConfirm: () => {} }));
  assert.doesNotMatch(html, /<input type="checkbox"[^>]*checked/, "the acknowledgement starts unchecked");
  assert.match(html, /<button[^>]*disabled=""[^>]*>Next</, "the next step is disabled until ticked");
  assert.match(html, /<button[^>]*disabled=""[^>]*>Confirm change</);
  const source = src("home/RiskChangeDrawer.tsx");
  assert.doesNotMatch(source, /setChecked\(true\)|initialConfirm/, "no path pre-ticks or skips the acknowledgement");
  assert.match(src("home/Drawer.tsx"), /confirmDisabled/, "the final confirm can be gated");
}

// The drawer close label follows the app not the document attribute.
assert.ok(render(h(Drawer, { open: true, title: "T", onClose: () => {} }, "x")).includes('aria-label="Close"'));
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


// A failed automatic renewal keeps the card's controls: auto mode with a recorded error and a required action is never hidden.
{
  const failedAuto = { ...legacyIbkr, phase: "7", requires_action: true, expiry: { status: "known", at: "2026-12-01T00:00:00Z", source: "operator_provided" }, renewal: { mode: "auto", last_success_at: null, last_error: "refresh failed" } };
  assert.equal(renewalHidesControls(failedAuto, Date.parse(READ_AT)), false, "a failed auto renewal that still requires action keeps its controls");
  assert.equal(renewalHidesControls({ ...failedAuto, renewal: { mode: "auto", last_success_at: READ_AT, last_error: null } }, Date.parse(READ_AT)), true, "a healthy auto renewal still hides them");
}

// The calendar schema accepts what a newer backend may add: a platform, credential type, runbook, suppression reason and count key.
{
  const deskRequire = createRequire(new URL("../web/strategy-switch-console/package.json", import.meta.url));
  const ajv = new (deskRequire("ajv/dist/2020").default)({ strict: false });
  deskRequire("ajv-formats")(ajv);
  for (const name of ["common", "credentials", "error"]) ajv.addSchema(JSON.parse(readFileSync(new URL(`../schemas/desk/${name}.json`, import.meta.url), "utf8")));
  const check = ajv.getSchema("https://schemas.example.invalid/qsl/desk/credentials.json");
  const counts = Object.fromEntries(["total", "expired", "due_7d", "due_14d", "due_30d", "not_due", "unknown", "not_applicable", "unsupported", "action_required", "investigation_required"].map(key => [key, 0]));
  const full = {
    credential_id: "cred_newbroker_live_main", platform: "newbroker", credential_type: "newbroker_api_key", label: "NewBroker", kind: "api_key",
    limit_days: 90, environment: "live", account_slot: "newbroker:live:main", renewal_runbook_ref: "runbook:cred:newbroker-api-key:v1",
    applicability: "unsupported", evidence_source: "operator_declared", platform_verified: false, observed_at: READ_AT, evaluated_at: READ_AT,
    expires_at: null, phase: "unsupported", days_remaining: null, requires_action: false, investigation_required: false,
    reminder_suppressed: true, suppression_reason: "new_reason_code", unsupported_visible: true, status_reason: "no_automated_credential_api",
  };
  const calendar = { ...CALENDAR, platforms_supported: ["schwab", "firstrade", "ibkr", "longbridge", "newbroker"], platforms_present: ["newbroker"], counts: { ...counts, total: 1, unsupported: 1, brand_new_bucket: 0 }, records: [full] };
  const response = { ...payload, credential_calendar: calendar };
  assert.ok(check(response), `a new platform, type, runbook, reason and count key still validate: ${ajv.errorsText(check.errors)}`);
  assert.equal(check({ ...response, credential_calendar: { ...calendar, records: [{ ...full, platform: "Bad Platform!" }] } }), false, "the shape is still enforced");
  assert.equal(check({ ...response, credential_calendar: { ...calendar, counts: { ...counts, total: -1 } } }), false, "counts stay non-negative integers");
  const { total: _dropped, ...missing } = counts;
  assert.equal(check({ ...response, credential_calendar: { ...calendar, counts: missing } }), false, "required count keys are kept");
}

// Canonical desk naming, fail-closed unknown scopes, live runtime projections, fleet mode, and unread credentials.
{
  const syntheticRows = [
    { target_id: "ibkr/soxl", platform: "ibkr", platform_label: "IBKR", account_ref: "U00000001", account_suffix: "0001", expectedId: "U00000001", expectedName: "IBKR U00000001" },
    { target_id: "ibkr/tqqq", platform: "ibkr", platform_label: "IBKR", account_ref: "u00000002", account_suffix: "0002", expectedId: "U00000002", expectedName: "IBKR U00000002" },
    { target_id: "ibkr/live-u00000003", platform: "ibkr", platform_label: "IBKR", account_ref: "live-u00000003", account_suffix: "0003", expectedId: "", expectedName: "IBKR" },
    { target_id: "ibkr/tqqq", platform: "ibkr", platform_label: "IBKR", account_ref: "tqqq", account_suffix: "tqqq", expectedId: "", expectedName: "IBKR" },
    { target_id: "longbridge/paper", platform: "longbridge", platform_label: "LongBridge", account_ref: "paper", account_suffix: "APER", expectedId: "Paper", expectedName: "LongBridge Paper" },
    { target_id: "longbridge/sg", platform: "longbridge", platform_label: "LongBridge", account_ref: "sg", account_suffix: "sg", expectedId: "SG", expectedName: "LongBridge SG" },
    { target_id: "longbridge/hk", platform: "longbridge", platform_label: "LongBridge", account_ref: "HK", account_suffix: "HK", expectedId: "HK", expectedName: "LongBridge HK" },
    { target_id: "longbridge/custom", platform: "longbridge", platform_label: "LongBridge", account_ref: "unknown_scope", account_suffix: "", expectedId: "", expectedName: "LongBridge" },
    { target_id: "schwab/live", platform: "schwab", platform_label: "Schwab", account_ref: "live", account_suffix: "live", expectedId: "Live", expectedName: "Schwab Live" },
    { target_id: "schwab/custom", platform: "schwab", platform_label: "Schwab", account_ref: "Schwab ••••", account_suffix: "", expectedId: "", expectedName: "Schwab" },
    { target_id: "firstrade/live", platform: "firstrade", platform_label: "Firstrade", account_ref: "live", account_suffix: "rade", expectedId: "Live", expectedName: "Firstrade Live" },
  ];
  for (const row of syntheticRows) {
    {
      assert.equal(accountIdentifier(row), row.expectedId, `${row.target_id} identifier`);
      assert.equal(accountName(row), row.expectedName, `${row.target_id} display name`);
    }
  }

  // Overview projection populates strategy & mode only from ready runtimeLifecycle observations.
  const now = Date.parse("2030-01-08T15:00:00Z");
  const observed = "2030-01-08T14:50:00Z";
  const proj = overviewProjection({
    config: { ok: true, value: { options: { ibkr: [{ key: "tqqq", target_name: "tqqq", account_selector: "U00000001", broker_environment: "live", runtime_status_target_id: "ibkr.tqqq" }] } } },
    facts: { ok: false }, credential: { ok: false }, summary: null, businessDate: "2030-01-08",
    performance: { equity: { status: "unknown", reason: "source_unavailable", observed_at: null, coverage: { state: "unavailable", included: 0, total: null, reasons: ["source_unavailable"] } } },
    now,
    runtimeLifecycle: {
      errors: [],
      targets: [{
        observed_at: observed, evidence_valid_for_seconds: 3600,
        freshness: { data_status: "ready" }, deployment_freshness: { data_status: "ready" },
        target: { target_id: "ibkr.tqqq", target: { platform: "ibkr" }, deployment: { observed_at: observed, runtime_enabled: true, scheduler_state: "enabled", strategy_profile: "tqqq_growth_income", execution_mode: "live" } },
      }],
    },
  });
  assert.deepEqual([proj.book.value[0].strategy.status, proj.book.value[0].strategy.value.profile, proj.book.value[0].strategy.observed_at], ["known", "tqqq_growth_income", observed]);
  assert.deepEqual([proj.book.value[0].mode.status, proj.book.value[0].mode.value, proj.book.value[0].mode.observed_at], ["known", "live", observed]);

  // Shared fleet-mode fallback promotes only complete single_mode cohorts with observed_at.
  const unknownMode = { status: "unknown", reason: "not_supported", observed_at: null, coverage: { state: "unavailable", included: 0, total: null, reasons: ["not_supported"] } };
  const completeFleet = { console_state: { mode: unknownMode }, fleet_mode_summary: { status: "single_mode", mode: "live", observed_at: observed, cohort_count: 3, observed_count: 3 } };
  const partialFleet = { console_state: { mode: unknownMode }, fleet_mode_summary: { status: "single_mode", mode: "live", observed_at: observed, cohort_count: 3, observed_count: 2 } };
  const undatedFleet = { console_state: { mode: unknownMode }, fleet_mode_summary: { status: "single_mode", mode: "live", observed_at: null, cohort_count: 3, observed_count: 3 } };
  assert.equal(resolvedFleetMode(completeFleet).status, "known");
  assert.equal(resolvedFleetMode(completeFleet).value, "live");
  assert.equal(resolvedFleetMode(partialFleet).status, "unknown", "partial fleet never overstates complete coverage");
  assert.equal(resolvedFleetMode(undatedFleet).status, "unknown", "undated fleet stays unknown");
  const tape = { status: "unknown", reason: "read_failed", observed_at: null };
  const fleetText = ribbon => plain(activity({ ribbon: { ...ribbon, next_run: unknownMode, tape } })).match(/Account roles (.*?) Settings/)[1];
  assert.equal(fleetText(completeFleet), t("mode.live"));
  assert.equal(fleetText(partialFleet), "Unknown");

  // Login tokens and account details: an unread token is never healthy; unobserved execution_mode stays unknown.
  const unreadItem = {
    id: "cred_ibkr_flex_live_a1", platform: "ibkr", label: "IBKR Flex", kind: "flex_token",
    expiry: { status: "unknown", reason: "never_read" }, limit_days: 365, phase: "unknown", requires_action: false,
    rotation: { supported: false, route: null }, runbook: null, last_rotated_at: null,
    calendar: { phase: "unknown", applicability: "applicable", evidence_source: "unobserved", days_remaining: null },
  };
  assert.equal(unreadCredentials([unreadItem]).length, 1);
  const unreadCard = tokens([unreadItem]);
  assert.ok(unreadCard.includes("Not read yet") && !unreadCard.includes("nothing from you"));
  const unobsRow = {
    ...JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8")).book.value[0],
    platform: "ibkr", platform_label: "IBKR", account_ref: "U00000001", account_suffix: "0001",
    mode: { status: "unknown", reason: "not_supported" }, execution_mode: "live",
  };
  const drawerHtml = accountDrawer(unobsRow);
  assert.ok(drawerHtml.includes("IBKR U00000001") && drawerHtml.includes("<dt>Program mode</dt><dd>Unknown</dd>") && !drawerHtml.includes("<dd>Live</dd>"), "unobserved execution_mode is not presented as known mode");
  assert.ok(accounts([unobsRow], { credentials: [unreadItem] }).includes("Login token status unknown"));

  // Retired platform metadata, conversion into the base currency, account roles, masking.
  assert.equal(isPlatformRetired("binance"), true);
  assert.equal(isPlatformRetired("longbridge"), false);
  const sgdRow = {
    ...unobsRow,
    target_id: "longbridge/sg",
    platform: "longbridge",
    platform_label: "LongBridge",
    account_ref: "sg",
    account_suffix: "sg",
    mode: { status: "known", value: "live" },
    nav: { status: "known", amount: "390", currency: "SGD", observed_at: READ_AT },
  };
  const usdRates = { SGD: "0.77" };
  const listHtml = plain(accounts([sgdRow], {}, usdRates));
  assert.match(listHtml, /Together \$300\.30.*\$300\.30 *SGD 390\.00/, "another currency shows the base value first and its own below");
  const role = (over) => accounts([{ ...sgdRow, ...over }]);
  const roles = [
    [{ target_id: "ibkr/u1", platform: "ibkr", execution_mode: "live", runtime_enabled: true, scheduler_state: "enabled", account_ref: "U1" }, "Traded by the system"],
    [{ runtime_enabled: false, scheduler_state: "not_applicable" }, "Not traded, balance only"],
    [{ target_id: "longbridge/hk", account_ref: "hk", execution_mode: "paper", mode: { status: "known", value: "paper" }, runtime_enabled: false, scheduler_state: "not_applicable" }, "Not traded, balance only"],
    [{ observation_role: "paused" }, "Not traded, paused"],
    [{ pilot_stop: null, observation_role: "paused" }, "Stop unconfirmed"],
    [{ pilot_stop: { halted: false, reason: "resume", stop_revision: 2 }, observation_role: "paused" }, "Stop unconfirmed"],
    [{ pilot_stop: { halted: true, reason: "paused", stop_revision: 2 }, observation_role: "paused" }, "Stopped"],
  ];
  for (const [over, label] of roles) {
    assert.ok(plain(role(over)).includes(label), label);
    assert.equal(role(over).includes("mrd-paper"), false, "a real account is never shown as PAPER, whatever mode its program runs in");
  }
  assert.match(role({ target_id: "longbridge/paper", account_ref: "paper", runtime_enabled: false }), /class="mrd-panel mrd-paper"/);
  // Nothing is folded away: every account is on the list, and each problem is written on its row.
  for (const [over, note] of [
    [{ config: { state: "drift", drift_count: { status: "known", value: 1 } } }, "Settings differ from the broker"],
    [{ nav: { status: "unknown", reason: "read_failed", observed_at: null } }, "No value"],
    [{ nav: { ...sgdRow.nav, status: "stale", age_seconds: 9 } }, "No new data"],
  ]) {
    const html = accounts([{ ...sgdRow, target_id: "longbridge/a", ...over }, { ...sgdRow, target_id: "longbridge/b", observation_role: "paused" }]);
    assert.ok(plain(html).includes(note), note);
    assert.deepEqual([...html.matchAll(/data-target="([^"]+)"/g)].map(match => match[1]), ["longbridge/a", "longbridge/b"]);
    assert.doesNotMatch(html, /<details/);
  }
  const maskedListHtml = accounts([sgdRow], { hidden: true }, usdRates);
  assert.ok(maskedListHtml.includes("••••") && !/390|300/.test(maskedListHtml), "hidden amounts are absent from text and titles");
  const sgdDrawer = plain(accountDrawer({ ...sgdRow, runtime_enabled: false, scheduler_state: "not_applicable" }, { usdRates }));
  assert.ok(sgdDrawer.includes("$300.30") && sgdDrawer.includes("SGD 390.00") && sgdDrawer.includes("Not traded, balance only"), "account details show both currencies");
  assert.ok(!/390|300\./.test(accountDrawer(sgdRow, { usdRates, hidden: true })), "and hide both");
  const marginDrawer = plain(accountDrawer({ ...sgdRow, target_id: "schwab/live", platform: "schwab", runtime_enabled: true, scheduler_state: "enabled", account_ref: "live", broker_account_type: "margin" }));
  assert.ok(marginDrawer.includes("Program mode Live") && marginDrawer.includes("Account type Margin"), "the account type the broker reports is listed");
  assert.match(accountDrawer(null), /role="status">The account is not in the list any more\./, "a link to an unknown account says so");

  // The loss setting: every level in money and percent, what it means, the cash reserve under Details, nothing readable when hidden.
  const known = value => ({ status: "known", value });
  const riskState = (over = {}) => ({ saved: { "longbridge/sg": "BALANCED_COMPOUNDING" }, revision: {}, allowed: { "longbridge/sg": true }, identity: {}, notices: {}, loading: false, error: null,
    settings: { "longbridge/sg": { reservedCashFloor: known("500"), reservedCashRatio: known("0.05"), brokerEnvironment: known("live"), strategyProfile: { status: "unknown" } } }, ...over });
  const loss = (risk = riskState(), extra = {}) => render(h(LossSetting, { t, book: [sgdRow], account: null, onAccount() {}, risk, mock: false, report: null, hidden: false, onReview() {}, ...extra }));
  const lossText = plain(loss());
  assert.match(lossText, /A fall of about SGD 58\.50 15%.*A fall of about SGD 117\.00 30%.*\(saved\).*A fall of about SGD 195\.00 50%.*Research only/);
  assert.match(lossText, /In a bad stretch, SGD 390\.00 could show as about SGD 273\.00 for a while/);
  assert.match(lossText, /The signed limit could not be read/, "a missing report never looks like a signed limit");
  assert.match(lossText, /Cash reserve 5%, SGD 500/);
  assert.match(loss(), /<input type="radio"[^>]*value="BALANCED_COMPOUNDING"[^>]*checked=""|<input type="radio"[^>]*checked=""[^>]*value="BALANCED_COMPOUNDING"/);
  assert.match(loss(), /<button[^>]*disabled=""[^>]*>Review and save</, "the saved level cannot be saved again");
  assert.match(plain(loss(riskState({ settings: { "longbridge/sg": { reservedCashFloor: { status: "unknown" }, reservedCashRatio: { status: "unknown" }, brokerEnvironment: known("live"), strategyProfile: { status: "unknown" } } } }))), /Cash reserve Strategy default/);
  assert.match(plain(loss(riskState({ settings: {} }))), /Cash reserve Not read/);
  const hiddenLoss = loss(riskState(), { hidden: true });
  assert.ok(hiddenLoss.includes("••••") && !/390|117|273|500/.test(plain(hiddenLoss)), "hidden amounts are hidden here too");
  for (const risk of [riskState({ allowed: {} }), riskState({ loading: true })]) {
    const html = loss(risk);
    assert.equal((html.match(/<input type="radio"[^>]*disabled=""/g) ?? []).length, 3, "an account that may not change its level offers no choice");
    assert.match(html, /data-blocked="true"/);
  }
  assert.match(plain(loss(riskState(), { book: [{ ...sgdRow, nav: { status: "unknown", reason: "read_failed", observed_at: null } }] })), /A fall of about 30%.*100 could show as about 70/, "without a value only percentages are shown");
  assert.match(plain(loss(riskState(), { book: [] })), /There is no account to set this for yet/);

  // Activity: roles reconcile, a partial count says so, and an earlier day's runs are not today's.
  const overviewTotals = JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8")).totals;
  const roleBook = [
    { ...sgdRow, target_id: "ibkr/u0", platform: "ibkr", execution_mode: "live", runtime_enabled: true, scheduler_state: "enabled", account_ref: "U00000000" },
    { ...sgdRow, runtime_enabled: false, scheduler_state: "not_applicable" },
    { ...sgdRow, target_id: "longbridge/paper", execution_mode: "paper", runtime_enabled: false, scheduler_state: "paused", account_ref: "paper" },
    { ...sgdRow, target_id: "ibkr/u2", platform: "ibkr", account_ref: "U2", pilot_stop: null, observation_role: "paused" },
  ];
  const runs = (status, value, extra = {}) => ({ ...overviewTotals, runs_today: { status, value: { expected: null, pending: null, source_business_date: "2026-12-06", source_timezone: "America/New_York", ...value }, observed_at: READ_AT, coverage: { state: "partial", included: 1, total: 2, reasons: ["not_supported"] }, ...extra } });
  const partialRuns = plain(activity({ totals: runs("partial", { done: 3 }), book: roleBook }));
  assert.match(partialRuns, /Runs today 3 seen, not every account could be checked/);
  assert.match(partialRuns, /Account roles 1 managed, 1 read-only, 1 stop unconfirmed, 1 paper/);
  assert.match(plain(activity({ totals: runs("known", { done: 4, expected: 5 }) })), /Runs today 4 of 5 done/);
  assert.match(plain(activity({ totals: runs("stale", { done: 4 }, { age_seconds: 90000 }) })), /Runs today Unknown/, "an earlier day's count is not today's");
  assert.match(plain(tokens([])), /No login tokens to show/);

  // readRiskSettings maps the canonical payload.effective {status, value} contract without guessing shapes.
  const extracted = readRiskSettings([
    ["longbridge/sg", {
      operations: { save_risk_preference: true },
      risk: { preference: "balanced", revision: 2 },
      effective: {
        reserved_cash_ratio: { status: "known", value: "0.05" },
        reserved_cash_floor: { status: "known", value: "500" },
        broker_environment: { status: "known", value: "live" },
        strategy_profile: { status: "unknown" },
      },
    }],
    ["ibkr/unmatched", { operations: { save_risk_preference: false } }],
  ]);
  assert.deepEqual(extracted.settings["longbridge/sg"].reservedCashRatio, { status: "known", value: "0.05" });
  assert.deepEqual(extracted.settings["longbridge/sg"].reservedCashFloor, { status: "known", value: "500" });
  assert.deepEqual(extracted.settings["longbridge/sg"].strategyProfile, { status: "unknown" });
  assert.equal(extracted.settings["ibkr/unmatched"], undefined, "missing payload.effective does not fabricate a known settings record");

  // Auto-renewing platform_metadata suppression.
  const staleObservedAt = new Date(Date.parse(READ_AT) - 80 * 60 * 60 * 1000).toISOString();
  const autoItems = credentialItemsFromCalendar({
    ...CALENDAR,
    records: [
      {
        credential_id: "cred_schwab_live_main", platform: "schwab", credential_type: "schwab_oauth_refresh_token",
        label: "Schwab", kind: "oauth_refresh", limit_days: 7, environment: "live", account_slot: "schwab:live:main",
        renewal_runbook_ref: "runbook:cred:schwab:v1", applicability: "applicable", evidence_source: "platform_metadata",
        platform_verified: true, observed_at: READ_AT, evaluated_at: READ_AT, expires_at: at(5),
        phase: "due_7d", days_remaining: 5, requires_action: true, investigation_required: false,
        reminder_suppressed: false, suppression_reason: null, unsupported_visible: false, status_reason: "credential_due_7d",
      },
      {
        credential_id: "cred_schwab_live_stalled", platform: "schwab", credential_type: "schwab_oauth_refresh_token",
        label: "Schwab Stalled", kind: "oauth_refresh", limit_days: 7, environment: "live", account_slot: "schwab:live:alt",
        renewal_runbook_ref: "runbook:cred:schwab:v1", applicability: "applicable", evidence_source: "platform_metadata",
        platform_verified: true, observed_at: READ_AT, evaluated_at: READ_AT, expires_at: at(3),
        phase: "due_7d", days_remaining: 3, requires_action: true, investigation_required: false,
        reminder_suppressed: false, suppression_reason: null, unsupported_visible: false, status_reason: "credential_due_7d",
      },
      {
        credential_id: "cred_schwab_live_stale", platform: "schwab", credential_type: "schwab_oauth_refresh_token",
        label: "Schwab Stale Metadata", kind: "oauth_refresh", limit_days: 7, environment: "live", account_slot: "schwab:live:stale",
        renewal_runbook_ref: "runbook:cred:schwab:v1", applicability: "applicable", evidence_source: "platform_metadata",
        platform_verified: true, observed_at: staleObservedAt, evaluated_at: staleObservedAt, expires_at: at(5),
        phase: "due_7d", days_remaining: 5, requires_action: true, investigation_required: false,
        reminder_suppressed: false, suppression_reason: null, unsupported_visible: false, status_reason: "credential_due_7d",
      },
      {
        credential_id: "cred_longbridge_paper_pilot_90d", platform: "longbridge", credential_type: "longbridge_paper_access_token_90d",
        label: "LongBridge Paper", kind: "access_token", limit_days: 90, environment: "paper", account_slot: "longbridge:paper:pilot",
        renewal_runbook_ref: "runbook:cred:lb-paper:v1", applicability: "applicable", evidence_source: "platform_metadata",
        platform_verified: true, observed_at: READ_AT, evaluated_at: READ_AT, expires_at: at(5),
        phase: "due_7d", days_remaining: 5, requires_action: true, investigation_required: false,
        reminder_suppressed: false, suppression_reason: null, unsupported_visible: false, status_reason: "credential_due_7d",
      },
      {
        credential_id: "cred_firstrade_live_main", platform: "firstrade", credential_type: "firstrade_session_credential",
        label: "Firstrade", kind: "session", limit_days: 7, environment: "live", account_slot: "firstrade:live:main",
        renewal_runbook_ref: "runbook:cred:firstrade-manual-review:v1", applicability: "applicable", evidence_source: "platform_metadata",
        platform_verified: true, observed_at: READ_AT, evaluated_at: READ_AT, expires_at: at(6),
        phase: "due_7d", days_remaining: 6, requires_action: true, investigation_required: false,
        reminder_suppressed: false, suppression_reason: null, unsupported_visible: false, status_reason: "credential_due_7d",
      },
    ],
  }, [], READ_AT);
  assert.equal(autoItems[0].renewal?.mode, "auto", "freshly verified oauth_refresh token in fresh half of cycle gets auto-renewal status");
  assert.equal(autoItems[0].renewal?.last_success_at, null, "auto-renewal never fabricates last_success_at from observed_at");
  assert.equal(attentionCredentials([autoItems[0]], READ_AT).length, 0, "healthy auto-renewing oauth_refresh token does not nag operator");
  assert.equal(autoItems[1].renewal, undefined, "oauth_refresh token past half-life (<= 3d of 7d) fails closed without suppression");
  assert.equal(attentionCredentials([autoItems[1]], READ_AT).length, 1, "stalled oauth_refresh token alerts with 3+ days runway");
  assert.equal(autoItems[2].renewal, undefined, "stale record with both observed_at and record.evaluated_at > 72h old fails closed");
  assert.equal(attentionCredentials([autoItems[2]], READ_AT).length, 1, "stale metadata still alerts operator");
  assert.equal(autoItems[3].renewal, undefined, "manual 90-day access token never gets auto-renewal suppression");
  assert.equal(attentionCredentials([autoItems[3]], READ_AT).length, 1, "manual expiring token still triggers attention");
  assert.equal(autoItems[4].renewal?.mode, "auto", "freshly verified rolling session credential gets auto-renewal status");
  assert.equal(attentionCredentials([autoItems[4]], READ_AT).length, 0, "healthy rolling session does not nag operator");
  const staleCalendarItems = credentialItemsFromCalendar({
    ...CALENDAR,
    evaluated_at: staleObservedAt,
    records: [
      {
        credential_id: "cred_schwab_live_main", platform: "schwab", credential_type: "schwab_oauth_refresh_token",
        label: "Schwab", kind: "oauth_refresh", limit_days: 7, environment: "live", account_slot: "schwab:live:main",
        renewal_runbook_ref: "runbook:cred:schwab:v1", applicability: "applicable", evidence_source: "platform_metadata",
        platform_verified: true, observed_at: READ_AT, evaluated_at: READ_AT, expires_at: at(5),
        phase: "due_7d", days_remaining: 5, requires_action: true, investigation_required: false,
        reminder_suppressed: false, suppression_reason: null, unsupported_visible: false, status_reason: "credential_due_7d",
      },
    ],
  }, [], READ_AT);
  assert.equal(staleCalendarItems[0].renewal, undefined, "stale calendar.evaluated_at (> 72h behind nowIso) fails closed");
  const boundaryFreshAt = new Date(Date.parse(READ_AT) - 71 * 60 * 60 * 1000).toISOString();
  const boundaryItems = credentialItemsFromCalendar({
    ...CALENDAR,
    records: [
      {
        credential_id: "cred_schwab_live_main", platform: "schwab", credential_type: "schwab_oauth_refresh_token",
        label: "Schwab", kind: "oauth_refresh", limit_days: 7, environment: "live", account_slot: "schwab:live:main",
        renewal_runbook_ref: "runbook:cred:schwab:v1", applicability: "applicable", evidence_source: "platform_metadata",
        platform_verified: true, observed_at: boundaryFreshAt, evaluated_at: READ_AT, expires_at: at(5),
        phase: "due_7d", days_remaining: 5, requires_action: true, investigation_required: false,
        reminder_suppressed: false, suppression_reason: null, unsupported_visible: false, status_reason: "credential_due_7d",
      },
    ],
  }, [], READ_AT);
  assert.equal(boundaryItems[0].renewal?.mode, "auto", "71h-old verified observation stays within the 72h freshness window");

  // Internal rotation route button renders only for safe same-origin paths.
  assert.equal(safeInternalRoute("/?page=health#credential-rotation"), "/?page=health#credential-rotation");
  assert.equal(safeInternalRoute("//evil.example/x"), null);
  assert.equal(safeInternalRoute("/\\evil.example/x"), null);
  assert.equal(safeInternalRoute("/a\\b"), null);
  assert.equal(safeInternalRoute("javascript:alert(1)"), null);
  assert.equal(safeInternalRoute("https://evil.example/"), null);
  const flexRotateHtml = tokens([{
    id: "cred_ibkr_flex_live_a1", platform: "ibkr", label: "IBKR Flex", kind: "flex_token",
    expiry: { status: "known", at: at(281), source: "operator_provided" }, limit_days: 365, phase: "not_due", requires_action: false,
    rotation: { supported: true, route: "/?page=health#credential-rotation" }, runbook: null, last_rotated_at: null,
  }]);
  assert.ok(
    !flexRotateHtml.includes('href="/?page=health#credential-rotation"')
      && flexRotateHtml.includes("<button")
      && flexRotateHtml.includes("Update token"),
    "the token section renders the native Update token button without jumping to legacy ?page=health",
  );

  // Trading mode in the account details: exactly three modes, the current one pressed, a missing role is paused.
  const switchRow = (targetId, over = {}) => ({ ...sgdRow, target_id: targetId, platform: targetId.split("/")[0], runtime_enabled: true, ...over });
  const modeHtml = (row, extra = {}) => render(h(AccountMode, { row, t, busy: false, error: null, onChange: async () => {}, ...extra }));
  const pressedMode = html => html.match(/<button[^>]*aria-pressed="true"[^>]*>([^<]*)<\/button>/)?.[1] ?? null;
  const hint = "The connection to this broker can only read today. Orders also need a trading permission and a scheduled run.";
  for (const [targetId, over, pressed] of [["longbridge/hk", { observation_role: "paused" }, "Paused"], ["longbridge/sg", { observation_role: "snapshot_only" }, "Read-only"],
    ["schwab/live", { observation_role: "active" }, "Trade"], ["schwab/unconfigured", { observation_role: null }, "Paused"]]) {
    const html = modeHtml(switchRow(targetId, over));
    assert.ok(html.includes('role="group"') && html.includes(`data-switch-target="${targetId}"`));
    assert.deepEqual([...html.matchAll(/<button[^>]*data-mode[^>]*>([^<]*)</g)].map(match => match[1]), ["Read-only", "Paused", "Trade"], `${targetId} has exactly three mode buttons`);
    assert.equal(pressedMode(html), pressed, `${targetId} marks its current mode`);
    assert.equal((html.match(/aria-pressed="false"/g) ?? []).length, 2);
    assert.doesNotMatch(html.split("<dialog")[0], /disabled=""/, "every mode stays clickable");
    assert.equal(html.includes(hint), targetId.startsWith("longbridge/"), "only LongBridge carries its read-only hint");
  }
  const archived = modeHtml(switchRow("ibkr/archived", { observation_role: "archived", runtime_enabled: false }));
  assert.ok(archived.includes("Archived. The account can only be looked at.") && !archived.includes('role="group"'), "an archived account has no mode buttons");
  const pilotMode = modeHtml(switchRow("ibkr/pilot", { observation_role: "paused", pilot_stop: { halted: true, reason: "paused", stop_revision: 3 } }));
  assert.ok(!pilotMode.includes(">Trade<") && pilotMode.includes(">Paused<"), "a pilot account can be stopped here, never started");
  const readOnly = modeHtml(switchRow("schwab/live", { observation_role: "active" }), { onChange: undefined });
  assert.ok(!readOnly.includes('role="group"') && plain(readOnly).includes("Trade. The system may place orders") && readOnly.includes("This cannot be changed here right now."));
  assert.equal((modeHtml(switchRow("schwab/live", { observation_role: "active" }), { busy: true }).split("<dialog")[0].match(/disabled=""/g) ?? []).length, 3, "nothing can be pressed while a change is saved or read back");
  assert.doesNotMatch(accountDrawer(switchRow("longbridge/paper", { account_ref: "paper", observation_role: "paused" }), { mode: { busy: false, error: null, onChange: async () => {} } }), /mrd-mode|role="group"/, "a PAPER account has no trading mode");

  // Enabling active on LongBridge must not promise orders that read-only OAuth2 cannot place.
  const longBridgeEn = enableConfirmDescription("longbridge");
  assert.ok(
    longBridgeEn.includes("will not submit live orders")
      && longBridgeEn.includes("trading authorisation")
      && longBridgeEn.includes("/run")
      && !longBridgeEn.includes("resume automated trading"),
    "LongBridge live-enable confirmation honestly requires trading authorisation and /run scheduling",
  );
  {
    const body = enableConfirmDescription("schwab");
    assert.ok(
      body.includes("resume automated trading") && !body.includes("will not submit live orders"),
      "non-LongBridge live-enable confirmation keeps the normal trading copy",
    );
  }

  // Click the actual Trade button of each account. The confirmation must open with the
  // account's own platform copy, and the switch must not fire until confirmation.
  {
    const interactionBundle = await require("esbuild").build({
      stdin: {
        resolveDir: join(frontend, "src"),
        loader: "tsx",
        contents: `export { AccountMode } from "./desk/home/AccountMode";`,
      },
      bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent",
      loader: { ".css": "empty" }, write: false,
      external: ["react", "react/jsx-runtime", "react-dom", "react-dom/server"],
      plugins: [{
        name: "drawer-interaction-shim",
        setup(build) {
          build.onResolve({ filter: /^\.\/Drawer$/ }, () => ({ path: "drawer-shim", namespace: "drawer-shim" }));
          build.onLoad({ filter: /.*/, namespace: "drawer-shim" }, () => ({
            loader: "jsx",
            contents: `
              import { createElement as h } from "react";
              export function Drawer({ children }) { return h("div", { "data-drawer": "true" }, children); }
              export function ConfirmDialog(props) {
                globalThis.__drawerConfirm = props;
                if (!props.open) return null;
                return h("div", { "data-confirm": "true" },
                  h("h3", null, props.title),
                  h("p", null, props.body),
                  h("button", { "data-confirm-action": "cancel", onClick: props.onCancel }, props.cancelLabel),
                  h("button", { "data-confirm-action": "confirm", disabled: props.confirmDisabled, onClick: props.onConfirm }, props.confirmLabel));
              }
            `,
          }));
        },
      }],
    });
    const interaction = { exports: {} };
    new Function("require", "module", "exports", interactionBundle.outputFiles[0].text)(require, interaction, interaction.exports);
    const InteractiveMode = interaction.exports.AccountMode;
    const React = require("react");
    const realUseState = React.useState;
    const realUseEffect = React.useEffect;
    const Fragment = Symbol.for("react.fragment");
    let hookStates = [];
    let hookIndex = 0;
    let rerender = () => {};
    let current = null;
    const renderChildren = children => {
      if (children === null || children === undefined || typeof children === "boolean") return [];
      const list = Array.isArray(children) ? children : [children];
      return list.flatMap(child => {
        const rendered = renderNode(child);
        return rendered ? [rendered] : [];
      });
    };
    const renderNode = node => {
      if (node === null || node === undefined || typeof node === "boolean") return null;
      if (typeof node === "string" || typeof node === "number") {
        return { type: "#text", props: {}, text: String(node), children: [] };
      }
      if (Array.isArray(node)) {
        return { type: "#fragment", props: {}, children: renderChildren(node) };
      }
      if (node.type === Fragment) return renderNode(node.props?.children);
      if (typeof node.type === "function") return renderNode(node.type(node.props || {}));
      return {
        type: node.type,
        props: node.props || {},
        children: renderChildren(node.props?.children),
      };
    };
    const findNode = (node, predicate) => {
      if (!node) return null;
      if (predicate(node)) return node;
      for (const child of node.children ?? []) {
        const hit = findNode(child, predicate);
        if (hit) return hit;
      }
      return null;
    };
    const nodeText = node => node.type === "#text"
      ? node.text
      : (node.children ?? []).map(nodeText).join("");
    const renderTree = element => renderNode(element);
    const openMode = (row, onChange) => {
      hookStates = [];
      const draw = () => {
        hookIndex = 0;
        globalThis.__drawerConfirm = null;
        current = renderTree(h(InteractiveMode, { row, t, busy: false, error: null, onChange }));
      };
      rerender = draw;
      draw();
      return current;
    };
    React.useState = initial => {
      const index = hookIndex++;
      if (!(index in hookStates)) hookStates[index] = typeof initial === "function" ? initial() : initial;
      return [hookStates[index], next => {
        const value = typeof next === "function" ? next(hookStates[index]) : next;
        if (Object.is(value, hookStates[index])) return;
        hookStates[index] = value;
        rerender();
      }];
    };
    React.useEffect = () => {};
    try {
      const book = [
        switchRow("longbridge/hk", { platform: "longbridge", account_ref: "hk", observation_role: "paused" }),
        switchRow("longbridge/sg", { platform: "longbridge", account_ref: "sg", observation_role: "snapshot_only" }),
        switchRow("schwab/live", { platform: "schwab", account_ref: "live", observation_role: "paused" }),
        switchRow("schwab/unconfigured", { platform: "schwab", account_ref: "unconfigured", observation_role: null }),
      ];
      {
        const trade = "Trade";
        const expected = {
          "longbridge/hk": {
            title: "managed status",
            body: "will not submit live orders",
            forbidden: "resume automated trading",
          },
          "longbridge/sg": {
            title: "managed status",
            body: "will not submit live orders",
            forbidden: "resume automated trading",
          },
          "schwab/live": {
            title: "live trading",
            body: "resume automated trading",
            forbidden: "will not submit live orders",
          },
          "schwab/unconfigured": {
            title: "live trading",
            body: "resume automated trading",
            forbidden: "will not submit live orders",
          },
        };
        for (const targetId of Object.keys(expected)) {
          const calls = [];
          const row = openMode(book.find(item => item.target_id === targetId), async (target, role) => { calls.push([target, role]); });
          const tradeButton = findNode(row, node => node.type === "button" && nodeText(node) === trade);
          assert.ok(tradeButton, `${targetId} renders a clickable trade button`);
          assert.equal(tradeButton.props.disabled, false, `${targetId} trade button is enabled`);
          tradeButton.props.onClick();
          const confirm = globalThis.__drawerConfirm;
          assert.ok(confirm?.open, `clicking trade on ${targetId} opens the confirmation`);
          assert.ok(confirm.title.includes(expected[targetId].title), `${targetId} title uses its own platform copy`);
          assert.ok(confirm.body.includes(expected[targetId].body), `${targetId} body uses its own platform copy`);
          assert.equal(confirm.body.includes(expected[targetId].forbidden), false,
            `${targetId} does not borrow another platform's copy`);
          assert.deepEqual(calls, [], `${targetId} does not toggle before confirmation`);
          const confirmButton = findNode(current, node => node.props?.["data-confirm-action"] === "confirm");
          assert.ok(confirmButton, `${targetId} confirmation has a confirm button`);
          confirmButton.props.onClick();
          assert.deepEqual(calls, [[targetId, "active"]], `${targetId} confirms to active`);
          assert.equal(globalThis.__drawerConfirm?.open, false, `${targetId} closes the confirmation after enabling`);
        }
      }
    } finally {
      React.useState = realUseState;
      React.useEffect = realUseEffect;
      globalThis.__drawerConfirm = undefined;
    }
  }

  // Activity: a weekend shows the next US open, unchecked differences say so, and the list uses the run tape and
  // the last notification with no sample marker.
  const weekendProps = {
    ribbon: {
      ...JSON.parse(readFileSync(new URL("./fixtures/desk/n1-ribbon.ok.json", import.meta.url), "utf8")),
      sessions: [{ market: "US", state: "closed", open_utc: null, close_utc: null, next_change_at: "2026-12-07T14:30:00Z", holiday: null }],
      next_run: { status: "unknown", reason: "source_unavailable", observed_at: null, coverage: { state: "unavailable", included: 0, total: null, reasons: ["source_unavailable"] } },
      tape: {
        status: "known",
        value: [{ id: "ibkr/live#r1", at: "2026-12-05T15:00:00Z", target_id: "ibkr/live", label: "IBKR", kind: "runtime_run", outcome: "no_op", outcome_detail: null, state: "done", source_business_date: "2026-12-05", source_timezone: "America/New_York" }],
        observed_at: "2026-12-05T15:05:00Z",
        coverage: { state: "complete", included: 1, total: 1, reasons: [] },
      },
    },
    totals: {
      ...JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8")).totals,
      runs_today: { status: "unknown", reason: "source_unavailable", observed_at: null, coverage: { state: "unavailable", included: 0, total: 1, reasons: ["source_unavailable"] } },
      config_drift: { status: "unknown", reason: "source_unavailable", observed_at: null, coverage: { state: "unavailable", included: 0, total: 1, reasons: ["source_unavailable"] } },
    },
    book: [{ ...sgdRow, target_id: "ibkr/live", platform: "ibkr", execution_mode: "live", runtime_enabled: true, scheduler_state: "enabled", account_ref: "U00000001" }],
    delivery: {
      ok: true, schema_version: "qsl.desk.alert_delivery.v1", generated_at: READ_AT,
      channel: { name: "QuantSentinel · Telegram", status: { status: "known", value: "ok", observed_at: READ_AT } },
      last_delivery: { at: "2026-12-06T23:00:00Z", outcome: "ok", recipients: 1 },
      digest: null,
    },
    nowIso: "2026-12-06T22:00:00Z",
    timeZone: "Asia/Shanghai",
  };
  {
    const untracked = { ...weekendProps, delivery: { source: { read_status: "not_connected", items: [] }, last_delivery: null, digest: null } };
    assert.match(plain(activity(untracked)), /Notifications Not tracked/);
    const ribbon = { ...untracked.ribbon, tape: { ...untracked.ribbon.tape, value: [], coverage: { state: "complete", included: 0, total: 0, reasons: [] } } };
    assert.match(plain(activity({ ...untracked, ribbon })), /Not tracked.*No recent runs or notifications yet/);
    assert.match(plain(activity({ ...untracked, ribbon: null })), /The run list could not be read/, "a failed read is not an empty list");
  }
  const weekend = activity(weekendProps);
  assert.match(plain(weekend), /Next run Market closed, opens Dec 7, 22:30.*Notifications Last one sent.*Settings that differ from the broker Not checked.*QuantSentinel · Telegram: notification sent.*IBKR U00000001: Checked, nothing to do/);
  assert.doesNotMatch(weekend, /Sample data|data-sample/);
}

console.log("console_desk_drawers_validation: PASS (calendar merge, login tokens, safe links, accounts, trading mode, to-do, loss setting, activity; synthetic only)");

// Desk (Meridian) acceptance for the credential calendar and the single page's drawers: the calendar
// merge, its rendering in the credentials drawer, safe links, and the account, approvals, settings and
// risk drawers. Synthetic fixtures only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  calendarState, credentialItemsFromCalendar, effectiveCredentialItems, renewalLine, renewalHidesControls,
} from "../web/strategy-switch-console/frontend/src/desk/home/calendar.ts";
import { overviewProjection } from "../web/strategy-switch-console/application/desk/overview.js";
import { deskTranslator } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";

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
      export { AccountDrawer, ApprovalsDrawer, decisionIdOf, CredentialsDrawer, enableConfirmDescription, RiskChangeDrawer, RunDrawer, SettingsDrawer, safeHttpsUrl, safeInternalRoute } from "./desk/home/Drawers";
      export { AccountsList } from "./desk/home/AccountsList";
      export { accountIdentifier, accountName, adjustTotalsForRetiredUnobserved, attentionCredentials, observedDrawdownPercent, rangeStart, readRiskSettings, resolvedFleetMode, unreadCredentials, windowCurve } from "./desk/home/model";
      export { isPlatformRetired } from "../../platform_adapters.js";
      export { RiskCard, TokensCard } from "./desk/home/SideCards";
      export { Drawer } from "./desk/home/Drawer";
      export { Hero } from "./desk/home/Hero";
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
const { AccountDrawer, AccountsList, ApprovalsDrawer, decisionIdOf, CredentialsDrawer, enableConfirmDescription, RiskChangeDrawer, RunDrawer, SettingsDrawer, safeHttpsUrl, safeInternalRoute, accountIdentifier, accountName, adjustTotalsForRetiredUnobserved, attentionCredentials, observedDrawdownPercent, rangeStart, readRiskSettings, resolvedFleetMode, unreadCredentials, windowCurve, isPlatformRetired, RiskCard, TokensCard, Drawer, Hero, TopBar, AuthPage } = desk.exports;
const render = element => renderToStaticMarkup(element);
const switchRowHtml = (html, target) => {
  const marker = `data-switch-target="${target}"`;
  const start = html.indexOf(marker);
  if (start < 0) return "";
  const next = html.indexOf('data-switch-target="', start + marker.length);
  return html.slice(start, next < 0 ? html.length : next);
};
const pressedModeLabel = row => row.match(/<button[^>]*aria-pressed="true"[^>]*>([^<]*)<\/button>/)?.[1] ?? null;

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
  assert.match(src("home/AccountsList.tsx"), /credDays < 0 \|\| credential\.phase === "expired" \? \(zh \? "令牌已过期" : "Token expired"\)/, "an expired token reads as expired; a token expiring later today (0 days) still reads as a countdown");
  assert.match(src("home/Hero.tsx"), /const dayAmount = day \? formatMoney\(day\.amount, currency,/, "the day change uses the headline currency");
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
  const calendar = { ...CALENDAR, platforms_supported: ["schwab", "firstrade", "ibkr", "longbridge", "binance", "newbroker"], platforms_present: ["newbroker"], counts: { ...counts, total: 1, unsupported: 1, brand_new_bucket: 0 }, records: [full] };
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
    { target_id: "binance/live", platform: "binance", platform_label: "Binance", account_ref: "live", account_suffix: "Binance", expectedId: "Live", expectedName: "Binance Live" },
  ];
  for (const row of syntheticRows) {
    for (const lang of ["zh", "en"]) {
      assert.equal(accountIdentifier(row, lang), row.expectedId, `${row.target_id} (${lang}) identifier`);
      assert.equal(accountName(row, lang), row.expectedName, `${row.target_id} (${lang}) display name`);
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
  assert.ok(render(h(RunDrawer, { open: true, ribbon: { ...completeFleet, next_run: unknownMode }, totals: null, accounts: [], alerts: null, logs: null, language: "en", timeZone: "Asia/Shanghai", onClose: () => {} })).includes("live"));
  assert.ok(render(h(RunDrawer, { open: true, ribbon: { ...partialFleet, next_run: unknownMode }, totals: null, accounts: [], alerts: null, logs: null, language: "en", timeZone: "Asia/Shanghai", onClose: () => {} })).includes("Unknown"));

  // TokensCard & AccountDrawer: unread credentials never claim "nothing needs attention"; unobserved execution_mode stays unknown.
  const unreadItem = {
    id: "cred_ibkr_flex_live_a1", platform: "ibkr", label: "IBKR Flex", kind: "flex_token",
    expiry: { status: "unknown", reason: "never_read" }, limit_days: 365, phase: "unknown", requires_action: false,
    rotation: { supported: false, route: null }, runbook: null, last_rotated_at: null,
    calendar: { phase: "unknown", applicability: "applicable", evidence_source: "unobserved", days_remaining: null },
  };
  assert.equal(unreadCredentials([unreadItem]).length, 1);
  const zhCard = render(h(TokensCard, { items: [unreadItem], readAt: READ_AT, language: "zh", onOpen: () => {} }));
  assert.ok(zhCard.includes("1 个状态未读取") && !zhCard.includes("都不需要处理"));
  const unobsRow = {
    ...JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8")).book.value[0],
    platform: "ibkr", platform_label: "IBKR", account_ref: "U00000001", account_suffix: "0001",
    mode: { status: "unknown", reason: "not_supported" }, execution_mode: "live",
  };
  const drawerHtml = render(h(AccountDrawer, { open: true, row: unobsRow, credentials: [unreadItem], readAt: READ_AT, language: "zh", timeZone: "Asia/Shanghai", onClose: () => {}, onOpenCred: () => {} }));
  assert.ok(drawerHtml.includes("IBKR U00000001") && drawerHtml.includes("状态未读取") && !drawerHtml.includes("<dd>实盘</dd>"), "unobserved execution_mode is not presented as known mode");

  // Retired platform adapter metadata, unified USD conversion in AccountsList/AccountDrawer, and live SettingsDrawer readback.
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
  const listHtml = render(h(AccountsList, {
    book: [sgdRow],
    credentials: [],
    credentialsReadAt: READ_AT,
    hideAmounts: false,
    language: "zh",
    usdRates,
    onOpen: () => {},
  }));
  assert.ok(listHtml.includes("$300") && !listHtml.includes("≈ $300") && listHtml.includes("SGD 390"), "non-USD account displays clean unified USD primary with native subtitle");
  const rolesListHtml = render(h(AccountsList, {
    book: [
      { ...sgdRow, target_id: "ibkr/u1", platform: "ibkr", execution_mode: "live", runtime_enabled: true, scheduler_state: "enabled", account_ref: "U1" },
      { ...sgdRow, target_id: "schwab/live", platform: "schwab", execution_mode: "live", runtime_enabled: true, scheduler_state: "enabled", account_ref: "live", broker_account_type: "cash" },
      { ...sgdRow, target_id: "longbridge/paper", platform: "longbridge", execution_mode: "paper", runtime_enabled: false, scheduler_state: "paused", account_ref: "paper" },
      { ...sgdRow, target_id: "longbridge/sg", platform: "longbridge", execution_mode: "live", runtime_enabled: false, scheduler_state: "not_applicable", account_ref: "sg" },
      { ...sgdRow, target_id: "longbridge/hk", platform: "longbridge", execution_mode: "paper", mode: { status: "known", value: "paper" }, runtime_enabled: false, scheduler_state: "not_applicable", account_ref: "hk" },
    ],
    credentials: [],
    credentialsReadAt: READ_AT,
    tiers: {},
    language: "zh",
    hideAmounts: false,
    usdRates,
    onOpen: () => {},
  }));
  assert.ok(
    rolesListHtml.includes('data-role="paper">模拟账户</span>')
      && rolesListHtml.includes('data-role="cash">现金</span>')
      && rolesListHtml.includes("实盘运行")
      && !rolesListHtml.includes("量化托管")
      && !rolesListHtml.includes("只读观测")
      && !rolesListHtml.includes("只看不下单")
      && !rolesListHtml.includes("可下单"),
    "AccountsList highlights only paper accounts and API-reported cash/margin types without redundant role badges",
  );
  const hkRowStart = rolesListHtml.indexOf('data-target="longbridge/hk"');
  assert.ok(hkRowStart >= 0, "longbridge/hk row is rendered");
  const nextRowStart = rolesListHtml.indexOf("data-target=", hkRowStart + 1);
  const hkRowSlice = rolesListHtml.slice(hkRowStart, nextRowStart >= 0 ? nextRowStart : undefined);
  assert.ok(
    !hkRowSlice.includes('data-role="paper"') && hkRowSlice.includes("只读快照"),
    "live observe-only HK account running dry-run/paper execution mode never renders paper badge",
  );
  const maskedListHtml = render(h(AccountsList, {
    book: [sgdRow],
    credentials: [],
    credentialsReadAt: READ_AT,
    tiers: {},
    language: "zh",
    hideAmounts: true,
    usdRates,
    onOpen: () => {},
  }));
  assert.ok(maskedListHtml.includes("••••") && !maskedListHtml.includes("SGD 390") && !maskedListHtml.includes("$300"), "masked AccountsList omits native amount from both text and title tooltip");
  const sgdDrawerHtml = render(h(AccountDrawer, {
    open: true,
    row: { ...sgdRow, runtime_enabled: false, scheduler_state: "not_applicable" },
    credentials: [],
    readAt: READ_AT,
    language: "zh",
    timeZone: "Asia/Shanghai",
    usdRates,
    onClose: () => {},
    onOpenCred: () => {},
  }));
  assert.ok(
    sgdDrawerHtml.includes("≈ $300")
      && sgdDrawerHtml.includes("SGD 390")
      && sgdDrawerHtml.includes("只读快照")
      && !sgdDrawerHtml.includes("只读观测")
      && !sgdDrawerHtml.includes("只看不下单")
      && !sgdDrawerHtml.includes("可下单"),
    "AccountDrawer displays unified USD equivalent and concise snapshot-only copy without redundant role badge",
  );
  const managedDrawerHtml = render(h(AccountDrawer, {
    open: true,
    row: { ...sgdRow, target_id: "schwab/live", platform: "schwab", execution_mode: "live", runtime_enabled: true, scheduler_state: "enabled", account_ref: "live", broker_account_type: "margin" },
    credentials: [],
    readAt: READ_AT,
    language: "zh",
    timeZone: "Asia/Shanghai",
    usdRates,
    onClose: () => {},
    onOpenCred: () => {},
  }));
  assert.ok(
    managedDrawerHtml.includes("实盘运行")
      && managedDrawerHtml.includes("保证金")
      && !managedDrawerHtml.includes("量化托管")
      && !managedDrawerHtml.includes("可下单"),
    "AccountDrawer displays live status and API-reported margin badge without redundant managed badge",
  );
  const liveSettingsHtml = render(h(SettingsDrawer, {
    open: true,
    language: "zh",
    theme: "light",
    masked: false,
    approvals: 2,
    onOpenApprovals: () => {},
    onOpenCred: () => {},
    onLanguage: () => {},
    onTheme: () => {},
    onClose: () => {},
    liveSettings: {
      selectedTarget: null,
      book: [{ ...sgdRow, runtime_enabled: false }],
      settingsByTarget: {
        "longbridge/sg": {
          reservedCashFloor: { status: "known", value: "500" },
          reservedCashRatio: { status: "known", value: "0.05" },
          brokerEnvironment: { status: "known", value: "live" },
          strategyProfile: { status: "unknown" },
        },
      },
    },
  }));
  assert.ok(
    liveSettingsHtml.includes("5%")
      && liveSettingsHtml.includes("$500")
      && liveSettingsHtml.includes("只读")
      && liveSettingsHtml.includes("登录令牌")
      && liveSettingsHtml.includes('class="mrd-v5count">2</b>'),
    "SettingsDrawer renders live read-only values, Login tokens entry, and numeric approval badge",
  );
  const zeroSettingsHtml = render(h(SettingsDrawer, {
    open: true, language: "zh", theme: "light", masked: false, approvals: 0,
    onOpenApprovals: () => {}, onLanguage: () => {}, onTheme: () => {}, onClose: () => {},
  }));
  assert.ok(zeroSettingsHtml.includes('class="mrd-v5count-muted">0</span>'), "SettingsDrawer renders muted 0 badge when no approvals are pending");
  const topBarZero = render(h(TopBar, {
    t: k => k, language: "zh", approvals: 0, onOpenApprovals: () => {}, onOpenSettings: () => {},
  }));
  assert.ok(topBarZero.includes('data-top="approvals" data-empty="true"') && !topBarZero.includes("mrd-v5geardot"), "TopBar marks empty approvals button and omits gear dot when approvals === 0");
  const topBarPending = render(h(TopBar, {
    t: k => k, language: "zh", approvals: 2, onOpenApprovals: () => {}, onOpenSettings: () => {},
  }));
  assert.ok(!topBarPending.includes('data-empty="true"') && topBarPending.includes("mrd-v5geardot"), "TopBar shows gear dot only when pending approvals > 0");
  const missingDayHero = render(h(Hero, {
    book: [sgdRow], selected: null, onSelect: () => {},
    totals: { ...JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8")).totals, day_change: null },
    reportingCurrency: "USD", freshness: { data_status: "ready", age_seconds: 60 },
    range: "1Y", onRange: () => {}, selectedBenchmarks: [], onToggleBenchmark: () => {},
    lines: [], yearPct: -0.0001, hideAmounts: false, language: "zh", menuOpen: false,
  }));
  assert.ok(missingDayHero.includes('class="mrd-v5unk">—</b>') && !missingDayHero.includes("−0.00%"), "Hero uses neutral mrd-v5unk for missing day_change and normalizes -0.00% to 0.00%");
  const runBreakdownHtml = render(h(RunDrawer, {
    open: true,
    ribbon: null,
    totals: {
      ...JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8")).totals,
      runs_today: { status: "partial", value: { done: 3, expected: null, pending: null, source_business_date: "2026-12-06", source_timezone: "America/New_York" }, observed_at: READ_AT, coverage: { state: "partial", included: 1, total: 2, reasons: ["not_supported"] } },
    },
    accounts: [
      { ...sgdRow, target_id: "ibkr/u0", platform: "ibkr", execution_mode: "live", runtime_enabled: true, scheduler_state: "enabled", account_ref: "U00000000" },
      { ...sgdRow, target_id: "longbridge/sg", platform: "longbridge", execution_mode: "live", runtime_enabled: false, scheduler_state: "not_applicable", account_ref: "sg" },
      { ...sgdRow, target_id: "longbridge/paper", platform: "longbridge", execution_mode: "paper", runtime_enabled: false, scheduler_state: "paused", account_ref: "paper" },
    ],
    alerts: null,
    logs: null,
    language: "zh",
    timeZone: "Asia/Shanghai",
    onClose: () => {},
  }));
  assert.ok(
    runBreakdownHtml.includes("3（2 实盘 · 1 模拟）")
      && runBreakdownHtml.includes("1 量化托管 · 1 只读观测 · 1 模拟")
      && runBreakdownHtml.includes('data-read="partial">已观测 3 次（部分覆盖）</dd>'),
    "RunDrawer reconciles live vs paper account counts and explicitly qualifies partial runs_today count",
  );
  const runStaleHtml = render(h(RunDrawer, {
    open: true,
    ribbon: null,
    totals: {
      ...JSON.parse(readFileSync(new URL("./fixtures/desk/n1-overview.ok.json", import.meta.url), "utf8")).totals,
      runs_today: { status: "stale", value: { done: 4, expected: null, pending: null, source_business_date: "2026-12-05", source_timezone: "America/New_York" }, observed_at: READ_AT, age_seconds: 90000, coverage: { state: "complete", included: 2, total: 2, reasons: [] } },
    },
    accounts: [],
    alerts: null,
    logs: null,
    language: "zh",
    timeZone: "Asia/Shanghai",
    onClose: () => {},
  }));
  assert.ok(!runStaleHtml.includes("已观测 4 次") && !runStaleHtml.includes("4 次"), "RunDrawer does not present stale earlier-day runs_today as today's count");
  const quietTokensHtml = render(h(TokensCard, { items: [], readAt: READ_AT, language: "zh", onOpen: () => {} }));
  assert.equal(quietTokensHtml, "", "TokensCard hides itself on the home page when all credentials are healthy");
  const maskedSettingsHtml = render(h(SettingsDrawer, {
    open: true,
    language: "zh",
    theme: "light",
    masked: true,
    onLanguage: () => {},
    onTheme: () => {},
    onClose: () => {},
    liveSettings: {
      selectedTarget: null,
      book: [unobsRow],
      settingsByTarget: {
        [unobsRow.target_id]: {
          reservedCashFloor: { status: "known", value: "500" },
          reservedCashRatio: { status: "unknown" },
          brokerEnvironment: { status: "unknown" },
          strategyProfile: { status: "unknown" },
        },
      },
    },
  }));
  assert.ok(maskedSettingsHtml.includes("••••") && !maskedSettingsHtml.includes("$500"), "SettingsDrawer masks reservedCashFloor when masked=true");
  assert.ok(maskedSettingsHtml.includes("状态未读取") && !maskedSettingsHtml.includes("只读 / 已暂停"), "unobserved switch state renders unknown instead of paused/read-only");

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

  // 1W range slicing, observed drawdown meter, and auto-renewing platform_metadata suppression.
  assert.equal(rangeStart("1W", "2026-12-06"), "2026-11-29");
  const sliced1W = windowCurve({
    dates: ["2026-11-18", "2026-11-25", "2026-12-01", "2026-12-06"],
    portfolio_indexed: ["100", "102", "101", "100.5"],
  }, "1W");
  assert.deepEqual(sliced1W.dates, ["2026-12-01", "2026-12-06"]);
  assert.equal(Number(observedDrawdownPercent(["100", "105", "99.75"]).toFixed(2)), 5);
  const riskObsHtml = render(h(RiskCard, {
    book: [sgdRow], selected: null, tiers: {}, gateOpen: true,
    totals: { drawdown: null }, observedDrawdownPct: 0.42, language: "zh", onPick: () => {},
  }));
  assert.ok(riskObsHtml.includes("观察回撤 0.42%") && !riskObsHtml.includes("已用未知"), "RiskCard shows observed drawdown when 1Y TWR drawdown is unavailable");

  const adjustedTotals = adjustTotalsForRetiredUnobserved(
    { coverage: { included: 2, total: 3 }, observed_live: { included: 1, eligible: 2 } },
    [
      sgdRow,
      { ...sgdRow, target_id: "binance/spot", platform: "binance", execution_mode: "live", nav: { status: "unknown" } },
      { ...sgdRow, target_id: "binance/paper", platform: "binance", execution_mode: "paper", nav: { status: "unknown" } },
    ],
    isPlatformRetired,
  );
  assert.deepEqual(adjustedTotals.coverage, { included: 2, total: 2 }, "retired unobserved live row excluded from Hero coverage total");
  assert.deepEqual(adjustedTotals.observed_live, { included: 1, eligible: 1 }, "retired unobserved live row excluded from observed_live eligible");
  const alreadyExcludedTotals = adjustTotalsForRetiredUnobserved(
    { coverage: { included: 2, total: 2 }, observed_live: { included: 1, eligible: 1 } },
    [
      sgdRow,
      { ...sgdRow, target_id: "binance/spot", platform: "binance", execution_mode: "live", nav: { status: "unknown" } },
      { ...sgdRow, target_id: "binance/paper", platform: "binance", execution_mode: "paper", nav: { status: "unknown" } },
    ],
    isPlatformRetired,
  );
  assert.deepEqual(alreadyExcludedTotals.coverage, { included: 2, total: 2 }, "does not double-subtract if backend already excludes retired row");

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

  // Internal rotation route button renders on CredentialsDrawer only for safe same-origin paths.
  assert.equal(safeInternalRoute("/?page=health#credential-rotation"), "/?page=health#credential-rotation");
  assert.equal(safeInternalRoute("//evil.example/x"), null);
  assert.equal(safeInternalRoute("/\\evil.example/x"), null);
  assert.equal(safeInternalRoute("/a\\b"), null);
  assert.equal(safeInternalRoute("javascript:alert(1)"), null);
  assert.equal(safeInternalRoute("https://evil.example/"), null);
  const flexRotateHtml = render(h(CredentialsDrawer, {
    open: true,
    items: [{
      id: "cred_ibkr_flex_live_a1", platform: "ibkr", label: "IBKR Flex", kind: "flex_token",
      expiry: { status: "known", at: at(281), source: "operator_provided" }, limit_days: 365, phase: "not_due", requires_action: false,
      rotation: { supported: true, route: "/?page=health#credential-rotation" }, runbook: null, last_rotated_at: null,
    }],
    readAt: READ_AT, language: "zh", timeZone: "Asia/Shanghai", onClose: () => {},
  }));
  assert.ok(
    !flexRotateHtml.includes('href="/?page=health#credential-rotation"')
      && flexRotateHtml.includes("<button")
      && flexRotateHtml.includes("更新令牌"),
    "CredentialsDrawer renders native Update token button without jumping to legacy ?page=health",
  );

  // SettingsDrawer honors observation_role=paused and snapshot_only and exposes the 3-mode switch controls.
  const pausedSwitchHtml = render(h(SettingsDrawer, {
    open: true,
    language: "zh",
    theme: "light",
    masked: false,
    onLanguage: () => {},
    onTheme: () => {},
    onClose: () => {},
    onToggleSwitch: async () => {},
    liveSettings: {
      selectedTarget: null,
      book: [
        { ...sgdRow, target_id: "ibkr/a1", observation_role: "paused", runtime_enabled: true },
        { ...sgdRow, target_id: "binance/spot", platform: "binance", observation_role: "snapshot_only", runtime_enabled: true },
        { ...sgdRow, target_id: "firstrade/live", observation_role: "active", runtime_enabled: true },
      ],
      settingsByTarget: {},
    },
  }));
  assert.ok(
    pausedSwitchHtml.includes("1 托管开启 · 2 只读/暂停")
      && pausedSwitchHtml.includes('data-testid="trading-switch-list"')
      && pausedSwitchHtml.includes("仅快照（只读）")
      && pausedSwitchHtml.includes(">只读</button>")
      && pausedSwitchHtml.includes(">暂停</button>")
      && pausedSwitchHtml.includes(">交易</button>"),
    "SettingsDrawer counts observation_role=paused and snapshot_only accurately and renders all three switch modes",
  );

  // Every live non-archived row owns a 3-mode switch group; archived rows stay read-only and paper rows are absent.
  const switchRow = (targetId, over = {}) => ({ ...sgdRow, target_id: targetId, runtime_enabled: true, ...over });
  const switchBook = [
    switchRow("longbridge/hk", { platform: "longbridge", account_ref: "hk", observation_role: "paused" }),
    switchRow("longbridge/sg", { platform: "longbridge", account_ref: "sg", observation_role: "snapshot_only" }),
    switchRow("schwab/live", { platform: "schwab", account_ref: "live", observation_role: "active" }),
    switchRow("schwab/unconfigured", { platform: "schwab", account_ref: "unconfigured", observation_role: null }),
    switchRow("ibkr/archived", { platform: "ibkr", account_ref: "archived", observation_role: "archived", runtime_enabled: false }),
    switchRow("longbridge/paper", { platform: "longbridge", account_ref: "paper", observation_role: "paused", runtime_enabled: false }),
  ];
  for (const language of ["zh", "en"]) {
    const copy = language === "zh"
      ? {
          labels: ["只读", "暂停", "交易"],
          byRole: { snapshot_only: "只读", paused: "暂停", active: "交易" },
          hint: "当前只读授权，启用实盘前需切换交易授权与调度",
          archived: "已归档（只读）",
          paper: "LongBridge Paper",
        }
      : {
          labels: ["Read-only", "Paused", "Trade"],
          byRole: { snapshot_only: "Read-only", paused: "Paused", active: "Trade" },
          hint: "Read-only authorisation today; live orders also need trading auth and a /run scheduler",
          archived: "Archived (read-only)",
          paper: "LongBridge Paper",
        };
    const html = render(h(SettingsDrawer, {
      open: true,
      language,
      theme: "light",
      masked: false,
      onLanguage: () => {},
      onTheme: () => {},
      onClose: () => {},
      onToggleSwitch: async () => {},
      liveSettings: { selectedTarget: null, book: switchBook, settingsByTarget: {} },
    }));
    assert.ok(html.includes('data-testid="trading-switch-list"'), `${language}: trading switch list renders`);
    for (const [targetId, role] of [["longbridge/hk", "paused"], ["longbridge/sg", "snapshot_only"], ["schwab/live", "active"]]) {
      const row = switchRowHtml(html, targetId);
      assert.ok(row.includes('role="group"'), `${language}: ${targetId} renders a 3-mode group`);
      for (const label of copy.labels) {
        assert.ok(row.includes(`>${label}</button>`), `${language}: ${targetId} offers ${label}`);
      }
      assert.equal((row.match(/<button\b/g) ?? []).length, 3, `${language}: ${targetId} has exactly three mode buttons`);
      assert.equal(pressedModeLabel(row), copy.byRole[role], `${language}: ${targetId} marks its current mode ${role} active`);
      assert.equal((row.match(/aria-pressed="false"/g) ?? []).length, 2, `${language}: ${targetId} has two inactive modes`);
    }
    for (const targetId of ["longbridge/hk", "longbridge/sg"]) {
      const row = switchRowHtml(html, targetId);
      assert.ok(
        row.includes(copy.hint) && row.includes('data-testid="longbridge-readonly-hint"'),
        `${language}: ${targetId} shows the read-only OAuth2 hint on its own row`,
      );
    }
    const schwabRow = switchRowHtml(html, "schwab/live");
    assert.ok(
      !schwabRow.includes(copy.hint) && !schwabRow.includes('data-testid="longbridge-readonly-hint"'),
      `${language}: Schwab row does not borrow the LongBridge read-only hint`,
    );
    const unconfiguredRow = switchRowHtml(html, "schwab/unconfigured");
    assert.equal(pressedModeLabel(unconfiguredRow), copy.byRole.paused,
      `${language}: a null observation_role defaults to paused, matching the fail-closed runtime`);
    assert.ok(
      unconfiguredRow.includes(`>${copy.byRole.active}</button>`)
      && !unconfiguredRow.includes('disabled=""'),
      `${language}: the trade button on an unconfigured live account stays clickable`,
    );
    const archivedRow = switchRowHtml(html, "ibkr/archived");
    assert.ok(
      archivedRow.includes(copy.archived)
        && !archivedRow.includes("mrd-v5switch-modes")
        && !archivedRow.includes('role="group"'),
      `${language}: archived row stays read-only without mode buttons`,
    );
    assert.ok(
      !html.includes('data-switch-target="longbridge/paper"') && !html.includes(copy.paper),
      `${language}: paper row is excluded from the trading switch list`,
    );
  }

  // Enabling active on LongBridge must not promise orders that read-only OAuth2 cannot place.
  const longBridgeZh = enableConfirmDescription("longbridge", "zh");
  const longBridgeEn = enableConfirmDescription("longbridge", "en");
  assert.ok(
    longBridgeZh.includes("不会提交实盘订单")
      && longBridgeZh.includes("交易授权")
      && longBridgeZh.includes("/run")
      && !longBridgeZh.includes("自动下单")
      && longBridgeEn.includes("will not submit live orders")
      && longBridgeEn.includes("trading authorisation")
      && longBridgeEn.includes("/run")
      && !longBridgeEn.includes("resume automated trading"),
    "LongBridge live-enable confirmation honestly requires trading authorisation and /run scheduling in both languages",
  );
  for (const [language, expected, forbidden] of [
    ["zh", "自动下单", "/run"],
    ["en", "resume automated trading", "will not submit live orders"],
  ]) {
    const body = enableConfirmDescription("schwab", language);
    assert.ok(
      body.includes(expected) && !body.includes(forbidden),
      `${language}: non-LongBridge live-enable confirmation keeps the normal trading copy`,
    );
  }

  // Click the actual 交易 button on each row. The confirmation must open with the
  // row's own platform copy, and the switch must not fire until confirmation.
  {
    const interactionBundle = await require("esbuild").build({
      stdin: {
        resolveDir: join(frontend, "src"),
        loader: "tsx",
        contents: `export { SettingsDrawer } from "./desk/home/Drawers";`,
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
    const InteractiveSettingsDrawer = interaction.exports.SettingsDrawer;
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
    const openSettings = (language, book, onToggleSwitch) => {
      hookStates = [];
      const draw = () => {
        hookIndex = 0;
        globalThis.__drawerConfirm = null;
        current = renderTree(h(InteractiveSettingsDrawer, {
          open: true, language, theme: "light", onLanguage: () => {}, onTheme: () => {},
          onClose: () => {}, onToggleSwitch, liveSettings: { selectedTarget: null, book, settingsByTarget: {} },
        }));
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
      for (const language of ["zh", "en"]) {
        const trade = language === "zh" ? "交易" : "Trade";
        const expected = {
          "longbridge/hk": {
            title: language === "zh" ? "托管" : "managed status",
            body: language === "zh" ? "不会提交实盘订单" : "will not submit live orders",
            forbidden: language === "zh" ? "自动下单" : "resume automated trading",
          },
          "longbridge/sg": {
            title: language === "zh" ? "托管" : "managed status",
            body: language === "zh" ? "不会提交实盘订单" : "will not submit live orders",
            forbidden: language === "zh" ? "自动下单" : "resume automated trading",
          },
          "schwab/live": {
            title: language === "zh" ? "自动交易" : "live trading",
            body: language === "zh" ? "自动下单" : "resume automated trading",
            forbidden: language === "zh" ? "不会提交实盘订单" : "will not submit live orders",
          },
          "schwab/unconfigured": {
            title: language === "zh" ? "自动交易" : "live trading",
            body: language === "zh" ? "自动下单" : "resume automated trading",
            forbidden: language === "zh" ? "不会提交实盘订单" : "will not submit live orders",
          },
        };
        for (const targetId of Object.keys(expected)) {
          const calls = [];
          const tree = openSettings(language, book, async (target, role) => { calls.push([target, role]); });
          const row = findNode(tree, node => node.props?.["data-switch-target"] === targetId);
          assert.ok(row, `${language}: ${targetId} renders a switch row`);
          const tradeButton = findNode(row, node => node.type === "button" && nodeText(node) === trade);
          assert.ok(tradeButton, `${language}: ${targetId} renders a clickable trade button`);
          assert.equal(tradeButton.props.disabled, false, `${language}: ${targetId} trade button is enabled`);
          tradeButton.props.onClick();
          const confirm = globalThis.__drawerConfirm;
          assert.ok(confirm?.open, `${language}: clicking trade on ${targetId} opens the confirmation`);
          assert.ok(confirm.title.includes(expected[targetId].title), `${language}: ${targetId} title uses its own platform copy`);
          assert.ok(confirm.body.includes(expected[targetId].body), `${language}: ${targetId} body uses its own platform copy`);
          assert.equal(confirm.body.includes(expected[targetId].forbidden), false,
            `${language}: ${targetId} does not borrow another platform's copy`);
          assert.deepEqual(calls, [], `${language}: ${targetId} does not toggle before confirmation`);
          const confirmButton = findNode(current, node => node.props?.["data-confirm-action"] === "confirm");
          assert.ok(confirmButton, `${language}: ${targetId} confirmation has a confirm button`);
          confirmButton.props.onClick();
          assert.deepEqual(calls, [[targetId, "active"]], `${language}: ${targetId} confirms to active`);
          assert.equal(globalThis.__drawerConfirm?.open, false, `${language}: ${targetId} closes the confirmation after enabling`);
        }
      }
    } finally {
      React.useState = realUseState;
      React.useEffect = realUseEffect;
      globalThis.__drawerConfirm = undefined;
    }
  }

  // SettingsDrawer: unconnected placeholder rows (no-trade band, tax preference) are removed;
  // loaded settings with no custom cash reserve show "按策略默认"; switch summary uses unified role labels.
  const defaultCashSettingsHtml = render(h(SettingsDrawer, {
    open: true,
    language: "zh",
    theme: "light",
    masked: false,
    onLanguage: () => {},
    onTheme: () => {},
    onClose: () => {},
    liveSettings: {
      selectedTarget: null,
      book: [
        { ...sgdRow, target_id: "ibkr/live", platform: "ibkr", execution_mode: "live", mode: { status: "known", value: "live", observed_at: READ_AT }, runtime_enabled: true, scheduler_state: "enabled", account_ref: "U00000001" },
        { ...sgdRow, target_id: "longbridge/sg", platform: "longbridge", execution_mode: "live", mode: { status: "known", value: "live", observed_at: READ_AT }, runtime_enabled: false, scheduler_state: "not_applicable", account_ref: "sg" },
        { ...sgdRow, target_id: "longbridge/paper", platform: "longbridge", execution_mode: "paper", mode: { status: "known", value: "paper", observed_at: READ_AT }, runtime_enabled: false, scheduler_state: "paused", account_ref: "paper" },
      ],
      settingsByTarget: {
        "ibkr/live": { reservedCashFloor: { status: "unknown" }, reservedCashRatio: { status: "unknown" }, brokerEnvironment: { status: "known", value: "live" }, strategyProfile: { status: "unknown" } },
        "longbridge/sg": { reservedCashFloor: { status: "unknown" }, reservedCashRatio: { status: "unknown" }, brokerEnvironment: { status: "known", value: "live" }, strategyProfile: { status: "unknown" } },
        "longbridge/paper": { reservedCashFloor: { status: "unknown" }, reservedCashRatio: { status: "unknown" }, brokerEnvironment: { status: "known", value: "paper" }, strategyProfile: { status: "unknown" } },
      },
    },
  }));
  assert.ok(
    !defaultCashSettingsHtml.includes("不调仓范围")
      && !defaultCashSettingsHtml.includes("税务偏好")
      && defaultCashSettingsHtml.includes("按策略默认")
      && defaultCashSettingsHtml.includes("1 托管开启 · 1 只读/暂停 · 1 模拟"),
    "SettingsDrawer drops unconnected placeholders, shows strategy default for unconfigured cash reserve, and unifies switch labels",
  );

  // RunDrawer: weekend closed market shows next US open + Market closed, source_unavailable drift shows Not checked,
  // and live activity feed uses ribbon.tape + alertDelivery with zero sample markers.
  const weekendProps = {
    open: true,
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
    accounts: [{ ...sgdRow, target_id: "ibkr/live", platform: "ibkr", execution_mode: "live", runtime_enabled: true, scheduler_state: "enabled", account_ref: "U00000001" }],
    alerts: null,
    logs: null,
    alertDelivery: {
      ok: true, schema_version: "qsl.desk.alert_delivery.v1", generated_at: READ_AT,
      channel: { name: "QuantSentinel · Telegram", status: { status: "known", value: "ok", observed_at: READ_AT } },
      last_delivery: { at: "2026-12-06T23:00:00Z", outcome: "ok", recipients: 1 },
      digest: null,
    },
    nowIso: "2026-12-06T22:00:00Z",
    language: "zh",
    timeZone: "Asia/Shanghai",
    onClose: () => {},
  };
  for (const [language, message, empty, misleading] of [
    ["zh", "告警送达未跟踪", "近期暂无运行记录", "近期暂无运行或告警"],
    ["en", "Alert delivery not tracked", "No recent runs", "No recent runs or alerts"],
  ]) {
    const props = { ...weekendProps, language, alertDelivery: {
      source: { read_status: "not_connected", items: [] }, last_delivery: null, digest: null,
    } };
    assert.ok(render(h(RunDrawer, props)).includes(message));
    const ribbon = { ...props.ribbon, tape: { ...props.ribbon.tape, value: [],
      coverage: { state: "complete", included: 0, total: 0, reasons: [] } } };
    const html = render(h(RunDrawer, { ...props, ribbon }));
    assert.ok(html.includes(message) && html.includes(empty) && !html.includes(misleading));
  }
  const weekendRunHtml = render(h(RunDrawer, weekendProps));
  assert.ok(
    weekendRunHtml.includes("休市 · 下次开盘")
      && weekendRunHtml.includes("今日休市")
      && weekendRunHtml.includes("未核对")
      && weekendRunHtml.includes("无需调仓")
      && weekendRunHtml.includes("通知已发送")
      && !weekendRunHtml.includes("示例数据"),
    "RunDrawer renders weekend closed state, unchecked drift label, and live tape + delivery activity without sample markers",
  );
}

console.log("console_desk_drawers_validation: PASS (calendar merge, credential drawer cards, safe links, account/approvals/settings/risk drawers; synthetic only)");

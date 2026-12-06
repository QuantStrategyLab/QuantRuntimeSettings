// Desk (Meridian) P1 pages: access failures, credential
// reminder rules and the 403 wording. Pure modules + source checks; synthetic only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AccessError, HttpError } from "../web/strategy-switch-console/frontend/src/api/client.ts";
import { classifySessionFailure, deskAccess, isOpenSession } from "../web/strategy-switch-console/frontend/src/desk/shell/access.ts";
import {
  REMINDER_PHASES, credentialNeed, credentialNeeds, normalizeCredentialPhase, reminderCounts,
} from "../web/strategy-switch-console/frontend/src/desk/credentials/model.ts";
import { DESK_MESSAGES, deskTranslate } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";
import { deskRoute } from "../web/strategy-switch-console/frontend/src/desk/components/stateModel.ts";

const source = path => readFileSync(new URL(`../web/strategy-switch-console/frontend/src/desk/${path}`, import.meta.url), "utf8");
const en = (key, params) => deskTranslate("en", key, params);

// ------------------------------------------------------- 401 vs 403 vs network
const failures = [
  classifySessionFailure(new AccessError(401)),
  classifySessionFailure(new AccessError(403)),
  classifySessionFailure(new TypeError("Failed to fetch")),
];
assert.deepEqual(failures, ["unauthorized", "forbidden", "network"]);
assert.equal(new Set(failures).size, 3, "the three failures stay distinct");
assert.equal(classifySessionFailure({ status: 401 }), "unauthorized");
assert.equal(classifySessionFailure({ status: 403 }), "forbidden");
assert.equal(classifySessionFailure(new HttpError(500, null)), "network");
assert.equal(classifySessionFailure(null), "network");
assert.equal(classifySessionFailure(undefined), "network");

assert.equal(deskAccess({ state: "failed", failure: "unauthorized" }), "login");
assert.equal(deskAccess({ state: "failed", failure: "forbidden" }), "denied");
assert.equal(deskAccess({ state: "failed", failure: "network" }), "error");
assert.equal(deskAccess({ state: "failed" }), "error", "an unknown cause is a read failure, not a permission problem");

// --------------------------------------------------------------- fail closed
for (const session of [
  { state: "loading" },
  { state: "failed" },
  { state: "failed", failure: "network" },
  { state: "ready" },
  { state: "ready", result: {} },
  { state: "ready", result: { data: null } },
  { state: "ready", result: { data: "open" } },
  { state: "ready", result: { data: [] } },
  { state: "ready", result: { data: {} } },
  { state: "ready", result: { data: { authenticated: true } } },
  { state: "ready", result: { data: { allowed: true } } },
  { state: "ready", result: { data: { authenticated: true, allowed: "true" } } },
  { state: "ready", result: { data: { authenticated: 1, allowed: 1 } } },
  { state: "ready", result: { data: { authenticated: false, allowed: true } } },
  { state: "ready", result: { data: { authenticated: true, allowed: false } } },
]) {
  assert.notEqual(deskAccess(session), "open", JSON.stringify(session));
  assert.equal(isOpenSession(session), false, JSON.stringify(session));
}
assert.equal(deskAccess({ state: "ready", result: { data: { authenticated: true, allowed: true } } }), "open");
assert.equal(isOpenSession({ state: "ready", result: { data: { authenticated: true, allowed: true } } }), true);

// The page body is only reachable through the open gate; no early content branch.
const deskApp = source("DeskApp.tsx");
assert.match(deskApp, /access === "open" \? \(/);
assert.match(deskApp, /access === "loading" \?/);
assert.match(deskApp, /<HomePage api=\{api\}/, "the home page is the only page");
// Nesting-aware: the text between a branch's opening "(" and its matching ")".
const region = (text, opener) => {
  const start = text.indexOf(opener);
  assert.ok(start >= 0, `${opener} present`);
  let depth = 0;
  for (let index = start + opener.length - 1; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    if (text[index] === ")" && --depth === 0) return { start, body: text.slice(start, index + 1) };
  }
  assert.fail(`${opener} is never closed`);
};
const openBranch = region(deskApp, 'access === "open" ? (');
assert.ok(openBranch.body.includes("<HomePage"), "HomePage renders inside the access === open branch");
assert.equal(deskApp.slice(0, openBranch.start).includes("<HomePage"), false, "no HomePage before the open gate");
assert.equal(deskApp.slice(openBranch.start + openBranch.body.length).includes("<HomePage"), false, "no HomePage after the open gate (the loading and access-card branches never mount it)");
assert.equal((deskApp.match(/<HomePage\b/g) ?? []).length, 1, "HomePage is mounted exactly once");
assert.doesNotMatch(deskApp, /access !== "loading" \? \(\s*<HomePage/, "no inverse gate");


// ---------------------------------------------------- credential needs-you rules
const t = en;
const expiry = { status: "known", at: "2026-11-09T14:00:00Z", source: "manual" };
const item = (id, phase) => ({ id, label: `Credential ${id}`, phase, expiry });
const quiet = [item("c30", "30"), item("cunknown", "unknown"), item("cnotdue", "not_due"), item("c14", "14")];
assert.deepEqual(credentialNeeds(quiet, t, "en"), [], "30, unknown, not_due and legacy 14 create no Needs-you item");
assert.equal(credentialNeed(item("c30", "30"), t, "en"), null);
assert.equal(credentialNeed(item("cunknown", "unknown"), t, "en"), null);
assert.equal(credentialNeed(item("c14", "14"), t, "en"), null, "14 maps to 30, not to a reminder phase");

const due = credentialNeeds([item("c7", "7"), item("c1", "1"), item("cexp", "expired")], t, "en");
assert.deepEqual(due.map(entry => entry.id), ["credential:c7", "credential:c1", "credential:cexp"]);
assert.deepEqual(due.map(entry => entry.kind), ["credential_expiring", "credential_expiring", "credential_expiring"]);
assert.deepEqual(due.map(entry => entry.severity), ["warning", "warning", "critical"]);
assert.equal(due[0].action.route, "#/desk/accounts?tab=credentials&credential=c7");
assert.equal(due[0].target_id, null);
for (const entry of due) assert.match(entry.title, /Credential c/);

// Input order is kept, and only the due phases survive a mixed list.
const mixed = credentialNeeds([item("a", "expired"), item("b", "30"), item("c", "1"), item("d", "unknown"), item("e", "7")], t, "en");
assert.deepEqual(mixed.map(entry => entry.id), ["credential:a", "credential:c", "credential:e"]);

// ------------------------------------------------------ reminder strip has no 14
assert.deepEqual(REMINDER_PHASES, ["not_due", "30", "7", "1", "expired", "unknown"]);
assert.equal(REMINDER_PHASES.includes("14"), false);
assert.deepEqual(reminderCounts([{ phase: "14" }, { phase: "30" }]), { not_due: 0, "30": 2, "7": 0, "1": 0, expired: 0, unknown: 0 });
assert.equal(normalizeCredentialPhase("14"), "30");
assert.equal(normalizeCredentialPhase("15"), "unknown");
const homeCards = source("home/SideCards.tsx");
assert.doesNotMatch(homeCards, /["'`]14["'`]/, "the single page has no 14-day segment");
for (const language of ["zh", "en"]) {
  assert.equal(Object.keys(DESK_MESSAGES[language]).includes("credentials.reminder.14"), false, language);
}

// Needs-you mock routes are old console paths and must land on the desk hash routes.
assert.equal(deskRoute("/accounts?tab=credentials&credential=cred_schwab_oauth"), "#/desk/accounts?tab=credentials&credential=cred_schwab_oauth");
assert.equal(deskRoute("/overview?target=ibkr/soxl"), "#/desk/overview?target=ibkr/soxl");
assert.equal(deskRoute("#/desk/switch?target=schwab/core"), "#/desk/switch?target=schwab/core");
assert.equal(deskRoute("/nope"), "#/desk/overview");

// ------------------------------------------------------------ 403 never "account"
for (const language of ["zh", "en"]) {
  for (const [key, value] of Object.entries(DESK_MESSAGES[language])) {
    assert.doesNotMatch(value, /this account/i, `${language} ${key}`);
  }
}
assert.equal(DESK_MESSAGES.zh["access.denied"], "当前登录身份没有访问权限。");
assert.equal(DESK_MESSAGES.en["access.denied"], "This sign-in does not have access.");
assert.match(DESK_MESSAGES.zh["access.denied"], /当前登录身份/);
assert.doesNotMatch(DESK_MESSAGES.zh["access.denied"], /这个账号|此账户|该账户|该帐号|此账号/);
assert.match(DESK_MESSAGES.en["access.denied"], /sign-in/);
for (const file of ["pages/AuthPage.tsx", "DeskApp.tsx", "shell/DeskShell.tsx"]) {
  assert.doesNotMatch(source(file), /this account/i, file);
}

console.log("console_desk_pages_validation: PASS (access failures, credential rules; synthetic only)");

// Exercise the real Worker, including the two-date ribbon, bot fan-out, and
// directory maintenance. Count keys as well as calls so bulk reads stay visible.
import assert from "node:assert/strict";
import { consoleFixture } from "./helpers/console-kv-reads.mjs";
import { kvReadReason } from "../web/strategy-switch-console/application/kv-read-error.js";
import { HttpError } from "../web/strategy-switch-console/frontend/src/api/client.ts";
import { classifySessionFailure } from "../web/strategy-switch-console/frontend/src/desk/shell/access.ts";
import { isN1Accounts, isN1Overview, isN1Performance, isN1Ribbon, n1ReasonKey } from "../web/strategy-switch-console/frontend/src/desk/api/n1.ts";
import { deskTranslate } from "../web/strategy-switch-console/frontend/src/desk/i18n/index.ts";

Date.now = () => Date.parse("2026-12-15T16:00:00Z");
globalThis.fetch = async () => Response.json({ base: "USD", rates: {}, variables: [] });

const ribbon = "/api/desk/ribbon";
const overview = "/api/desk/overview";
const performance = "/api/desk/performance";
const strategies = "/api/desk/switch/targets/ibkr%2Faccount-0/strategies";
const limits = [
  // Route, get calls, keys, list calls, expected HTTP status.
  ["scheduled", 2, 2, 1],
  ["scheduled", 0, 0, 0],
  ["/api/session", 1, 1, 0],
  ["/api/config", 6, 16, 0],
  ["/api/account-facts", 3, 13, 0],
  [ribbon, 25, 35, 0],
  [overview, 19, 48, 0],
  ["/api/desk/accounts", 3, 13, 0],
  [performance, 4, 33, 0],
  ["/api/overview-fx", 0, 0, 0],
  ["/api/desk/credentials", 2, 2, 0],
  ["/api/desk/alerts/delivery", 1, 1, 0],
  ["/api/desk/switch/targets", 2, 12, 0],
  [strategies, 3, 13, 0],
  ["/api/account-settings?platform=ibkr&key=account-0", 3, 3, 0],
  ["/api/credential-rotation/ibkr_flex", 1, 1, 0, 503], // No rotation proxy configured.
  ["/api/market-benchmark/performance?start=2026-12-01&end=2026-12-14&align=nearest", 0, 0, 0],
  ["/api/runtime/today", 14, 24, 0],
  ["/status", 25, 54, 0],
];

const { run, kv, values } = await consoleFixture();
console.log("Route | get calls | keys | list calls");
for (const [path, maxGet, maxKeys, maxList, status = 200] of limits) {
  const result = await run(path);
  const { get, keys, list } = kv.counts;
  console.log([path, get, keys.length, list].join(" | "));
  assert.ok(get <= maxGet && keys.length <= maxKeys && list <= maxList, path);
  assert.equal(new Set(keys).size, keys.length, path + " repeated a KV key");
  if (path === "scheduled") {
    assert.ok(values.has("current_strategies_cache"), "strategy refresh must run");
    assert.ok(values.has("console_kv_directory:v1"), "directory maintenance must run");
    continue;
  }
  assert.equal(result.status, status, path);
  if (path === "/status") assert.match(result.body.text, /\[Status\]/);
  if (path === "/api/account-facts") assert.equal(result.body.accounts.length, 10);
  if ([ribbon, overview, "/status", "/api/runtime/today"].includes(path)) {
    assert.equal(keys.filter(k => k.startsWith("runtime_daily:")).length,
      [ribbon, "/status"].includes(path) ? 20 : 10, path + " must exercise every registered account and day");
  }
}

const quota = "kv_daily_limit";
assert.equal(kvReadReason(Error("KV list() limit exceeded for the day.")), quota);
assert.equal(kvReadReason(Error("KV get() network failure")), "read_failed");
assert.match(deskTranslate(n1ReasonKey(quota)), /daily limit for reading data is used up/i);

const body = async path => (await run(path)).body;
kv.fail = key => key === "auth_config";
for (const path of ["/api/session", "/api/config", ribbon, "/api/account-facts"]) {
  const result = await run(path);
  assert.equal(result.status, 503, path);
  assert.equal(result.body.error, quota);
  assert.equal(classifySessionFailure(new HttpError(result.status, result.body)), quota);
}
kv.fail = key => key === "account_facts_bindings";
assert.equal((await body("/api/account-facts")).error, quota);
assert.equal((await body("/api/config")).error, quota);
const book = await body(overview);
assert.equal(book.book.value[0].nav.reason, quota);
assert.ok(book.totals.coverage.reasons.includes(quota));
assert.ok(isN1Overview(book));
const chart = await body(performance);
assert.equal(chart.equity.reason, quota);
assert.ok(isN1Performance(chart));
kv.fail = key => key === "strategy_profiles";
assert.equal((await body(strategies)).strategies.reason, quota);

for (const fails of [
  key => key === "runtime_daily_bindings",
  key => key.startsWith("runtime_daily:"),
  key => key === "account_observation_roles",
]) {
  kv.fail = fails;
  const strip = await body(ribbon);
  assert.equal(strip.tape.reason, quota);
  assert.ok(strip.tape.coverage.reasons.includes(quota));
  assert.equal(strip.next_run.reason, quota);
  assert.ok(isN1Ribbon(strip));
  const summary = await body(overview);
  assert.equal(summary.totals.runs_today.reason, quota);
  if (summary.book.value) assert.equal(summary.book.value[0].last_run.reason, quota);
  assert.ok(isN1Overview(summary));
  const reply = (await body("/status")).text;
  assert.match(reply, /daily KV read limit/i);
  assert.doesNotMatch(reply, /limit exceeded for the day|fixture|account-0/);
}
kv.fail = () => true;
assert.match((await body("/status")).text, /daily KV read limit/i);
kv.fail = null;
assert.notEqual((await body(ribbon)).tape.reason, quota, "failures must not survive a request");
assert.ok(kv.counts.keys.includes("auth_config"), "each request rechecks auth");
kv.fail = key => key === "account_observation_roles";
const accounts = await body("/api/desk/accounts");
assert.equal(accounts.brokers.reason, quota);
assert.ok(isN1Accounts(accounts));
kv.fail = key => key === "credential_calendar_overrides";
assert.equal((await body("/api/desk/credentials")).error, quota);
await body("/api/runtime/today");
const firstDailyKey = kv.counts.keys.find(key => key.startsWith("runtime_daily:"));
kv.fail = key => key === firstDailyKey;
const today = await body("/api/runtime/today");
assert.equal(today.accounts.filter(row => row.unavailable_reason === quota).length, 1);
assert.equal(today.accounts.filter(row => row.status === "no_data").length, 9);
const cold = await consoleFixture();
cold.kv.fail = key => key === "console_kv_directory:v1";
assert.ok((await cold.run(ribbon)).body.fleet_mode_summary.reasons.includes(quota));
cold.kv.fail = null;
cold.kv.failList = true;
await cold.run("scheduled");
assert.equal(cold.kv.counts.list, 1);
const degraded = await cold.run(ribbon);
assert.equal(cold.kv.counts.list, 0);
assert.ok(degraded.body.fleet_mode_summary.reasons.includes(quota));
assert.ok(isN1Ribbon(degraded.body));
assert.match((await cold.run("/status")).body.text, /daily KV read limit/i);
console.log("Console KV read budgets and quota diagnostics passed");

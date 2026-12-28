import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import worker, { RuntimeInstances, __test } from "../web/strategy-switch-console/worker.js";
import {
  DESK_READ_DO_PATH, DIRECTORY_PATH, KvDirectory, directoryCommand, directoryList,
  directoryStatus, installDirectoryTestAdapter, maintainDirectory, MANIFEST_KEY,
} from "../web/strategy-switch-console/kv_directory.js";
import { runtimeInstanceCommand, runtimeInstanceDeskRead } from "../web/strategy-switch-console/application/runtime_instances/command.js";
import { exactHumanDecisionResponse, readHumanDecisionAuthority } from "../web/strategy-switch-console/application/human_decisions/materials.js";
import { humanDecisionMaterialSha256 } from "../web/strategy-switch-console/application/human_decisions/helpers.js";
import { researchPromotionTicketsResponse } from "../web/strategy-switch-console/application/research_promotion/http.js";
import { loadAccountOptionsConfig, loadStoredAccountFactsMap } from "../web/strategy-switch-console/application/worker/runtime_support.js";

const values = new Map(), metadata = new Map();
const storage = { async get(key) { return structuredClone(metadata.get(key)); },
  async put(key, value) { metadata.set(key, structuredClone(value)); } };
let lists = 0, time = Date.parse("2026-10-16T02:40:00Z"), fail = true;
const kv = { async get(key) { return values.get(key) ?? null; },
  async put(key, value) { values.set(key, value); },
  async list() { lists++; if (fail) throw Error("KV list() limit exceeded for the day.");
    return { keys: [...values.keys()].map(name => ({ name })), list_complete: true }; } };
let directory = new KvDirectory(storage, kv, {}, () => time);
const read = { action: "read", prefix: "research_promotion_ticket:", limit: 100 };
const unknown = await directory.command({ action: "status" });
assert.equal(unknown.status, "unknown");
assert.equal(unknown.complete, null);
assert.equal(unknown.in_progress, null);
assert.equal(metadata.size, 0, "a status read must not initialize storage");
assert.equal((await directory.command(read)).error, "kv_directory_uninitialized");
for (let i = 0; i < 100; i++) assert.equal((await directory.command(read)).ok, false);
assert.equal(lists, 0, "a cold read cannot spend list quota");
assert.equal((await directory.command({ action: "maintain" })).error, "kv_list_daily_limit_exceeded");
const quotaStatus = await directory.command({ action: "status" });
assert.equal(quotaStatus.status, "incomplete");
assert.equal(quotaStatus.complete, false);
assert.equal(quotaStatus.last_success, null);
assert.deepEqual(quotaStatus.last_error, { code: "kv_list_daily_limit_exceeded", at: time });
assert.equal(quotaStatus.retry_at, Date.parse("2026-10-17T00:01:00Z"));
assert.equal(quotaStatus.in_progress, false);
assert.deepEqual(Object.keys(quotaStatus).sort(), ["ok", "status", "complete", "last_success", "last_error",
  "retry_at", "in_progress", "data_as_of", "unavailable_reason"].sort());
directory = new KvDirectory(storage, kv, {}, () => time);
for (let i = 0; i < 100; i++) await directory.command({ action: "maintain" });
assert.equal(lists, 1, "quota cooldown survives an object restart and repeated cron ticks");
await Promise.all(Array.from({ length: 20 }, (_, i) => directory.command({
  action: "put", key: `research_promotion_ticket:fixture-${i}`, value: JSON.stringify({ fixture: i }),
})));
assert.equal((await directory.command(read)).ok, false, "new writes do not prove legacy coverage");
assert.equal([...values.keys()].filter(k => k.startsWith("research_promotion_ticket:")).length, 20);
time = Date.parse("2026-10-17T00:01:01Z"); fail = false;
assert.equal((await directory.command({ action: "maintain" })).ok, true);
const completed = await directory.command({ action: "status" });
assert.equal(completed.status, "complete");
assert.equal(completed.data_as_of, time);
assert.equal(completed.last_success, time);
assert.equal(completed.retry_at, null);
assert.deepEqual(completed.last_error, quotaStatus.last_error, "successful recovery retains the last recorded error");
assert.equal((await directory.command(read)).keys.length, 20);
for (let i = 0; i < 100; i++) await directory.command(read);
assert.equal(lists, 2, "warm reads never call KV list");
assert.equal((await directory.command({ ...read, limit: 10 })).error, "kv_directory_truncated");
await directory.command({ action: "put", key: "research_promotion_ticket:new", value: "{}" });
assert.equal((await directory.command(read)).keys.length, 21);
assert.equal((await directory.command({ action: "maintain" })).ok, true);
assert.equal(lists, 2, "maintenance is cached for its configured interval");

const pagedState = new Map(); let pages = 0;
const paged = new KvDirectory({ async get(k) { return structuredClone(pagedState.get(k)); },
  async put(k, v) { pagedState.set(k, structuredClone(v)); } }, {
  async get() { return null; }, async put() {}, async list(options) { pages++;
    return options.cursor ? { keys: [{ name: "control_plane_source:last" }], list_complete: true }
      : { keys: [{ name: "control_plane_source:first" }], list_complete: false, cursor: "next" };
  },
}, { KV_DIRECTORY_PAGE_DELAY_SECONDS: "30" }, () => time);
assert.equal((await paged.command({ action: "maintain" })).error, "kv_directory_migration_pending");
assert.equal((await paged.command({ action: "status" })).in_progress, true);
assert.equal((await paged.command({ action: "read", prefix: "control_plane_source:", limit: 100 })).ok, false);
await paged.command({ action: "put", key: "control_plane_source:concurrent", value: "{}" });
time += 31_000;
assert.equal((await paged.command({ action: "maintain" })).ok, true);
assert.equal(pages, 2);
assert.equal((await paged.command({ action: "read", prefix: "control_plane_source:", limit: 100 })).keys.length, 3,
  "a publisher between migration pages is retained");

// A reconciliation re-scan of a complete directory keeps serving the last
// completed snapshot while it pages, and skips KV mirror writes on pages
// where nothing mirror-visible changed.
const reconcileValues = new Map(), reconcileState = new Map();
let reconcileLists = 0, reconcileMirrorPuts = 0, reconcilePaged = false;
const reconcileTime = { value: 1_800_000_000_000 };
const reconcile = new KvDirectory({
  async get(key) { return structuredClone(reconcileState.get(key)); },
  async put(key, value) { reconcileState.set(key, structuredClone(value)); },
}, {
  async get(key) { return reconcileValues.get(key) ?? null; },
  async put(key, value) { reconcileMirrorPuts++; reconcileValues.set(key, value); },
  async list(options) {
    reconcileLists++;
    if (!reconcilePaged) return { keys: [{ name: "control_plane_source:known" },
      { name: "control_plane_source:out-of-band" }], list_complete: true };
    if (!options.cursor) return { keys: [{ name: "control_plane_source:late" }],
      list_complete: false, cursor: "page-2" };
    if (options.cursor === "page-2") return { keys: [{ name: "control_plane_source:known" }],
      list_complete: false, cursor: "page-3" };
    return { keys: [], list_complete: true };
  },
}, {}, () => reconcileTime.value);
for (let i = 0; i < 3; i++) await reconcile.command({ action: "put", key: `control_plane_source:known-${i}`, value: "{}" });
assert.equal((await reconcile.command({ action: "maintain" })).complete, true);
const migrationScannedAt = (await reconcile.command({ action: "status" })).data_as_of;
const reconcileMirrorPutsAfterMigration = reconcileMirrorPuts;
reconcilePaged = true;
reconcileTime.value += 86_401_000; // past the configured reconcile interval
assert.equal((await reconcile.command({ action: "maintain" })).ok, true, "page 1 of a re-scan succeeds");
assert.equal((await reconcile.command({ action: "read", prefix: "control_plane_source:", limit: 100 })).ok, true,
  "reads keep working between re-scan pages");
assert.equal((await reconcile.command({ action: "read", prefix: "control_plane_source:", limit: 100 })).keys.length, 6,
  "the served snapshot includes keys discovered by the page in flight");
assert.equal(reconcileMirrorPuts, reconcileMirrorPutsAfterMigration + 1,
  "a page that discovers new keys mirrors them immediately");
assert.equal((await reconcile.command({ action: "status" })).in_progress, true,
  "a completed snapshot with a pending reconciliation cursor is still in progress");
const listsAfterFirstPage = reconcileLists;
assert.deepEqual(await reconcile.command({ action: "maintain" }),
  { ok: true, complete: true, count: 6, scanned_at: migrationScannedAt, cached: true },
  "a second invocation inside the page delay reuses the in-flight snapshot");
assert.equal(reconcileLists, listsAfterFirstPage, "the page-delay window must not list again");
reconcileTime.value += 61_000;
await reconcile.command({ action: "maintain" });
assert.equal(reconcileMirrorPuts, reconcileMirrorPutsAfterMigration + 1,
  "a page that adds no mirror-visible change must not rewrite the mirror");
reconcileTime.value += 61_000;
assert.equal((await reconcile.command({ action: "maintain" })).ok, true);
assert.equal((await reconcile.command({ action: "status" })).complete, true);
assert.equal((await reconcile.command({ action: "status" })).data_as_of, reconcileTime.value,
  "the re-scan stamps scanned_at only when the last page completes");
assert.equal(reconcileMirrorPuts, reconcileMirrorPutsAfterMigration + 2,
  "the completion page mirrors the new scanned_at exactly once");

// One synthetic day of five-minute cron ticks spends one List and mirror write.
const dailyState = new Map(); let dailyLists = 0, dailyPuts = 0;
let dailyNow = Date.parse("2026-11-01T00:02:00Z");
const dailyStorage = { async get(k) { return structuredClone(dailyState.get(k)); },
  async put(k, v) { dailyState.set(k, structuredClone(v)); } };
const dailyKv = { async get() { return null; }, async put() { dailyPuts++; },
  async list() { dailyLists++; return { keys: [], list_complete: true }; } };
for (let tick = 0; tick < 288; tick++) {
  await new KvDirectory(dailyStorage, dailyKv, {}, () => dailyNow).command({ action: "maintain" });
  dailyNow += 300_000;
}
assert.equal(dailyLists, 1, "default reconciliation cuts daily lists from four to one");
assert.equal(dailyPuts, 1, "default reconciliation cuts daily mirror writes from four to one");
// Explicit refreshes and object restarts share a persisted 100-attempt UTC budget.
for (let tick = 0; tick < 120; tick++) {
  dailyNow = Date.parse("2026-11-01T01:00:00Z") + tick * 61_000;
  await new KvDirectory(dailyStorage, dailyKv, {}, () => dailyNow).command({ action: "maintain", refresh: true });
}
assert.equal(dailyLists, 100, "manual refresh cannot exhaust the account's 1000-list allowance");
const budgetStatus = await new KvDirectory(dailyStorage, dailyKv, {}, () => dailyNow).command({ action: "status" });
assert.equal(budgetStatus.last_error.code, "kv_directory_list_budget_exceeded");
assert.equal(budgetStatus.retry_at, Date.parse("2026-11-02T00:01:00Z"));
dailyNow = budgetStatus.retry_at;
assert.equal((await new KvDirectory(dailyStorage, dailyKv, {}, () => dailyNow).command({ action: "maintain" })).ok, true);
assert.equal(dailyLists, 101, "the UTC reset opens a new budget");

// A failed re-scan keeps the loud failure contract: the directory reports
// the error, refuses reads and stays on the daily quota cooldown.
const quotaReconcileValues = new Map(), quotaReconcileState = new Map();
let quotaReconcileLists = 0, quotaReconcileFailing = false;
const quotaReconcileTime = { value: 1_800_000_000_000 };
const quotaReconcile = new KvDirectory({
  async get(key) { return structuredClone(quotaReconcileState.get(key)); },
  async put(key, value) { quotaReconcileState.set(key, structuredClone(value)); },
}, {
  async get(key) { return quotaReconcileValues.get(key) ?? null; },
  async put(key, value) { quotaReconcileValues.set(key, value); },
  async list() { quotaReconcileLists++; if (quotaReconcileFailing) throw Error("KV list() limit exceeded for the day.");
    return { keys: [...quotaReconcileValues.keys()].map(name => ({ name })), list_complete: true }; },
}, {}, () => quotaReconcileTime.value);
await quotaReconcile.command({ action: "put", key: "research_promotion_ticket:seeded", value: "{}" });
assert.equal((await quotaReconcile.command({ action: "maintain" })).complete, true);
quotaReconcileTime.value += 86_401_000; quotaReconcileFailing = true;
assert.equal((await quotaReconcile.command({ action: "maintain" })).error, "kv_list_daily_limit_exceeded");
assert.equal((await quotaReconcile.command({ action: "read", prefix: "research_promotion_ticket:", limit: 100 })).ok, false,
  "a failed re-scan still refuses reads until the cooldown opens");
const quotaReconcileStatus = await quotaReconcile.command({ action: "status" });
assert.equal(quotaReconcileStatus.complete, false);
assert.equal(quotaReconcileStatus.last_error.code, "kv_list_daily_limit_exceeded");
const quotaReconcileListsAfterFailure = quotaReconcileLists;
for (let i = 0; i < 100; i++) await quotaReconcile.command({ action: "maintain" });
assert.equal(quotaReconcileLists, quotaReconcileListsAfterFailure, "the daily quota cooldown spans repeated cron ticks");

const redacted = new KvDirectory({ async get() { return { keys: ["control_plane_source:private-subject"],
  complete: false, cursor: "private-cursor", retry_at: 0, error: "private-provider-error",
  last_error: { code: "private-token-detail", at: time }, owner: "private-owner" }; },
  async put() { throw Error("status_must_not_write"); } }, {
  async get() { throw Error("unexpected_mirror_read"); }, async list() { throw Error("status_must_not_list"); },
});
assert.doesNotMatch(JSON.stringify(await redacted.command({ action: "status" })), /private-|keys|cursor|owner/);

// A private namespace adapter exercises actual Worker routing without changing
// instance authority or adding a public manifest endpoint.
const emptyStorage = new Map();
const emptyKv = { ...kv, async get(key) { return key === MANIFEST_KEY ? null : kv.get(key); } };
const emptyDirectory = new KvDirectory({ async get(k) { return emptyStorage.get(k); },
  async put(k, v) { emptyStorage.set(k, structuredClone(v)); } }, emptyKv);
const env = { SESSION_SECRET: "synthetic-directory-session", ALLOWED_GITHUB_LOGINS: "reader",
  STRATEGY_SWITCH_CONFIG: emptyKv, STRATEGY_SWITCH_RUNTIME_INSTANCES: {
    idFromName(name) { return name; }, get(name) { return { async fetch(url, init) {
      if (name !== "console-kv-directory-v1") return Response.json({ error: "unavailable" }, { status: 503 });
      const result = await emptyDirectory.command(JSON.parse(init.body));
      return Response.json(result, { status: result.ok ? 200 : 503 });
    } }; },
  } };
const cookie = `qsl_switch_session=${await __test.makeSession("reader", [], env)}`;
const before = lists;
assert.equal((await worker.fetch(new Request("https://fixture.invalid/api/admin/kv-directory"), env)).status, 401);
for (let i = 0; i < 3; i++) {
  const response = await worker.fetch(new Request("https://fixture.invalid/api/admin/kv-directory", { headers: { Cookie: cookie } }), env);
  assert.equal(response.status, 200, "authenticated readers may read status without admin authority");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const body = await response.json();
  assert.equal(body.status, "unknown");
  assert.equal(body.complete, null);
  assert.doesNotMatch(JSON.stringify(body), /research_promotion_ticket:|keys|cursor|reader/);
}
assert.equal(emptyStorage.size, 0);
for (const path of ["/api/decisions-inbox", "/api/research-promotion-tickets", "/api/owner-decisions", "/api/reconciliation-recovery"]) {
  const response = await worker.fetch(new Request(`https://fixture.invalid${path}`, { headers: { Cookie: cookie } }), env);
  const body = await response.json();
  if (path.includes("inbox")) assert.equal(body.status, "read_failed");
  if (path.includes("promotion")) { assert.equal(response.status, 503); assert.equal(body.error, "kv_directory_uninitialized"); }
}
assert.equal(lists, before, "acceptance routes cannot bootstrap even on a cold manifest");

const legacyValues = new Map(); let legacyLists = 0, legacyQuota = true;
const legacyKv = { async get(k) { return legacyValues.get(k) ?? null; }, async put(k, v) { legacyValues.set(k, v); },
  async list() { legacyLists++; if (legacyQuota) throw Error("KV list() limit exceeded for the day.");
    return { keys: [{ name: "control_plane_source:legacy" }], list_complete: true }; } };
const legacyEnv = { STRATEGY_SWITCH_CONFIG: legacyKv, STRATEGY_SWITCH_RUNTIME_INSTANCES: {
  idFromName: x => x, get() { return { async fetch() {
    return Response.json({ error: "runtime_instance_actor_required" }, { status: 400 });
  } }; },
} };
const realNow = Date.now; Date.now = () => Date.parse("2026-10-16T03:00:00Z");
try {
  await assert.rejects(maintainDirectory(legacyEnv), /kv_list_daily_limit_exceeded/);
  for (let i = 0; i < 10; i++) await assert.rejects(maintainDirectory(legacyEnv), /kv_list_daily_limit_exceeded/);
  await assert.rejects(directoryList(legacyEnv, "control_plane_source:", 100), /kv_list_daily_limit_exceeded/);
  const legacyStatus = await directoryStatus(legacyEnv);
  assert.equal(legacyStatus.status, "incomplete");
  assert.equal(legacyStatus.last_error.code, "kv_list_daily_limit_exceeded");
  assert.equal(legacyLists, 1, "the 0% compatibility maintenance persists the same quota cooldown");
  Date.now = () => Date.parse("2026-10-17T00:01:01Z"); legacyQuota = false;
  assert.equal((await maintainDirectory(legacyEnv)).complete, true);
  assert.equal((await directoryList(legacyEnv, "control_plane_source:", 100)).keys.length, 1);
  assert.equal(legacyLists, 2, "the legacy receiver's read fallback never scans");
  // A fresh object adopts the exact complete mirror at first activation.
  const adopted = new KvDirectory({ async get() { return null; }, async put() {} }, legacyKv);
  assert.equal((await adopted.command({ action: "read", prefix: "control_plane_source:", limit: 100 })).keys.length, 1);
} finally { Date.now = realNow; }
await assert.rejects(directoryCommand({}, read), /kv_directory_unavailable/);
const outageEnv = { ...env, STRATEGY_SWITCH_RUNTIME_INSTANCES: { idFromName: x => x,
  get: () => ({ async fetch() { throw Error("private-provider-detail"); } }) } };
const outage = await worker.fetch(new Request("https://fixture.invalid/api/admin/kv-directory", { headers: { Cookie: cookie } }), outageEnv);
assert.equal(outage.status, 503);
const outageBody = await outage.json();
assert.equal(outageBody.status, "read_failed");
assert.doesNotMatch(JSON.stringify(outageBody), /private-provider-detail/);
assert.equal((await worker.fetch(new Request("https://fixture.invalid/api/admin/kv-directory", {
  method: "POST", headers: { Cookie: cookie, Origin: "https://fixture.invalid" },
}), env)).status, 403);
const source = await readFile(new URL("../web/strategy-switch-console/worker.js", import.meta.url), "utf8");
assert.doesNotMatch(source, /store\.list\(/, "every production read path must use the manifest");
console.log("kv_directory_validation: PASS (100 cold reads/100 cooldown ticks/100 warm reads)");

// Cold isolates and object restarts share the cache writer's semantic comparison.
const cacheMetadata = new Map(), cacheValues = new Map(); let cachePuts = 0;
const cacheStorage = { async get(k) { return structuredClone(cacheMetadata.get(k)); },
  async put(k, v) { cacheMetadata.set(k, structuredClone(v)); } };
const cacheKv = { async get(k) { return cacheValues.get(k) ?? null; },
  async put(k, v) { cachePuts++; cacheValues.set(k, v); } };
const cachePayload = stamp => ({ account: { execution_evidence: { observed_at: stamp }, balance: 10 } });
let cacheDirectory = new KvDirectory(cacheStorage, cacheKv);
await Promise.all(Array.from({ length: 100 }, (_, i) => cacheDirectory.command({
  action: "cache", payload: cachePayload(String(i)), ts: 1_800_000_000_000 + i })));
assert.equal(cachePuts, 1, "100 concurrent cold refreshes write once instead of 100 times");
cacheDirectory = new KvDirectory(cacheStorage, cacheKv);
await cacheDirectory.command({ action: "cache", payload: cachePayload("restart"), ts: 1_800_000_300_000 });
assert.equal(cachePuts, 1, "cache write dedup survives object restart");
await cacheDirectory.command({ action: "cache", payload: cachePayload("within-hour"), ts: 1_800_000_900_000 });
assert.equal(cachePuts, 1, "15-minute repeat stays deduplicated under 60-minute ceiling");
await cacheDirectory.command({ action: "cache", payload: cachePayload("bump"), ts: 1_800_003_600_000 });
assert.equal(cachePuts, 2, "the 60-minute keep-alive ceiling triggers one bump");
await cacheDirectory.command({ action: "cache", payload: { changed: true }, ts: 1_800_003_600_001 });
assert.equal(cachePuts, 3, "real content changes still write immediately");
cacheKv.put = async () => { throw Error("synthetic_store_unavailable"); };
await assert.rejects(cacheDirectory.command({ action: "cache", payload: { changed: false }, ts: 1_800_003_600_002 }), /synthetic_store_unavailable/);
cacheKv.put = async (k, v) => { cachePuts++; cacheValues.set(k, v); };
await cacheDirectory.command({ action: "cache", payload: { changed: false }, ts: 1_800_003_600_003 });
assert.equal(cachePuts, 4, "a failed write does not advance the successful-write signature");
console.log("kv_operation_budget: PASS (288 ticks: 1 List/1 mirror put; 100 cold refreshes: 1 cache put)");

// Exercise the production Worker -> private directory command bridge as well.
const bridgeState = new Map(); let bridgeWrites = 0;
const bridgeKv = { async get() { return null; }, async put() { bridgeWrites++; } };
const bridgeDirectory = new KvDirectory({ async get(k) { return bridgeState.get(k); },
  async put(k, v) { bridgeState.set(k, structuredClone(v)); } }, bridgeKv);
const bridgeEnv = { STRATEGY_SWITCH_CONFIG: bridgeKv, STRATEGY_SWITCH_RUNTIME_INSTANCES: {
  idFromName: name => name, get: name => ({ async fetch(_url, init) {
    assert.equal(name, "console-kv-directory-v1");
    const result = await bridgeDirectory.command(JSON.parse(init.body));
    return Response.json(result);
  } }),
} };
await Promise.all(Array.from({ length: 20 }, (_, i) => __test.writeCurrentStrategiesCache(
  bridgeEnv, cachePayload(String(i)), 1_800_000_000_000 + i)));
assert.equal(bridgeWrites, 1, "production Worker cache writes actually use the serialized owner");
const legacyCache = new Map(); let legacyCacheWrites = 0;
const legacyCacheEnv = { STRATEGY_SWITCH_CONFIG: {
  async get(k) { return legacyCache.get(k) ?? null; },
  async put(k, v) { legacyCacheWrites++; legacyCache.set(k, v); },
}, STRATEGY_SWITCH_RUNTIME_INSTANCES: { idFromName: x => x, get: () => ({ async fetch() {
  return Response.json({ error: "runtime_instance_actor_required" }, { status: 400 });
} }) } };
await __test.writeCurrentStrategiesCache(legacyCacheEnv, cachePayload("old receiver"), 1_800_000_000_000);
await __test.writeCurrentStrategiesCache(legacyCacheEnv, cachePayload("retry"), 1_800_000_000_001);
assert.equal(legacyCacheWrites, 1, "older private receivers retain the existing KV comparison");

// --- Desk-read routing & real RuntimeInstances DO handler verification ------
// 1. directoryCommand test adapters receive `{ path }` so suites can pin routing.
const adapterCalls = [];
const adapterEnv = {};
installDirectoryTestAdapter(adapterEnv, (command, options) => {
  adapterCalls.push({ action: command.action, path: options?.path });
  if (command.action === "read") return { ok: true, keys: [], list_complete: true };
  if (command.action === "status") return { ok: true, status: "complete", complete: true };
  return { ok: true, complete: true, count: 0, scanned_at: 1 };
});
await directoryList(adapterEnv, "research_promotion_ticket:", 10);
await directoryStatus(adapterEnv);
await maintainDirectory(adapterEnv);
assert.deepEqual(adapterCalls, [
  { action: "read", path: DESK_READ_DO_PATH },
  { action: "status", path: DIRECTORY_PATH },
  { action: "maintain", path: DIRECTORY_PATH },
], "directoryList must route via DESK_READ_DO_PATH while status/maintain stay on DIRECTORY_PATH");

// 2. runtimeInstanceCommand stays on '/' while runtimeInstanceDeskRead hits DESK_READ_DO_PATH.
const cmdSpyCalls = [];
const cmdSpyEnv = {
  STRATEGY_SWITCH_RUNTIME_INSTANCES: {
    idFromName: name => name,
    get: name => ({
      async fetch(url, init = {}) {
        cmdSpyCalls.push({ name, method: init.method || "GET", pathname: new URL(url).pathname });
        return Response.json({ ok: true });
      },
    }),
  },
};
await runtimeInstanceCommand(cmdSpyEnv, { action: "ping" });
await runtimeInstanceDeskRead(cmdSpyEnv);
await runtimeInstanceDeskRead(cmdSpyEnv, { action: "account_facts_list", accounts: [] });
assert.deepEqual(cmdSpyCalls, [
  { name: "runtime-instances", method: "POST", pathname: "/" },
  { name: "runtime-instances", method: "GET", pathname: DESK_READ_DO_PATH },
  { name: "runtime-instances", method: "POST", pathname: DESK_READ_DO_PATH },
], "runtimeInstanceDeskRead must hit DESK_READ_DO_PATH while runtimeInstanceCommand stays on /");

// 3. Real RuntimeInstances DO harness (cold empty DB + seeded cold reader) with
//    write/DDL traps pinning every rerouted call site to /internal/desk-read.
const SYN_MATERIAL = "a".repeat(64);
const SYN_BINDING_ID = "b".repeat(64);
const SYN_OPTION = {
  key: "syn-acct", target_name: "syn-target", service_name: "syn-service",
  deployment_selector: "syn-acct", account_selector: "default", account_scope: "live",
  broker_environment: "live", supported_domains: ["us_equity"],
};
const SYN_BINDINGS = {
  schema_version: "qsl_account_facts_bindings.v1",
  bindings: [{
    platform: "firstrade", account_key: "syn-acct", target_name: "syn-target",
    service_name: "syn-service", deployment_selector: "syn-acct", account_selector: "default",
    account_scope: "live", broker_account_id: "SYN-FT-01", target_id: "syn-acct",
    source_binding: { kind: "deployment_runtime_account", id: SYN_BINDING_ID },
  }],
};
const SYN_FACTS_PAYLOAD = {
  schema_version: "firstrade_account_snapshot_history.v1", snapshot_schema_version: "firstrade_account_snapshot.v1",
  account_scope: "live", target_id: "syn-acct",
  source_binding: { kind: "deployment_runtime_account", id: SYN_BINDING_ID, status: "bound" },
  broker_account_id: "SYN-FT-01", observed_started_at: "2026-01-08T14:57:00.000Z",
  observed_finished_at: "2026-01-08T14:58:00.000Z", observation_date: "2026-01-08",
  snapshot_atomic: false, broker_reported_balances: [{ currency: "USD", net_assets: "1234.50" }], cash: [],
};

async function createDeskReadHarness({ seeded = false } = {}) {
  const db = new DatabaseSync(":memory:");
  const cursor = rows => Object.assign(rows.values(), { toArray: () => rows, one: () => rows[0] });
  const kvStore = new Map([[MANIFEST_KEY, JSON.stringify({
    schema: "qsl_console_kv_directory.v1", complete: true, scanned_at: 1_800_000_000_000, retry_at: 0,
    error: null, last_error: null, keys: ["research_promotion_ticket:syn-ticket-1"],
  })]]);
  const kvApi = {
    async get(key) { return kvStore.get(key) ?? null; },
    async put() { throw new Error("kv_write_trapped"); },
    async list() { throw new Error("kv_list_trapped"); },
  };
  if (seeded) {
    const rwSql = {
      exec(statement, ...bindings) {
        const text = String(statement);
        if (/^\s*(SELECT|WITH|PRAGMA)/i.test(text)) return cursor(db.prepare(text).all(...bindings));
        if (bindings.length) { db.prepare(text).run(...bindings); return cursor([]); }
        db.exec(text);
        return cursor([]);
      },
    };
    const seeder = new RuntimeInstances({ storage: { sql: rwSql, async get() { return null; }, async put() {} } }, { STRATEGY_SWITCH_CONFIG: kvApi });
    seeder.initializeStorage();
    const instances = [{
      platform: "firstrade", key: "syn-acct", kind: "existing", config: SYN_OPTION,
      created_at: "2030-01-01T00:00:00Z", updated_at: "2030-01-01T00:00:00Z",
    }];
    db.prepare("INSERT INTO instance_state (id, revision, payload) VALUES (1, ?, ?)").run(7, JSON.stringify(instances));
    db.prepare(`INSERT INTO account_facts_observation
      (platform, account_key, payload_json, observed_finished_at, observation_date, target_id, source_binding_id, account_scope, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      "firstrade", "syn-acct", JSON.stringify(SYN_FACTS_PAYLOAD),
      SYN_FACTS_PAYLOAD.observed_finished_at, SYN_FACTS_PAYLOAD.observation_date,
      "syn-acct", SYN_BINDING_ID, "live", "2030-01-08T14:58:01.000Z",
    );
    db.prepare(`INSERT INTO human_decision_material
      (kind, subject_id, material_key, summary_json, eligible, expires_at_ms, legacy_state, legacy_block, source_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      "owner", "syn-cand", SYN_MATERIAL, "{}", 1, Date.parse("2035-01-01T00:00:00Z"), "none", "", "syn-src", "2030-01-08T14:50:00Z",
    );
    const ownerDecisionPayload = {
      schema_version: "qsl_owner_decision_intent.v1", candidate_id: "syn-cand", decision: "keep_parked",
      decided_by: "syn-owner", decided_at: "2026-01-08T14:55:00Z", candidate_evidence_sha256: SYN_MATERIAL,
      no_order: true, execution_authority_granted: false,
    };
    ownerDecisionPayload.decision_sha256 = await humanDecisionMaterialSha256(ownerDecisionPayload);
    db.prepare(`INSERT INTO human_decision_record
      (request_key, kind, subject_id, material_key, action, actor, decided_at, target_json, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      "req-syn-1", "owner", "syn-cand", SYN_MATERIAL, "keep_parked", "syn-owner", "2026-01-08T14:55:00Z",
      JSON.stringify({ decision: "keep_parked" }),
      JSON.stringify(ownerDecisionPayload),
    );
    db.prepare(`INSERT INTO research_promotion_applications
      (application_id, ticket_id, status, dispatch_state, claim_token, platform_id, account_key, account_scope,
       account_selector, service_name, broker_environment, expected_revision, expected_strategy_profile,
       strategy_profile, candidate_id, config_sha256, source_commit, approved_ues_revision, desired_state,
       workflow_run_id, workflow_run_attempt, reason_code, readback_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      "app-syn-1", "syn-ticket-1", "pending_review", "not_dispatched", "tok-syn", "firstrade", "syn-acct", "live",
      "default", "syn-service", "live", 7, "syn_profile", "syn_profile", "syn-cand", "c".repeat(64),
      "d".repeat(40), "rev-1", "paper", null, null, "", null, "2030-01-08T14:56:00Z", "2030-01-08T14:56:00Z",
    );
  }
  const roStorage = {
    sql: {
      exec(statement, ...bindings) {
        if (!/^\s*SELECT\b/i.test(String(statement))) throw new Error(`unexpected_sql_write: ${statement}`);
        return cursor(db.prepare(String(statement)).all(...bindings));
      },
    },
    async get() { return null; },
    async list() { return new Map(); },
    async put() { throw new Error("do_storage_write_trapped"); },
  };
  const doInstances = new Map();
  const calls = [];
  const getDo = (name) => {
    if (!doInstances.has(name)) doInstances.set(name, new RuntimeInstances({ storage: roStorage }, { STRATEGY_SWITCH_CONFIG: kvApi }));
    return doInstances.get(name);
  };
  const env = {
    SESSION_SECRET: "synthetic-desk-read-session",
    ALLOWED_GITHUB_LOGINS: "syn-reader",
    STRATEGY_SWITCH_CONFIG: kvApi,
    STRATEGY_SWITCH_RUNTIME_INSTANCES: {
      idFromName: name => name,
      get: name => ({
        async fetch(url, init = {}) {
          const parsedUrl = new URL(url);
          const body = init.body ? JSON.parse(init.body) : null;
          calls.push({ name, method: init.method || "GET", pathname: parsedUrl.pathname, action: body?.action ?? null });
          return getDo(name).fetch(new Request(url, init));
        },
      }),
    },
  };
  return { env, calls, getDo };
}

for (const seeded of [false, true]) {
  const { env: roEnv, calls, getDo } = await createDeskReadHarness({ seeded });

  // directoryList -> /internal/desk-read on console-kv-directory-v1 (cold DO, zero DDL)
  const listed = await directoryList(roEnv, "research_promotion_ticket:", 100);
  assert.deepEqual(listed.keys, [{ name: "research_promotion_ticket:syn-ticket-1" }]);
  assert.equal(calls.at(-1).name, "console-kv-directory-v1");
  assert.equal(calls.at(-1).pathname, DESK_READ_DO_PATH);
  assert.equal(calls.at(-1).action, "read");
  assert.equal(getDo("console-kv-directory-v1").storageInitialized, false, "directoryList must not initialize DO storage");

  // loadAccountOptionsConfig -> bare GET /internal/desk-read with exact { initialized, account_options, revision } shape
  const acctCfg = await loadAccountOptionsConfig(roEnv);
  assert.equal(calls.at(-1).name, "runtime-instances");
  assert.equal(calls.at(-1).method, "GET");
  assert.equal(calls.at(-1).pathname, DESK_READ_DO_PATH);
  if (seeded) {
    assert.equal(acctCfg.source, "durable_object", "seeded desk-read GET must return initialized account_options without falling back");
    assert.equal(acctCfg.revision, 7);
    assert.equal(acctCfg.options.firstrade?.[0]?.key, "syn-acct");
  } else {
    assert.notEqual(acctCfg.source, "durable_object", "cold uninitialized DO falls back to legacy account options");
  }

  // loadStoredAccountFactsMap -> POST /internal/desk-read (account_facts_list)
  const factsMap = await loadStoredAccountFactsMap(roEnv, { firstrade: [SYN_OPTION] }, SYN_BINDINGS);
  assert.equal(calls.at(-1).pathname, DESK_READ_DO_PATH);
  assert.equal(calls.at(-1).action, "account_facts_list");
  assert.equal(factsMap.has("firstrade:syn-acct"), seeded);
  if (seeded) assert.equal(factsMap.get("firstrade:syn-acct").broker_reported_balances[0].net_assets, "1234.50");

  // readHumanDecisionAuthority & exactHumanDecisionResponse -> POST /internal/desk-read (owner_read)
  const authority = await readHumanDecisionAuthority(roEnv, "owner", "syn-cand");
  assert.equal(calls.at(-1).pathname, DESK_READ_DO_PATH);
  assert.equal(calls.at(-1).action, "owner_read");
  assert.equal(authority.ok, true);
  assert.equal(authority.migrated, seeded);
  assert.equal(authority.decision?.action ?? null, seeded ? "keep_parked" : null);

  const exactReq = new Request(
    `https://fixture.invalid/api/owner-decisions?decision_subject_id=syn-cand&decision_material_sha256=${SYN_MATERIAL}`,
    { headers: { Origin: "https://fixture.invalid" } },
  );
  const exactRes = await exactHumanDecisionResponse(exactReq, roEnv, { login: "syn-owner", admin: true }, "owner", {
    calculateReconciliationRecoveryConfirmationSha256: async () => SYN_MATERIAL,
  });
  assert.equal(exactRes.status, 200);
  const exactBody = await exactRes.json();
  assert.equal(exactBody.ok, true);
  assert.equal(exactBody.decision_readback.lookup_status, seeded ? "found" : "not_found");
  assert.equal(calls.at(-1).pathname, DESK_READ_DO_PATH);
  assert.equal(calls.at(-1).action, "owner_read");

  // researchPromotionTicketsResponse -> POST /internal/desk-read (application_latest)
  const promoCookie = `qsl_switch_session=${await __test.makeSession("syn-reader", [], roEnv)}`;
  const promoReq = new Request("https://fixture.invalid/api/research-promotion-tickets", {
    headers: { Cookie: promoCookie },
  });
  const promoRes = await researchPromotionTicketsResponse(promoReq, roEnv, {
    exactHumanDecisionResponse: async () => null,
    collectResearchPromotionTickets: async () => ({
      tickets: [{
        ticket_id: "syn-ticket-1", state: "awaiting_human", strategy_profile: "syn_profile",
        candidate_id: "syn-cand", suggested_risk_profile: "balanced", decision_review_binding: null,
      }],
      corrupt_omitted_count: 0, cap: 50, truncated: false,
    }),
    loadAccountOptionsConfig,
    loadStrategyProfilesConfig: async () => [],
    attachResearchPromotionApplicationPreparation: (ticket) => ({ ticket_id: ticket.ticket_id }),
    publicResearchPromotionApplication: (app) => app ? { application_id: app.application_id, status: app.status } : null,
    researchPromotionReviewBinding: async () => ({ binding: "syn" }),
    researchPromotionMaterialKey: async () => SYN_MATERIAL,
    promotionReviewBindingsMatch: () => false,
    ResearchPromotionReviewMaterialError: class extends Error {},
    RESEARCH_PROMOTION_REVIEW_INVALID: "invalid",
  });
  assert.equal(promoRes.status, 200);
  const promoBody = await promoRes.json();
  const appCall = calls.find(entry => entry.action === "application_latest");
  assert.ok(appCall, "researchPromotionTicketsResponse must query application_latest");
  assert.equal(appCall.pathname, DESK_READ_DO_PATH);
  assert.equal(promoBody.applications[0].application?.application_id ?? null, seeded ? "app-syn-1" : null);
  assert.equal(getDo("runtime-instances").storageInitialized, false, "all rerouted desk reads must keep RuntimeInstances cold");
}
console.log("desk_read_routing_validation: PASS (cold + seeded RuntimeInstances DO zero-DDL)");

// A name whose record is gone leaves after two complete scans most of a day apart; one missed listing is not enough.
{
  const state = new Map(), time = { value: 1_800_000_000_000 };
  let listed = ["control_plane_source:kept", "control_plane_source:gone", "control_plane_source:late"];
  const pruning = new KvDirectory({
    async get(key) { return structuredClone(state.get(key)); },
    async put(key, value) { state.set(key, structuredClone(value)); },
  }, { async get() { return null; }, async put() {}, async list() { return { keys: listed.map(name => ({ name })), list_complete: true }; } },
  {}, () => time.value);
  const names = async () => (await pruning.command({ action: "read", prefix: "control_plane_source:", limit: 100 })).keys.map(key => key.name.split(":")[1]);
  const scan = async hours => { time.value += hours * 3_600_000; assert.equal((await pruning.command({ action: "maintain", refresh: true })).ok, true); };
  await scan(0);
  listed = ["control_plane_source:kept"];
  await scan(25);
  assert.deepEqual(await names(), ["gone", "kept", "late"], "one missing listing keeps the name");
  await scan(1);
  assert.deepEqual(await names(), ["gone", "kept", "late"], "a second scan soon after is not enough");
  await pruning.command({ action: "put", key: "control_plane_source:late", value: "{}" });
  await scan(24);
  assert.deepEqual(await names(), ["kept", "late"], "a written name starts over, a name still gone is dropped");
}
console.log("kv_directory_pruning_validation: PASS");

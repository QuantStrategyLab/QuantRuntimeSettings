// Validates that current_strategies_cache KV writes stay quota-safe and that
// the B7 retirement holds: GET never persists, only the scheduled cron writes.
// The case that matters for the writer is the production one: every build
// re-stamps execution_evidence.observed_at with new Date(), so the payload
// bytes always differ while the rendered content does not.
import assert from "node:assert/strict";
import worker, { __test } from "./helpers/directory_worker.mjs";

const realNow = Date.now.bind(Date);
let nowOffset = 0;
Date.now = () => realNow() + nowOffset;

const realFetch = globalThis.fetch;
let fetchAttempts = 0;
globalThis.fetch = async () => { fetchAttempts++; throw new Error("synthetic_network_off"); };

const account = {
  key: "default", label: "Binance", target_name: "crypto_live_pool_rotation",
  runtime_status_target_id: "binance.crypto_live_pool_rotation", supported_domains: ["crypto"],
  service_name: "binance-platform", default_execution_mode: "live",
};
// With no network the Worker answers with the read_failed evidence fallback, whose
// only per-build difference is observed_at — the exact shape the live cron produces.
const env = {
  SESSION_SECRET: "synthetic-dedup-only",
  ALLOWED_GITHUB_LOGINS: "fixture-reader",
  STRATEGY_SWITCH_ACCOUNT_OPTIONS_JSON: JSON.stringify({ binance: [account] }),
  STRATEGY_SWITCH_CONFIG: {
    async get(key) {
      if (key === "current_strategies_cache") cacheGets++;
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) { puts++; store.set(key, value); },
    async list() { return { keys: [] }; },
    async delete(key) { store.delete(key); },
  },
};

const store = new Map();
let puts = 0;
let cacheGets = 0;

const session = await __test.makeSession("fixture-reader", [], env);
let pending = [];
const ctx = { waitUntil(promise) { pending.push(Promise.resolve(promise).catch(() => {})); } };

const requestConfig = async () => {
  const response = await worker.fetch(new Request("https://synthetic.invalid/api/config", {
    headers: { Cookie: `qsl_switch_session=${session}` },
  }), env, ctx);
  assert.equal(response.status, 200);
  const body = await response.json();
  await Promise.allSettled(pending);
  pending = [];
  return body;
};

const storedCache = () => {
  const raw = store.get("current_strategies_cache");
  return raw ? JSON.parse(raw) : null;
};
const currentStrategies = body => body?.currentStrategies?.binance?.default;
const assertServesScheduled = (body, label) => {
  assert.deepEqual(body.currentStrategies, scheduledCache.data,
    `${label}: /api/config must contain the stored current-strategy data`);
};

// 1) Cold GET miss: compute without persisting.
const cold = await requestConfig();
assert.equal(puts, 0, "cold GET miss must not write the cache");
assert.equal(store.has("current_strategies_cache"), false, "cold GET miss must leave the durable cache empty");
assert.ok(currentStrategies(cold), "cold GET must return computed current strategies");

// 2) Follow-up request inside the memo window: zero writes.
const memo = await requestConfig();
assert.equal(puts, 0, "fresh memo must not write");
assert.ok(currentStrategies(memo), "memo GET must return current strategies");

// 3) Past the memo window: the refresh is memory-only.
nowOffset += 61_000;
const refreshed = await requestConfig();
assert.equal(puts, 0, "warm GET refresh must not write");
assert.equal(store.has("current_strategies_cache"), false, "warm GET refresh must not create the durable cache");
assert.ok(currentStrategies(refreshed), "warm GET refresh must return current strategies");

// 4) The scheduled cron is the only writer. It seeds the cache once.
env.RUNTIME_SETTINGS_DISPATCH_TOKEN = "synthetic-dispatch-only";
await worker.scheduled({}, env, ctx);
await Promise.allSettled(pending);
pending = [];
assert.equal(puts, 1, "scheduled refresh must write the cache once");
const scheduledCache = storedCache();
assert.ok(scheduledCache.data.binance.default.execution_evidence.observed_at,
  "the fixture payload must include the per-build stamp the production payload has");
const seededTs = scheduledCache.ts;

// 5) A fresh isolate reads the scheduled entry from KV and must not re-stamp it.
const tsBeforeEcho = storedCache().ts;
const getsBeforeFresh = cacheGets;
__test.resetCurrentStrategiesMemo();
const freshBody = await requestConfig();
assert.equal(cacheGets, getsBeforeFresh + 1, "the fresh GET must read current_strategies_cache from KV");
assertServesScheduled(freshBody, "fresh KV read");
assert.equal(storedCache().ts, tsBeforeEcho, "reading /api/config must not re-stamp the cached ts");
assert.equal(puts, 1, "reading a fresh scheduled entry must not write");

// 6) A fresh isolate with a stale durable entry: serve stale from KV, refresh in
// memory, never persist.
nowOffset += 5_500_000;
const getsBeforeStale = cacheGets;
__test.resetCurrentStrategiesMemo();
const staleBody = await requestConfig();
assert.equal(cacheGets, getsBeforeStale + 1, "the stale GET must read current_strategies_cache from KV");
assertServesScheduled(staleBody, "stale KV read");
assert.equal(puts, 1, "a stale GET must not write the cache");
assert.equal(storedCache().ts, seededTs, "a stale GET must leave the stored entry untouched");

// 7) Past the stale ceiling: complete miss recomputes without persisting.
nowOffset += 7_300_000;
const getsBeforeMiss = cacheGets;
__test.resetCurrentStrategiesMemo();
const missBody = await requestConfig();
assert.equal(cacheGets, getsBeforeMiss + 1, "the complete-miss GET must read current_strategies_cache from KV");
assert.ok(currentStrategies(missBody), "complete-miss GET must return current strategies");
assert.equal(puts, 1, "a complete GET miss must not write the cache");
assert.equal(storedCache().ts, seededTs, "a complete GET miss must leave the stored entry untouched");

// 8) A damaged entry is a GET miss, not a write: only the cron repairs it.
store.set("current_strategies_cache", "{not json");
nowOffset += 7_300_000;
const getsBeforeDamaged = cacheGets;
__test.resetCurrentStrategiesMemo();
const damagedBody = await requestConfig();
assert.equal(cacheGets, getsBeforeDamaged + 1, "the damaged-entry GET must read current_strategies_cache from KV");
assert.ok(currentStrategies(damagedBody), "damaged-entry GET must return current strategies");
assert.equal(puts, 1, "a damaged cache entry must not be repaired by GET");
assert.equal(store.get("current_strategies_cache"), "{not json", "GET must leave the damaged entry for the cron to repair");

// Direct helper cases pin the scheduled writer boundaries and the failure modes
// the HTTP timeline cannot reach from a single isolate.
const {
  writeCurrentStrategiesCache, currentStrategiesSignature, isDegradedCurrentStrategies,
  readCurrentStrategiesCacheEntry, isConfigJsonParseError,
} = __test;
const evidencePayload = (observedAt, netAssets) => ({
  longbridge: {
    hk: { execution_evidence: { status: "reported", observed_at: observedAt }, net_assets: netAssets },
  },
  // Evidence rows carry data-derived timestamps; only observed_at is stamped per build.
  accounts: [{ execution_evidence: { observed_at: observedAt, rows: [{ at: "2026-10-30T12:00:00.000Z" }] }, status: "ok" }],
});

function makeIsolatedEnv(initial) {
  const isolatedStore = new Map(initial ?? []);
  const state = { puts: 0 };
  return {
    state,
    env: {
      ...env,
      STRATEGY_SWITCH_CONFIG: {
        async get(key) { return isolatedStore.has(key) ? isolatedStore.get(key) : null; },
        async put(key, value) { state.puts++; isolatedStore.set(key, value); },
        async list() { return { keys: [] }; },
        async delete(key) { isolatedStore.delete(key); },
      },
    },
    raw: { store: isolatedStore },
  };
}

const baseTs = 1_793_500_000_000;
const bump = __test.currentStrategiesKvBumpMs;
const fixture = makeIsolatedEnv();
const write = (payload, ts) => writeCurrentStrategiesCache(fixture.env, payload, ts);

await write(evidencePayload("2026-11-01T04:00:00.000Z", "100"), baseTs);
assert.equal(fixture.state.puts, 1, "first cache population must write");

await write(evidencePayload("2026-11-01T04:05:00.000Z", "100"), baseTs + 300_000);
await write(evidencePayload("2026-11-01T04:10:00.000Z", "100"), baseTs + 600_000);
assert.equal(fixture.state.puts, 1, "repeated cron ticks on unchanged content must not write");

// Exactly at the ceiling the entry is no longer inside it, so the keep-alive fires.
await write(evidencePayload("2026-11-01T04:15:00.000Z", "100"), baseTs + bump);
assert.equal(fixture.state.puts, 2, "a stored entry at the bump ceiling must be rewritten");

await write(evidencePayload("2026-11-01T04:20:00.000Z", "100"), baseTs + bump + 300_000);
assert.equal(fixture.state.puts, 2, "the fresh bump buys another full interval of no writes");

const stored = JSON.parse(fixture.raw.store.get("current_strategies_cache"));
assert.equal(stored.data.longbridge.hk.execution_evidence.observed_at, "2026-11-01T04:15:00.000Z",
  "the stored payload must keep its own stamps for readers");
assert.equal(stored.ts, baseTs + bump);

await write(evidencePayload("2026-11-01T04:26:00.000Z", "250"), baseTs + bump + 360_000);
assert.equal(fixture.state.puts, 3, "a real content change must write immediately, inside the bump interval");

// A damaged stored value must not wedge the cron forever.
const broken = makeIsolatedEnv([["current_strategies_cache", "{not json"]]);
await writeCurrentStrategiesCache(broken.env, evidencePayload("2026-11-01T04:00:00.000Z", "100"), baseTs);
assert.equal(broken.state.puts, 1, "an unparseable stored value must be overwritten by the writer");

assert.notEqual(
  currentStrategiesSignature(evidencePayload("2026-11-01T04:00:00.000Z", "100")),
  currentStrategiesSignature(evidencePayload("2026-11-01T04:00:00.000Z", "101")),
  "signature must distinguish rendered values",
);

// The read_failed fallback carries no strategy information, so it must never be
// served as a fresh entry for the length of the KV window — and a payload that
// really did render must keep the window, otherwise the guard silently disables
// the whole optimization.
assert.equal(isDegradedCurrentStrategies({
  binance: { default: { execution_evidence: { status: "read_failed", observed_at: "2026-11-01T04:00:00.000Z" } } },
}), true, "the evidence-only read_failed shape must count as degraded");
assert.equal(isDegradedCurrentStrategies(evidencePayload("2026-11-01T04:00:00.000Z", "100")), false,
  "a rendered payload must not count as degraded");
assert.equal(isDegradedCurrentStrategies({
  binance: { default: { execution_evidence: { status: "read_failed" }, current_strategy: "x" } },
}), false, "an account carrying strategy data is not degraded");
assert.equal(isDegradedCurrentStrategies({}), false,
  "an unconfigured account set is not a read failure");

// The freshness windows must leave slack for a missed cron tick: an entry that is
// only kept alive at the bump ceiling still has to land inside the KV fresh window.
assert.ok(bump + 1_200_000 <= __test.currentStrategiesKvFreshMs,
  "bump ceiling plus one 20-minute tick must stay inside the KV fresh window");

// The cached payload is echoed back through /api/config, so re-stamping a stored
// timestamp on every read would make each read a distinct value. The echo check
// above (step 5) pins that; the damaged-entry case (step 8) proves GET does not
// repair the store either.

// A KV outage is not a damaged entry. Swallowing it would fan every cold request out
// to GitHub while the store is unhealthy.
assert.equal(isConfigJsonParseError(new Error("STRATEGY_SWITCH_CONFIG.current_strategies_cache must be valid JSON")), true,
  "the parse failure readConfigJson reports must classify as damage");
assert.equal(isConfigJsonParseError(new Error("kv unavailable")), false,
  "a transport failure must not classify as damage");
await assert.rejects(
  () => readCurrentStrategiesCacheEntry({
    ...env,
    STRATEGY_SWITCH_CONFIG: {
      async get() { throw new Error("kv unavailable"); },
      async put() {}, async list() { return { keys: [] }; }, async delete() {},
    },
  }),
  /kv unavailable/,
  "an unavailable KV read must still reach the caller",
);

Date.now = realNow;
globalThis.fetch = realFetch;
console.log(`console_current_strategies_kv_dedup_validation: PASS (fetch attempts ${fetchAttempts})`);

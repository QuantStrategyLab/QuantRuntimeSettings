import { kvReadReason, KV_DAILY_LIMIT, throwIfKvLimit } from "./application/kv-read-error.js";
// One existing Durable Object owns the discovery manifest. KV remains the
// record store; the manifest contains names only and grants no authority.
export const DIRECTORY_PATH = "/kv-directory";
export const DESK_READ_DO_PATH = "/internal/desk-read";
const CACHE_WRITE_KEY = "console-current-strategies-write-v1";
const CACHE_BUMP_MS = 3_600_000;
const STATE_KEY = "console-kv-directory-v1";
const SEEN_KEY = "console-kv-directory-seen-v1";
const ABSENT_MS = 20 * 3_600_000;
export const MANIFEST_KEY = "console_kv_directory:v1";
const SCHEMA = "qsl_console_kv_directory.v1";
const PREFIXES = ["control_plane_source:", "adaptive_selection_source:",
  "reconciliation_recovery_source:", "execution_evidence_source:",
  "runtime_target_lifecycle_source:", "research_task_source:",
  "research_promotion_ticket:", "runtime_daily:"];
const STATUS_ERRORS = new Set(["kv_directory_uninitialized", "kv_directory_unavailable",
  "kv_directory_migration_pending", "kv_directory_migration_failed", "kv_list_daily_limit_exceeded", "kv_directory_list_budget_exceeded"]);

// Whitelist every public field. Never spread stored manifests or provider errors.
function publicStatus(state) {
  const timestamp = value => Number.isFinite(value) && value > 0 ? value : null;
  const lastError = state?.last_error;
  return { ok: true, status: !state ? "unknown" : state.complete ? "complete" : "incomplete",
    complete: state ? state.complete === true : null,
    last_success: timestamp(state?.scanned_at),
    last_error: lastError ? { code: STATUS_ERRORS.has(lastError.code) ? lastError.code : "kv_directory_migration_failed",
      at: timestamp(lastError.at) } : state?.error && state.error !== "kv_directory_migration_pending"
      ? { code: STATUS_ERRORS.has(state.error) ? state.error : "kv_directory_migration_failed", at: null } : null,
    retry_at: timestamp(state?.retry_at),
    in_progress: state ? !!state.cursor : null,
    data_as_of: timestamp(state?.scanned_at),
    unavailable_reason: state?.complete ? null : STATUS_ERRORS.has(state?.error) ? state.error : "kv_directory_uninitialized" };
}

export function currentStrategiesSignature(payload) {
  const clone = structuredClone(payload ?? null);
  const visit = (node) => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "execution_evidence" && value && typeof value === "object") delete value.observed_at;
      else visit(value);
    }
  };
  visit(clone);
  return JSON.stringify(clone);
}

export function indexedKey(key) {
  return typeof key === "string" && PREFIXES.some(prefix => key.startsWith(prefix));
}

function bounded(value, fallback, min, max) {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}

async function sharedManifest(store) {
  let text;
  try { text = await store.get(MANIFEST_KEY); }
  catch (error) { throwIfKvLimit(error); throw error; }
  if (!text) return null;
  let state;
  try { state = JSON.parse(text); } catch { throw Error("kv_directory_unavailable"); }
  if (state.schema !== SCHEMA || !Array.isArray(state.keys) || !state.keys.every(indexedKey)
    || typeof state.complete !== "boolean" || !Number.isFinite(state.retry_at)
    || (state.complete && !Number.isFinite(state.scanned_at))) throw Error("kv_directory_unavailable");
  return state;
}

async function mirrorManifest(store, state) {
  await store.put(MANIFEST_KEY, JSON.stringify({ ...state, mirror_dirty: false, schema: SCHEMA }));
}

// The mirror only carries what legacy receivers and a fresh object adoption
// actually read; cursor and failures are private pacing state.
function mirrorVisible(state) {
  return { keys: state.keys, complete: state.complete, scanned_at: state.scanned_at,
    error: state.error, last_error: state.last_error };
}

function mirrorStateChanged(before, state) {
  return before.keys.join() !== state.keys.join()
    || before.complete !== state.complete
    || before.scanned_at !== state.scanned_at
    || before.error !== state.error
    || JSON.stringify(before.last_error) !== JSON.stringify(state.last_error);
}

/** A written name starts over; false when it was not marked as absent. */
function seenAgain(state, written) {
  const marked = Object.entries(state.absent ?? {});
  const left = marked.filter(([key]) => key !== written);
  state.absent = Object.fromEntries(left);
  return left.length < marked.length;
}

/** Drops a name whose record is gone: two complete scans, most of a day apart, did not list it. */
function dropAbsent(state, seen, now) {
  const before = state.absent ?? {};
  const absent = {};
  state.keys = state.keys.filter(key => {
    if (seen.has(key)) return true;
    const since = before[key] ?? now;
    if (now - since >= ABSENT_MS) return false;
    absent[key] = since;
    return true;
  });
  state.absent = absent;
}

function manifestRead(state, prefix, limit) {
  if (!state?.complete) {
    const error = new Error(state?.error || "kv_directory_uninitialized");
    error.retry_after = Math.max(60, Math.ceil(((state?.retry_at || 0) - Date.now()) / 1000));
    throw error;
  }
  const keys = state.keys.filter(key => key.startsWith(prefix)).sort();
  if (keys.length > limit) throw Error("kv_directory_truncated");
  return { ok: true, keys: keys.map(name => ({ name })), list_complete: true };
}

export class KvDirectory {
  constructor(storage, store, env = {}, now = Date.now) {
    this.storage = storage;
    this.store = store;
    this.env = env;
    this.now = now;
    this.queue = Promise.resolve();
  }

  command(command) {
    // Serialize across awaited KV I/O as well as storage writes. A concurrent
    // publisher must never lose another publisher's manifest entry.
    const work = this.queue.then(() => this.run(command));
    this.queue = work.catch(() => {});
    return work;
  }

  async run(command) {
    if (command.action === "cache") {
      if (!Number.isFinite(command.ts) || command.ts <= 0 || !command.payload || typeof command.payload !== "object")
        throw Error("kv_directory_invalid_request");
      const digest = async payload => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
        new TextEncoder().encode(currentStrategiesSignature(payload)))), b => b.toString(16).padStart(2, "0")).join("");
      const signature = await digest(command.payload);
      let previous = await this.storage.get(CACHE_WRITE_KEY);
      if (!previous) {
        const text = await this.store.get("current_strategies_cache");
        try {
          const cached = JSON.parse(text);
          if (cached?.data && Number.isFinite(cached.ts))
            previous = { signature: await digest(cached.data), ts: cached.ts };
        } catch { /* A malformed cache is repairable; failed KV reads are not. */ }
      }
      if (previous?.signature === signature && command.ts >= previous.ts && command.ts - previous.ts < CACHE_BUMP_MS) {
        await this.storage.put(CACHE_WRITE_KEY, previous);
        return { ok: true, cached: true };
      }
      await this.store.put("current_strategies_cache", JSON.stringify({ ts: command.ts, data: command.payload }, null, 2));
      await this.storage.put(CACHE_WRITE_KEY, { signature, ts: command.ts });
      return { ok: true, cached: false };
    }
    const stored = await this.storage.get(STATE_KEY) || await sharedManifest(this.store);
    if (command.action === "status") return publicStatus(stored);
    const state = stored || {
      keys: [], complete: false, cursor: null, retry_at: 0, failures: 0,
    };
    if (command.action === "put") {
      if (!indexedKey(command.key) || typeof command.value !== "string") throw Error("kv_directory_invalid_write");
      if (seenAgain(state, command.key)) await this.storage.put(STATE_KEY, state);
      // Register before writing the record. A failed response can be retried
      // without leaving a successfully written record undiscoverable.
      if (!state.keys.includes(command.key)) {
        const maximum = bounded(this.env.KV_DIRECTORY_MAX_KEYS, 10000, 100, 100000);
        if (state.keys.length >= maximum || new TextEncoder().encode(JSON.stringify(state) + command.key).byteLength + 1024 > 120000)
          throw Error("kv_directory_capacity_exceeded");
        state.keys.push(command.key);
        state.mirror_dirty = true;
        await this.storage.put(STATE_KEY, state);
      }
      await this.store.put(command.key, command.value);
      if (state.mirror_dirty) {
        await mirrorManifest(this.store, state);
        state.mirror_dirty = false;
        await this.storage.put(STATE_KEY, state);
      }
      return { ok: true };
    }
    if (command.action === "maintain") {
      const interval = bounded(this.env.KV_DIRECTORY_RECONCILE_SECONDS, 86400, 3600, 86400) * 1000;
      // A re-scan of a complete directory pages behind the existing snapshot:
      // a name only leaves after two complete scans, so serving the last completed list is never less
      // safe than failing the read while the pages run.
      if (state.complete && !state.cursor && ((!command.refresh && this.now() < state.scanned_at + interval)
        || this.now() < state.scanned_at + 60000))
        return { ok: true, complete: true, count: state.keys.length, scanned_at: state.scanned_at, cached: true };
      if (state.retry_at > this.now()) {
        if (!state.complete) return this.unavailable(state);
        // A scan is already in flight; reuse the snapshot it started from.
        return { ok: true, complete: true, count: state.keys.length, scanned_at: state.scanned_at, cached: true };
      }
      const completeBeforeScan = state.complete;
      const mirrorBefore = mirrorVisible(state);
      try {
        // One page per maintenance invocation, shared across every prefix and
        // every Worker isolate. Reads never call list.
        // Persist attempts before provider I/O; restarts and explicit refreshes
        // share the budget. Leave room for every other namespace on Free.
        const day = Math.floor(this.now() / 86400000);
        if (state.list_day !== day) { state.list_day = day; state.list_attempts = 0; }
        if (state.list_attempts >= 100) throw Error("kv_directory_list_budget_exceeded");
        state.list_attempts = (state.list_attempts || 0) + 1;
        await this.storage.put(STATE_KEY, state);
        const listing = await this.store.list({ limit: 1000, ...(state.cursor ? { cursor: state.cursor } : {}) });
        if (!Array.isArray(listing?.keys) || typeof listing.list_complete !== "boolean"
          || (!listing.list_complete && !listing.cursor)) throw Error("invalid_listing");
        const keys = new Set(state.keys);
        const seen = new Set(state.cursor ? await this.storage.get(SEEN_KEY) ?? state.keys : []);
        for (const entry of listing.keys) if (indexedKey(entry.name)) { keys.add(entry.name); seen.add(entry.name); }
        const maximum = bounded(this.env.KV_DIRECTORY_MAX_KEYS, 10000, 100, 100000);
        if (keys.size > maximum || new TextEncoder().encode(JSON.stringify([...keys])).byteLength + 1024 > 120000) throw Error("directory_too_large");
        state.keys = [...keys].sort();
        if (listing.list_complete) dropAbsent(state, seen, this.now());
        else await this.storage.put(SEEN_KEY, [...seen]);
        state.complete = listing.list_complete || completeBeforeScan;
        if (listing.list_complete) state.scanned_at = this.now();
        state.cursor = listing.list_complete ? null : listing.cursor;
        state.failures = 0;
        state.error = state.complete ? null : "kv_directory_migration_pending";
        state.retry_at = listing.list_complete ? 0
          : this.now() + bounded(this.env.KV_DIRECTORY_PAGE_DELAY_SECONDS, 60, 30, 3600) * 1000;
      } catch (error) {
        // A failed scan keeps the loud contract: the directory reports the
        // error and refuses reads until the retry window opens.
        state.complete = false;
        state.failures += 1;
        const quota = kvReadReason(error) === KV_DAILY_LIMIT;
        const budget = error.message === "kv_directory_list_budget_exceeded";
        state.error = quota ? "kv_list_daily_limit_exceeded" : budget ? error.message : "kv_directory_migration_failed";
        state.last_error = { code: state.error, at: this.now() };
        const delay = bounded(this.env.KV_DIRECTORY_RETRY_SECONDS, 300, 60, 3600);
        state.retry_at = quota || budget ? (Math.floor(this.now() / 86400000) + 1) * 86400000 + 60000
          : this.now() + Math.min(3600000, delay * 1000 * 2 ** Math.min(state.failures - 1, 4));
      }
      await this.storage.put(STATE_KEY, state);
      if (!state.complete || mirrorStateChanged(mirrorBefore, state)) await mirrorManifest(this.store, state);
      return state.complete ? { ok: true, complete: true, count: state.keys.length, scanned_at: state.scanned_at } : this.unavailable(state);
    }
    if (command.action !== "read" || !indexedKey(command.prefix)) throw Error("kv_directory_invalid_request");
    if (!state.complete) return this.unavailable(state);
    const keys = state.keys.filter(key => key.startsWith(command.prefix)).sort();
    const limit = bounded(command.limit, 100, 1, 100000);
    if (keys.length > limit) return { ok: false, error: "kv_directory_truncated", retry_after: 300 };
    return { ok: true, keys: keys.map(name => ({ name })), list_complete: true };
  }

  unavailable(state) {
    return { ok: false, complete: false, error: state.error || "kv_directory_uninitialized",
      retry_after: Math.max(60, Math.ceil((state.retry_at - this.now()) / 1000)) };
  }
}

export async function directoryStatus(env) {
  try { return await directoryCommand(env, { action: "status" }); }
  catch (error) {
    if (error.message === "kv_directory_legacy_receiver" || error.message === "kv_directory_invalid_request"
      || (error.message === "kv_directory_unavailable" && !env.STRATEGY_SWITCH_RUNTIME_INSTANCES)) {
      return publicStatus(await sharedManifest(env.STRATEGY_SWITCH_CONFIG));
    }
    throw error;
  }
}

export async function directoryCommand(env, command, { path = DIRECTORY_PATH } = {}) {
  if (testAdapters.has(env)) return testAdapters.get(env)(command, { path });
  const namespace = env.STRATEGY_SWITCH_RUNTIME_INSTANCES;
  if (!namespace?.idFromName || !namespace?.get) throw Error("kv_directory_unavailable");
  const stub = namespace.get(namespace.idFromName("console-kv-directory-v1"));
  const response = await stub.fetch(`https://runtime-instances${path}`, {
    method: "POST", body: JSON.stringify(command),
  });
  const result = await response.json();
  if (response.status === 400 && result.error === "runtime_instance_actor_required") throw Error("kv_directory_legacy_receiver");
  if (!response.ok || !result.ok) {
    const error = new Error(result.error === KV_DAILY_LIMIT || /^(kv_directory_|kv_list_daily_limit_exceeded)/.test(result.error || "")
      ? result.error : "kv_directory_unavailable");
    error.retry_after = result.retry_after || 300;
    throw error;
  }
  if ((command.action === "read" && (!Array.isArray(result.keys) || result.list_complete !== true))
    || (command.action === "maintain" && result.complete !== true)) throw Error("kv_directory_unavailable");
  return result;
}

export async function directoryList(env, prefix, limit) {
  try { return await directoryCommand(env, { action: "read", prefix, limit }, { path: DESK_READ_DO_PATH }); }
  catch (error) {
    if (error.message !== "kv_directory_legacy_receiver"
      && !(error.message === "kv_directory_unavailable" && !env.STRATEGY_SWITCH_RUNTIME_INSTANCES)) throw error;
    // A 0% Worker override does not override the Durable Object's version.
    // A complete maintained KV mirror allows receiver-first compatibility.
    return manifestRead(await sharedManifest(env.STRATEGY_SWITCH_CONFIG), prefix, limit);
  }
}

export async function maintainDirectory(env) {
  try { return await directoryCommand(env, { action: "maintain", refresh: true }); }
  catch (error) {
    if (error.message !== "kv_directory_legacy_receiver") throw error;
    // Only the authenticated explicit admin operation reaches this fallback.
    // No public read or background loop may bootstrap through the old object.
    const migration = new KvDirectory({ async get() { return null; }, async put() {} }, env.STRATEGY_SWITCH_CONFIG, env);
    const result = await migration.command({ action: "maintain", refresh: true });
    if (!result.ok) {
      const failure = new Error(result.error); failure.retry_after = result.retry_after; throw failure;
    }
    return result;
  }
}

// Unit fixtures can substitute the private service without changing whether
// runtime-instance authority is bound. No HTTP input can install an adapter.
const testAdapters = new WeakMap();
export function installDirectoryTestAdapter(env, adapter) { testAdapters.set(env, adapter); }

import { throwIfKvLimit } from "./kv-read-error.js";
import { indexedKey, directoryCommand } from "../kv_directory.js";

export function configStore(env) {
  const store = env.STRATEGY_SWITCH_CONFIG;
  if (!store || typeof store.get !== "function" || typeof store.put !== "function") return null;
  return store;
}

export function hasConfigStore(env) {
  return Boolean(configStore(env));
}

// One fetch or bot update owns this snapshot. Coalesce identical text reads
// (including batches and in-flight misses), then parse independently per caller.
// The binding check requires put, but these projections have no write capability.
export function requestKvReads(env) {
  const store = configStore(env);
  if (!store) return env;
  const reads = new Map();
  const snapshot = {
    get(key, options) {
      if (options !== undefined) return store.get(key, options);
      const id = JSON.stringify(key);
      if (!reads.has(id)) reads.set(id, store.get(key));
      return reads.get(id);
    },
    async put() { throw new Error("desk_read_only"); },
    getWithMetadata: store.getWithMetadata?.bind(store),
    list: store.list?.bind(store),
  };
  return { ...env, STRATEGY_SWITCH_CONFIG: snapshot };
}

export async function readConfigJson(env, key) {
  const store = configStore(env);
  if (!store) return null;
  let text;
  try { text = await store.get(key); }
  catch (error) { throwIfKvLimit(error); throw error; }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`STRATEGY_SWITCH_CONFIG.${key} must be valid JSON`, { cause: error });
  }
}

const KV_BULK_GET_LIMIT = 100;

export async function readConfigJsonBatch(env, keys) {
  const out = new Map();
  const store = configStore(env);
  if (!store || !Array.isArray(keys) || keys.length === 0) return out;
  const uniqueKeys = [...new Set(keys.filter((key) => typeof key === "string" && key.length > 0))];
  for (let i = 0; i < uniqueKeys.length; i += KV_BULK_GET_LIMIT) {
    const chunk = uniqueKeys.slice(i, i + KV_BULK_GET_LIMIT);
    let rawMap = null;
    if (chunk.length > 1 && typeof store.getWithMetadata === "function") {
      try {
        const candidate = await store.get(chunk);
        if (candidate instanceof Map) {
          rawMap = candidate;
        } else {
          console.warn("kv_bulk_get_fallback", "non_map_result");
        }
      } catch (error) {
        throwIfKvLimit(error);
        if (!(error instanceof TypeError)) throw error;
        console.warn("kv_bulk_get_fallback", "type_error");
      }
    }
    if (rawMap instanceof Map) {
      for (const key of chunk) {
        const text = rawMap.get(key);
        if (!text) {
          out.set(key, { ok: true, value: null });
          continue;
        }
        try {
          out.set(key, { ok: true, value: JSON.parse(text) });
        } catch {
          out.set(key, { ok: false, error: new Error(`STRATEGY_SWITCH_CONFIG.${key} must be valid JSON`) });
        }
      }
    } else {
      await Promise.all(chunk.map(async (key) => {
        try {
          out.set(key, { ok: true, value: await readConfigJson(env, key) });
        } catch (error) {
          if (error instanceof TypeError || error instanceof ReferenceError) throw error;
          out.set(key, { ok: false, error });
        }
      }));
    }
  }
  return out;
}

export async function writeConfigJson(env, key, value) {
  const store = configStore(env);
  if (!store) throw new Error("STRATEGY_SWITCH_CONFIG KV binding is required");
  const text = JSON.stringify(value, null, 2);
  if (indexedKey(key)) await directoryCommand(env, { action: "put", key, value: text });
  else await store.put(key, text);
}

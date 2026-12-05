// Cold-safe Desk N1 readback path (`/internal/desk-read`). Every action is a
// read of the RuntimeInstances SQLite store or of the object's KV; none of them
// initializes, creates, caches or repairs anything. It is dispatched before
// `initializeStorage`, like the management readback, and its SQL facade admits
// SELECT statements only.
import { accountFactsIdentityDates } from "../account_facts/read.js";
import { externalFlowEnabled, readExternalFlow, readExternalFlowCoverage } from "../account_facts/external_flow.js";
import {
  ACCOUNT_FACTS_SUPPORTED_PLATFORMS,
  AccountFactsError,
  FIRSTRADE_ACCOUNT_FACTS_PLATFORM,
  IBKR_ACCOUNT_FACTS_PLATFORM,
  SCHWAB_ACCOUNT_FACTS_PLATFORM,
  normalizeAccountFactsHistoryPayload,
  validFirstradeAccountId,
} from "../../account_facts.js";
import { CredentialMaintenanceError, credentialMaintenanceCommand } from "../../credentialMaintenance.js";
import { promotionMaterialReviewBinding } from "../human_decisions/helpers.js";
import { HttpError } from "../http_error.js";
import { indexedKey, MANIFEST_KEY } from "../../kv_directory.js";
import { runtimeInstanceAccountOptions } from "./command.js";
import { researchPromotionApplicationFromRow } from "./promotion_application_row.js";

export const DESK_READ_DO_PATH = "/internal/desk-read";

const DIRECTORY_STATE_KEY = "console-kv-directory-v1";
const DIRECTORY_SCHEMA = "qsl_console_kv_directory.v1";
const DESK_READBACK_PREFIX = "desk:readbacks:record:";
const DESK_READ_ACTIONS = Object.freeze([
  "account_facts_list",
  "account_facts_history_read",
  "credential_maintenance_read",
  "desk_readback_latest",
  "owner_read",
  "recovery_read",
  "promotion_read",
  "application_latest",
  "read",
]);

function isMissingSqlTableError(error, table) {
  return new RegExp(`no such table:\\s*${table}\\b`, "i").test(String(error?.message || error));
}

// The only storage surface this path can reach: SELECT statements, KV reads and
// the optional read-only config mirror. Nothing here can write.
export function deskReadCapability(storage, env, directory = null) {
  const sql = storage.sql;
  return Object.freeze({
    sql: Object.freeze({
      exec(statement, ...bindings) {
        if (typeof statement !== "string" || !/^\s*SELECT\b/i.test(statement) || statement.includes(";")) throw new Error("statement_not_allowed");
        return sql.exec(statement, ...bindings);
      },
    }),
    storage: Object.freeze({
      get: key => storage.get(key),
      list: options => storage.list(options),
    }),
    configStore: env?.STRATEGY_SWITCH_CONFIG
      ? Object.freeze({ get: key => env.STRATEGY_SWITCH_CONFIG.get(key) })
      : null,
    externalFlowEnabled: externalFlowEnabled(env),
    enqueueDirectoryRead(fn) {
      if (!directory) return fn();
      const work = directory.queue.then(fn);
      directory.queue = work.catch(() => {});
      return work;
    },
  });
}

const respond = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
});

const bounded = (value, fallback, min, max) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
};

// --- Instance state ---------------------------------------------------------

function readState(sql) {
  let row;
  try {
    row = sql.exec("SELECT revision, payload FROM instance_state WHERE id = 1").toArray()[0];
  } catch (error) {
    if (isMissingSqlTableError(error, "instance_state")) return { revision: 0, instances: [], initialized: false };
    throw error;
  }
  if (!row) return { revision: 0, instances: [], initialized: false };
  const instances = JSON.parse(row.payload);
  return { revision: row.revision, instances, initialized: true };
}

function readHistory(sql) {
  try {
    return sql.exec("SELECT entry FROM instance_history ORDER BY revision DESC LIMIT ?", 50).toArray()
      .map(row => JSON.parse(row.entry));
  } catch (error) {
    if (isMissingSqlTableError(error, "instance_history")) return [];
    throw error;
  }
}

function readInstanceState(sql) {
  const state = readState(sql);
  return {
    ok: true, revision: state.revision, instances: state.instances, initialized: state.initialized,
    account_options: runtimeInstanceAccountOptions(state.instances), history: readHistory(sql),
    no_order: true, execution_authority_granted: false,
  };
}

// --- Account facts ----------------------------------------------------------

function accountFactsStorageContext(command) {
  if (!ACCOUNT_FACTS_SUPPORTED_PLATFORMS.includes(command?.platform)
      || typeof command.account_key !== "string" || !command.account_key
      || typeof command.account_scope !== "string"
      || typeof command.account_selector !== "string"
      || typeof command.target_id !== "string"
      || typeof command.source_binding_id !== "string") {
    throw new HttpError("invalid_account_facts_account", 400);
  }
  const historyIds = command.history_source_binding_ids;
  if (historyIds !== undefined && (!["account_facts_history_read", "account_facts_history_put", "account_period_return_read", "account_period_return_put", "account_daily_native_return_research_read", "account_executions_read", "account_executions_put"].includes(command.action)
      || !Array.isArray(historyIds) || historyIds.length < 1 || historyIds.length > 64
      || new Set(historyIds).size !== historyIds.length
      || historyIds.some(id => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)
        || id === command.source_binding_id))) throw new HttpError("invalid_account_facts_history_sources", 400);
  const brokerAccountId = command.platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM ? command.broker_account_id : null;
  if (command.platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM && !validFirstradeAccountId(brokerAccountId)) {
    throw new HttpError("invalid_account_facts_account", 400);
  }
  const brokerAccountHash = command.platform === SCHWAB_ACCOUNT_FACTS_PLATFORM
    ? command.broker_account_hash
    : null;
  if (command.platform === SCHWAB_ACCOUNT_FACTS_PLATFORM
      && (typeof brokerAccountHash !== "string" || !brokerAccountHash || brokerAccountHash.length > 256)) {
    throw new HttpError("invalid_account_facts_account", 400);
  }
  return {
    platform: command.platform,
    ...(command.platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM ? { broker_account_id: brokerAccountId } : {}),
    account_key: command.account_key,
    account_scope: command.account_scope,
    account_selector: command.account_selector,
    target_id: command.target_id,
    source_binding_id: command.source_binding_id,
    ...(historyIds ? { history_source_binding_ids: [...historyIds] } : {}),
    ...(command.platform === SCHWAB_ACCOUNT_FACTS_PLATFORM
      ? { broker_account_hash: brokerAccountHash }
      : {}),
  };
}

function validateAccountFactsPayload(payload, context) {
  try {
    return normalizeAccountFactsHistoryPayload(payload, {
      expectedPlatform: context.platform,
      expectedTargetId: context.target_id,
      expectedBindingId: context.source_binding_id,
      expectedOptionScope: context.account_scope,
      expectedAccountSelector: context.platform === IBKR_ACCOUNT_FACTS_PLATFORM
        ? context.account_selector
        : null,
      expectedBrokerAccountHash: context.platform === SCHWAB_ACCOUNT_FACTS_PLATFORM
        ? context.broker_account_hash
        : null,
      expectedBrokerAccountId: context.platform === FIRSTRADE_ACCOUNT_FACTS_PLATFORM ? context.broker_account_id : null,
      enforceObservationWindow: false,
    });
  } catch (error) {
    if (error instanceof AccountFactsError) throw new HttpError(error.code, error.status || 400);
    throw error;
  }
}

function readAccountFactsRow(sql, platform, accountKey, context) {
  let row;
  try {
    row = sql.exec(
      "SELECT payload_json, observed_finished_at, observation_date, target_id, source_binding_id, account_scope FROM account_facts_observation WHERE platform = ? AND account_key = ?",
      platform,
      accountKey,
    ).toArray()[0];
  } catch (error) {
    if (isMissingSqlTableError(error, "account_facts_observation")) return null;
    throw error;
  }
  if (!row) return null;
  let payload;
  try { payload = JSON.parse(row.payload_json); } catch { throw new HttpError("account_facts_stored_invalid", 409); }
  if (context) {
    if (platform !== context.platform || accountKey !== context.account_key
        || row.target_id !== context.target_id
        || row.source_binding_id !== context.source_binding_id
        || row.account_scope !== context.account_scope) {
      throw new HttpError("account_facts_identity_mismatch", 409);
    }
    payload = validateAccountFactsPayload(payload, context);
  }
  return {
    platform,
    account_key: accountKey,
    payload,
    observed_finished_at: row.observed_finished_at,
    observation_date: row.observation_date,
    target_id: row.target_id,
    source_binding_id: row.source_binding_id,
    account_scope: row.account_scope,
  };
}

function listAccountFactsObservations(sql, command) {
  const wanted = Array.isArray(command.accounts) ? command.accounts : [];
  const observations = [];
  for (const item of wanted) {
    if (!item || typeof item.platform !== "string" || typeof item.account_key !== "string") continue;
    const context = accountFactsStorageContext(item);
    try {
      const row = readAccountFactsRow(sql, context.platform, context.account_key, context);
      if (row) observations.push(row);
    } catch (error) {
      // A binding rotation makes older rows ineligible for display; absent is
      // the same answer `listAccountFactsObservations` gives.
      if (!(error instanceof HttpError) || error.message !== "account_facts_identity_mismatch") throw error;
    }
  }
  return { ok: true, observations };
}

function readAccountFactsHistory(sql, command, externalFlowOn) {
  const context = accountFactsStorageContext(command);
  const { platform, account_key: accountKey } = context;
  if (command.projection === "external-flow-coverage") {
    return { ok: true, ...readExternalFlowCoverage(sql, context) };
  }
  if (command.projection !== undefined) {
    const dates = accountFactsIdentityDates(command.from, command.to);
    if (command.projection !== "identity" || !dates) {
      throw new HttpError("invalid_account_facts_identity_query", 400);
    }
    // Deliberately exclude payload_json: identity inspection must not read assets.
    let rows;
    try {
      rows = sql.exec(
        `SELECT observation_date, observed_finished_at, target_id, source_binding_id, account_scope
         FROM account_facts_daily WHERE platform = ? AND account_key = ?
         AND observation_date >= ? AND observation_date <= ? ORDER BY observation_date ASC`,
        platform, accountKey, dates[0], dates.at(-1),
      ).toArray();
    } catch (error) {
      if (isMissingSqlTableError(error, "account_facts_daily")) rows = [];
      else throw error;
    }
    const same = (value, expected) => typeof value === "string" && value.length > 0 && value.length <= 512
      ? value === expected : null;
    return { ok: true, records: dates.map(date => {
      const matches = rows.filter(row => row.observation_date === date);
      const row = matches.length === 1 ? matches[0] : null;
      const source = row?.source_binding_id;
      return {
        observation_date: date, observed_finished_at: row?.observed_finished_at ?? null,
        target_id_matches: same(row?.target_id, context.target_id),
        source_binding_id_matches: same(source, context.source_binding_id),
        account_scope_matches: same(row?.account_scope, context.account_scope),
        record_revision: null,
        row_present: matches.length > 1 ? null : Boolean(row),
        source_binding_id_trusted: typeof source === "string" && source.length > 0 && source.length <= 512
          ? [context.source_binding_id, ...(context.history_source_binding_ids || [])].includes(source) : null,
        stored_source_binding_id: typeof source === "string" && /^[a-f0-9]{64}$/.test(source) ? source : null,
      };
    }) };
  }
  let rows;
  try {
    rows = sql.exec(
      `SELECT payload_json, observed_finished_at, observation_date, target_id, source_binding_id, account_scope
       FROM account_facts_daily WHERE platform = ? AND account_key = ? ORDER BY observation_date ASC`,
      platform,
      accountKey,
    ).toArray();
  } catch (error) {
    if (isMissingSqlTableError(error, "account_facts_daily")) rows = [];
    else throw error;
  }
  const days = [];
  for (const row of rows) {
    // Same-account history may use an explicitly qualified prior source.
    if (row.target_id !== context.target_id
        || ![context.source_binding_id, ...(context.history_source_binding_ids || [])].includes(row.source_binding_id)
        || row.account_scope !== context.account_scope) continue;
    let payload;
    try { payload = JSON.parse(row.payload_json); } catch { throw new HttpError("account_facts_stored_invalid", 409); }
    payload = validateAccountFactsPayload(payload, { ...context, source_binding_id: row.source_binding_id });
    days.push({
      observation_date: row.observation_date,
      payload,
      observed_finished_at: row.observed_finished_at,
      target_id: row.target_id,
      source_binding_id: row.source_binding_id,
      account_scope: row.account_scope,
    });
  }
  return { ok: true, days,
    externalFlow: readExternalFlow(sql, context, { dateOnly: !externalFlowOn, allowMissingTable: true }),
  };
}

// --- Desk readbacks ---------------------------------------------------------

async function latestDeskReadbacks(cap, command) {
  const now = Date.now();
  const records = await cap.storage.list({ prefix: DESK_READBACK_PREFIX });
  const readbacks = {};
  for (const record of records.values()) {
    if (!record || record.owner !== command.owner || record.expires <= now) continue;
    const payload = record.payload;
    const targetId = payload?.target_id;
    if (typeof targetId !== "string" || !targetId) continue;
    const prev = readbacks[targetId];
    const prevMs = prev ? Date.parse(prev.read_at || "") : -Infinity;
    const currMs = Date.parse(payload.read_at || "");
    if (!prev || (Number.isFinite(currMs) ? (!Number.isFinite(prevMs) || currMs >= prevMs) : false)) {
      readbacks[targetId] = payload;
    }
  }
  return { readbacks };
}

// --- Human decisions --------------------------------------------------------

function humanDecisionRecordPayload(row) {
  let payload = {};
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    throw new HttpError("human_decision_record_invalid", 409);
  }
  return {
    request_key: row.request_key,
    kind: row.kind,
    subject_id: row.subject_id,
    material_key: row.material_key,
    action: row.action,
    actor: row.actor,
    decided_at: row.decided_at,
    target_json: row.target_json,
    payload,
  };
}

function humanDecisionMaterialRow(sql, kind, subjectId) {
  try {
    return sql.exec(
      "SELECT * FROM human_decision_material WHERE kind = ? AND subject_id = ?",
      kind, subjectId,
    ).toArray()[0] || null;
  } catch (error) {
    if (isMissingSqlTableError(error, "human_decision_material")) return null;
    throw error;
  }
}

function humanDecisionTerminalRow(sql, kind, subjectId, materialKey) {
  try {
    return sql.exec(
      "SELECT * FROM human_decision_record WHERE kind = ? AND subject_id = ? AND material_key = ? ORDER BY decided_at ASC LIMIT 1",
      kind, subjectId, materialKey,
    ).toArray()[0] || null;
  } catch (error) {
    if (isMissingSqlTableError(error, "human_decision_record")) return null;
    throw error;
  }
}

function readHumanDecision(sql, command, kind) {
  const subjectId = String(command.subject_id || "");
  const now = Number.isFinite(Number(command.now_ms)) ? Number(command.now_ms) : Date.now();
  const row = humanDecisionMaterialRow(sql, kind, subjectId);
  const expiry = (material) => material.expires_at_ms == null ? null : new Date(Number(material.expires_at_ms)).toISOString();
  const expired = (material) => material.expires_at_ms != null && now >= Number(material.expires_at_ms);
  if (command.exact_material_key !== undefined) {
    const materialKey = command.exact_material_key;
    if (!/^[0-9a-f]{64}$/.test(materialKey) || !subjectId || subjectId.length > 256) {
      throw new HttpError("human_decision_lookup_invalid", 400);
    }
    const terminal = humanDecisionTerminalRow(sql, kind, subjectId, materialKey);
    return {
      ok: true,
      exact_material_key: materialKey,
      decision: terminal ? humanDecisionRecordPayload(terminal) : null,
      current_material: row ? {
        matches: row.material_key === materialKey,
        eligible: Number(row.eligible) === 1 && !expired(row),
        expired: expired(row),
        expires_at: expiry(row),
        blocked: row.legacy_state === "blocked",
        ...(kind === "promotion" ? { review_binding: promotionMaterialReviewBinding(row) } : {}),
      } : null,
    };
  }
  if (!row) return { ok: true, migrated: false, blocked: false, eligible: false, expired: false, expires_at: null, material_key: null, decision: null };
  const terminal = humanDecisionTerminalRow(sql, kind, subjectId, row.material_key);
  return {
    ok: true,
    migrated: true,
    blocked: row.legacy_state === "blocked",
    eligible: Number(row.eligible) === 1 && !expired(row),
    expired: expired(row),
    expires_at: expiry(row),
    material_key: row.material_key,
    ...(kind === "promotion" ? { review_binding: promotionMaterialReviewBinding(row) } : {}),
    decision: terminal ? humanDecisionRecordPayload(terminal) : null,
  };
}

// --- Promotion applications -------------------------------------------------

function readApplicationLatest(sql, command) {
  let row;
  try {
    row = sql.exec(
      "SELECT * FROM research_promotion_applications WHERE ticket_id = ? ORDER BY created_at DESC LIMIT 1",
      command.ticket_id,
    ).toArray()[0];
  } catch (error) {
    if (isMissingSqlTableError(error, "research_promotion_applications")) return { ok: true, application: null };
    throw error;
  }
  return { ok: true, application: researchPromotionApplicationFromRow(row) };
}

// --- KV directory -----------------------------------------------------------

async function sharedManifest(store) {
  if (!store?.get) return null;
  const text = await store.get(MANIFEST_KEY);
  if (!text) return null;
  let state;
  try { state = JSON.parse(text); } catch { throw Error("kv_directory_unavailable"); }
  if (state.schema !== DIRECTORY_SCHEMA || !Array.isArray(state.keys) || !state.keys.every(indexedKey)
    || typeof state.complete !== "boolean" || !Number.isFinite(state.retry_at)
    || (state.complete && !Number.isFinite(state.scanned_at))) throw Error("kv_directory_unavailable");
  return state;
}

async function readDirectory(cap, command) {
  if (command.action !== "read" || !indexedKey(command.prefix)) throw Error("kv_directory_invalid_request");
  return cap.enqueueDirectoryRead(async () => {
    const stored = await cap.storage.get(DIRECTORY_STATE_KEY) || await sharedManifest(cap.configStore);
    const state = stored || { keys: [], complete: false, cursor: null, retry_at: 0, failures: 0 };
    if (!state.complete) {
      return { ok: false, complete: false, error: state.error || "kv_directory_uninitialized",
        retry_after: Math.max(60, Math.ceil(((state.retry_at || 0) - Date.now()) / 1000)) };
    }
    const keys = state.keys.filter(key => key.startsWith(command.prefix)).sort();
    const limit = bounded(command.limit, 100, 1, 100000);
    if (keys.length > limit) return { ok: false, error: "kv_directory_truncated", retry_after: 300 };
    return { ok: true, keys: keys.map(name => ({ name })), list_complete: true };
  });
}

// --- Dispatch ---------------------------------------------------------------

function requireActor(command) {
  if (typeof command.actor !== "string" || !command.actor) throw new HttpError("runtime_instance_actor_required", 400);
}

// RuntimeInstances.fetch preamble delegate for the fixed Desk read path,
// served before storage initialization.
export async function deskReadResponse(request, cap) {
  if (request.method === "GET") return respond(readInstanceState(cap.sql));
  if (request.method !== "POST") return respond({ ok: false, error: "method_not_allowed" }, 405);
  let command;
  try {
    command = await request.json();
  } catch {
    return respond({ ok: false, error: "invalid_runtime_instance_request" }, 400);
  }
  if (!command || typeof command !== "object" || Array.isArray(command)
      || !DESK_READ_ACTIONS.includes(command.action)) {
    return respond({ ok: false, error: "unsupported_desk_read_action" }, 400);
  }
  try {
    if (command.action === "account_facts_list") return respond(listAccountFactsObservations(cap.sql, command));
    if (command.action === "account_facts_history_read") return respond(readAccountFactsHistory(cap.sql, command, cap.externalFlowEnabled));
    if (command.action === "credential_maintenance_read") return respond(credentialMaintenanceCommand(cap.sql, command));
    if (command.action === "desk_readback_latest") {
      if (!command.owner || !command.actor) return respond({ ok: false, error: "login_required" }, 401);
      return respond(await latestDeskReadbacks(cap, command));
    }
    if (command.action === "owner_read" || command.action === "recovery_read" || command.action === "promotion_read") {
      requireActor(command);
      const kind = command.action === "owner_read" ? "owner" : command.action === "recovery_read" ? "recovery" : "promotion";
      return respond(readHumanDecision(cap.sql, command, kind));
    }
    if (command.action === "application_latest") {
      requireActor(command);
      return respond(readApplicationLatest(cap.sql, command));
    }
    if (command.action === "read") {
      const result = await readDirectory(cap, command);
      return respond(result, result.ok ? 200 : 503);
    }
    return respond({ ok: false, error: "unsupported_desk_read_action" }, 400);
  } catch (error) {
    if (error instanceof HttpError) return respond({ ok: false, error: error.message }, error.status);
    if (error instanceof CredentialMaintenanceError) return respond({ ok: false, error: error.message }, error.status);
    if (error?.message === "kv_directory_invalid_request") return respond({ ok: false, error: "kv_directory_invalid_request" }, 400);
    if (error?.message === "kv_directory_unavailable") return respond({ ok: false, error: "kv_directory_unavailable" }, 503);
    return respond({ ok: false, error: "desk_read_failed" }, 500);
  }
}

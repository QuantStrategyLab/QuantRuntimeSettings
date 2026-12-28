// Cold-safe Desk N1 readback path (`/internal/desk-read`) and shared pure-read
// SQL helpers reused by RuntimeInstances. Every action here reads SQLite or KV
// without initializing, creating, caching, or repairing anything; `/internal/desk-read`
// is dispatched before `initializeStorage`, and its SQL facade admits SELECT only.
import { isPlatformRetired } from "../../platform_adapters.js";
import { accountFactsIdentityDates } from "../account_facts/read.js";
import { readExecutions } from "../account_facts/executions.js";
import { externalFlowEnabled, readExternalFlow, readExternalFlowCoverage } from "../account_facts/external_flow.js";
import {
  ACCOUNT_FACTS_HISTORY_MAX_DAYS,
  ACCOUNT_FACTS_SUPPORTED_PLATFORMS,
  AccountFactsError,
  FIRSTRADE_ACCOUNT_FACTS_PLATFORM,
  IBKR_ACCOUNT_FACTS_PLATFORM,
  SCHWAB_ACCOUNT_FACTS_PLATFORM,
  normalizeAccountFactsHistoricalPayload,
  normalizeAccountFactsHistoryPayload,
  validFirstradeAccountId,
} from "../../account_facts.js";
import { CredentialMaintenanceError, credentialMaintenanceCommand } from "../../credentialMaintenance.js";
import { DeskReadbackStore } from "../desk/readback.js";
import { promotionMaterialReviewBinding } from "../human_decisions/helpers.js";
import { HttpError } from "../http_error.js";
import { DESK_READ_DO_PATH, indexedKey } from "../../kv_directory.js";
import { readPilotOps } from "./durable_object/pilot_ops.js";
import { readPilotControl } from "./durable_object/runtime_control.js";
import { runtimeInstanceAccountOptions } from "./command.js";
import { researchPromotionApplicationFromRow } from "./promotion_application_row.js";

export { DESK_READ_DO_PATH };

const ACCOUNT_FACTS_HISTORY_SOURCE_ACTIONS = Object.freeze([
  "account_facts_history_read",
  "account_facts_history_put",
  "account_period_return_read",
  "account_period_return_put",
  "account_daily_native_return_research_read",
  "account_executions_read",
  "account_executions_put",
]);
const DESK_READ_ACTIONS = Object.freeze([
  "market_benchmark_read",
  "pilot_ops_read",
  "runtime_control_pilot_read",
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

export function isMissingSqlTableError(error, table) {
  return new RegExp(`no such table:\\s*${table}\\b`, "i").test(String(error?.message || error));
}

// The only storage surface this path can reach: SELECT statements, KV reads and
// a read-only directory delegate serialized through KvDirectory.command.
export function deskReadCapability(storage, env, directoryRead = null) {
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
    externalFlowEnabled: externalFlowEnabled(env),
    readDirectory(prefix, limit) {
      if (typeof directoryRead !== "function") throw Error("kv_directory_unavailable");
      return directoryRead(prefix, limit);
    },
  });
}

const respond = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
});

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
    ok: true, revision: state.revision, instances: state.instances.filter(item => !isPlatformRetired(item.platform)), initialized: state.initialized,
    account_options: runtimeInstanceAccountOptions(state.instances), history: readHistory(sql),
    no_order: true, execution_authority_granted: false,
  };
}

// --- Account facts ----------------------------------------------------------

export function accountFactsStorageContext(command) {
  if (!ACCOUNT_FACTS_SUPPORTED_PLATFORMS.includes(command?.platform)
      || typeof command.account_key !== "string" || !command.account_key
      || typeof command.account_scope !== "string"
      || typeof command.account_selector !== "string"
      || typeof command.target_id !== "string"
      || typeof command.source_binding_id !== "string") {
    throw new HttpError("invalid_account_facts_account", 400);
  }
  const historyIds = command.history_source_binding_ids;
  if (historyIds !== undefined && (!ACCOUNT_FACTS_HISTORY_SOURCE_ACTIONS.includes(command.action)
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

export function validateAccountFactsStoragePayload(payload, context, { historical = false } = {}) {
  try {
    const normalize = historical ? normalizeAccountFactsHistoricalPayload : normalizeAccountFactsHistoryPayload;
    return normalize(payload, {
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

export function readAccountFactsRow(sql, platform, accountKey, context = null, { allowMissingTable = false } = {}) {
  let row;
  try {
    row = sql.exec(
      "SELECT payload_json, observed_finished_at, observation_date, target_id, source_binding_id, account_scope FROM account_facts_observation WHERE platform = ? AND account_key = ?",
      platform,
      accountKey,
    ).toArray()[0];
  } catch (error) {
    if (allowMissingTable && isMissingSqlTableError(error, "account_facts_observation")) return null;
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
    payload = validateAccountFactsStoragePayload(payload, context);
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

export function listAccountFactsObservations(sql, command) {
  const wanted = Array.isArray(command.accounts) ? command.accounts : [];
  const observations = [];
  for (const item of wanted) {
    if (!item || typeof item.platform !== "string" || typeof item.account_key !== "string") continue;
    const context = accountFactsStorageContext(item);
    try {
      const row = readAccountFactsRow(sql, context.platform, context.account_key, context, { allowMissingTable: true });
      if (row) observations.push(row);
    } catch (error) {
      // A trusted binding rotation makes older rows ineligible for display.
      // Keep them stored for audit, but treat them as absent until refreshed.
      if (!(error instanceof HttpError) || error.message !== "account_facts_identity_mismatch") throw error;
    }
  }
  return { ok: true, observations };
}

export function readAccountFactsHistory(sql, command, externalFlowOn) {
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
    payload = validateAccountFactsStoragePayload(payload, { ...context, source_binding_id: row.source_binding_id });
    days.push({
      observation_date: row.observation_date,
      payload,
      observed_finished_at: row.observed_finished_at,
      target_id: row.target_id,
      source_binding_id: row.source_binding_id,
      account_scope: row.account_scope,
    });
  }
  let executions;
  if (command.review === true && platform === IBKR_ACCOUNT_FACTS_PLATFORM) {
    try { executions = readExecutions(sql, context); } catch { /* Optional on old storage. */ }
  }
  return { ok: true, days, ...(executions ? { executions } : {}),
    externalFlow: readExternalFlow(sql, context, { dateOnly: !externalFlowOn, allowMissingTable: true }),
  };
}

// --- Desk readbacks ---------------------------------------------------------

function latestDeskReadbacks(cap, command) {
  return new DeskReadbackStore(cap.storage, () => {
    throw new Error("desk_readback_write_not_allowed");
  }).command({ action: "desk_readback_latest", owner: command.owner, actor: command.actor });
}

// --- Human decisions --------------------------------------------------------

export function humanDecisionRecordPayload(row) {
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

export function humanDecisionMaterialRow(sql, kind, subjectId, { allowMissingTable = false } = {}) {
  try {
    return sql.exec(
      "SELECT * FROM human_decision_material WHERE kind = ? AND subject_id = ?",
      kind, subjectId,
    ).toArray()[0] || null;
  } catch (error) {
    if (allowMissingTable && isMissingSqlTableError(error, "human_decision_material")) return null;
    throw error;
  }
}

export function humanDecisionTerminalRow(sql, kind, subjectId, materialKey, { allowMissingTable = false } = {}) {
  try {
    return sql.exec(
      "SELECT * FROM human_decision_record WHERE kind = ? AND subject_id = ? AND material_key = ? ORDER BY decided_at ASC LIMIT 1",
      kind, subjectId, materialKey,
    ).toArray()[0] || null;
  } catch (error) {
    if (allowMissingTable && isMissingSqlTableError(error, "human_decision_record")) return null;
    throw error;
  }
}

export function readHumanDecision(sql, command, kind) {
  const subjectId = String(command.subject_id || "");
  const now = Number.isFinite(Number(command.now_ms)) ? Number(command.now_ms) : Date.now();
  const row = humanDecisionMaterialRow(sql, kind, subjectId, { allowMissingTable: true });
  const expiry = (material) => material.expires_at_ms == null ? null : new Date(Number(material.expires_at_ms)).toISOString();
  const expired = (material) => material.expires_at_ms != null && now >= Number(material.expires_at_ms);
  // Historical receipt lookup deliberately does not substitute the current material.
  // It grants no eligibility or authority to act on the current material.
  if (command.exact_material_key !== undefined) {
    const materialKey = command.exact_material_key;
    if (!/^[0-9a-f]{64}$/.test(materialKey) || !subjectId || subjectId.length > 256) {
      throw new HttpError("human_decision_lookup_invalid", 400);
    }
    const terminal = humanDecisionTerminalRow(sql, kind, subjectId, materialKey, { allowMissingTable: true });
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
  const terminal = humanDecisionTerminalRow(sql, kind, subjectId, row.material_key, { allowMissingTable: true });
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

export function readApplicationLatest(sql, command, { allowMissingTable = false } = {}) {
  let row;
  try {
    row = sql.exec(
      "SELECT * FROM research_promotion_applications WHERE ticket_id = ? ORDER BY created_at DESC LIMIT 1",
      command.ticket_id,
    ).toArray()[0];
  } catch (error) {
    if (allowMissingTable && isMissingSqlTableError(error, "research_promotion_applications")) return { ok: true, application: null };
    throw error;
  }
  return { ok: true, application: researchPromotionApplicationFromRow(row) };
}

function reportMarket(sql, { from, to }) {
  try {
    // At most four fields for eleven funds over the account retention window.
    const limit = 4 * 11 * ACCOUNT_FACTS_HISTORY_MAX_DAYS;
    const points = sql.exec(`SELECT series_id, observation_date, close FROM market_benchmark_daily
      WHERE observation_date BETWEEN ? AND ? AND series_id LIKE '%.%' LIMIT ?`, from, to, limit + 1).toArray();
    if (points.length > limit) throw new Error("market_history_truncated");
    return { ok: true, points };
  } catch (error) {
    if (isMissingSqlTableError(error, "market_benchmark_daily")) return { ok: true, points: [] };
    throw error;
  }
}

// --- Dispatch ---------------------------------------------------------------

function requireActor(command) {
  if (typeof command.actor !== "string" || !command.actor) throw new HttpError("runtime_instance_actor_required", 400);
}

// RuntimeInstances.fetch preamble delegate for the fixed Desk read path,
// served before storage initialization. Mirrors the ordinary DO's Worker-trusted
// model: Worker routes enforce session auth before invoking read-only DO actions.
export async function deskReadResponse(request, cap) {
  try {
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
    if (command.action === "market_benchmark_read") return respond(reportMarket(cap.sql, command));
    if (command.action === "pilot_ops_read") return respond(readPilotOps(cap.sql, command.status));
    if (command.action === "runtime_control_pilot_read") return respond(readPilotControl(cap.sql, readState(cap.sql), command));
    if (command.action === "account_facts_list") return respond(listAccountFactsObservations(cap.sql, command));
    if (command.action === "account_facts_history_read") return respond(readAccountFactsHistory(cap.sql, command, cap.externalFlowEnabled));
    if (command.action === "credential_maintenance_read") return respond(credentialMaintenanceCommand(cap.sql, command));
    if (command.action === "desk_readback_latest") {
      if (typeof command.owner !== "string" || !command.owner || typeof command.actor !== "string" || !command.actor) {
        return respond({ ok: false, error: "login_required" }, 401);
      }
      return respond(await latestDeskReadbacks(cap, command));
    }
    if (command.action === "owner_read" || command.action === "recovery_read" || command.action === "promotion_read") {
      requireActor(command);
      const kind = command.action === "owner_read" ? "owner" : command.action === "recovery_read" ? "recovery" : "promotion";
      return respond(readHumanDecision(cap.sql, command, kind));
    }
    if (command.action === "application_latest") {
      requireActor(command);
      return respond(readApplicationLatest(cap.sql, command, { allowMissingTable: true }));
    }
    if (command.action === "read") {
      if (!indexedKey(command.prefix)) throw Error("kv_directory_invalid_request");
      const result = await cap.readDirectory(command.prefix, command.limit);
      if (!result || typeof result !== "object") throw Error("kv_directory_unavailable");
      return respond(result, result.ok ? 200 : 503);
    }
    return respond({ ok: false, error: "unsupported_desk_read_action" }, 400);
  } catch (error) {
    if (error instanceof HttpError) return respond({ ok: false, error: error.message }, error.status);
    if (error instanceof CredentialMaintenanceError) return respond({ ok: false, error: error.message }, error.status);
    if (error?.message === "kv_directory_invalid_request") return respond({ ok: false, error: "kv_directory_invalid_request" }, 400);
    if (error?.message === "kv_directory_unavailable") return respond({ ok: false, error: "kv_directory_unavailable" }, 503);
    console.error("desk_read_failed", error?.name || "Error");
    return respond({ ok: false, error: "desk_read_failed" }, 500);
  }
}

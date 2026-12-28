// runtime_control methods for RuntimeInstances, extracted from durable_object.js.
import { HttpError } from "../../http_error.js";
import { accountSettingsIdentity, accountSettingsIdentityIsComplete } from "../../account_settings/helpers.js";
import { riskProfileScopeId } from "../../risk_profile_bindings/helpers.js";
import { RISK_TIER_POLICY_BINDINGS } from "../../console_api/risk_tiers.js";
import { HK_STOP_REQUEST_ID, HK_STOP_TARGET_ID } from "../../hk_stop/constants.js";
import { hkStopDigestOrEmpty, hkStopIdentityComplete, hkStopSourceIdentity } from "../../hk_stop/helpers.js";
import { canonicalResearchTaskJson } from "../../research_task/helpers.js";
import { readConfigJson, writeConfigJson } from "../../config_kv.js";
import { pilotOpsCommand } from "./pilot_ops.js";
import { pilotRoleMatches, runtimeControlIdentityIsComplete } from "../../runtime_control/helpers.js";

function latestPilotStop(sql, platform, key) {
  const row = sql.exec(`SELECT * FROM runtime_pilot_stop WHERE platform = ? AND canonical_account_key = ?
    ORDER BY stop_revision DESC LIMIT 1`, platform, key).toArray()[0];
  if (!row) return null;
  if (!Number.isSafeInteger(row.stop_revision) || row.stop_revision < 1
      || !(row.halted === 1 && ["paused", "snapshot_only"].includes(row.reason)
        || row.halted === 0 && row.reason === "resume")
      || !Number.isFinite(Date.parse(row.updated_at))) throw new HttpError("pilot_stop_invalid", 503);
  return { ...row, halted: row.halted === 1 };
}

// This path has only SELECT capability. Never import legacy risk bindings on a permit read.
export function readPilotControl(sql, state, command) {
  if (!state.initialized) throw new HttpError("pilot_control_unavailable", 503);
  const { platform, key } = command;
  const matches = state.instances.filter(item => item.kind === "existing" && item.platform === platform && item.key === key);
  const item = matches[0];
  const target_id = command.joint ? `ibkr/${item?.config.target_name}` : command.target_id;
  if (platform !== "ibkr" || matches.length !== 1 || item.config.key !== key
      || target_id !== `${platform}/${item.config.target_name}`) throw new HttpError("pilot_identity_conflict", 409);
  if (!sql.exec("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'runtime_pilot_stop'").toArray().length) {
    throw new HttpError("pilot_stop_missing", 409);
  }
  const record = latestPilotStop(sql, platform, key);
  if (!record) throw new HttpError("pilot_stop_missing", 409);
  const identity = accountSettingsIdentity(item);
  if (record.target_id !== target_id || record.identity_json !== canonicalResearchTaskJson(identity)
      || !accountSettingsIdentityIsComplete(identity)) throw new HttpError("pilot_identity_conflict", 409);
  const stop = { stop_revision: record.stop_revision, halted: record.halted, reason: record.reason,
    updated_at: record.updated_at, request_id: record.request_id };
  if (command.joint) {
    if (identity.broker_environment !== "live" || !HK_STOP_REQUEST_ID.test(record.request_id)
        || (record.stop_request_id != null && (!HK_STOP_REQUEST_ID.test(record.stop_request_id)
          || !["pause", "emergency"].includes(record.kind) || !record.halted))) throw new HttpError("pilot_stop_invalid", 503);
    return { ok: true, service: "live", kind: record.kind ?? (record.halted ? "pause" : "resume"),
      request_id: record.stop_request_id ?? record.request_id, runtime_request_id: record.request_id,
      enabled: !record.halted, stop_revision: record.stop_revision };
  }
  if (record.halted || command.stop_only === true) return { ok: true, stop };
  const risk = sql.exec("SELECT revision, bindings_json FROM risk_profile_authority WHERE id = 1").toArray()[0];
  const bindings = risk && JSON.parse(risk.bindings_json).filter(binding =>
    binding.scope_id === riskProfileScopeId(platform, identity.target_name));
  const binding = bindings?.[0];
  const tier = binding?.profile_selection?.risk_preference;
  if (bindings?.length !== 1 || binding.platform !== platform || binding.target_name !== identity.target_name
      || binding.no_order !== true || binding.execution_authority_granted !== false
      || !Object.hasOwn(RISK_TIER_POLICY_BINDINGS, tier)
      || binding.profile_selection.profile_id !== RISK_TIER_POLICY_BINDINGS[tier].profile_id) {
    throw new HttpError("pilot_risk_invalid", 409);
  }
  return { ok: true, stop, entry: item.config, revision: state.revision, risk_revision: risk.revision, risk_tier: tier };
}

export const runtime_controlMethods = {
  // Commit the latch immediately, even if an older KV request is still in flight.
  // Only the mirror is queued. A superseded transition cannot report success.
  async mirrorPilotRole({ record, replayed }) {
    const { platform, canonical_account_key: key, target_id, request_id, stop_revision, halted, updated_at } = record;
    const roleKey = `account_observation_role:${platform}/${key}`;
    const env = { STRATEGY_SWITCH_CONFIG: this.pilotRoleStore };
    const current = () => latestPilotStop(this.sql, platform, key)?.stop_revision === stop_revision;
    this.pilotMirrors ??= new Map();
    const previous = this.pilotMirrors.get(roleKey);
    const mirror = async () => {
      try {
        if (previous) await previous;
        if (!current()) return false;
        if (!replayed) {
          await writeConfigJson(env, roleKey, { target_id, request_id, stop_revision, halted, updated_at,
            observation_role: halted ? record.reason : "active", updated_by: record.actor });
        }
        const role = await readConfigJson(env, roleKey);
        return current() && pilotRoleMatches(role, record, target_id);
      } catch {
        return false;
      }
    };
    const pending = mirror();
    this.pilotMirrors.set(roleKey, pending);
    try {
      return await pending;
    } finally {
      if (this.pilotMirrors.get(roleKey) === pending) this.pilotMirrors.delete(roleKey);
    }
  },

  writePilotControl(command, identity) {
    const { action, platform, key, actor, requested_at, expected_stop_revision, stop_request_id, kind } = command;
    const target_id = command.joint ? `ibkr/${identity.target_name}` : command.target_id;
    let { request_id } = command;
    const resume = action === "runtime_control_pilot_resume";
    const reason = resume ? "resume" : command.reason;
    if (platform !== "ibkr" || target_id !== `${platform}/${identity.target_name}`
        || identity.broker_environment !== "live") throw new HttpError("pilot_identity_conflict", 409);
    if (typeof request_id !== "string" || !HK_STOP_REQUEST_ID.test(request_id) || typeof actor !== "string" || !actor
        || !Number.isFinite(Date.parse(requested_at)) || (!resume && !["paused", "snapshot_only"].includes(reason))) {
      throw new HttpError("pilot_request_invalid", 400);
    }
    const cas = resume || expected_stop_revision !== undefined;
    if (cas && (actor !== "qio" || !command.joint || !Number.isSafeInteger(expected_stop_revision)
        || expected_stop_revision < 1)) throw new HttpError("pilot_revision_conflict", 409);
    if (stop_request_id && (!HK_STOP_REQUEST_ID.test(stop_request_id) || !["pause", "emergency"].includes(kind)
        || stop_request_id === request_id || cas)) throw new HttpError("pilot_request_invalid", 400);
    // Provision on a stop command only. Cold reads must never initialize pilot storage.
    if (!resume) this.sql.exec(`CREATE TABLE IF NOT EXISTS runtime_pilot_stop (
      platform TEXT NOT NULL, canonical_account_key TEXT NOT NULL, target_id TEXT NOT NULL,
      identity_json TEXT NOT NULL, stop_revision INTEGER NOT NULL, halted INTEGER NOT NULL,
      reason TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE, actor TEXT NOT NULL,
      requested_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (platform, canonical_account_key, stop_revision)
    )`);
    if (resume && !this.sql.exec("SELECT 1 FROM sqlite_schema WHERE name = 'runtime_pilot_stop'").toArray().length) {
      throw new HttpError("pilot_revision_conflict", 409);
    }
    const current = latestPilotStop(this.sql, platform, key);
    const identityJson = canonicalResearchTaskJson(identity);
    if (cas && (current?.stop_revision !== expected_stop_revision || current.identity_json !== identityJson
        || (resume && !current.halted))) throw new HttpError("pilot_revision_conflict", 409);
    if (!this.sql.exec("PRAGMA table_info(runtime_pilot_stop)").toArray().some(column => column.name === "kind")) {
      this.sql.exec("ALTER TABLE runtime_pilot_stop ADD COLUMN kind TEXT");
      this.sql.exec("ALTER TABLE runtime_pilot_stop ADD COLUMN stop_request_id TEXT");
      this.sql.exec("CREATE UNIQUE INDEX pilot_stop_link ON runtime_pilot_stop(stop_request_id)");
    }
    if (stop_request_id) {
      const prior = this.sql.exec("SELECT request_id FROM runtime_pilot_stop WHERE stop_request_id = ?", stop_request_id).toArray()[0];
      if (prior) request_id = prior.request_id;
    }
    const seen = this.sql.exec("SELECT 1 FROM runtime_pilot_stop WHERE request_id = ?", request_id).toArray()[0];
    if (seen) {
      if (current?.request_id !== request_id || current.reason !== reason || current.actor !== actor
          || current.identity_json !== identityJson || cas || current.stop_request_id !== (stop_request_id ?? null)
          || current.kind !== (kind ?? null)) {
        throw new HttpError("pilot_request_conflict", 409);
      }
      return { ok: true, replayed: true, record: current };
    }
    const revision = (current?.stop_revision ?? 0) + 1;
    if (!Number.isSafeInteger(revision)) throw new HttpError("pilot_stop_invalid", 503);
    // Each committed transition is also its audit record and replay key.
    this.sql.exec(`INSERT INTO runtime_pilot_stop
      (platform, canonical_account_key, target_id, identity_json, stop_revision, halted, reason,
       request_id, actor, requested_at, updated_at, stop_request_id, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      platform, key, target_id, identityJson, revision, resume ? 0 : 1, reason,
      request_id, actor, requested_at, new Date().toISOString(), stop_request_id ?? null, kind ?? null);
    return { ok: true, replayed: false, record: latestPilotStop(this.sql, platform, key) };
  },

  runtimeControlCommand(command) {
    if (command.action === "pilot_ops_confirm" || command.action === "pilot_ops_claim" || command.action === "pilot_ops_record") {
      return pilotOpsCommand(this.sql, command);
    }
    const platform = command?.platform;
    const key = command?.key;
    if (!["ibkr", "schwab"].includes(platform) || typeof key !== "string" || !key) throw new HttpError("runtime_control_target_invalid", 400);
    const found = this.existingAccountInstance(platform, key);
    const identity = found.identity;
    if (!runtimeControlIdentityIsComplete(identity)) throw new HttpError("runtime_control_identity_incomplete", 409);
    if (command.action === "runtime_control_pilot_stop" || command.action === "runtime_control_pilot_resume") {
      if (found.item.config.key !== key || found.state.instances.filter(item =>
        item.kind === "existing" && item.platform === platform && item.key === key).length !== 1) {
        throw new HttpError("pilot_identity_conflict", 409);
      }
      return this.writePilotControl(command, identity);
    }
    const targetId = `${platform}/${identity.target_name}`;
    const latest = () => {
      const row = this.sql.exec("SELECT * FROM hk_stop_request WHERE target_id = ? ORDER BY requested_at DESC, rowid DESC LIMIT 1", targetId).toArray()[0];
      return row ? { ...this.hkStopPublic(row), result_json: row.result_json || null } : null;
    };
    const byRequestId = (id) => {
      const row = this.sql.exec("SELECT * FROM hk_stop_request WHERE request_id = ?", id).toArray()[0];
      return row ? { ...this.hkStopPublic(row), result_json: row.result_json || null } : null;
    };
    const resultDetails = (id) => {
      try {
        const parsed = JSON.parse(byRequestId(id)?.result_json || "{}");
        if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error("invalid");
        return parsed;
      } catch {
        throw new HttpError("runtime_control_result_invalid", 409);
      }
    };
    if (command.action === "runtime_control_read") return { ok: true, record: latest() };
    const requestId = String(command.request_id || "");
    if (!HK_STOP_REQUEST_ID.test(requestId)) throw new HttpError("runtime_control_request_invalid", 400);
    const stored = this.hkStopStored(requestId);
    if (command.action === "runtime_control_claim") {
      if (!["enable", "disable"].includes(command.operation) || !Number.isSafeInteger(command.source_revision)
          || found.state.revision !== command.source_revision
          || canonicalResearchTaskJson(identity) !== canonicalResearchTaskJson(command.identity)) throw new HttpError("runtime_control_identity_conflict", 409);
      if (stored) {
        if (stored.target_id !== targetId || stored.action !== command.operation || stored.identity_json !== canonicalResearchTaskJson(identity)) throw new HttpError("runtime_control_identity_conflict", 409);
        return { ok: true, state: "replay", record: stored };
      }
      const open = this.hkStopPublic(this.sql.exec(
        "SELECT * FROM hk_stop_request WHERE target_id = ? AND phase IN ('reserved', 'unknown', 'accepted', 'partial') ORDER BY requested_at ASC LIMIT 1", targetId,
      ).toArray()[0]);
      if (open) return { ok: true, state: "blocked", record: open };
      const now = new Date().toISOString();
      this.sql.exec(`INSERT INTO hk_stop_request
        (request_id, target_id, identity_json, source_revision, action, requested_at, phase, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?)`, requestId, targetId, canonicalResearchTaskJson(identity), command.source_revision, command.operation, now, now);
      return { ok: true, state: "reserved", record: this.hkStopStored(requestId) };
    }
    if (!stored || stored.target_id !== targetId || stored.identity_json !== canonicalResearchTaskJson(identity)) throw new HttpError("runtime_control_identity_conflict", 409);
    if (command.action === "runtime_control_record") {
      if (!["accepted", "unknown", "rejected"].includes(command.phase)) throw new HttpError("runtime_control_result_invalid", 400);
      if (command.run_id != null && !/^[1-9][0-9]*$/.test(String(command.run_id))) throw new HttpError("runtime_control_result_invalid", 400);
      if (stored.workflow_run_id && command.run_id && String(stored.workflow_run_id) !== String(command.run_id)) throw new HttpError("runtime_control_result_invalid", 409);
      if (stored.phase === "reserved") this.sql.exec(
        "UPDATE hk_stop_request SET phase = ?, dispatch_result = ?, workflow_run_id = ?, updated_at = ? WHERE request_id = ? AND phase = 'reserved'",
        command.phase, command.phase, command.run_id || null, new Date().toISOString(), requestId,
      );
      else if (stored.phase === "unknown" && !stored.workflow_run_id && command.run_id) this.sql.exec(
        "UPDATE hk_stop_request SET workflow_run_id = ?, updated_at = ? WHERE request_id = ? AND phase = 'unknown' AND workflow_run_id IS NULL",
        String(command.run_id), new Date().toISOString(), requestId,
      );
      return { ok: true, record: this.hkStopStored(requestId) };
    }
    if (command.action === "runtime_control_capture") {
      if (!stored.workflow_run_id || String(stored.workflow_run_id) !== String(command.run_id)
          || !/^[1-9][0-9]*$/.test(String(command.platform_run_id || ""))) throw new HttpError("runtime_control_result_invalid", 400);
      const details = resultDetails(requestId);
      if (details.platform_run_id && details.platform_run_id !== String(command.platform_run_id)) throw new HttpError("runtime_control_result_invalid", 409);
      details.platform_run_id = String(command.platform_run_id);
      if (["platform_result_unavailable", "platform_dispatch_unverified"].includes(command.reason)) details.reason = command.reason;
      this.sql.exec("UPDATE hk_stop_request SET result_json = ?, updated_at = ? WHERE request_id = ?", JSON.stringify(details), new Date().toISOString(), requestId);
      return { ok: true, record: byRequestId(requestId) };
    }
    if (command.action === "runtime_control_begin_check") {
      const details = resultDetails(requestId);
      if (!["unknown", "accepted", "partial"].includes(stored.phase) || !details.platform_run_id) throw new HttpError("runtime_control_check_unavailable", 409);
      if (details.check_id && !details.check_complete) return { ok: true, state: "replay", record: byRequestId(requestId) };
      if (!HK_STOP_REQUEST_ID.test(String(command.check_id || ""))) throw new HttpError("runtime_control_request_invalid", 400);
      Object.assign(details, { check_id: command.check_id, check_run_id: null, check_complete: false, check_requested_at: new Date().toISOString() });
      this.sql.exec("UPDATE hk_stop_request SET result_json = ?, updated_at = ? WHERE request_id = ?", JSON.stringify(details), new Date().toISOString(), requestId);
      return { ok: true, state: "reserved", record: byRequestId(requestId) };
    }
    if (command.action === "runtime_control_record_check") {
      const details = resultDetails(requestId);
      if (!details.check_id || details.check_id !== command.check_id) throw new HttpError("runtime_control_result_invalid", 409);
      if (command.run_id != null && !/^[1-9][0-9]*$/.test(String(command.run_id))) throw new HttpError("runtime_control_result_invalid", 400);
      if (details.check_run_id && command.run_id && details.check_run_id !== String(command.run_id)) throw new HttpError("runtime_control_result_invalid", 409);
      if (command.run_id) details.check_run_id = String(command.run_id);
      if (command.complete === true) details.check_complete = true;
      if (command.reason === "readback_dispatch_rejected") details.reason = command.reason;
      this.sql.exec("UPDATE hk_stop_request SET result_json = ?, updated_at = ? WHERE request_id = ?", JSON.stringify(details), new Date().toISOString(), requestId);
      return { ok: true, record: byRequestId(requestId) };
    }
    if (command.action === "runtime_control_resolve") {
      if (!["applied", "partial", "protected", "rejected"].includes(command.phase) || !command.run_id
          || String(stored.workflow_run_id) !== String(command.run_id)) throw new HttpError("runtime_control_result_invalid", 400);
      const details = resultDetails(requestId);
      if (command.check_id) {
        if (details.check_id !== command.check_id || details.check_run_id !== String(command.check_run_id) || details.check_complete !== true) {
          throw new HttpError("runtime_control_result_invalid", 409);
        }
      }
      const reason = ["runtime_control_workflow_permission_denied", "runtime_control_workflow_unavailable", "runtime_control_target_unsupported", "stop_source_permission_denied", "stop_source_not_accessible", "platform_dispatch_rejected", "platform_result_unavailable", "platform_dispatch_unverified"].includes(command.reason) ? command.reason : null;
      if (["accepted", "unknown", "partial"].includes(stored.phase)) this.sql.exec(
        "UPDATE hk_stop_request SET phase = ?, result_json = ?, updated_at = ? WHERE request_id = ?", command.phase, JSON.stringify({ ...details, reason }), new Date().toISOString(), requestId,
      );
      return { ok: true, record: byRequestId(requestId) };
    }
    throw new HttpError("runtime_control_action_invalid", 400);
  },

  hkStopCommand(command) {
    if (command?.action === "hk_stop_read") return { ok: true, record: this.hkStopOpen() || this.hkStopLatest() };
    if (command?.action === "hk_stop_claim") return this.hkStopClaim(command);
    if (command?.action === "hk_stop_record") return this.hkStopRecord(command);
    if (command?.action === "hk_stop_accept_result") return this.hkStopAcceptResult(command);
    throw new HttpError("unsupported_hk_stop_action", 400);
  },

  hkStopPublic(row) {
    if (!row) return null;
    return {
      target_id: row.target_id,
      request_id: row.request_id,
      identity_json: row.identity_json,
      source_revision: Number(row.source_revision),
      action: row.action,
      requested_at: row.requested_at,
      phase: row.phase,
      dispatch_result: row.dispatch_result || null,
      workflow_run_id: row.workflow_run_id || null,
      workflow_run_attempt: row.workflow_run_attempt || null,
      source_identity_sha256: row.source_identity_sha256 || null,
      runtime_identity_sha256: row.runtime_identity_sha256 || null,
      updated_at: row.updated_at,
    };
  },

  hkStopStored(requestId) {
    return this.hkStopPublic(this.sql.exec("SELECT * FROM hk_stop_request WHERE request_id = ?", requestId).toArray()[0]);
  },

  hkStopOpen() {
    return this.hkStopPublic(this.sql.exec(
      "SELECT * FROM hk_stop_request WHERE target_id = ? AND phase IN ('reserved', 'unknown', 'accepted', 'stopped') ORDER BY requested_at ASC",
      HK_STOP_TARGET_ID,
    ).toArray()[0]);
  },

  hkStopLatest() {
    return this.hkStopPublic(this.sql.exec(
      "SELECT * FROM hk_stop_request WHERE target_id = ? ORDER BY requested_at DESC",
      HK_STOP_TARGET_ID,
    ).toArray()[0]);
  },

  hkStopLiveIdentity(sourceRevision, identity) {
    let found;
    try {
      found = this.existingAccountInstance("longbridge", "hk");
    } catch {
      throw new HttpError("hk_stop_source_conflict", 409);
    }
    if (found.state.revision !== sourceRevision) throw new HttpError("hk_stop_source_conflict", 409);
    const live = hkStopSourceIdentity(found.item.config, found.item);
    if (!hkStopIdentityComplete(live) || canonicalResearchTaskJson(live) !== canonicalResearchTaskJson(identity)) {
      throw new HttpError("hk_stop_source_conflict", 409);
    }
    return live;
  },

  hkStopClaim(command) {
    const requestId = String(command.request_id || "").toLowerCase();
    if (!HK_STOP_REQUEST_ID.test(requestId)) throw new HttpError("invalid_hk_stop_request_id", 400);
    if (command.action_name !== "stop") throw new HttpError("hk_stop_action_conflict", 409);
    const identity = command.identity;
    if (!identity || Array.isArray(identity) || typeof identity !== "object") throw new HttpError("hk_stop_identity_incomplete", 400);
    if (!Number.isSafeInteger(command.source_revision)) throw new HttpError("hk_stop_source_conflict", 409);
    const storedIdentity = canonicalResearchTaskJson(identity);
    const existing = this.hkStopStored(requestId);
    if (existing) {
      if (existing.action !== "stop" || existing.identity_json !== storedIdentity) {
        throw new HttpError("hk_stop_identity_conflict", 409);
      }
      return { ok: true, state: "replay", record: existing };
    }
    const open = this.hkStopOpen();
    if (open) {
      if (open.identity_json !== storedIdentity) throw new HttpError("hk_stop_identity_conflict", 409);
      return { ok: true, state: "blocked", record: open };
    }
    this.hkStopLiveIdentity(command.source_revision, identity);
    const sourceHash = hkStopDigestOrEmpty(command.source_identity_sha256);
    const runtimeHash = hkStopDigestOrEmpty(command.runtime_identity_sha256);
    if ((sourceHash === "") !== (runtimeHash === "")) throw new HttpError("hk_stop_identity_incomplete", 400);
    const now = new Date().toISOString();
    this.sql.exec(
      `INSERT INTO hk_stop_request (
        request_id, target_id, identity_json, source_revision, action, requested_at, phase, dispatch_result, workflow_run_id, workflow_run_attempt, source_identity_sha256, runtime_identity_sha256, updated_at
      ) VALUES (?, ?, ?, ?, 'stop', ?, 'reserved', NULL, NULL, NULL, ?, ?, ?)`,
      requestId, HK_STOP_TARGET_ID, storedIdentity, command.source_revision, now, sourceHash || null, runtimeHash || null, now,
    );
    return { ok: true, state: "reserved", record: this.hkStopStored(requestId) };
  },

  hkStopRecord(command) {
    const requestId = String(command.request_id || "").toLowerCase();
    const phase = command.phase;
    if (!HK_STOP_REQUEST_ID.test(requestId) || !["accepted", "rejected", "unknown"].includes(phase)) {
      throw new HttpError("hk_stop_result_rejected", 400);
    }
    const existing = this.hkStopStored(requestId);
    if (!existing) throw new HttpError("hk_stop_request_conflict", 409);
    if (existing.phase === "stopped" || existing.phase !== "reserved") return { ok: true, recorded: false, record: existing };
    const now = new Date().toISOString();
    this.sql.exec(
      "UPDATE hk_stop_request SET phase = ?, dispatch_result = ?, updated_at = ? WHERE request_id = ? AND phase = 'reserved'",
      phase, phase, now, requestId,
    );
    return { ok: true, recorded: true, record: this.hkStopStored(requestId) };
  },

  hkStopAcceptResult(command) {
    const result = command?.result;
    const now = Date.parse(command?.now);
    if (!result?.producer || !result.readback) throw new HttpError("hk_stop_result_rejected", 400);
    const producerRunId = String(result.producer.run_id ?? "").trim();
    const producerRunAttempt = String(result.producer.run_attempt ?? "").trim();
    if (!/^[1-9][0-9]*$/.test(producerRunId) || !/^[1-9][0-9]*$/.test(producerRunAttempt)) {
      throw new HttpError("hk_stop_result_rejected", 400);
    }
    const requestId = String(result?.request_id || "").toLowerCase();
    if (!HK_STOP_REQUEST_ID.test(requestId) || !Number.isFinite(now)) throw new HttpError("hk_stop_result_rejected", 400);
    const row = this.sql.exec("SELECT * FROM hk_stop_request WHERE request_id = ?", requestId).toArray()[0];
    if (!row) throw new HttpError("hk_stop_request_conflict", 409);
    if (!row.source_identity_sha256 || !row.runtime_identity_sha256) {
      throw new HttpError("hk_stop_result_unlinked", 409);
    }
    const requestedAt = Date.parse(row.requested_at);
    const observedAt = Date.parse(result.observed_at);
    if (!Number.isFinite(requestedAt) || !Number.isFinite(observedAt)) throw new HttpError("hk_stop_result_rejected", 400);
    if (result.source_revision !== Number(row.source_revision)
      || result.source_identity_sha256 !== row.source_identity_sha256
      || result.runtime_identity_sha256 !== row.runtime_identity_sha256
      || result.target_id !== row.target_id) {
      throw new HttpError("hk_stop_identity_conflict", 409);
    }
    let live;
    try {
      live = this.existingAccountInstance("longbridge", "hk");
    } catch {
      throw new HttpError("hk_stop_identity_conflict", 409);
    }
    const current = hkStopSourceIdentity(live.item.config, live.item);
    if (!hkStopIdentityComplete(current) || canonicalResearchTaskJson(current) !== row.identity_json) {
      throw new HttpError("hk_stop_identity_conflict", 409);
    }
    if (observedAt < requestedAt || observedAt > now + 60000) throw new HttpError("hk_stop_result_stale", 409);
    const canonical = canonicalResearchTaskJson(result);
    const sameRun = String(row.workflow_run_id ?? "") === producerRunId && String(row.workflow_run_attempt ?? "") === producerRunAttempt;
    if (row.phase === "stopped") {
      if (row.result_json === canonical && sameRun) return { ok: true, replayed: true, record: this.hkStopStored(requestId) };
      throw new HttpError("hk_stop_result_conflict", 409);
    }
    if (!["reserved", "accepted", "unknown"].includes(row.phase)) throw new HttpError("hk_stop_result_conflict", 409);
    if (now - requestedAt > 24 * 60 * 60 * 1000) throw new HttpError("hk_stop_result_stale", 409);
    const stamp = new Date(now).toISOString();
    this.sql.exec(
      `UPDATE hk_stop_request
       SET phase = 'stopped', workflow_run_id = ?, workflow_run_attempt = ?, result_json = ?, stopped_at = ?, updated_at = ?
       WHERE request_id = ? AND phase IN ('reserved', 'accepted', 'unknown')`,
      producerRunId, producerRunAttempt, canonical, stamp, stamp, requestId,
    );
    const stored = this.hkStopStored(requestId);
    if (stored?.phase !== "stopped") throw new HttpError("hk_stop_result_conflict", 409);
    return { ok: true, replayed: false, record: stored };
  },
};

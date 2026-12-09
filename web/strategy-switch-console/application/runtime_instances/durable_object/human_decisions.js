// human_decisions methods for RuntimeInstances, extracted from durable_object.js.
import { HttpError } from "../../http_error.js";
import { promotionMaterialReviewBinding, promotionReviewBindingsMatch } from "../../human_decisions/helpers.js";
import { humanDecisionMaterialRow, humanDecisionRecordPayload, humanDecisionTerminalRow, readHumanDecision } from "../desk_n1_readback.js";

export const human_decisionsMethods = {
  humanDecisionCommand(command) {
    return this.storage.transactionSync(() => {
      if (!command || typeof command.actor !== "string" || !command.actor) {
        throw new HttpError("runtime_instance_actor_required", 400);
      }
      if (command.action === "owner_sync_materials") return this.syncHumanDecisionMaterials(command, "owner");
      if (command.action === "recovery_sync_materials") return this.syncHumanDecisionMaterials(command, "recovery");
      if (command.action === "promotion_sync_materials") return this.syncHumanDecisionMaterials(command, "promotion");
      if (command.action === "owner_decide") return this.writeHumanDecision(command, "owner");
      if (command.action === "recovery_decide") return this.writeHumanDecision(command, "recovery");
      if (command.action === "promotion_decide") return this.writeHumanDecision(command, "promotion");
      if (command.action === "owner_read") return this.readHumanDecision(command, "owner");
      if (command.action === "recovery_read") return this.readHumanDecision(command, "recovery");
      if (command.action === "promotion_read") return this.readHumanDecision(command, "promotion");
      throw new HttpError("unsupported_human_decision_action", 400);
    });
  },

  humanDecisionMaterialRow(kind, subjectId, options = {}) {
    return humanDecisionMaterialRow(this.sql, kind, subjectId, options);
  },

  humanDecisionTerminalRow(kind, subjectId, materialKey, options = {}) {
    return humanDecisionTerminalRow(this.sql, kind, subjectId, materialKey, options);
  },

  humanDecisionRecordPayload(row) {
    return humanDecisionRecordPayload(row);
  },

  humanDecisionSourceRow(kind, subjectId, sourceId) {
    return this.sql.exec(
      "SELECT * FROM human_decision_source_material WHERE kind = ? AND subject_id = ? AND source_id = ?",
      kind, subjectId, sourceId,
    ).toArray()[0] || null;
  },

  upsertHumanDecisionSource(kind, subjectId, sourceId, item, eligible, updatedAt) {
    if (this.humanDecisionSourceRow(kind, subjectId, sourceId)) {
      this.sql.exec(
        `UPDATE human_decision_source_material
         SET material_key = ?, summary_json = ?, eligible = ?, expires_at_ms = ?, updated_at = ?
         WHERE kind = ? AND subject_id = ? AND source_id = ?`,
        item.material_key, item.summary_json || "{}", eligible, item.expires_at_ms ?? null, updatedAt, kind, subjectId, sourceId,
      );
      return;
    }
    this.sql.exec(
      `INSERT INTO human_decision_source_material
       (kind, subject_id, source_id, material_key, summary_json, eligible, expires_at_ms, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      kind, subjectId, sourceId, item.material_key, item.summary_json || "{}", eligible, item.expires_at_ms ?? null, updatedAt,
    );
  },

  recomputeHumanDecisionSubject(kind, subjectId, updatedAt) {
    const sources = this.sql.exec(
      "SELECT * FROM human_decision_source_material WHERE kind = ? AND subject_id = ?",
      kind, subjectId,
    ).toArray();
    let projection = this.humanDecisionMaterialRow(kind, subjectId);
    if (!projection && !sources.length) return;
    if (!projection) {
      this.insertHumanDecisionMaterial(kind, subjectId, sources[0].source_id, sources[0], 0, { state: "none", block: "" }, updatedAt);
      projection = this.humanDecisionMaterialRow(kind, subjectId);
    }
    if (projection.legacy_state === "blocked") {
      this.sql.exec(
        "UPDATE human_decision_material SET eligible = 0, updated_at = ? WHERE kind = ? AND subject_id = ?",
        updatedAt, kind, subjectId,
      );
      return;
    }
    if (sources.length !== 1) {
      const keys = new Set(sources.map((row) => row.material_key));
      const materialKey = keys.size === 1 ? sources[0].material_key : "";
      this.sql.exec(
        "UPDATE human_decision_material SET source_id = ?, material_key = ?, eligible = 0, updated_at = ? WHERE kind = ? AND subject_id = ?",
        "", materialKey, updatedAt, kind, subjectId,
      );
      return;
    }
    const only = sources[0];
    this.sql.exec(
      `UPDATE human_decision_material
       SET source_id = ?, material_key = ?, summary_json = ?, eligible = ?, expires_at_ms = ?, updated_at = ?
       WHERE kind = ? AND subject_id = ?`,
      only.source_id, only.material_key, only.summary_json, only.eligible, only.expires_at_ms, updatedAt, kind, subjectId,
    );
  },

  insertHumanDecisionMaterial(kind, subjectId, sourceId, item, eligible, legacyState, updatedAt) {
    this.sql.exec(
      `INSERT INTO human_decision_material
       (kind, subject_id, source_id, material_key, summary_json, eligible, expires_at_ms, legacy_state, legacy_block, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      kind, subjectId, sourceId, item.material_key, item.summary_json || "{}", eligible,
      item.expires_at_ms ?? null, legacyState.state, legacyState.block, updatedAt,
    );
  },

  insertHumanDecisionRecord(record) {
    this.sql.exec(
      `INSERT INTO human_decision_record
       (request_key, kind, subject_id, material_key, action, actor, decided_at, target_json, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      record.request_key, record.kind, record.subject_id, record.material_key, record.action,
      record.actor, record.decided_at, record.target_json, record.payload_json,
    );
  },

  importHumanDecisionLegacy(kind, subjectId, item) {
    const legacy = item.legacy;
    if (!legacy) return { state: "none", block: "" };
    const record = legacy.record;
    if (legacy.blocked || !record || record.material_key !== item.material_key || !record.action || !record.actor || !record.decided_at || !record.payload || typeof record.payload !== "object") {
      return { state: "blocked", block: "unexplained_legacy" };
    }
    this.insertHumanDecisionRecord({
      request_key: `legacy:${kind}:${subjectId}:${item.material_key}`,
      kind,
      subject_id: subjectId,
      material_key: item.material_key,
      action: record.action,
      actor: record.actor,
      decided_at: record.decided_at,
      target_json: record.target_json || "{}",
      payload_json: JSON.stringify(record.payload),
    });
    return { state: "imported", block: "" };
  },

  syncHumanDecisionMaterials(command, kind) {
    const sourceId = String(command.source_id || "");
    const updatedAt = String(command.updated_at || "");
    const materials = Array.isArray(command.materials) ? command.materials : [];
    const seen = new Set();
    const affected = new Set();
    let terminal = false;
    let terminalState = "";
    let identityConflict = false;
    let legacyBlocked = false;
    for (const item of materials) {
      const subjectId = String(item.subject_id || "");
      if (!subjectId || seen.has(subjectId)) continue;
      seen.add(subjectId);
      const sourceRow = this.humanDecisionSourceRow(kind, subjectId, sourceId);
      const incomingTerminal = this.humanDecisionTerminalRow(kind, subjectId, item.material_key);
      if (
        kind === "promotion" && sourceRow && sourceRow.material_key !== item.material_key && !incomingTerminal
        && !this.humanDecisionTerminalRow(kind, subjectId, sourceRow.material_key)
      ) {
        identityConflict = true;
        continue;
      }
      if (kind === "promotion" && incomingTerminal) {
        terminal = true;
        terminalState = incomingTerminal.action === "accept" ? "human_accepted" : "human_rejected";
      }
      let projection = this.humanDecisionMaterialRow(kind, subjectId);
      if (!projection) {
        const legacyState = this.importHumanDecisionLegacy(kind, subjectId, item);
        this.insertHumanDecisionMaterial(kind, subjectId, sourceId, item, 0, legacyState, updatedAt);
        if (legacyState.state === "blocked") legacyBlocked = true;
        const imported = this.humanDecisionTerminalRow(kind, subjectId, item.material_key);
        if (imported && kind === "promotion") {
          terminal = true;
          terminalState = imported.action === "accept" ? "human_accepted" : "human_rejected";
        }
        projection = this.humanDecisionMaterialRow(kind, subjectId);
      } else if (projection.legacy_state === "blocked") {
        legacyBlocked = true;
      }
      const blocked = projection?.legacy_state === "blocked";
      this.upsertHumanDecisionSource(kind, subjectId, sourceId, item, blocked ? 0 : (item.eligible ? 1 : 0), updatedAt);
      affected.add(subjectId);
    }
    if (command.replace_source) {
      const rows = this.sql.exec(
        "SELECT subject_id FROM human_decision_source_material WHERE kind = ? AND source_id = ?",
        kind, sourceId,
      ).toArray();
      for (const row of rows) {
        if (seen.has(row.subject_id)) continue;
        this.sql.exec(
          "DELETE FROM human_decision_source_material WHERE kind = ? AND subject_id = ? AND source_id = ?",
          kind, row.subject_id, sourceId,
        );
        affected.add(row.subject_id);
      }
    }
    for (const subjectId of command.duplicate_subject_ids || []) {
      if (typeof subjectId !== "string" || !subjectId) continue;
      this.sql.exec(
        "UPDATE human_decision_source_material SET eligible = 0, updated_at = ? WHERE kind = ? AND subject_id = ? AND source_id = ?",
        updatedAt, kind, subjectId, sourceId,
      );
      affected.add(subjectId);
    }
    for (const subjectId of affected) this.recomputeHumanDecisionSubject(kind, subjectId, updatedAt);
    return { ok: true, terminal, terminal_state: terminalState, identity_conflict: identityConflict, legacy_blocked: legacyBlocked };
  },

  writeHumanDecision(command, kind) {
    if (kind === "owner" && command.action_name === "retire_candidate") {
      throw new HttpError("owner_retirement_proposal_required", 409);
    }
    const subjectId = String(command.subject_id || "");
    const materialKey = String(command.material_key || "");
    const actionName = String(command.action_name || "");
    const requestKey = String(command.request_key || "");
    const targetJson = String(command.target_json || "{}");
    if (!subjectId || !materialKey || !actionName || !requestKey) throw new HttpError("human_decision_request_invalid", 400);
    let row = this.humanDecisionMaterialRow(kind, subjectId);
    if (!row && command.legacy) {
      const legacyState = this.importHumanDecisionLegacy(kind, subjectId, { material_key: materialKey, legacy: command.legacy });
      this.insertHumanDecisionMaterial(kind, subjectId, String(command.source_id || kind), {
        material_key: materialKey,
        summary_json: command.summary_json || "{}",
        expires_at_ms: command.expires_at_ms ?? null,
      }, legacyState.state === "blocked" ? 0 : 1, legacyState, String(command.decided_at || ""));
      row = this.humanDecisionMaterialRow(kind, subjectId);
    }
    if (!row) throw new HttpError("human_decision_material_unavailable", 409);
    if (row.legacy_state === "blocked") throw new HttpError("human_decision_legacy_blocked", 409);
    if (row.material_key !== materialKey) throw new HttpError("human_decision_material_conflict", 409);
    if (Number(row.eligible) !== 1) throw new HttpError("human_decision_material_ineligible", 409);
    if (row.expires_at_ms != null && Number(command.now_ms) >= Number(row.expires_at_ms)) {
      throw new HttpError("human_decision_material_expired", 409);
    }
    if (kind === "promotion" && command.review_binding !== undefined
      && !promotionReviewBindingsMatch(command.review_binding, promotionMaterialReviewBinding(row))) {
      throw new HttpError("human_decision_review_material_conflict", 409);
    }
    const assertReview = terminal => {
      if (kind === "promotion" && command.review_binding !== undefined
        && !promotionReviewBindingsMatch(command.review_binding, this.humanDecisionRecordPayload(terminal).payload?.review_binding)) {
        throw new HttpError("human_decision_review_binding_unqualified", 409);
      }
    };
    // A promotion acceptance selects an account for processing; a replay
    // of one needs the same current authority as a fresh decision.
    if (kind === "promotion" && actionName === "accept") {
      const selected = command.payload?.selected_account;
      this.requireManagementAdmission(selected?.platform, selected?.key);
    }
    const byRequest = this.sql.exec("SELECT * FROM human_decision_record WHERE request_key = ?", requestKey).toArray()[0];
    if (byRequest) {
      if (byRequest.kind !== kind || byRequest.subject_id !== subjectId || byRequest.material_key !== materialKey || byRequest.action !== actionName || byRequest.target_json !== targetJson) {
        throw new HttpError("human_decision_conflict", 409);
      }
      assertReview(byRequest);
      return { ok: true, replayed: true, record: this.humanDecisionRecordPayload(byRequest) };
    }
    const terminal = this.humanDecisionTerminalRow(kind, subjectId, materialKey);
    if (terminal) {
      if (terminal.action !== actionName || terminal.target_json !== targetJson) throw new HttpError("human_decision_conflict", 409);
      assertReview(terminal);
      return { ok: true, replayed: true, record: this.humanDecisionRecordPayload(terminal) };
    }
    const payload = command.payload && typeof command.payload === "object" ? structuredClone(command.payload) : {};
    if (kind === "promotion" && actionName === "accept") {
      const instances = this.read();
      if (instances.initialized) {
        const preflightRevision = Number(command.preflight_revision);
        if (!Number.isSafeInteger(preflightRevision) || preflightRevision !== instances.revision) {
          throw new HttpError("runtime_instance_revision_conflict", 409);
        }
        payload.account_revision = instances.revision;
      } else {
        payload.account_revision = null;
      }
    }
    const record = {
      request_key: requestKey,
      kind,
      subject_id: subjectId,
      material_key: materialKey,
      action: actionName,
      actor: String(command.actor || ""),
      decided_at: String(command.decided_at || ""),
      target_json: targetJson,
      payload_json: JSON.stringify(payload),
    };
    this.insertHumanDecisionRecord(record);
    return { ok: true, replayed: false, record: this.humanDecisionRecordPayload(this.humanDecisionTerminalRow(kind, subjectId, materialKey)) };
  },

  readHumanDecision(command, kind) {
    return readHumanDecision(this.sql, command, kind);
  },
};

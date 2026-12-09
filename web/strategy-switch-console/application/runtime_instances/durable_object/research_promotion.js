// research_promotion methods for RuntimeInstances, extracted from durable_object.js.
import { HttpError } from "../../http_error.js";
import { managementBinding } from "../account_management.js";
import { readApplicationLatest } from "../desk_n1_readback.js";
import { researchPromotionApplicationFromRow } from "../promotion_application_row.js";

export const research_promotionMethods = {
  applicationCommand(command) {
    return this.storage.transactionSync(() => {
      if (!command || typeof command.actor !== "string" || !command.actor) {
        throw new HttpError("runtime_instance_actor_required", 400);
      }
      if (command.action === "application_create") {
        const currentMaterial = this.humanDecisionMaterialRow("promotion", command.ticket_id);
        if (!currentMaterial || currentMaterial.legacy_state === "blocked" || Number(currentMaterial.eligible) !== 1 || currentMaterial.material_key !== command.promotion_material_key) {
          throw new HttpError("research candidate is not human_accepted", 409);
        }
        const decisionRow = this.humanDecisionTerminalRow("promotion", command.ticket_id, currentMaterial.material_key);
        if (!decisionRow || decisionRow.action !== "accept") throw new HttpError("research candidate is not human_accepted", 409);
        let decisionPayload = {};
        try { decisionPayload = JSON.parse(decisionRow.payload_json); } catch { throw new HttpError("research candidate is not human_accepted", 409); }
        const selected = decisionPayload.selected_account || {};
        if (selected.platform !== command.platform_id || selected.key !== command.account_key) {
          throw new HttpError("promotion_account_binding_conflict", 409);
        }
        const instances = this.read();
        const admission = this.requireManagementAdmission(command.platform_id, command.account_key, instances);
        if (!instances.initialized || instances.revision !== Number(command.expected_revision) || !Number.isSafeInteger(decisionPayload.account_revision) || decisionPayload.account_revision !== instances.revision) {
          throw new HttpError("runtime_instance_revision_conflict", 409);
        }
        const existing = this.sql.exec(
          "SELECT * FROM research_promotion_applications WHERE ticket_id = ? AND platform_id = ? AND account_key = ? AND status <> 'rejected' ORDER BY created_at DESC LIMIT 1",
          command.ticket_id, command.platform_id, command.account_key,
        ).toArray()[0];
        if (existing) return { ok: true, created: false, application: researchPromotionApplicationFromRow(existing) };
        const application = {
          application_id: command.application_id,
          ticket_id: command.ticket_id,
          status: "approved",
          dispatch_state: "pending",
          claim_token: command.claim_token,
          platform_id: command.platform_id,
          account_key: command.account_key,
          account_scope: command.account_scope,
          account_selector: command.account_selector,
          service_name: command.service_name,
          broker_environment: command.broker_environment,
          expected_revision: command.expected_revision,
          expected_strategy_profile: command.expected_strategy_profile,
          strategy_profile: command.strategy_profile,
          candidate_id: command.candidate_id,
          config_sha256: command.config_sha256,
          source_commit: command.source_commit,
          approved_ues_revision: command.approved_ues_revision,
          desired_state: "paused",
          workflow_run_id: null,
          workflow_run_attempt: null,
          reason_code: "",
          readback: null,
          created_at: command.created_at,
          updated_at: command.created_at,
        };
        this.sql.exec(
          `INSERT INTO research_promotion_applications
           (application_id, ticket_id, status, dispatch_state, claim_token, platform_id, account_key,
            account_scope, account_selector, service_name, broker_environment, expected_revision,
            expected_strategy_profile, strategy_profile, candidate_id, config_sha256, source_commit,
            approved_ues_revision, desired_state, workflow_run_id, workflow_run_attempt, reason_code,
            readback_json, created_at, updated_at, management_binding_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          application.application_id, application.ticket_id, application.status, application.dispatch_state,
          application.claim_token, application.platform_id, application.account_key, application.account_scope,
          application.account_selector, application.service_name, application.broker_environment,
          application.expected_revision, application.expected_strategy_profile, application.strategy_profile,
          application.candidate_id, application.config_sha256, application.source_commit,
          application.approved_ues_revision, application.desired_state, null, null, application.reason_code,
          null, application.created_at, application.updated_at, managementBinding(admission),
        );
        return { ok: true, created: true, application };
      }
      if (command.action === "application_latest") {
        return readApplicationLatest(this.sql, command);
      }
      const applicationId = command.application_id;
      const row = this.sql.exec("SELECT * FROM research_promotion_applications WHERE application_id = ?", applicationId).toArray()[0];
      if (!row) throw new HttpError("research_promotion_application_not_found", 404);
      if (command.action === "application_read") return { ok: true, application: researchPromotionApplicationFromRow(row) };
      if (command.action === "application_mark_dispatch") {
        if (row.status !== "approved" || row.dispatch_state !== "pending") return { ok: true, changed: false, application: researchPromotionApplicationFromRow(row) };
        this.sql.exec("UPDATE research_promotion_applications SET dispatch_state = ?, updated_at = ? WHERE application_id = ?", command.dispatch_state, command.updated_at, applicationId);
        return { ok: true, changed: true, application: researchPromotionApplicationFromRow(this.sql.exec("SELECT * FROM research_promotion_applications WHERE application_id = ?", applicationId).toArray()[0]) };
      }
      if (command.action === "application_claim") {
        const state = this.read();
        const instance = state.instances.find((item) => item.kind === "existing"
          && item.platform === row.platform_id && item.key === row.account_key);
        const config = instance?.config || {};
        const bindingStillMatches = state.revision === Number(row.expected_revision)
          && String(config.default_strategy_profile || "") === row.expected_strategy_profile
          && String(config.broker_environment || "") === row.broker_environment
          && String(config.account_selector || "") === row.account_selector
          && String(config.service_name || "") === row.service_name;
        const denial = this.applicationManagementDenial(row, state);
        const claimable = row.status === "approved" && ["pending", "sent", "unknown"].includes(row.dispatch_state)
          && row.claim_token === command.claim_token && bindingStillMatches;
        const claimed = claimable && !denial;
        if (claimed) {
          this.sql.exec(
            "UPDATE research_promotion_applications SET status = 'claimed', workflow_run_id = ?, workflow_run_attempt = ?, updated_at = ? WHERE application_id = ? AND status = 'approved'",
            command.workflow_run_id, command.workflow_run_attempt, command.updated_at, applicationId,
          );
        }
        return { ok: true, claimed, reason: claimed ? "" : claimable ? denial : (bindingStillMatches ? "already_claimed_or_invalid_token" : "account_changed") };
      }
      if (command.action === "application_result") {
        const sameRun = row.workflow_run_id === command.workflow_run_id
          && row.workflow_run_attempt === command.workflow_run_attempt
          && row.claim_token === command.claim_token;
        if (["applied_paused", "rejected", "uncertain"].includes(row.status)) {
          if (!sameRun) throw new HttpError("research_promotion_application_workflow_binding_conflict", 409);
          return { ok: true, changed: false, application: researchPromotionApplicationFromRow(row) };
        }
        if (row.status !== "claimed" || !sameRun) throw new HttpError("research_promotion_application_workflow_binding_conflict", 409);
        let effectiveStatus = command.status;
        let effectiveReasonCode = command.reason_code;
        if (command.status === "applied_paused") {
          const state = this.read();
          const instance = state.instances.find((item) => item.kind === "existing"
            && item.platform === row.platform_id && item.key === row.account_key);
          const config = instance?.config || {};
          const bindingStillMatches = state.revision === Number(row.expected_revision)
            && String(config.default_strategy_profile || "") === row.expected_strategy_profile
            && String(config.broker_environment || "") === row.broker_environment
            && String(config.account_selector || "") === row.account_selector
            && String(config.service_name || "") === row.service_name;
          if (!bindingStillMatches) {
            effectiveStatus = "uncertain";
            effectiveReasonCode = "account_changed";
          } else if (this.applicationManagementDenial(row, state)) {
            // Retained as evidence; no current strategy install after a management change.
            effectiveStatus = "uncertain";
            effectiveReasonCode = "management_state_changed";
          } else {
            const before = structuredClone(instance);
            instance.config = { ...instance.config, default_strategy_profile: row.strategy_profile };
            instance.enabled = false;
            instance.platform_applied = true;
            instance.application_status = "applied_paused";
            instance.updated_at = command.updated_at;
            state.revision += 1;
            this.sql.exec("INSERT INTO instance_state (id, revision, payload) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload", state.revision, JSON.stringify(state.instances));
            this.sql.exec("INSERT INTO instance_history (revision, entry) VALUES (?, ?)", state.revision, JSON.stringify({
              revision: state.revision,
              ts: command.updated_at,
              login: command.actor,
              action: "research_promotion_application_applied_paused",
              before,
              after: instance,
            }));
          }
        }
        this.sql.exec(
          `UPDATE research_promotion_applications
           SET status = ?, reason_code = ?, readback_json = ?, updated_at = ?
           WHERE application_id = ?`,
          effectiveStatus, effectiveReasonCode, command.readback ? JSON.stringify(command.readback) : null,
          command.updated_at, applicationId,
        );
        return { ok: true, changed: true, application: researchPromotionApplicationFromRow(this.sql.exec("SELECT * FROM research_promotion_applications WHERE application_id = ?", applicationId).toArray()[0]) };
      }
      throw new HttpError("unsupported_research_promotion_application_action", 400);
    });
  },
};

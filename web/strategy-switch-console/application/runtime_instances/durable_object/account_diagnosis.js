// account_diagnosis methods for RuntimeInstances, extracted from durable_object.js.
import { ACCOUNT_DIAGNOSIS_DEDUPE_WINDOW_MS, ACCOUNT_DIAGNOSIS_STATUSES } from "../../account_diagnosis/constants.js";
import { accountDiagnosisConflict, accountDiagnosisTaskFromRow } from "../../account_diagnosis/helpers.js";
import { HttpError } from "../../http_error.js";
import { canonicalResearchTaskJson } from "../../research_task/helpers.js";

export const account_diagnosisMethods = {
  accountDiagnosisCommand(command) {
    return this.storage.transactionSync(() => {
      if (!command || typeof command.actor !== "string" || !command.actor) {
        throw new HttpError("runtime_instance_actor_required", 400);
      }
      if (command.action === "diagnosis_create") {
        const autoSource = command.auto_source === "source_sync" ? "source_sync" : "manual";
        // Unclosed work keeps its original obligation regardless of age or fingerprint.
        const unresolved = this.sql.exec("SELECT * FROM account_diagnosis_tasks WHERE target_id = ? AND status IN ('queued', 'running', 'unknown') ORDER BY updated_at DESC LIMIT 1", command.target_id).toArray()[0];
        if (unresolved) return { ok: true, created: false, task: accountDiagnosisTaskFromRow(unresolved) };
        const existing = autoSource === "source_sync"
          ? this.sql.exec(
            "SELECT * FROM account_diagnosis_tasks WHERE target_id = ? AND auto_source = ? AND updated_at >= ? ORDER BY updated_at DESC LIMIT 1",
            command.target_id, autoSource, new Date(Number(command.now) - ACCOUNT_DIAGNOSIS_DEDUPE_WINDOW_MS).toISOString(),
          ).toArray()[0]
          : this.sql.exec(
            "SELECT * FROM account_diagnosis_tasks WHERE target_id = ? AND state_fingerprint = ? ORDER BY updated_at DESC LIMIT 1",
            command.target_id, command.state_fingerprint,
          ).toArray()[0];
        const existingAge = existing ? Date.parse(existing.updated_at) : Number.NaN;
        const existingIsRecent = Number.isFinite(existingAge)
          && existingAge >= Number(command.now) - ACCOUNT_DIAGNOSIS_DEDUPE_WINDOW_MS;
        if (existing && existingIsRecent) return { ok: true, created: false, task: accountDiagnosisTaskFromRow(existing) };
        const task = {
          request_id: command.request_id,
          platform: command.platform,
          key: command.key,
          target_id: command.target_id,
          trigger: command.trigger,
          observed_at: command.observed_at,
          checks: command.checks,
          state_fingerprint: command.state_fingerprint,
          status: "queued",
          workflow_run_id: null,
          workflow_run_attempt: null,
          job_id: null,
          summary: "",
          reason_code: "",
          dispatch_state: "pending",
          recheck_dispatch_state: "not_requested",
          created_at: command.created_at,
          updated_at: command.created_at,
        };
        this.sql.exec(
          `INSERT INTO account_diagnosis_tasks
            (request_id, platform, account_key, target_id, trigger, observed_at, checks_json, state_fingerprint,
             status, workflow_run_id, workflow_run_attempt, job_id, summary, reason_code, dispatch_state,
             recheck_dispatch_state, created_at, updated_at, auto_source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          task.request_id, task.platform, task.key, task.target_id, task.trigger, task.observed_at,
          JSON.stringify(task.checks), task.state_fingerprint, task.status, null, null, null,
          task.summary, task.reason_code, task.dispatch_state, task.recheck_dispatch_state,
          task.created_at, task.updated_at, autoSource,
        );
        return { ok: true, created: true, task };
      }
      if (command.action === "diagnosis_latest") {
        const row = this.sql.exec(
          "SELECT * FROM account_diagnosis_tasks WHERE platform = ? AND account_key = ? ORDER BY updated_at DESC LIMIT 1",
          command.platform, command.key,
        ).toArray()[0];
        return { ok: true, task: accountDiagnosisTaskFromRow(row) };
      }
      const requestId = command.request_id;
      const row = this.sql.exec("SELECT * FROM account_diagnosis_tasks WHERE request_id = ?", requestId).toArray()[0];
      if (!row) throw new HttpError("account_diagnosis_request_not_found", 404);
      if (command.action === "diagnosis_read") return { ok: true, task: accountDiagnosisTaskFromRow(row) };
      if (command.action === "diagnosis_native_intent") {
        if (row.native_json) {
          const old = JSON.parse(row.native_json);
          if (canonicalResearchTaskJson(old.binding) !== canonicalResearchTaskJson(command.native.binding)
            || old.request_sha256 !== command.native.request_sha256) throw accountDiagnosisConflict("account_diagnosis_native_binding_conflict");
          return { ok: true, created: false, task: accountDiagnosisTaskFromRow(row) };
        }
        if (row.workflow_run_id || row.workflow_run_attempt || row.status !== "queued" || row.dispatch_state !== "pending") {
          throw new HttpError("account_diagnosis_legacy_retired", 409);
        }
        this.sql.exec("UPDATE account_diagnosis_tasks SET native_json = ?, updated_at = ? WHERE request_id = ?",
          JSON.stringify(command.native), command.updated_at, requestId);
        return { ok: true, created: true, task: accountDiagnosisTaskFromRow(this.sql.exec("SELECT * FROM account_diagnosis_tasks WHERE request_id = ?", requestId).toArray()[0]) };
      }
      if (command.action === "diagnosis_native_cancel") {
        if (!row.native_json) throw new HttpError("account_diagnosis_legacy_retired", 409);
        const native = JSON.parse(row.native_json);
        // The first durable terminal receipt or cancellation wins atomically.
        if (native.receipt) return { ok: true, send_cancel: false, task: accountDiagnosisTaskFromRow(row) };
        const send = Boolean(native.task_id && !native.cancel_sent);
        native.cancel_requested = true;
        native.cancel_sent = native.cancel_sent || send;
        native.phase = "hold";
        this.sql.exec("UPDATE account_diagnosis_tasks SET native_json = ?, status = 'unknown', summary = '', reason_code = '', recheck_dispatch_state = 'not_requested', updated_at = ? WHERE request_id = ?",
          JSON.stringify(native), command.updated_at, requestId);
        return { ok: true, send_cancel: send, task: accountDiagnosisTaskFromRow(this.sql.exec("SELECT * FROM account_diagnosis_tasks WHERE request_id = ?", requestId).toArray()[0]) };
      }
      if (command.action === "diagnosis_native_save") {
        if (!row.native_json) throw new HttpError("account_diagnosis_legacy_retired", 409);
        const old = JSON.parse(row.native_json), next = command.native;
        for (const field of ["version", "binding", "request", "input_sha256", "request_sha256", "operation_key", "deadline"]) {
          if (canonicalResearchTaskJson(old[field]) !== canonicalResearchTaskJson(next[field])) throw accountDiagnosisConflict("account_diagnosis_native_binding_conflict");
        }
        if ((old.task_id && old.task_id !== next.task_id) || (old.task_deadline !== null && old.task_deadline !== next.task_deadline)
          || (old.claim && canonicalResearchTaskJson(old.claim) !== canonicalResearchTaskJson(next.claim))
          || (old.cancel_sent && !next.cancel_sent) || (old.cancel_requested && !next.cancel_requested)
          || !ACCOUNT_DIAGNOSIS_STATUSES.includes(command.status)) {
          throw accountDiagnosisConflict("account_diagnosis_native_binding_conflict");
        }
        if (old.receipt) {
          if (old.receipt !== next.receipt) throw accountDiagnosisConflict("account_diagnosis_native_binding_conflict");
          return { ok: true, changed: false, task: accountDiagnosisTaskFromRow(row) };
        }
        if (command.status === "succeeded" && (old.cancel_requested || old.cancel_sent
          || Date.now() / 1000 >= Math.min(old.deadline, next.task_deadline ?? Infinity))) {
          throw accountDiagnosisConflict("account_diagnosis_native_binding_conflict");
        }
        const recheck = command.status === "succeeded" ? "pending" : row.recheck_dispatch_state;
        this.sql.exec("UPDATE account_diagnosis_tasks SET native_json = ?, status = ?, summary = ?, reason_code = ?, dispatch_state = 'sent', recheck_dispatch_state = ?, updated_at = ? WHERE request_id = ?",
          JSON.stringify(next), command.status, command.summary, command.reason_code, recheck, command.updated_at, requestId);
        return { ok: true, changed: true, task: accountDiagnosisTaskFromRow(this.sql.exec("SELECT * FROM account_diagnosis_tasks WHERE request_id = ?", requestId).toArray()[0]) };
      }
      if (command.action === "diagnosis_mark_dispatch") {
        if (row.dispatch_state !== "pending") return { ok: true, changed: false, task: accountDiagnosisTaskFromRow(row) };
        if (command.dispatch_state === "unknown" && row.native_json) {
          const native = { ...JSON.parse(row.native_json), phase: "hold" };
          this.sql.exec("UPDATE account_diagnosis_tasks SET dispatch_state = 'unknown', status = 'unknown', native_json = ?, updated_at = ? WHERE request_id = ?",
            JSON.stringify(native), command.updated_at, requestId);
        } else {
          this.sql.exec("UPDATE account_diagnosis_tasks SET dispatch_state = ?, updated_at = ? WHERE request_id = ?", command.dispatch_state, command.updated_at, requestId);
        }
        return { ok: true, changed: true, task: accountDiagnosisTaskFromRow(this.sql.exec("SELECT * FROM account_diagnosis_tasks WHERE request_id = ?", requestId).toArray()[0]) };
      }
      if (command.action === "diagnosis_claim" || command.action === "diagnosis_result") {
        throw new HttpError("account_diagnosis_legacy_retired", 409);
      }
      if (command.action === "diagnosis_mark_recheck") {
        if (row.recheck_dispatch_state !== "pending") return { ok: true, changed: false, task: accountDiagnosisTaskFromRow(row) };
        this.sql.exec("UPDATE account_diagnosis_tasks SET recheck_dispatch_state = ?, updated_at = ? WHERE request_id = ?", command.recheck_dispatch_state, command.updated_at, requestId);
        return { ok: true, changed: true, task: accountDiagnosisTaskFromRow(this.sql.exec("SELECT * FROM account_diagnosis_tasks WHERE request_id = ?", requestId).toArray()[0]) };
      }
      throw new HttpError("unsupported_account_diagnosis_action", 400);
    });
  },
};

// console_read methods for RuntimeInstances, extracted from durable_object.js.
import { HttpError } from "../../http_error.js";
import { AUDIT_EVENTS_MAX_ROWS } from "../shared_constants.js";

export const console_readMethods = {
  consoleReadCommand(command) {
    if (!command || typeof command.actor !== "string" || !command.actor) throw new HttpError("runtime_instance_actor_required", 400);
    if (command.action === "console_audit_events") {
      const limit = command.limit;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > AUDIT_EVENTS_MAX_ROWS) throw new HttpError("invalid_pagination", 400);
      const { snapshot, before } = command;
      // Normalize time once, and use the same binary id tie-break as the HTTP merge.
      return { rows: this.sql.exec(`
        WITH events AS (
          SELECT 'decision' AS source, kind, subject_id, material_key AS revision,
            action, actor, strftime('%Y-%m-%dT%H:%M:%fZ', decided_at) AS occurred_at,
            request_key AS ref, 'decided' AS status, 'durable_human_decision:' || request_key AS event_id
          FROM human_decision_record
          UNION ALL
          SELECT 'promotion_application', 'promotion', ticket_id, '', status, '',
            strftime('%Y-%m-%dT%H:%M:%fZ', updated_at), application_id, status,
            'research_promotion_application:' || application_id FROM research_promotion_applications
          UNION ALL
          SELECT 'account_settings_application', 'account_settings', platform || ':' || account_key, '',
            status, approved_by, strftime('%Y-%m-%dT%H:%M:%fZ', approved_at), request_key, status,
            'account_settings_application:' || request_key FROM account_setting_profile_application
          UNION ALL
          SELECT 'credential_rotation', 'credential', 'ibkr_flex', '', action, actor,
            occurred_at, operation_id, outcome, 'credential_rotation:' || event_id
          FROM credential_rotation_audit
          UNION ALL
          SELECT 'account_management_change', 'account_management', platform || ':' || account_key, '',
            'account_management_change', actor, strftime('%Y-%m-%dT%H:%M:%fZ', occurred_at),
            event_id, result, 'account_management_change:' || event_id
          FROM account_management_change
        ) SELECT * FROM events WHERE occurred_at <= ?
          AND (? IS NULL OR occurred_at < ? OR (occurred_at = ? AND event_id > ?))
        ORDER BY occurred_at DESC, event_id ASC LIMIT ?`, snapshot,
        before?.at ?? null, before?.at ?? null, before?.at ?? null, before?.id ?? null, limit).toArray() };
    }
    if (command.action === "console_decision_history") {
      const { limit, offset } = command;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) throw new HttpError("invalid_pagination", 400);
      return { rows: this.sql.exec("SELECT request_key, kind, subject_id, material_key, action, actor, decided_at, target_json, json_extract(payload_json, '$.ticket.confirmation_execution_mode') AS confirmation_execution_mode FROM human_decision_record ORDER BY decided_at DESC, request_key DESC LIMIT ? OFFSET ?", limit + 1, offset).toArray() };
    }
    if (command.action === "console_settings_history") {
      this.existingAccountInstance(command.platform, command.key);
      // Membership is a stable version of the first read: each append-only
      // source is bounded by the insertion sequence (rowid) captured with the
      // first page, so an append, equal-time or backdated, never joins a
      // later page. A pinned sequence whose prefix no longer holds the pinned
      // row count has expired.
      const pin = command.snapshot ?? null;
      const mark = table => this.sql.exec(`SELECT COALESCE(MAX(rowid), 0) AS hwm FROM ${table}`).toArray()[0].hwm;
      const countTo = (table, hwm) => this.sql.exec(`SELECT COUNT(*) AS n FROM ${table} WHERE rowid <= ?`, hwm).toArray()[0].n;
      const sources = { journal: "account_management_change", approvals: "account_setting_profile_application" };
      const snapshot = {};
      for (const [name, table] of Object.entries(sources)) {
        if (pin) {
          const { hwm, count } = pin[name] || {};
          if (!Number.isSafeInteger(hwm) || !Number.isSafeInteger(count) || hwm < 0 || count < 0) throw new HttpError("invalid_pagination", 400);
          if (countTo(table, hwm) !== count) return { expired: true };
          snapshot[name] = { hwm, count };
        } else {
          const hwm = mark(table);
          snapshot[name] = { hwm, count: countTo(table, hwm) };
        }
      }
      const approvals = this.sql.exec("SELECT request_key, status, identity_json, instance_revision, old_profile, new_profile, approved_at, approved_by, draft_revision FROM account_setting_profile_application WHERE platform = ? AND account_key = ? AND rowid <= ? ORDER BY approved_at DESC", command.platform, command.key, snapshot.approvals.hwm).toArray();
      const changes = this.sql.exec("SELECT event_id, occurred_at, actor, platform, account_key, members_json, policy_revision, instance_revision, draft_revision, old_applied_revision, new_applied_revision, old_management_enabled, new_management_enabled, result FROM account_management_change WHERE rowid <= ? ORDER BY occurred_at DESC, event_id ASC", snapshot.journal.hwm).toArray()
        .filter(row => {
          if (row.platform === command.platform && row.account_key === command.key) return true;
          try {
            const members = JSON.parse(row.members_json);
            return Array.isArray(members) && members.some(member => member?.platform === command.platform && member?.legacy_key === command.key);
          } catch { return false; }
        });
      return { approvals, management_changes: changes, snapshot };
    }
    if (command.action !== "console_account_metadata") {
      throw new HttpError("unsupported_console_read_action", 400);
    }
    const drafts = this.sql.exec("SELECT platform, account_key, overrides_json, updated_at FROM account_setting_draft").toArray();
    const approvals = this.sql.exec("SELECT platform, account_key, MAX(approved_at) AS approved_at FROM account_setting_profile_application GROUP BY platform, account_key").toArray();
    const managementLatest = new Map();
    for (const row of this.sql.exec("SELECT occurred_at, platform, account_key, members_json FROM account_management_change").toArray()) {
      const ids = new Set([`${row.platform}:${row.account_key}`]);
      try {
        const members = JSON.parse(row.members_json);
        if (Array.isArray(members)) for (const member of members) {
          if (typeof member?.platform === "string" && typeof member?.legacy_key === "string") ids.add(`${member.platform}:${member.legacy_key}`);
        }
      } catch { /* unreadable members_json leaves direct addressing only */ }
      for (const id of ids) {
        const prev = managementLatest.get(id);
        if (!prev || row.occurred_at > prev) managementLatest.set(id, row.occurred_at);
      }
    }
    return { rows: this.read().instances.map(item => {
      const draft = drafts.find(row => row.platform === item.platform && row.account_key === item.key);
      const approval = approvals.find(row => row.platform === item.platform && row.account_key === item.key);
      const mgmtAt = managementLatest.get(`${item.platform}:${item.key}`) || null;
      return { platform: item.platform, account_key: item.key,
        pending_draft_count: draft ? new Set(Object.keys(JSON.parse(draft.overrides_json)).map(field => field.startsWith("dca_") ? "dca" : field.startsWith("reserved_") ? "cash" : field)).size : 0,
        last_change_at: [draft?.updated_at, approval?.approved_at, mgmtAt, item.updated_at].filter(Boolean).sort().at(-1) || null,
      };
    }) };
  },
};

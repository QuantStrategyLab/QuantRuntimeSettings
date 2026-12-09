// account_settings methods for RuntimeInstances, extracted from durable_object.js.
// Executed inside RuntimeInstances.fetch storage.transactionSync(() => this.accountSettingsCommand(command)).
import { RISK_TIER_POLICY_BINDINGS } from "../../console_api/risk_tiers.js";
import { HttpError } from "../../http_error.js";
import { ACCOUNT_SETTINGS_PROFILE_APPLICATION_REQUEST_KEY } from "../../account_settings/constants.js";
import { accountSettingsIdentity, accountSettingsIdentityIsComplete, accountSettingsProfileName, applyAccountSettingOverrides } from "../../account_settings/helpers.js";
import { canonicalResearchTaskJson } from "../../research_task/helpers.js";
import { RISK_PROFILE_PREFERENCES } from "../../risk_profile_bindings/constants.js";
import { riskProfileBindingTargets, riskProfileScopeId } from "../../risk_profile_bindings/helpers.js";
import { SUPPORTED_PLATFORMS } from "../../strategy_and_account_normalizers/constants.js";
import { isDcaProfile, normalizeAccountOptionsPayload } from "../../strategy_and_account_normalizers/helpers.js";
import { accountOptionMatchesInputs } from "../../strategy_and_account_normalizers/input_matching.js";
import { ACCOUNT_OPTIONS_KEY } from "../shared_constants.js";
import { managementSettingsView } from "../account_management_readback.js";
import { applyManagementDraft, processingDenial, readManagementSnapshot, replaceMappingPolicy, requireProcessingAdmission, resolveManagement, saveManagementDraft } from "../account_management.js";
import { runtimeInstanceAccountOptions } from "../command.js";

export const account_settingsMethods = {
  accountSettingsCommand(command) {
    if (!command || typeof command.actor !== "string" || !command.actor) throw new HttpError("runtime_instance_actor_required", 400);
    if (command.action === "risk_profile_read") return this.readRiskProfileAuthority(command.legacy);
    if (command.action === "risk_profile_replace") return this.replaceRiskProfileAuthority(command);
    if (command.action === "risk_profile_set") return this.setRiskProfileAuthority(command);
    if (command.action === "account_declarations_read") {
      const state = this.read();
      if (!state.initialized) throw new HttpError("runtime_instances_not_initialized", 409);
      return { declarations: state.instances.filter(item => item.kind === "existing").map(item => ({
        platform: item.platform, key: item.key, binding_environment: accountSettingsIdentity(item).broker_environment,
        ...this.accountSettingDeclaration(item, accountSettingsIdentity(item)),
      })) };
    }
    if (command.action === "account_settings_read") return this.readAccountSettings(command);
    if (command.action === "account_settings_save") return this.saveAccountSettings(command);
    if (command.action === "account_settings_profile_application_lookup") return this.readAccountSettingsProfileApplication(command);
    if (command.action === "account_settings_profile_application_approve") return this.approveAccountSettingsProfileApplication(command);
    if (command.action === "account_settings_profile_application_claim") return this.claimAccountSettingsProfileApplication(command);
    if (command.action === "account_mapping_policy_replace") return replaceMappingPolicy(this.sql, command);
    if (command.action === "account_management_draft_save") return saveManagementDraft(this.sql, this.read(), command);
    if (command.action === "account_management_apply") return applyManagementDraft(this.sql, this.read(), command);
    // Read-only: the same local admission every processing entrance re-resolves, with no write.
    if (command.action === "account_management_admission_check") {
      if (typeof command.platform !== "string" || typeof command.key !== "string") throw new HttpError("management_request_invalid", 400);
      this.requireManagementAdmission(command.platform, command.key);
      return { ok: true, admitted: true };
    }
    throw new HttpError("unsupported_account_settings_action", 400);
  },

  requireManagementAdmission(platform, key, state = this.read()) {
    return requireProcessingAdmission(this.sql, state, platform, key);
  },

  managementDenialFor(platform, key, state = this.read()) {
    return processingDenial(resolveManagement(readManagementSnapshot(this.sql, state), platform, key));
  },

  applicationManagementDenial(row, state) {
    const resolution = resolveManagement(readManagementSnapshot(this.sql, state), row.platform_id, row.account_key);
    const denial = processingDenial(resolution);
    if (denial) return denial;
    let bound = null;
    try { bound = JSON.parse(row.management_binding_json); } catch { bound = null; }
    if (!bound || typeof bound !== "object" || bound.membership_json !== resolution.membership_json
      || bound.applied_revision !== (resolution.applied ? resolution.applied.revision : 0)) return "management_state_changed";
    return null;
  },

  requireSyncDefaultsAdmission(state, inputs) {
    const platform = inputs?.platform;
    const options = Object.entries(normalizeAccountOptionsPayload(runtimeInstanceAccountOptions(state.instances), ACCOUNT_OPTIONS_KEY))
      .filter(([name]) => name === platform).flatMap(([, list]) => list);
    const matched = options.filter(option => accountOptionMatchesInputs(option, inputs));
    if (matched.length > 1) throw new HttpError("management_sync_target_ambiguous", 409);
    if (matched.length === 1) this.requireManagementAdmission(platform, matched[0].key, state);
  },

  requireRiskTargetAdmission(platform, targetName, state = this.read()) {
    const matches = state.instances.filter(item => item.kind === "existing" && item.platform === platform && item.config?.target_name === targetName);
    if (matches.length !== 1) throw new HttpError("management_status_unknown", 409);
    this.requireManagementAdmission(platform, matches[0].key, state);
  },

  storedRiskBindings(row) {
    let bindings;
    try { bindings = JSON.parse(row.bindings_json); } catch { throw new HttpError("risk_profile_bindings_invalid", 409); }
    if (!Array.isArray(bindings)) throw new HttpError("risk_profile_bindings_invalid", 409);
    return bindings;
  },

  assertStoredRiskBinding(binding, accountOptions) {
    if (!binding || Array.isArray(binding) || typeof binding !== "object") throw new HttpError("invalid_risk_profile_binding", 400);
    if (binding.no_order !== true || binding.execution_authority_granted !== false) throw new HttpError("risk_profile_execution_authority_rejected", 400);
    if (binding.scope_id !== riskProfileScopeId(binding.platform, binding.target_name)) throw new HttpError("invalid_risk_profile_binding", 400);
    if (!RISK_PROFILE_PREFERENCES.includes(binding.profile_selection?.risk_preference)) throw new HttpError("invalid_risk_profile_binding", 400);
    const policy = RISK_TIER_POLICY_BINDINGS[binding.profile_selection?.risk_preference];
    if (!policy || binding.profile_selection?.profile_id !== policy.profile_id) {
      throw new HttpError("risk_profile_policy_binding_invalid", 409);
    }
    if (!riskProfileBindingTargets(accountOptions).some((target) => target.platform === binding.platform && target.target_name === binding.target_name)) {
      throw new HttpError("risk_profile_binding_target_not_configured", 409);
    }
  },

  writeRiskProfileAuthority(row, bindings) {
    const current = this.storedRiskBindings(row);
    const same = canonicalResearchTaskJson(current) === canonicalResearchTaskJson(bindings);
    const revision = same ? Number(row.revision) : Number(row.revision) + 1;
    if (!same) this.sql.exec("UPDATE risk_profile_authority SET revision = ?, bindings_json = ? WHERE id = 1", revision, JSON.stringify(bindings));
    const state = this.read();
    return {
      ok: true,
      revision,
      bindings,
      account_options: runtimeInstanceAccountOptions(state.instances),
      instance_revision: state.revision,
      initialized: state.initialized,
      no_order: true,
      execution_authority_granted: false,
    };
  },

  requireRiskRevision(command, row) {
    if (!Number.isSafeInteger(command.expected_revision) || command.expected_revision !== Number(row.revision)) {
      throw new HttpError("risk_profile_revision_conflict", 409);
    }
  },

  replaceRiskProfileAuthority(command) {
    const row = this.ensureRiskProfileAuthority(command.legacy);
    this.requireRiskRevision(command, row);
    const options = runtimeInstanceAccountOptions(this.read().instances);
    if (!Array.isArray(command.bindings)) throw new HttpError("invalid_risk_profile_binding", 400);
    for (const binding of command.bindings) this.assertStoredRiskBinding(binding, options);
    const bindings = [...command.bindings].sort((left, right) => left.scope_id.localeCompare(right.scope_id));
    // Every changed scope is admitted before any write: one denial rejects the whole replacement.
    const stored = new Map(this.storedRiskBindings(row).map(binding => [binding?.scope_id, binding]));
    const next = new Map(bindings.map(binding => [binding.scope_id, binding]));
    const state = this.read();
    for (const scopeId of new Set([...stored.keys(), ...next.keys()])) {
      const before = stored.get(scopeId), after = next.get(scopeId);
      if (before !== undefined && after !== undefined && canonicalResearchTaskJson(before) === canonicalResearchTaskJson(after)) continue;
      const target = after || before;
      this.requireRiskTargetAdmission(target?.platform, target?.target_name, state);
    }
    return this.writeRiskProfileAuthority(row, bindings);
  },

  setRiskProfileAuthority(command) {
    const row = this.ensureRiskProfileAuthority(command.legacy);
    this.requireRiskRevision(command, row);
    const options = runtimeInstanceAccountOptions(this.read().instances);
    if (!riskProfileBindingTargets(options).some((target) => target.platform === command.platform && target.target_name === command.target_name)) {
      throw new HttpError("risk_profile_binding_target_not_configured", 409);
    }
    this.requireRiskTargetAdmission(command.platform, command.target_name);
    const scopeId = riskProfileScopeId(command.platform, command.target_name);
    const current = this.storedRiskBindings(row).filter((binding) => binding.scope_id !== scopeId);
    if (command.risk_change === "clear") return this.writeRiskProfileAuthority(row, current);
    if (command.risk_change !== "set") throw new HttpError("invalid_risk_profile_change", 400);
    this.assertStoredRiskBinding(command.binding, options);
    if (command.binding.scope_id !== scopeId) throw new HttpError("invalid_risk_profile_binding", 400);
    current.push(command.binding);
    current.sort((left, right) => left.scope_id.localeCompare(right.scope_id));
    return this.writeRiskProfileAuthority(row, current);
  },

  existingAccountInstance(platform, key) {
    const state = this.read();
    if (!state.initialized) throw new HttpError("runtime_instances_not_initialized", 409);
    const item = state.instances.find((candidate) => candidate.kind === "existing" && candidate.platform === platform && candidate.key === key);
    if (!item) throw new HttpError("account_settings_not_found", 404);
    return { state, item, identity: accountSettingsIdentity(item) };
  },

  accountSettingDraftView(item, identity) {
    const row = this.sql.exec(
      "SELECT revision, identity_json, overrides_json FROM account_setting_draft WHERE platform = ? AND account_key = ?",
      item.platform, item.key,
    ).toArray()[0];
    if (!row) return { status: "empty", revision: 0, identity: null, current_identity: identity, overrides: {} };
    let storedIdentity = null;
    let overrides = {};
    try {
      storedIdentity = JSON.parse(row.identity_json);
      overrides = JSON.parse(row.overrides_json);
    } catch {
      throw new HttpError("account_settings_draft_invalid", 409);
    }
    const conflict = canonicalResearchTaskJson(storedIdentity) !== canonicalResearchTaskJson(identity);
    return {
      status: conflict ? "identity_conflict" : "current",
      revision: Number(row.revision),
      identity: storedIdentity,
      current_identity: identity,
      overrides: overrides && typeof overrides === "object" && !Array.isArray(overrides) ? overrides : {},
    };
  },

  accountSettingDeclaration(item, identity) {
    const row = this.sql.exec("SELECT revision, identity_json, declaration_json FROM account_setting_declaration WHERE platform = ? AND account_key = ?", item.platform, item.key).toArray()[0];
    if (!row) return { status: "empty", revision: 0, environment: null, account_type: null, source: "user_declared" };
    const matches = canonicalResearchTaskJson(JSON.parse(row.identity_json)) === canonicalResearchTaskJson(identity);
    const value = JSON.parse(row.declaration_json);
    return { status: matches ? "current" : "identity_conflict", revision: Number(row.revision),
      environment: matches ? value.environment : null, account_type: matches ? value.account_type : null, source: "user_declared" };
  },

  saveAccountSettingDeclaration(item, identity, command) {
    if (!command.identity || canonicalResearchTaskJson(command.identity) !== canonicalResearchTaskJson(identity)) throw new HttpError("account_settings_identity_conflict", 409);
    const current = this.accountSettingDeclaration(item, identity);
    if (!Number.isSafeInteger(command.expected_declaration_revision) || command.expected_declaration_revision !== current.revision) throw new HttpError("account_settings_declaration_revision_conflict", 409);
    if (current.status === "identity_conflict") throw new HttpError("account_settings_identity_conflict", 409);
    const value = command.declaration;
    if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).some(k => !["environment", "account_type"].includes(k))
      || ![null, "live", "paper"].includes(value.environment) || ![null, "cash", "margin"].includes(value.account_type)) throw new HttpError("invalid_account_settings_declaration", 400);
    if (current.status === "current" && current.environment === value.environment && current.account_type === value.account_type) return;
    this.sql.exec("INSERT INTO account_setting_declaration (platform, account_key, revision, identity_json, declaration_json) VALUES (?, ?, ?, ?, ?) ON CONFLICT (platform, account_key) DO UPDATE SET revision = excluded.revision, identity_json = excluded.identity_json, declaration_json = excluded.declaration_json", item.platform, item.key, current.revision + 1, JSON.stringify(identity), JSON.stringify(value));
  },

  readAccountSettings(command) {
    const { state, item, identity } = this.existingAccountInstance(command.platform, command.key);
    let risk;
    if (command.read_only === true) {
      let row = null;
      try { row = this.sql.exec("SELECT revision, imported, bindings_json FROM risk_profile_authority WHERE id = 1").toArray()[0] || null; } catch { row = null; }
      risk = {
        revision: row ? Number(row.revision) : 0,
        bindings: row ? this.storedRiskBindings(row) : [],
        account_options: runtimeInstanceAccountOptions(state.instances),
      };
    } else {
      risk = this.readRiskProfileAuthority(command.legacy);
    }
    const scopeId = riskProfileScopeId(item.platform, identity.target_name);
    const binding = risk.bindings.find((entry) => entry.scope_id === scopeId) || null;
    return {
      ok: true,
      found: true,
      platform: item.platform,
      key: item.key,
      instance_revision: state.revision,
      enabled: item.enabled,
      identity,
      config: item.config,
      management: managementSettingsView(resolveManagement(readManagementSnapshot(this.sql, state), item.platform, item.key)),
      draft: this.accountSettingDraftView(item, identity),
      declaration: this.accountSettingDeclaration(item, identity),
      risk: {
        revision: risk.revision,
        scope_id: scopeId,
        preference: binding?.profile_selection?.risk_preference || null,
        binding,
      },
      bindings: risk.bindings,
      account_options: risk.account_options,
      no_order: true,
      execution_authority_granted: false,
    };
  },

  saveAccountSettingDraft(item, identity, command) {
    if (!command.identity || Array.isArray(command.identity) || typeof command.identity !== "object") {
      throw new HttpError("account_settings_identity_required", 400);
    }
    if (canonicalResearchTaskJson(command.identity) !== canonicalResearchTaskJson(identity)) {
      throw new HttpError("account_settings_identity_conflict", 409);
    }
    if (!Number.isSafeInteger(command.expected_draft_revision) || command.expected_draft_revision < 0) {
      throw new HttpError("account_settings_draft_revision_conflict", 409);
    }
    const row = this.sql.exec(
      "SELECT revision, identity_json, overrides_json FROM account_setting_draft WHERE platform = ? AND account_key = ?",
      item.platform, item.key,
    ).toArray()[0];
    const now = new Date().toISOString();
    if (!row) {
      if (command.expected_draft_revision !== 0) throw new HttpError("account_settings_draft_revision_conflict", 409);
      const overrides = applyAccountSettingOverrides({}, command.overrides);
      this.sql.exec(
        "INSERT INTO account_setting_draft (platform, account_key, revision, identity_json, overrides_json, updated_at) VALUES (?, ?, 1, ?, ?, ?)",
        item.platform, item.key, JSON.stringify(identity), JSON.stringify(overrides), now,
      );
      return;
    }
    if (command.expected_draft_revision !== Number(row.revision)) throw new HttpError("account_settings_draft_revision_conflict", 409);
    const storedIdentity = JSON.parse(row.identity_json);
    const conflict = canonicalResearchTaskJson(storedIdentity) !== canonicalResearchTaskJson(identity);
    if (conflict && command.acknowledge_identity_conflict !== true) throw new HttpError("account_settings_identity_conflict", 409);
    const storedOverrides = JSON.parse(row.overrides_json);
    const base = conflict ? {} : storedOverrides;
    const overrides = applyAccountSettingOverrides(base, command.overrides);
    if (!conflict && canonicalResearchTaskJson(overrides) === canonicalResearchTaskJson(storedOverrides)) return;
    this.sql.exec(
      "UPDATE account_setting_draft SET revision = ?, identity_json = ?, overrides_json = ?, updated_at = ? WHERE platform = ? AND account_key = ?",
      Number(row.revision) + 1, JSON.stringify(identity), JSON.stringify(overrides), now, item.platform, item.key,
    );
  },

  saveAccountSettings(command) {
    const { item, identity } = this.existingAccountInstance(command.platform, command.key);
    const hasDraft = Object.prototype.hasOwnProperty.call(command, "overrides");
    const hasRisk = Object.prototype.hasOwnProperty.call(command, "risk_change");
    const hasDeclaration = Object.prototype.hasOwnProperty.call(command, "declaration");
    if (!hasDraft && !hasRisk && !hasDeclaration) throw new HttpError("account_settings_change_required", 400);
    // Strategy/parameter drafts and risk changes are processing configuration;
    // a declaration alone is an observation and stays available.
    if (hasDraft || hasRisk) {
      if (!command.identity || Array.isArray(command.identity) || typeof command.identity !== "object") {
        throw new HttpError("account_settings_identity_required", 400);
      }
      if (canonicalResearchTaskJson(command.identity) !== canonicalResearchTaskJson(identity)) {
        throw new HttpError("account_settings_identity_conflict", 409);
      }
      this.requireManagementAdmission(item.platform, item.key);
    }
    if (hasDeclaration) this.saveAccountSettingDeclaration(item, identity, command);
    if (hasDraft) this.saveAccountSettingDraft(item, identity, command);
    if (hasRisk) {
      if (!command.identity || Array.isArray(command.identity) || typeof command.identity !== "object") {
        throw new HttpError("account_settings_identity_required", 400);
      }
      if (canonicalResearchTaskJson(command.identity) !== canonicalResearchTaskJson(identity)) {
        throw new HttpError("account_settings_identity_conflict", 409);
      }
      this.setRiskProfileAuthority({
        ...command,
        platform: identity.platform,
        target_name: identity.target_name,
        expected_revision: command.expected_risk_revision,
      });
    }
    return { ...this.readAccountSettings(command), adopted: false };
  },

  accountSettingsProfileApplicationFromRow(row) {
    if (!row) return null;
    let identity;
    try { identity = JSON.parse(row.identity_json); } catch { throw new HttpError("account_settings_profile_application_invalid", 409); }
    return {
      request_key: row.request_key,
      platform: row.platform,
      key: row.account_key,
      identity,
      instance_revision: Number(row.instance_revision),
      draft_revision: Number(row.draft_revision),
      old_profile: row.old_profile,
      new_profile: row.new_profile,
      approved_by: row.approved_by,
      approved_at: row.approved_at,
      status: row.status,
      workflow_run_id: row.workflow_run_id || null,
      workflow_run_attempt: row.workflow_run_attempt || null,
      claimed_at: row.claimed_at || null,
      runtime_applied: false,
      variables_updated: false,
      no_order: true,
      execution_authority_granted: false,
    };
  },

  readAccountSettingsProfileApplication(command) {
    const requestKey = String(command.request_key || "");
    if (!ACCOUNT_SETTINGS_PROFILE_APPLICATION_REQUEST_KEY.test(requestKey)) {
      throw new HttpError("account_settings_profile_application_request_invalid", 400);
    }
    const row = this.sql.exec("SELECT * FROM account_setting_profile_application WHERE request_key = ?", requestKey).toArray()[0];
    return { ok: true, application: this.accountSettingsProfileApplicationFromRow(row) };
  },

  approveAccountSettingsProfileApplication(command) {
    const requestKey = String(command.request_key || "");
    if (!ACCOUNT_SETTINGS_PROFILE_APPLICATION_REQUEST_KEY.test(requestKey)) {
      throw new HttpError("account_settings_profile_application_request_invalid", 400);
    }
    if (!SUPPORTED_PLATFORMS.includes(command.platform) || typeof command.key !== "string" || !command.key) {
      throw new HttpError("account_settings_account_required", 400);
    }
    if (!Number.isSafeInteger(command.expected_instance_revision) || command.expected_instance_revision < 0
      || !Number.isSafeInteger(command.expected_draft_revision) || command.expected_draft_revision < 0) {
      throw new HttpError("account_settings_profile_application_revision_invalid", 400);
    }
    const identity = command.identity;
    if (!accountSettingsIdentityIsComplete(identity)) throw new HttpError("account_settings_identity_required", 400);
    const identityJson = canonicalResearchTaskJson(identity);
    const oldProfile = accountSettingsProfileName(command.old_profile);
    const newProfile = accountSettingsProfileName(command.new_profile);
    if (!oldProfile || !newProfile || oldProfile === newProfile) throw new HttpError("account_settings_profile_application_profile_invalid", 400);
    // Fresh and replayed approvals alike need current processing authority.
    this.requireManagementAdmission(command.platform, command.key);

    const existing = this.sql.exec("SELECT * FROM account_setting_profile_application WHERE request_key = ?", requestKey).toArray()[0];
    if (existing) {
      const sameRequest = existing.platform === command.platform
        && existing.account_key === command.key
        && existing.identity_json === identityJson
        && Number(existing.instance_revision) === command.expected_instance_revision
        && Number(existing.draft_revision) === command.expected_draft_revision
        && existing.old_profile === oldProfile
        && existing.new_profile === newProfile
        && existing.approved_by === command.actor;
      if (!sameRequest) throw new HttpError("account_settings_profile_application_conflict", 409);
      return { ok: true, replayed: true, application: this.accountSettingsProfileApplicationFromRow(existing) };
    }

    if (command.current_profile !== oldProfile || command.runtime_target_enabled !== false) {
      throw new HttpError("account_settings_profile_application_runtime_conflict", 409);
    }
    const { state, item, identity: currentIdentity } = this.existingAccountInstance(command.platform, command.key);
    if (state.revision !== command.expected_instance_revision || identityJson !== canonicalResearchTaskJson(currentIdentity)) {
      throw new HttpError("account_settings_profile_application_identity_conflict", 409);
    }
    const draft = this.accountSettingDraftView(item, currentIdentity);
    if (draft.status !== "current" || draft.revision !== command.expected_draft_revision
      || canonicalResearchTaskJson(draft.identity) !== identityJson
      || Object.keys(draft.overrides).length !== 1
      || draft.overrides.strategy_profile !== newProfile) {
      throw new HttpError("account_settings_profile_application_draft_conflict", 409);
    }
    if (isDcaProfile(oldProfile) || isDcaProfile(newProfile)) {
      throw new HttpError("account_settings_profile_application_profile_only_required", 409);
    }

    const priorApprovals = this.sql.exec(
      "SELECT request_key, identity_json, instance_revision, draft_revision, old_profile, new_profile FROM account_setting_profile_application WHERE platform = ? AND account_key = ? AND status = 'approved'",
      command.platform, command.key,
    ).toArray();
    for (const prior of priorApprovals) {
      const stale = prior.identity_json !== identityJson
        || Number(prior.instance_revision) !== state.revision
        || Number(prior.draft_revision) !== draft.revision
        || prior.old_profile !== oldProfile
        || prior.new_profile !== newProfile;
      if (stale) {
        this.sql.exec(
          "UPDATE account_setting_profile_application SET status = 'invalidated' WHERE request_key = ? AND status = 'approved'",
          prior.request_key,
        );
      }
    }
    const active = this.sql.exec(
      "SELECT request_key FROM account_setting_profile_application WHERE platform = ? AND account_key = ? AND status IN ('approved', 'claimed') LIMIT 1",
      command.platform, command.key,
    ).toArray()[0];
    if (active) throw new HttpError("account_settings_profile_application_pending", 409);

    const approvedAt = new Date().toISOString();
    this.sql.exec(
      `INSERT INTO account_setting_profile_application
       (request_key, platform, account_key, identity_json, instance_revision, draft_revision,
        old_profile, new_profile, approved_by, approved_at, status, workflow_run_id,
        workflow_run_attempt, claimed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', NULL, NULL, NULL)`,
      requestKey, command.platform, command.key, identityJson, command.expected_instance_revision,
      command.expected_draft_revision, oldProfile, newProfile, command.actor, approvedAt,
    );
    const row = this.sql.exec("SELECT * FROM account_setting_profile_application WHERE request_key = ?", requestKey).toArray()[0];
    return { ok: true, replayed: false, application: this.accountSettingsProfileApplicationFromRow(row) };
  },

  claimAccountSettingsProfileApplication(command) {
    const requestKey = String(command.request_key || "");
    if (!ACCOUNT_SETTINGS_PROFILE_APPLICATION_REQUEST_KEY.test(requestKey)) {
      throw new HttpError("account_settings_profile_application_request_invalid", 400);
    }
    const row = this.sql.exec("SELECT * FROM account_setting_profile_application WHERE request_key = ?", requestKey).toArray()[0];
    if (!row) throw new HttpError("account_settings_profile_application_not_found", 404);
    const workflowRunId = String(command.workflow_run_id || "");
    const workflowRunAttempt = String(command.workflow_run_attempt || "");
    if (!/^\d{1,20}$/.test(workflowRunId) || !/^[1-9]\d{0,5}$/.test(workflowRunAttempt)) {
      throw new HttpError("account_settings_profile_application_run_invalid", 400);
    }
    const identityJson = accountSettingsIdentityIsComplete(command.identity)
      ? canonicalResearchTaskJson(command.identity)
      : "";
    const safeResult = { no_order: true, execution_authority_granted: false, runtime_applied: false, variables_updated: false };
    const boundRequest = identityJson === row.identity_json
      && Number(command.expected_instance_revision) === Number(row.instance_revision)
      && Number(command.expected_draft_revision) === Number(row.draft_revision)
      && command.old_profile === row.old_profile
      && command.new_profile === row.new_profile
      && command.current_profile === row.old_profile
      && command.runtime_target_enabled === false;
    if (!boundRequest) throw new HttpError("account_settings_profile_application_conflict", 409);
    // A claim, including its replay, needs current processing authority.
    this.requireManagementAdmission(row.platform, row.account_key);
    if (row.status === "claimed") {
      if (row.workflow_run_id !== workflowRunId || row.workflow_run_attempt !== workflowRunAttempt) {
        throw new HttpError("account_settings_profile_application_already_claimed", 409);
      }
      return { ok: true, claimed: false, replayed: true, application: this.accountSettingsProfileApplicationFromRow(row), ...safeResult };
    }
    if (row.status !== "approved") throw new HttpError("account_settings_profile_application_conflict", 409);
    if (!Number.isSafeInteger(command.expected_instance_revision) || !Number.isSafeInteger(command.expected_draft_revision)) {
      throw new HttpError("account_settings_profile_application_revision_invalid", 409);
    }
    const { state, item, identity: currentIdentity } = this.existingAccountInstance(row.platform, row.account_key);
    if (state.revision !== Number(row.instance_revision)
      || canonicalResearchTaskJson(currentIdentity) !== row.identity_json) {
      throw new HttpError("account_settings_profile_application_identity_conflict", 409);
    }
    const draft = this.accountSettingDraftView(item, currentIdentity);
    if (draft.status !== "current" || draft.revision !== Number(row.draft_revision)
      || canonicalResearchTaskJson(draft.identity) !== row.identity_json
      || Object.keys(draft.overrides).length !== 1
      || draft.overrides.strategy_profile !== row.new_profile) {
      throw new HttpError("account_settings_profile_application_draft_conflict", 409);
    }
    const claimedAt = new Date().toISOString();
    this.sql.exec(
      `UPDATE account_setting_profile_application
       SET status = 'claimed', workflow_run_id = ?, workflow_run_attempt = ?, claimed_at = ?
       WHERE request_key = ? AND status = 'approved'`,
      workflowRunId, workflowRunAttempt, claimedAt, requestKey,
    );
    const claimedRow = this.sql.exec("SELECT * FROM account_setting_profile_application WHERE request_key = ?", requestKey).toArray()[0];
    return { ok: true, claimed: true, replayed: false, application: this.accountSettingsProfileApplicationFromRow(claimedRow), ...safeResult };
  },
};

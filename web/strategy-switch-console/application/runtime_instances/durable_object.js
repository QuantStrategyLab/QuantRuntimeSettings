import { dateOnlyExternalFlow, externalFlowEnabled, initializeExternalFlow, normalizeExternalFlow, putExternalFlow, readExternalFlow } from "../account_facts/external_flow.js";
import { initializeExecutions, normalizeExecutions, putExecutions, readExecutions } from "../account_facts/executions.js";
import { DeskError } from "../desk/http.js";
import { DeskReadbackStore, readbackTargets } from "../desk/readback.js";
import {
  DESK_READ_DO_PATH,
  accountFactsStorageContext,
  deskReadCapability,
  deskReadResponse,
  humanDecisionMaterialRow,
  humanDecisionRecordPayload,
  humanDecisionTerminalRow,
  listAccountFactsObservations,
  readAccountFactsHistory,
  readAccountFactsRow,
  readApplicationLatest,
  readHumanDecision,
  validateAccountFactsStoragePayload,
} from "./desk_n1_readback.js";
import { HttpError } from "../http_error.js";
import { KvDirectory, DIRECTORY_PATH } from "../../kv_directory.js";
import { initializeSecretRotation, durableRotationCommand } from "../../secretRotation.js";
import { initializeCredentialMaintenance } from "../../credentialMaintenance.js";
import { runtimeInstanceAccountOptions } from "./command.js";
import { ux1MutateJob, ux1SelectSlot, ux1SlotPayload } from "../ux1/research.js";
import {
  ACCOUNT_DIAGNOSIS_DEDUPE_WINDOW_MS,
  ACCOUNT_DIAGNOSIS_DO_ACTIONS,
  ACCOUNT_DIAGNOSIS_STATUSES,
} from "../account_diagnosis/constants.js";
import { accountDiagnosisConflict, accountDiagnosisTaskFromRow } from "../account_diagnosis/helpers.js";
import { researchPromotionApplicationFromRow } from "./promotion_application_row.js";
import {
  CycleHealthError,
  canonicalCycleJson, compareCycleInstants, cycleCoverageComplete,
  cycleHealthAttemptKey, cycleHealthFaultCategory, cycleHealthFaultTime, normalizeCycleInstant,
} from "../../runtime_cycle_health.js";
import { CredentialMaintenanceError, credentialMaintenanceCommand } from "../../credentialMaintenance.js";
import { RotationError } from "../../secretRotationStepUp.js";
import { cycle_healthMethods } from "./durable_object/cycle_health.js";
import { market_benchmarkMethods } from "./durable_object/market_benchmark.js";
import { account_factsMethods } from "./durable_object/account_facts.js";
import { account_settingsMethods } from "./durable_object/account_settings.js";
import { runtime_controlMethods } from "./durable_object/runtime_control.js";
import { account_diagnosisMethods } from "./durable_object/account_diagnosis.js";
import { console_readMethods } from "./durable_object/console_read.js";
import { human_decisionsMethods } from "./durable_object/human_decisions.js";
import { research_promotionMethods } from "./durable_object/research_promotion.js";

import { runtimeInstanceConflict } from "./command.js";
import { projectAccountManagement } from "./mapping_projection.js";
import {
  applyManagementDraft, initializeAccountManagement, managementBinding, processingDenial, readManagementSnapshot, replaceMappingPolicy,
  requireProcessingAdmission, resolveManagement, saveManagementDraft,
} from "./account_management.js";
import { deskErrorResponse } from "../desk/http.js";
import { binanceDetailCommand } from "../../binance_detail_archive.js";
import { INVENTORY_DO_PATH } from "../account_identity_inventory/constants.js";
import { inventoryCapability, inventoryResponse } from "../account_identity_inventory/http.js";
import { MANAGEMENT_READ_DO_PATH, managementReadCapability, managementReadResponse, managementSettingsView } from "./account_management_readback.js";
import {
  ACCOUNT_FACTS_FUTURE_SKEW_MS,
  ACCOUNT_FACTS_HISTORY_MAX_DAYS,
  ACCOUNT_FACTS_RETURN_UNAVAILABLE,
  ACCOUNT_FACTS_STALE_MS,
  AccountFactsError,
  canonicalizeAccountFactsHistory,
  decideAccountFactsDailyUpsert,
  decideAccountFactsPut,
  historyRetentionCutoff,
  normalizeIbkrPeriodReturn,
  publicIbkrPeriodReturn,
} from "../../account_facts.js";
import {
  BINANCE_WALLET_HISTORY_MAX_DAYS,
  normalizeBinanceWalletHistoryEntry,
} from "../../binance_account_facts.js";
import {
  MARKET_BENCHMARK_SCHEMA,
  MarketBenchmarkError,
  normalizeMarketBenchmarkSyncPayload,
  publicMarketBenchmarkReadModel,
} from "../../infrastructure/market_benchmark/market_benchmark.js";
import { BROKER_ENVIRONMENTS } from "../../account_options_schema.js";
import { RISK_TIER_POLICY_BINDINGS } from "../console_api/risk_tiers.js";
import {
  ACCOUNT_OPTIONS_KEY,
  ACCOUNT_SETTINGS_PROFILE_APPLICATION_REQUEST_KEY,
  AUDIT_EVENTS_MAX_ROWS,
  accountOptionMatchesInputs,
  HK_STOP_REQUEST_ID,
  HK_STOP_TARGET_ID,
  RISK_PROFILE_PREFERENCES,
  SUPPORTED_PLATFORMS,
  accountSettingsIdentity,
  accountSettingsIdentityIsComplete,
  accountSettingsProfileName,
  applyAccountSettingOverrides,
  canonicalResearchTaskJson,
  deskTargetReadback,
  hkStopDigestOrEmpty,
  hkStopIdentityComplete,
  hkStopSourceIdentity,
  isDcaProfile,
  json,
  normalizeAccountOptionsPayload,
  normalizeControlPlaneIdentifier,
  promotionMaterialReviewBinding,
  promotionReviewBindingsMatch,
  readRiskProfileLegacy,
  riskProfileBindingTargets,
  riskProfileScopeId,
  runtimeControlIdentityIsComplete,
  runtimeDailyCalendarDate,
  supportedBrokerEnvironmentsForPlatform,
  updateAccountOptionsDefaultStrategy,
  HUMAN_DECISION_DO_ACTIONS,
  ACCOUNT_SETTINGS_DO_ACTIONS,
  ACCOUNT_FACTS_DO_ACTIONS,
  MARKET_BENCHMARK_DO_ACTIONS,
  V7_PAPER_APPLICATION_DO_ACTIONS,
  RUNTIME_CONTROL_DO_ACTIONS,
  HK_STOP_DO_ACTIONS,
  CYCLE_HEALTH_HISTORY_PAGE_SIZE,
  CYCLE_HEALTH_SUMMARY_SCHEMA_VERSION,
} from '../worker/runtime_support.js';

export class RuntimeInstances {
  // The constructor records references and builds side-effect-free adapters
  // only. Storage initialization runs on the ordinary fetch and alarm paths,
  // after the read-only account-identity inventory dispatch.
  constructor(ctx, env) {
    this.directory = new KvDirectory(ctx.storage, env?.STRATEGY_SWITCH_CONFIG, env);
    this.storage = ctx.storage;
    this.sqlStorage = ctx.storage.sql;
    this.externalFlowEnabled = externalFlowEnabled(env);
    this.rotationEnv = env;
    this.storageInitialized = false;
    this.inventory = inventoryCapability(ctx.storage, crypto.randomUUID());
    this.managementRead = managementReadCapability(ctx.storage);
    this.deskRead = deskReadCapability(ctx.storage, env, (prefix, limit) => this.directory.command({ action: "read", prefix, limit }));
    this.deskReadbacks = new DeskReadbackStore(ctx.storage, async (id, actor) => {
      const state = this.read();
      const options = runtimeInstanceAccountOptions(state.instances);
      const target = readbackTargets({ options, revision: state.revision }).find(target => target.id === id);
      if (!target) throw new DeskError("not_found", 404);
      let observed = null;
      try { observed = this.readAccountSettings({ platform: target.platform, key: target.key, read_only: true }); } catch { /* Degrade saved independently. */ }
      return deskTargetReadback(env, target, actor, observed, options);
    });
  }

  // Ordinary code reaches SQL only through this accessor, which initializes
  // first. The inventory capability holds ctx.storage directly and never uses it.
  get sql() {
    this.initializeStorage();
    return this.sqlStorage;
  }

  // An assigned handle (unit fixtures) is a plain property, as before.
  set sql(value) {
    Object.defineProperty(this, "sql", { value, writable: true, configurable: true, enumerable: true });
  }

  // Previously the constructor body, in the same order. Runs once per instance.
  initializeStorage() {
    if (this.storageInitialized) return;
    const sql = this.sqlStorage;
    initializeExecutions(sql);
    initializeExternalFlow(sql);
    initializeCredentialMaintenance(sql);
    initializeSecretRotation(sql);
    // Native intervals remain in the existing private account read-model store.
    sql.exec(`CREATE TABLE IF NOT EXISTS account_period_return (
      account_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS account_daily_native_return (
      account_key TEXT NOT NULL, source_binding_id TEXT NOT NULL, currency TEXT NOT NULL,
      observation_date TEXT NOT NULL, payload_json TEXT NOT NULL,
      PRIMARY KEY(account_key, source_binding_id, currency, observation_date)
    )`);
    // Dormant: only an independent protected provisioning step may seed admission.
    // There is deliberately no ingress/admin command that writes an admission.
    sql.exec(`CREATE TABLE IF NOT EXISTS runtime_cycle_health_source (
      source_id TEXT PRIMARY KEY, target_id TEXT NOT NULL UNIQUE, binding_fingerprint TEXT NOT NULL,
      configuration_sha256 TEXT NOT NULL, authority_revision INTEGER NOT NULL,
      required_from TEXT NOT NULL, observed_at TEXT, observation_json TEXT,
      observation_sha256 TEXT, received_at TEXT, checkpoint_revision INTEGER
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS runtime_cycle_health_checkpoint (
      target_id TEXT NOT NULL, binding_fingerprint TEXT NOT NULL, source_id TEXT NOT NULL,
      revision INTEGER NOT NULL, payload_json TEXT NOT NULL,
      PRIMARY KEY (target_id, binding_fingerprint)
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS runtime_cycle_health_incident (
      target_id TEXT NOT NULL, binding_fingerprint TEXT NOT NULL, source_id TEXT NOT NULL,
      cycle_id TEXT NOT NULL, cycle_json TEXT NOT NULL, category TEXT NOT NULL,
      active_category TEXT, latest_fault_at TEXT NOT NULL, attempt_count INTEGER NOT NULL,
      resolution_history_json TEXT NOT NULL,
      PRIMARY KEY (target_id, binding_fingerprint, source_id, cycle_id)
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS runtime_cycle_health_attempt (
      history_id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_id TEXT NOT NULL, binding_fingerprint TEXT NOT NULL, source_id TEXT NOT NULL,
      cycle_id TEXT NOT NULL, attempt_key TEXT NOT NULL, fault_at TEXT NOT NULL,
      category TEXT NOT NULL, configuration_sha256 TEXT NOT NULL, cycle_json TEXT NOT NULL,
      resolution_ref TEXT,
      UNIQUE (target_id, binding_fingerprint, source_id, attempt_key)
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS runtime_cycle_health_history_page ON runtime_cycle_health_attempt (target_id, source_id, history_id)");
    sql.exec("CREATE TABLE IF NOT EXISTS instance_state (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, payload TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS instance_history (revision INTEGER PRIMARY KEY, entry TEXT NOT NULL)");
    sql.exec(`CREATE TABLE IF NOT EXISTS account_diagnosis_tasks (
      request_id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      account_key TEXT NOT NULL,
      target_id TEXT NOT NULL,
      trigger TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      checks_json TEXT NOT NULL,
      state_fingerprint TEXT NOT NULL,
      status TEXT NOT NULL,
      workflow_run_id TEXT,
      workflow_run_attempt TEXT,
      job_id TEXT,
      summary TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      dispatch_state TEXT NOT NULL,
      recheck_dispatch_state TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    try { sql.exec("ALTER TABLE account_diagnosis_tasks ADD COLUMN auto_source TEXT NOT NULL DEFAULT 'manual'"); } catch { /* already present */ }
    try { sql.exec("ALTER TABLE account_diagnosis_tasks ADD COLUMN native_json TEXT"); } catch { /* already present */ }
    sql.exec("CREATE INDEX IF NOT EXISTS account_diagnosis_tasks_fingerprint ON account_diagnosis_tasks (target_id, state_fingerprint, updated_at)");
    sql.exec(`CREATE TABLE IF NOT EXISTS research_promotion_applications (
      application_id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL,
      status TEXT NOT NULL,
      dispatch_state TEXT NOT NULL,
      claim_token TEXT NOT NULL,
      platform_id TEXT NOT NULL,
      account_key TEXT NOT NULL,
      account_scope TEXT NOT NULL,
      account_selector TEXT NOT NULL,
      service_name TEXT NOT NULL,
      broker_environment TEXT NOT NULL,
      expected_revision INTEGER NOT NULL,
      expected_strategy_profile TEXT NOT NULL,
      strategy_profile TEXT NOT NULL,
      candidate_id TEXT NOT NULL,
      config_sha256 TEXT NOT NULL,
      source_commit TEXT NOT NULL,
      approved_ues_revision TEXT NOT NULL,
      desired_state TEXT NOT NULL,
      workflow_run_id TEXT,
      workflow_run_attempt TEXT,
      reason_code TEXT NOT NULL,
      readback_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    try { sql.exec("ALTER TABLE research_promotion_applications ADD COLUMN management_binding_json TEXT"); } catch { /* already present */ }
    // A rejected application is a terminal record, but an explicitly
    // re-qualified user request may create a new attempt. Keep history while
    // deduplicating all still-active/uncertain attempts.
    sql.exec("DROP INDEX IF EXISTS research_promotion_applications_ticket_account");
    sql.exec("CREATE INDEX IF NOT EXISTS research_promotion_applications_ticket_account_idx ON research_promotion_applications (ticket_id, platform_id, account_key, status)");
    sql.exec(`CREATE TABLE IF NOT EXISTS ux1_research_slot (
      login TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      draft_json TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      preview_json TEXT,
      intent_json TEXT,
      job_json TEXT
    )`);
    try {
      sql.exec("ALTER TABLE ux1_research_slot ADD COLUMN job_json TEXT");
    } catch {
      /* already migrated */
    }
    sql.exec(`CREATE TABLE IF NOT EXISTS human_decision_material (
      kind TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      material_key TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      eligible INTEGER NOT NULL,
      expires_at_ms INTEGER,
      legacy_state TEXT NOT NULL,
      legacy_block TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (kind, subject_id)
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS human_decision_record (
      request_key TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      material_key TEXT NOT NULL,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      decided_at TEXT NOT NULL,
      target_json TEXT NOT NULL,
      payload_json TEXT NOT NULL
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS human_decision_record_subject ON human_decision_record (kind, subject_id, material_key)");
    sql.exec(`CREATE TABLE IF NOT EXISTS human_decision_source_material (
      kind TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      material_key TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      eligible INTEGER NOT NULL,
      expires_at_ms INTEGER,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (kind, subject_id, source_id)
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS risk_profile_authority (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision INTEGER NOT NULL,
      imported INTEGER NOT NULL,
      bindings_json TEXT NOT NULL
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS account_setting_draft (
      platform TEXT NOT NULL,
      account_key TEXT NOT NULL,
      revision INTEGER NOT NULL,
      identity_json TEXT NOT NULL,
      overrides_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (platform, account_key)
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS account_setting_declaration (
      platform TEXT NOT NULL, account_key TEXT NOT NULL, revision INTEGER NOT NULL,
      identity_json TEXT NOT NULL, declaration_json TEXT NOT NULL,
      PRIMARY KEY (platform, account_key)
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS account_setting_profile_application (
      request_key TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      account_key TEXT NOT NULL,
      identity_json TEXT NOT NULL,
      instance_revision INTEGER NOT NULL,
      draft_revision INTEGER NOT NULL,
      old_profile TEXT NOT NULL,
      new_profile TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      status TEXT NOT NULL,
      workflow_run_id TEXT,
      workflow_run_attempt TEXT,
      claimed_at TEXT
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS account_setting_profile_application_target ON account_setting_profile_application (platform, account_key, status)");
    sql.exec(`CREATE TABLE IF NOT EXISTS account_facts_observation (
      platform TEXT NOT NULL,
      account_key TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      observed_finished_at TEXT NOT NULL,
      observation_date TEXT NOT NULL,
      target_id TEXT NOT NULL,
      source_binding_id TEXT NOT NULL,
      account_scope TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (platform, account_key)
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS account_facts_daily (
      platform TEXT NOT NULL,
      account_key TEXT NOT NULL,
      observation_date TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      observed_finished_at TEXT NOT NULL,
      target_id TEXT NOT NULL,
      source_binding_id TEXT NOT NULL,
      account_scope TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (platform, account_key, observation_date)
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS account_facts_daily_account ON account_facts_daily (platform, account_key, observation_date)");
    sql.exec(`CREATE TABLE IF NOT EXISTS market_benchmark_daily (
      series_id TEXT NOT NULL,
      observation_date TEXT NOT NULL,
      close TEXT NOT NULL,
      source TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (series_id, observation_date)
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS market_benchmark_daily_date ON market_benchmark_daily (observation_date)");
    sql.exec(`CREATE TABLE IF NOT EXISTS market_benchmark_revision_ledger (
      proposal_sha256 TEXT NOT NULL,
      entry_index INTEGER NOT NULL,
      series_id_sha256 TEXT NOT NULL,
      observation_date TEXT NOT NULL,
      prior_close_sha256 TEXT NOT NULL,
      new_close_sha256 TEXT NOT NULL,
      candidate_source TEXT NOT NULL,
      reason TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      PRIMARY KEY (proposal_sha256, entry_index)
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS market_benchmark_revision_ledger_date ON market_benchmark_revision_ledger (observation_date)");
    sql.exec(`CREATE TABLE IF NOT EXISTS hk_stop_request (
      request_id TEXT PRIMARY KEY,
      target_id TEXT NOT NULL,
      identity_json TEXT NOT NULL,
      source_revision INTEGER NOT NULL,
      action TEXT NOT NULL,
      requested_at TEXT NOT NULL,
      phase TEXT NOT NULL,
      dispatch_result TEXT,
      workflow_run_id TEXT,
      workflow_run_attempt TEXT,
      updated_at TEXT NOT NULL
    )`);
    sql.exec("CREATE INDEX IF NOT EXISTS hk_stop_request_target ON hk_stop_request (target_id, requested_at)");
    for (const column of ["source_identity_sha256", "runtime_identity_sha256", "result_json", "stopped_at"]) {
      try { sql.exec(`ALTER TABLE hk_stop_request ADD COLUMN ${column} TEXT`); } catch { /* already present */ }
    }
    initializeAccountManagement(sql);
    this.storageInitialized = true;
  }





  migrateCycleHealthCheckpoint(row) {
    let checkpoint;
    try { checkpoint = JSON.parse(row.payload_json); } catch { throw new HttpError("cycle_health_checkpoint_invalid", 409); }
    if (checkpoint?.state?.schema_version === CYCLE_HEALTH_SUMMARY_SCHEMA_VERSION) return checkpoint;
    const oldState = checkpoint?.state;
    if (!oldState || !Array.isArray(oldState.incidents)) throw new HttpError("cycle_health_checkpoint_invalid", 409);
    let state = this.emptyCycleHealthState(row.target_id, oldState.source_binding_id);
    for (const incident of oldState.incidents) {
      if (!incident || !Array.isArray(incident.fault_attempts) || !incident.fault_attempts.length) throw new HttpError("cycle_health_checkpoint_invalid", 409);
      for (const attempt of incident.fault_attempts) {
        if (!attempt?.cycle || typeof attempt.configuration_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(attempt.configuration_sha256)
          || (attempt.resolution_ref !== null && (typeof attempt.resolution_ref !== "string" || !/^[a-f0-9]{64}$/.test(attempt.resolution_ref)))) {
          throw new HttpError("cycle_health_checkpoint_invalid", 409);
        }
        state = this.cycleHealthRecordAttempt({ targetId: row.target_id, bindingFingerprint: row.binding_fingerprint,
          sourceId: row.source_id, configurationSha: attempt.configuration_sha256, cycle: attempt.cycle,
          resolutionRef: attempt.resolution_ref, resolutionHistory: incident.resolution_history || [], state }).state;
      }
    }
    checkpoint.state = state;
    checkpoint.schema_version = "qsl_runtime_cycle_health_checkpoint_state.v2";
    checkpoint.covered_through = null;
    checkpoint.coverage_complete = false;
    checkpoint.coverage_incomplete_reason = "legacy_watermark_unavailable";
    const source = this.sql.exec("SELECT binding_fingerprint, configuration_sha256, required_from, observed_at, observation_json FROM runtime_cycle_health_source WHERE source_id = ?", row.source_id).toArray()[0];
    if (row.binding_fingerprint === source?.binding_fingerprint && checkpoint.baseline_established === true
      && checkpoint.configuration_sha256 === source.configuration_sha256 && checkpoint.required_from === source.required_from
      && source.observation_json && source.observed_at) {
      try {
        const observation = JSON.parse(source.observation_json);
        const coverage = observation?.targets?.[0]?.cycle_health?.coverage;
        if (observation.computed_at === source.observed_at && compareCycleInstants(coverage?.through, observation.computed_at) <= 0
          && cycleCoverageComplete(coverage, { since: source.required_from, through: source.required_from })) {
          checkpoint.covered_through = coverage.through;
          checkpoint.coverage_complete = true;
          checkpoint.coverage_incomplete_reason = null;
        }
      } catch { /* Keep legacy coverage unproven when the stored source record is invalid. */ }
    }
    this.sql.exec("UPDATE runtime_cycle_health_checkpoint SET payload_json = ? WHERE target_id = ? AND binding_fingerprint = ? AND source_id = ? AND revision = ?",
      JSON.stringify(checkpoint), row.target_id, row.binding_fingerprint, row.source_id, row.revision);
    return checkpoint;
  }













  // Internal only: a future authorized caller must supply verified account and
  // source bindings. The browser/session and publisher routes do not call this.














  // Processing admission of one deployment, re-resolved from local storage
  // inside the caller's transaction. A typed denial throws before any write.


  // Current denial, or `management_state_changed` when the admitted group or
  // applied revision drifted (an intervening disable/enable included) or the
  // record carries no verifiable binding.

  // Default sync writes processing configuration: its one matched deployment
  // is admitted first; several matches pick no winner.

  // The existing deployments a risk binding target names. A target naming
  // none or several resolves no deployment and admits nothing.

  ensureRiskProfileAuthority(legacy) {
    const row = this.sql.exec("SELECT revision, imported, bindings_json FROM risk_profile_authority WHERE id = 1").toArray()[0];
    if (row) return row;
    if (legacy?.state === "blocked") throw new HttpError("risk_profile_bindings_invalid", 409);
    const bindings = legacy?.state === "valid" && Array.isArray(legacy.bindings) ? legacy.bindings : [];
    const payload = JSON.stringify(bindings);
    this.sql.exec("INSERT INTO risk_profile_authority (id, revision, imported, bindings_json) VALUES (1, 0, 1, ?)", payload);
    return { revision: 0, imported: 1, bindings_json: payload };
  }




  readRiskProfileAuthority(legacy) {
    const row = this.ensureRiskProfileAuthority(legacy);
    const state = this.read();
    return {
      ok: true,
      revision: Number(row.revision),
      bindings: this.storedRiskBindings(row),
      account_options: runtimeInstanceAccountOptions(state.instances),
      instance_revision: state.revision,
      initialized: state.initialized,
      no_order: true,
      execution_authority_granted: false,
    };
  }

























  read() {
    const row = this.sql.exec("SELECT revision, payload FROM instance_state WHERE id = 1").toArray()[0];
    return row ? { revision: row.revision, instances: JSON.parse(row.payload), initialized: true } : { revision: 0, instances: [], initialized: false };
  }

  // Protected read projection of the mapping authority over the current
  // instance state, derived from a supplied inventory result, policy
  // document and collection metadata. No route or action dispatches it yet;
  // it reads and writes nothing else. Absent, null or non-object options
  // still project the current instances, unclassified.
  accountManagementProjection(options) {
    const { inventory, policy, collection, effective = [], links = [] } = options !== null && typeof options === "object" && !Array.isArray(options) ? options : {};
    return projectAccountManagement({ state: this.read(), inventory, policy, collection, effective, links });
  }

  response(state) {
    return {
      ok: true, ...state, account_options: runtimeInstanceAccountOptions(state.instances),
      history: this.sql.exec("SELECT entry FROM instance_history ORDER BY revision DESC LIMIT 50").toArray().map((row) => JSON.parse(row.entry)),
      no_order: true, execution_authority_granted: false,
    };
  }

  async alarm() {
    this.initializeStorage();
    await this.deskReadbacks.alarm();
  }

  async fetch(request) {
    if (new URL(request.url).pathname === INVENTORY_DO_PATH) return inventoryResponse(request, this.inventory);
    if (new URL(request.url).pathname === MANAGEMENT_READ_DO_PATH) return managementReadResponse(request, this.managementRead);
    if (new URL(request.url).pathname === DESK_READ_DO_PATH) return deskReadResponse(request, this.deskRead);
    this.initializeStorage();
    try {
      if (new URL(request.url).pathname === DIRECTORY_PATH) {
        if (request.method !== "POST") throw new HttpError("method_not_allowed", 405);
        const result = await this.directory.command(await request.json());
        return json(result, result.ok ? 200 : 503);
      }
      if (request.method === "GET") return json(this.response(this.read()));
      if (request.method !== "POST") throw new HttpError("method_not_allowed", 405);
      let command;
      try { command = await request.json(); } catch { throw new HttpError("invalid_runtime_instance_request", 400); }
      if (["desk_readback_start", "desk_readback_get", "desk_readback_read", "desk_readback_latest"].includes(command?.action)) {
        try { return json(await this.deskReadbacks.command(command)); }
        catch (error) { return deskErrorResponse(error); }
      }
      if (typeof command?.action === "string" && command.action.startsWith("rotation_")) {
        return json(await durableRotationCommand(this.storage, this.sql, this.rotationEnv, command));
      }
      if (["credential_maintenance_read", "credential_maintenance_save", "credential_maintenance_claim", "credential_maintenance_ack"].includes(command?.action)) {
        return json(this.storage.transactionSync(() => credentialMaintenanceCommand(this.sql, command)));
      }
      if (ACCOUNT_DIAGNOSIS_DO_ACTIONS.has(command?.action)) {
        return json(await this.accountDiagnosisCommand(command));
      }
      if (["console_decision_history", "console_settings_history", "console_account_metadata", "console_audit_events"].includes(command?.action)) {
        return json(this.consoleReadCommand(command));
      }
      if (HUMAN_DECISION_DO_ACTIONS.has(command?.action)) {
        return json(this.humanDecisionCommand(command));
      }
      if (V7_PAPER_APPLICATION_DO_ACTIONS.has(command?.action)) {
        return json(await this.applicationCommand(command));
      }
      if (typeof command?.action === "string" && command.action.startsWith("ux1_")) {
        return json(this.ux1ResearchCommand(command));
      }
      if (["cycle_health_admission", "cycle_health_put", "cycle_health_read", "cycle_health_provision"].includes(command?.action)) {
        if (command.action === "cycle_health_provision") {
          return json(this.storage.transactionSync(() => this.cycleHealthProvisionCommand(command)));
        }
        return json(this.storage.transactionSync(() => this.cycleHealthCommand(command)));
      }
      if (ACCOUNT_SETTINGS_DO_ACTIONS.has(command?.action)) {
        return json(this.storage.transactionSync(() => this.accountSettingsCommand(command)));
      }
      if (ACCOUNT_FACTS_DO_ACTIONS.has(command?.action)) {
        const result = this.storage.transactionSync(() => this.accountFactsCommand(command));
        return json(result, command.action === "account_daily_native_return_research_read" && !result.ok ? 409 : 200);
      }
      if (MARKET_BENCHMARK_DO_ACTIONS.has(command?.action)) {
        return json(this.storage.transactionSync(() => this.marketBenchmarkCommand(command)));
      }
      if (RUNTIME_CONTROL_DO_ACTIONS.has(command?.action)) {
        return json(this.storage.transactionSync(() => this.runtimeControlCommand(command)));
      }
      if (HK_STOP_DO_ACTIONS.has(command?.action)) {
        return json(this.storage.transactionSync(() => this.hkStopCommand(command)));
      }
      // No awaits or external I/O inside this SQLite transaction. Every state
      // change, version advance, and history row commits together or rolls back.
      return json(this.storage.transactionSync(() => {
        const state = this.read();
        if (!command || typeof command.actor !== "string" || !command.actor) throw new HttpError("runtime_instance_actor_required", 400);
        if (command.action !== "sync_defaults") {
          if (!Number.isSafeInteger(command.expected_revision) || command.expected_revision < 0) throw new HttpError("runtime_instance_revision_required", 400);
          if (command.expected_revision !== state.revision) throw new HttpError("runtime_instance_revision_conflict", 409);
        }
        const ts = new Date().toISOString();
        let changed = true;
        let before = null;
        let after = null;
        if (command.action === "initialize") {
          if (state.initialized) throw new HttpError("runtime_instances_already_initialized", 409);
          for (const [platform, options] of Object.entries(command.account_options)) {
            for (const config of options) {
              if (state.instances.some((item) => item.platform === platform && (item.key === config.key || item.config.target_name === config.target_name))) throw new HttpError("runtime_instance_identity_conflict", 409);
              state.instances.push({ platform, key: config.key, kind: "existing", config, enabled: null, platform_applied: null, application_status: "unknown", retirement_status: "none", created_at: ts, updated_at: ts });
            }
          }
          state.initialized = true;
        } else {
          if (!state.initialized) throw new HttpError("runtime_instances_not_initialized", 409);
          const item = state.instances.find((candidate) => candidate.platform === command.platform && candidate.key === command.key);
          if (command.action === "create") {
            if (state.instances.length >= 120) throw new HttpError("runtime_instance_limit_reached", 409);
            runtimeInstanceConflict(state.instances, command.platform, command.config);
            after = { platform: command.platform, key: command.config.key, kind: "draft", config: command.config, enabled: false, platform_applied: false, application_status: "unapplied", retirement_status: "none", created_at: ts, updated_at: ts };
            state.instances.push(after);
          } else if (command.action === "edit") {
            if (!item || item.kind !== "draft" || item.retirement_status !== "none") throw new HttpError("runtime_instance_draft_edit_required", 409);
            if (item.key !== command.config.key) throw new HttpError("runtime_instance_key_immutable", 409);
            runtimeInstanceConflict(state.instances, command.platform, command.config, item.key);
            before = structuredClone(item);
            item.config = command.config;
            item.updated_at = ts;
            after = item;
          } else if (command.action === "request_retirement") {
            if (!item) throw new HttpError("runtime_instance_not_found", 404);
            before = structuredClone(item);
            changed = item.retirement_status !== "requested";
            item.retirement_status = "requested";
            if (changed) item.updated_at = ts;
            after = item;
          } else if (command.action === "set_broker_environment") {
            if (!item || item.kind !== "existing") throw new HttpError("runtime_instance_existing_required", 409);
            if (!BROKER_ENVIRONMENTS.includes(command.broker_environment)
              || !supportedBrokerEnvironmentsForPlatform(command.platform).includes(command.broker_environment)) {
              throw new HttpError("invalid_broker_environment", 400);
            }
            before = structuredClone(item);
            changed = item.config.broker_environment !== command.broker_environment;
            if (changed) {
              item.config = { ...item.config, broker_environment: command.broker_environment };
              item.updated_at = ts;
            }
            after = item;
          } else if (command.action === "sync_defaults") {
            this.requireSyncDefaultsAdmission(state, command.inputs);
            const current = runtimeInstanceAccountOptions(state.instances);
            const update = updateAccountOptionsDefaultStrategy(current, command.inputs);
            changed = update.changed;
            for (const instance of state.instances) {
              if (instance.kind !== "existing") continue;
              const config = update.options[instance.platform]?.find((option) => option.key === instance.key);
              if (config) {
                const defaults = {};
                for (const field of ["default_execution_mode", "default_strategy_profile"]) {
                  if (instance.config[field] !== undefined) defaults[field] = instance.config[field];
                }
                instance.config = { ...config, ...defaults };
              }
            }
          } else {
            throw new HttpError("unsupported_runtime_instance_action", 400);
          }
        }
        if (changed) {
          state.revision += 1;
          this.sql.exec("INSERT INTO instance_state (id, revision, payload) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload", state.revision, JSON.stringify(state.instances));
          try {
            this.sql.exec("INSERT INTO instance_history (revision, entry) VALUES (?, ?)", state.revision, JSON.stringify({ revision: state.revision, ts, login: command.actor, action: command.action, before, after }));
          } catch (error) {
            // Fixture / storage aborts must surface as revision conflicts, not DO crashes.
            throw new HttpError(error?.message || "runtime_instance_transaction_failed", 409);
          }
        }
        return this.response(state);
      }));
    } catch (error) {
      return json({ ok: false, error: error instanceof HttpError || error instanceof CycleHealthError || error instanceof CredentialMaintenanceError || error instanceof RotationError ? error.message : "runtime_instance_transaction_failed" }, error instanceof HttpError || error instanceof CycleHealthError || error instanceof CredentialMaintenanceError || error instanceof RotationError ? error.status : 409);
    }
  }

















  ux1ResearchCommand(command) {
    return this.storage.transactionSync(() => {
      if (["ux1_begin_job", "ux1_record_dispatch", "ux1_lookup_job", "ux1_claim_job", "ux1_finish_job"].includes(command?.action)) {
        return ux1MutateJob(this.sql, command);
      }
      const login = String(command?.login || "");
      if (!/^[a-z0-9-]{1,39}$/.test(login)) throw new HttpError("ux1_login_invalid", 400);
      const row = ux1SelectSlot(this.sql, login);
      const found = ux1SlotPayload(row);
      if (command.action === "ux1_read") return found;
      if (command.action === "ux1_save") {
        if (!Number.isSafeInteger(command.expected_revision) || command.expected_revision < 0) throw new HttpError("ux1_revision_required", 400);
        if ((row ? Number(row.revision) : 0) !== command.expected_revision) throw new HttpError("ux1_revision_conflict", 409);
        if (typeof command.draft_json !== "string" || typeof command.fingerprint !== "string" || command.draft_json.length > 16384) {
          throw new HttpError("ux1_invalid_body", 400);
        }
        if (row && row.draft_json === command.draft_json && row.fingerprint === command.fingerprint) return { ...found, unchanged: true };
        const revision = (row ? Number(row.revision) : 0) + 1;
        this.sql.exec(
          `INSERT INTO ux1_research_slot (login, revision, draft_json, fingerprint, preview_json, intent_json)
           VALUES (?, ?, ?, ?, NULL, NULL)
           ON CONFLICT(login) DO UPDATE SET revision = excluded.revision, draft_json = excluded.draft_json,
             fingerprint = excluded.fingerprint, preview_json = NULL, intent_json = NULL`,
          login, revision, command.draft_json, command.fingerprint,
        );
        return { ...ux1SlotPayload(ux1SelectSlot(this.sql, login)), unchanged: false };
      }
      if (command.action === "ux1_store_preview") {
        if (!row || Number(row.revision) !== command.expected_revision || row.fingerprint !== command.fingerprint) throw new HttpError("ux1_preview_conflict", 409);
        if (typeof command.preview_json !== "string" || command.preview_json.length > 65536) throw new HttpError("ux1_invalid_body", 400);
        this.sql.exec("UPDATE ux1_research_slot SET preview_json = ? WHERE login = ? AND revision = ?", command.preview_json, login, Number(row.revision));
        return { ...found, preview_json: command.preview_json };
      }
      if (command.action === "ux1_save_intent") {
        if (!row || Number(row.revision) !== command.expected_revision || row.fingerprint !== command.fingerprint || !row.preview_json) {
          throw new HttpError("ux1_intent_conflict", 409);
        }
        if (row.intent_json) {
          const existing = JSON.parse(row.intent_json);
          if (existing.revision === Number(row.revision) && existing.fingerprint === row.fingerprint) return { ...found, duplicate: true };
        }
        if (typeof command.intent_json !== "string" || command.intent_json.length > 4096) throw new HttpError("ux1_invalid_body", 400);
        this.sql.exec("UPDATE ux1_research_slot SET intent_json = ? WHERE login = ? AND revision = ?", command.intent_json, login, Number(row.revision));
        return { ...found, intent_json: command.intent_json, duplicate: false };
      }
      if (command.action === "ux1_clear_preview") {
        if (!row) return found;
        if (Number(row.revision) !== command.expected_revision || row.fingerprint !== command.fingerprint) return found;
        this.sql.exec("UPDATE ux1_research_slot SET preview_json = NULL WHERE login = ? AND revision = ? AND fingerprint = ?", login, Number(row.revision), row.fingerprint);
        return { ...found, preview_json: null };
      }
      throw new HttpError("unsupported_ux1_action", 400);
    });
  }
}

// Install extracted methods non-enumerably, matching class-method descriptors.
for (const methods of [cycle_healthMethods, market_benchmarkMethods, account_factsMethods, account_settingsMethods, runtime_controlMethods, account_diagnosisMethods, console_readMethods, human_decisionsMethods, research_promotionMethods]) {
  for (const [name, method] of Object.entries(methods)) {
    Object.defineProperty(RuntimeInstances.prototype, name, {
      value: method, writable: true, configurable: true, enumerable: false,
    });
  }
}

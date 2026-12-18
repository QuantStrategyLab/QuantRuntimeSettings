// Reviewed read-contract surface data, extracted from read_contract_surface.mjs
// (pure data; the entry module re-exports it).

// --- Reviewed data ---------------------------------------------------------------
//
// Exact AST templates: each entry is compared as a whole statement, with its
// multiplicity. A template that no longer occurs is an error, so stale review
// data cannot linger.

export const REVIEWED = {
  // `url.pathname` reads inside a Worker route branch body. They serve the
  // already-classified branch; they do not dispatch a new route.
  workerNestedPathname: [
    ["const asset = V2_ASSETS[url.pathname];", 1],
    ["const hashedBundle = /^\\/v2\\/assets\\/index-[A-Za-z0-9_-]{8,}\\.(?:js|css)$/.test(url.pathname);", 1],
    ['const today = url.pathname === "/api/runtime/today";', 1],
    ['const historicalLog = url.pathname === "/api/notifications/send-log";', 1],
    ['const rest = url.pathname.slice("/api/decisions/".length);', 1],
    ['return await operationResponse(request, env, url.pathname.slice("/api/operations/".length));', 1],
  ],
  // Other statements of the console API route branch that the forwarded
  // dependencies close over; their bindings are part of the reviewed forward.
  workerBranch: [
    ["let todaySession, todayOptions, todayRegistered;", 1],
    ["const readTodaySession = () => todaySession ??= readSession(request, env);", 1],
    ["const readTodayOptions = () => todayOptions ??= loadAccountOptionsConfig(env);", 1],
    ["const readTodayRegistered = () => todayRegistered ??= readTodayOptions().then(config => runtimeDailyRegisteredBindings(env, config.options));", 1],
  ],
  // Whole-receiver forwards inside Worker route branches: the complete call
  // (target, arguments and the dependency closures it passes), with its
  // multiplicity. Each target is the module binding the call resolves to; a
  // local declaration of the same name is not the reviewed target.
  workerForwards: [
    ...["readSession", "startLogin", "finishLogin", "sessionPayload", "marketBenchmarkResponse", "syncMarketBenchmarkResponse",
      "reviseMarketBenchmarkResponse", "runtimeCatalogResponse", "runtimeInstancesResponse", "adminConfigResponse", "saveAdminConfig",
      "riskProfileBindingsResponse", "saveRiskProfileBindings", "accountSettingsResponse", "saveAccountSettings",
      "approveAccountSettingsProfileApplication", "claimAccountSettingsProfileApplicationFromGitHub", "syncAccountDefaultResponse",
      "syncStrategyProfilesResponse", "syncControlPlaneResponse",
      "syncControlPlaneSourceResponse", "controlPlaneResponse", "syncAdaptiveSelectionSourceResponse", "adaptiveSelectionResponse",
      "syncM0ResearchLedgerResponse", "m0ResearchLedgerResponse", "ownerDecisionQueueResponse", "recordOwnerDecisionResponse",
      "syncReconciliationRecoverySourceResponse", "reconciliationRecoveryResponse", "recordReconciliationRecoveryConfirmationResponse",
      "syncBinancePrivateScopeResponse", "binancePrivateScopeResponse", "binanceAccountFactsReadinessResponse",
      "syncBinanceAccountFactsResponse", "binanceAccountFactsResponse", "acceptHkStopResult", "syncExecutionEvidenceSourceResponse",
      "executionEvidenceResponse", "syncRuntimeDailyResponse", "syncAccountPeriodReturnResponse", "syncAccountExternalFlowResponse",
      "syncAccountExecutionsResponse", "syncAccountFactsResponse", "accountFactsResponse", "runtimeCycleHealthAdmissionResponse",
      "runtimeCycleHealthSourceResponse", "syncRuntimeTargetLifecycleSourceResponse", "runtimeTargetLifecycleResponse",
      "syncResearchTaskSourceResponse", "researchTaskResponse", "syncResearchPromotionTicketResponse",
      "fetchResearchPromotionTicketResponse", "researchPromotionTicketsResponse", "recordResearchPromotionDecisionResponse",
      "ux1DraftGet", "ux1DraftPost", "ux1PreviewPost", "ux1IntentPost", "ux1JobClaimPost", "ux1JobResultPost", "dispatchSwitch",
      "pilotStatusResponse", "syncPilotStatusResponse", "pilotStopResponse", "pilotResumePaperResponse", "pilotResetPaperResponse", "pilotRegisterCaptureResponse", "dispatchRuntimeStop"].map(target => [`${target}(request, env)`, 1]),
    // The read-only inventory route; its only dependency is the session reader.
    ["accountIdentityInventoryResponse(request, env, { readSession })", 1],
    // The registered management readback route; its only dependency is the session reader.
    ["accountManagementReadResponse(request, env, { readSession })", 1],
    // Management apply and dormant policy provisioning: the session reader is the only dependency of the first, none for the second.
    ["accountManagementApplyResponse(request, env, { readSession })", 1],
    ["accountMappingPolicyResponse(request, env)", 1],
    // Read-only Telegram bot webhook: GET-only in-process Desk projections bound to a fixed bot identity.
    ["telegramWebhookResponse(request, env, { desk: deskN1Deps, options: loadAccountOptionsConfig, ctx })", 1],
    ...["credentialMaintenanceResponse", "runtimeReadbackResponse", "auditEventsResponse", "reconciliationRecoveryControllerReadResponse",
      "binanceDetailArchiveResponse", "binanceDigestSnapshotResponse", "binanceWalletHistoryResponse", "runtimeDailyResponse",
      "accountFactsHistoryResponse", "accountDiagnosisResponse", "accountDiagnosisInternalResponse", "researchPromotionApplicationResponse",
      "researchPromotionApplicationInternalResponse", "readRuntimeStop"].map(target => [`${target}(request, env, url)`, 1]),
    ...["deskRibbonResponse", "deskOverviewResponse", "deskAccountsResponse", "deskPerformanceResponse", "deskSwitchStrategiesResponse"]
      .map(target => [`${target}(request, env, deskN1Deps())`, 1]),
    // Cold-safe digest portfolio context: env-only risk/FX inputs plus one Desk read.
    ["digestPortfolioContextResponse(request, env, url, digestPortfolioContextDeps())", 1],
    // Read-only runtime control config: resolves account role, strategy, and risk tier.
    ["runtimeControlConfigResponse(request, env, url, runtimeControlConfigDeps())", 1],
    // Interactive desk toggle for account observation_role (active / paused).
    ["saveAccountObservationRoleResponse(request, env, runtimeControlConfigDeps())", 1],
    // Read-only desk cash-flow inspection for deposit/withdrawal & currency-mismatch visibility.
    ["listAccountCashFlowsResponse(request, env, runtimeControlConfigDeps())", 1],
    // Interactive desk manual cash-flow recording for deposit/withdrawal TWR adjustment.
    ["saveAccountCashFlowResponse(request, env, runtimeControlConfigDeps())", 1],
    ["requireSameOrigin(request, { requireOrigin: true })", 1],
    ["overviewFxResponse(request)", 1],
    ["logout(request)", 1],
    ["configPayload(request, env, ctx)", 1],
    ["syncAccountFactsResponse(request, env, { historical: true })", 1],
    ['decisionActionResponse(request, env, rest.slice(0, -"/actions".length))', 1],
    ["decisionReviewResponse(request, env, rest)", 1],
    ["deskCredentialsResponse(request, env, { auth: deskAuth, command: runtimeInstanceCommand })", 1],
    ["deskSwitchTargetsResponse(request, env, { auth: deskAuth, options: loadAccountOptionsConfig })", 1],
    ["deskReadbackResponse(request, env, { auth: deskAuth, command: runtimeInstanceCommand, options: loadAccountOptionsConfig })", 1],
    ["performanceBenchmarkResponse(request, env, { command: runtimeInstanceCommand })", 1],
    ["credentialRotationResponse(request, env, { session: readSession, command: runtimeInstanceCommand })", 1],
    [`performanceResponse(request, env, {
      json, readSession, accountOptions: loadAccountOptionsConfig, facts: accountFactsResponse,
      executions: readBoundAccountExecutions,
      history: (req, e) => accountFactsHistoryResponse(req, e, new URL(req.url)),
      binanceCurrent: binanceAccountFactsResponse,
      wallet: (req, e) => binanceWalletHistoryResponse(req, e, new URL(req.url)), benchmarks: marketBenchmarkResponse,
      managementReadback: fetchManagementReadback,
    })`, 1],
    [`consoleApiResponse(request, env, {
      json, readSession: today ? readTodaySession : readSession, command: runtimeInstanceCommand,
      accountOptions: today ? readTodayOptions : loadAccountOptionsConfig,
      settings: accountSettingsResponse, saveDraft: saveCombinedAccountDraft,
      owner: ownerDecisionQueueResponse, promotion: researchPromotionTicketsResponse,
      recovery: reconciliationRecoveryResponse, credential: (req, e) => credentialMaintenanceResponse(req, e, new URL("/api/credential-maintenance", req.url)),
      audit: e => loadAuditLog(e, { preserveAvailability: true }),
      profiles: loadStrategyProfilesConfig,
      currentStrategies: (options, e) => readCurrentStrategies(options, e, ctx),
      dailyBindings: async e => runtimeDailyReadModelEnabled(e) ? runtimeDailyPublicBindings(e, (await (today ? readTodayOptions() : loadAccountOptionsConfig(e))).options, today ? readTodayRegistered : undefined) : [],
      daily: (req, e) => runtimeDailyResponse(req, e, new URL(req.url), today ? { readSession: readTodaySession, readOptions: readTodayOptions, readRegistered: readTodayRegistered } : undefined),
      notificationReceipts: historicalLog ? e => readNotificationLog({ repository: e.RUNTIME_SETTINGS_REPO || DEFAULT_REPOSITORY, token: e.RUNTIME_SETTINGS_DISPATCH_TOKEN }) : undefined,
      runControls: consoleRunControls,
    })`, 1],
  ],
  // Binding identity of every module-level name a Worker forward references:
  // the reviewed import, the reviewed element of the runtime_support.js
  // namespace destructuring, or a local declaration. A same-named local
  // replacement of a reviewed import is a different binding.
  workerForwardTargets: {
    "local": ["deskN1Deps", "digestPortfolioContextDeps", "runtimeControlConfigDeps"],
    "namespace:./application/worker/runtime_support.js": [
      "DEFAULT_REPOSITORY", "acceptHkStopResult", "accountDiagnosisInternalResponse", "accountDiagnosisResponse",
      "accountFactsHistoryResponse", "accountFactsResponse", "accountSettingsResponse", "adaptiveSelectionResponse", "adminConfigResponse",
      "approveAccountSettingsProfileApplication", "auditEventsResponse", "binanceAccountFactsReadinessResponse",
      "binanceAccountFactsResponse", "binanceDetailArchiveResponse", "binanceDigestSnapshotResponse", "binancePrivateScopeResponse",
      "binanceWalletHistoryResponse", "claimAccountSettingsProfileApplicationFromGitHub", "configPayload", "consoleRunControls",
      "controlPlaneResponse", "credentialMaintenanceResponse", "decisionActionResponse", "decisionReviewResponse", "deskAuth",
      "dispatchRuntimeStop", "dispatchSwitch", "executionEvidenceResponse", "pilotStatusResponse", "syncPilotStatusResponse", "pilotStopResponse", "pilotResumePaperResponse", "pilotResetPaperResponse", "pilotRegisterCaptureResponse",
      "fetchResearchPromotionTicketResponse", "json", "loadAccountOptionsConfig", "loadAuditLog", "loadStrategyProfilesConfig", "logout",
      "m0ResearchLedgerResponse", "marketBenchmarkResponse", "overviewFxResponse", "ownerDecisionQueueResponse",
      "readBoundAccountExecutions", "readCurrentStrategies", "readRuntimeStop", "reconciliationRecoveryControllerReadResponse",
      "reconciliationRecoveryResponse", "recordOwnerDecisionResponse", "recordReconciliationRecoveryConfirmationResponse",
      "recordResearchPromotionDecisionResponse", "requireSameOrigin", "researchPromotionApplicationInternalResponse",
      "researchPromotionApplicationResponse", "researchPromotionTicketsResponse", "researchTaskResponse", "reviseMarketBenchmarkResponse",
      "riskProfileBindingsResponse", "runtimeCatalogResponse", "runtimeCycleHealthAdmissionResponse", "runtimeCycleHealthSourceResponse",
      "runtimeDailyPublicBindings", "runtimeDailyReadModelEnabled", "runtimeDailyResponse", "runtimeInstancesResponse",
      "runtimeReadbackResponse", "runtimeTargetLifecycleResponse", "saveAccountSettings", "saveAdminConfig", "saveCombinedAccountDraft",
      "saveRiskProfileBindings", "sessionPayload", "syncAccountDefaultResponse", "syncAccountExecutionsResponse",
      "syncAccountExternalFlowResponse", "syncAccountFactsResponse", "syncAccountPeriodReturnResponse",
      "syncAdaptiveSelectionSourceResponse", "syncBinanceAccountFactsResponse", "syncBinancePrivateScopeResponse",
      "syncControlPlaneResponse", "syncControlPlaneSourceResponse", "syncExecutionEvidenceSourceResponse", "syncM0ResearchLedgerResponse",
      "syncMarketBenchmarkResponse", "syncReconciliationRecoverySourceResponse", "syncResearchPromotionTicketResponse",
      "syncResearchTaskSourceResponse", "syncRuntimeDailyResponse", "syncRuntimeTargetLifecycleSourceResponse",
      "syncStrategyProfilesResponse",
    ],
    "import:./application/account_identity_inventory/http.js": ["accountIdentityInventoryResponse"],
    "import:./application/runtime_instances/account_management_readback.js": ["accountManagementReadResponse", "fetchManagementReadback"],
    "import:./application/runtime_instances/account_management_http.js": ["accountManagementApplyResponse", "accountMappingPolicyResponse"],
    "import:./application/auth/login.js": ["finishLogin", "startLogin"],
    "import:./application/auth/session.js": ["readSession"],
    "import:./application/console_api/notification_receipts.js": ["readNotificationLog"],
    "import:./application/console_api/performance_benchmarks.js": ["performanceBenchmarkResponse"],
    "import:./application/console_api/performance_routes.js": ["performanceResponse"],
    "import:./application/console_api/routes.js": ["consoleApiResponse"],
    "import:./application/desk/accounts.js": ["deskAccountsResponse"],
    "import:./application/desk/credentials.js": ["deskCredentialsResponse"],
    "import:./application/desk/overview.js": ["deskOverviewResponse"],
    "import:./application/desk/performance.js": ["deskPerformanceResponse"],
    "import:./application/desk/readback.js": ["deskReadbackResponse"],
    "import:./application/desk/ribbon.js": ["deskRibbonResponse"],
    "import:./application/desk/switch_strategies.js": ["deskSwitchStrategiesResponse"],
    "import:./application/desk/switch_targets.js": ["deskSwitchTargetsResponse"],
    "import:./application/digest_portfolio_context/http.js": ["digestPortfolioContextResponse"],
    // Direct fetch() forwards only (checkForwardTargets rejects non-forward helpers like readAccountCashFlows wired in deskN1Deps()).
    "import:./application/runtime_control_config/http.js": ["listAccountCashFlowsResponse", "runtimeControlConfigResponse", "saveAccountCashFlowResponse", "saveAccountObservationRoleResponse"],
    "import:./application/telegram_bot/http.js": ["telegramWebhookResponse"],
    "import:./application/runtime_instances/command.js": ["runtimeInstanceCommand"],
    "import:./application/ux1/research.js": [
      "ux1DraftGet", "ux1DraftPost", "ux1IntentPost", "ux1JobClaimPost", "ux1JobResultPost", "ux1PreviewPost",
    ],
    "import:./secretRotation.js": ["credentialRotationResponse"],
  },
  // Statements whose computed member access is reviewed (a non-literal key).
  workerComputed: [
    ["bytes[index] = binary.charCodeAt(index);", 1],
  ],
  workerPreamble: "const url = new URL(request.url);",
  workerFallthrough: 'return json({ ok: false, error: "not_found" }, 404);',
  // The whole catch clause of the Worker dispatch try statement.
  workerCatch: `catch (error) {
      const directoryError = /^(kv_directory_|kv_list_daily_limit_exceeded)/.test(error.message || "");
      return json({ ok: false, error: error.message || "unexpected error" }, error.status || (directoryError ? 503 : 500),
        directoryError ? { "Retry-After": String(error.retry_after || 300) } : {});
    }`,
  // The whole catch clause of RuntimeInstances.fetch, and the alarm body.
  doCatch: `catch (error) {
      return json({ ok: false, error: error instanceof HttpError || error instanceof CycleHealthError || error instanceof CredentialMaintenanceError || error instanceof RotationError ? error.message : "runtime_instance_transaction_failed" }, error instanceof HttpError || error instanceof CycleHealthError || error instanceof CredentialMaintenanceError || error instanceof RotationError ? error.status : 409);
    }`,
  // The alarm initializes storage, then runs the Desk readback alarm.
  doAlarm: ["this.initializeStorage();", "await this.deskReadbacks.alarm();"],
  // The statements of RuntimeInstances.fetch before its try statement, in
  // order: the fixed inventory path is served before storage initialization,
  // then every ordinary request initializes storage. The inventory delegate's
  // names resolve to these bindings; its section dispatch is read from
  // `inventoryResponse` (`inventorySections`).
  doPreamble: [
    "if (new URL(request.url).pathname === INVENTORY_DO_PATH) return inventoryResponse(request, this.inventory);",
    "if (new URL(request.url).pathname === MANAGEMENT_READ_DO_PATH) return managementReadResponse(request, this.managementRead);",
    "if (new URL(request.url).pathname === DESK_READ_DO_PATH) return deskReadResponse(request, this.deskRead);",
    "this.initializeStorage();",
  ],
  doPreambleTargets: {
    "import:../account_identity_inventory/constants.js": ["INVENTORY_DO_PATH"],
    "import:../account_identity_inventory/http.js": ["inventoryResponse"],
    "import:./account_management_readback.js": ["MANAGEMENT_READ_DO_PATH", "managementReadResponse"],
    "import:./desk_n1_readback.js": ["DESK_READ_DO_PATH", "deskReadResponse"],
  },
  // `inventoryResponse(request, cap)`: its response helper, then one try
  // statement with this catch clause. The try block holds these statements,
  // the section gates and the final rejection of an unknown section.
  inventoryRespond: 'const respond = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" } });',
  inventoryCatch: `catch (error) {
    return error instanceof InventoryError ? respond({ ok: false, error: error.code }, error.status) : respond({ ok: false, error: "inventory_read_failed" }, 500);
  }`,
  inventory: [
    ['if (request.method !== "POST") throw new InventoryError("method_not_allowed", 405);', 1],
    ["const text = await request.text();", 1],
    ['if (byteLength(text) > REQUEST_BYTE_LIMIT) throw new InventoryError("invalid_request");', 1],
    ["let command;", 1],
    ['try { command = JSON.parse(text); } catch { throw new InventoryError("invalid_request"); }', 1],
    [`if (!command || typeof command !== "object" || Array.isArray(command) || Object.keys(command).some(key => !COMMAND_FIELDS.has(key))) {
      throw new InventoryError("invalid_request");
    }`, 1],
    ['if (!Object.hasOwn(INVENTORY_OBJECTS, command.object)) throw new InventoryError("unsupported_object");', 1],
    [`const base = { schema_version: INVENTORY_SCHEMA_VERSION, object: command.object, section: command.section,
      ordering: INVENTORY_ORDERING, observed_at: new Date().toISOString() };`, 1],
  ],
  inventoryFallthrough: 'throw new InventoryError("unsupported_section");',
  // The one reviewed position of the instance as a value (`classMethods` and
  // the module graph): the RuntimeInstances `sql` setter turns an assigned
  // handle (unit fixtures) into a plain own data property.
  sqlSetter: 'set sql(value) {\n    Object.defineProperty(this, "sql", { value, writable: true, configurable: true, enumerable: true });\n  }',
  // Whole-command forwards inside gated RuntimeInstances.fetch branches.
  doForwards: [
    ["this.deskReadbacks.command(command)", 1],
    ["credentialMaintenanceCommand(this.sql, command)", 1],
    ["this.accountDiagnosisCommand(command)", 1],
    ["this.consoleReadCommand(command)", 1],
    ["this.humanDecisionCommand(command)", 1],
    ["this.applicationCommand(command)", 1],
    ["this.cycleHealthProvisionCommand(command)", 1],
    ["this.cycleHealthCommand(command)", 1],
    ["this.accountSettingsCommand(command)", 1],
    ["this.accountFactsCommand(command)", 1],
    ["this.marketBenchmarkCommand(command)", 1],
    ["this.runtimeControlCommand(command)", 1],
    ["this.hkStopCommand(command)", 1],
  ],
  doForwardTargets: {
    "import:../../credentialMaintenance.js": ["credentialMaintenanceCommand"],
  },
  doComputed: [
    ["const config = update.options[instance.platform]?.find((option) => option.key === instance.key);", 1],
    ["if (instance.config[field] !== undefined) defaults[field] = instance.config[field];", 1],
  ],
  doFetch: [
    ['if (request.method !== "POST") throw new HttpError("method_not_allowed", 405);', 1],
    ["let command;", 1],
    ['try { command = await request.json(); } catch { throw new HttpError("invalid_runtime_instance_request", 400); }', 1],
  ],
  // Delegate branches: the exact statement a gate may run, per gate.
  doDirectoryBranch: [
    'if (request.method !== "POST") throw new HttpError("method_not_allowed", 405);',
    "const result = await this.directory.command(await request.json());",
    "return json(result, result.ok ? 200 : 503);",
  ],
  doPrefixBranch: {
    rotation_: "return json(await durableRotationCommand(this.storage, this.sql, this.rotationEnv, command));",
    ux1_: "return json(this.ux1ResearchCommand(command));",
  },
  doTransaction: [
    ["const state = this.read();", 1],
    ['if (!command || typeof command.actor !== "string" || !command.actor) throw new HttpError("runtime_instance_actor_required", 400);', 1],
    ['if (!Number.isSafeInteger(command.expected_revision) || command.expected_revision < 0) throw new HttpError("runtime_instance_revision_required", 400);', 1],
    ['if (command.expected_revision !== state.revision) throw new HttpError("runtime_instance_revision_conflict", 409);', 1],
    ["const ts = new Date().toISOString();", 1],
    ["let changed = true;", 1],
    ["let before = null;", 1],
    ["let after = null;", 1],
    ['if (!state.initialized) throw new HttpError("runtime_instances_not_initialized", 409);', 1],
    ["const item = state.instances.find((candidate) => candidate.platform === command.platform && candidate.key === command.key);", 1],
    ['throw new HttpError("unsupported_runtime_instance_action", 400);', 1],
    // The history row records the action; it does not dispatch on it.
    [`if (changed) {
      state.revision += 1;
      this.sql.exec("INSERT INTO instance_state (id, revision, payload) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload", state.revision, JSON.stringify(state.instances));
      try {
        this.sql.exec("INSERT INTO instance_history (revision, entry) VALUES (?, ?)", state.revision, JSON.stringify({ revision: state.revision, ts, login: command.actor, action: command.action, before, after }));
      } catch (error) {
        throw new HttpError(error?.message || "runtime_instance_transaction_failed", 409);
      }
    }`, 1],
    ["return this.response(state);", 1],
  ],
  ux1: [
    ['const login = String(command?.login || "");', 1],
    ['if (!/^[a-z0-9-]{1,39}$/.test(login)) throw new HttpError("ux1_login_invalid", 400);', 1],
    ["const row = ux1SelectSlot(this.sql, login);", 1],
    ["const found = ux1SlotPayload(row);", 1],
    ['throw new HttpError("unsupported_ux1_action", 400);', 1],
  ],
  ux1Forwards: [
    ["ux1MutateJob(this.sql, command)", 1],
  ],
  ux1ForwardTargets: {
    "import:../ux1/research.js": ["ux1MutateJob"],
  },
  durableRotation: [
    ["let factors = [];", 1],
    // The one forward of the rotation command, to the local dispatcher.
    ["return storage.transactionSync(() => rotationCommand(sql, command, factors));", 1],
  ],
  rotation: [
    ["let op = c.operation_id ? load(sql, c.operation_id) : latest(sql);", 1],
    ["throw new RotationError();", 1],
  ],
  // The completion audit copies the command with the operation's actor; the
  // audit helper records fields, it does not dispatch. The statements that
  // declare the values it records are reviewed with it.
  rotationUses: [
    ["audit(sql, { ...c, actor: op.actor, event_id: op.current_request_id }, `credential_rotation_${action}`, state, reason);", 1],
    ["const action = op.current_action;", 1],
    ["const expected = DONE[action];", 1],
    ["let state = c.proxy_state === expected ? expected : c.proxy_state === 'failed' ? 'failed' : UNKNOWN[action];", 1],
    ["let reason = state === UNKNOWN[action] ? 'proxy_unconfirmed' : state === 'failed' ? 'provider_failed' : null;", 1],
  ],
  // Denial audits record the command; the audit helper does not dispatch.
  rotationForwards: [
    ["audit(sql, c, 'credential_rotation_denied', 'denied', c.reason)", 1],
    ["audit(sql, c, 'credential_rotation_denied', 'denied', 'step_up_rate_limited')", 1],
    ["audit(sql, c, 'credential_rotation_denied', 'denied', 'step_up_invalid')", 1],
  ],
  rotationForwardTargets: {
    "local": ["audit"],
  },
  rotationComputed: [
    ["Object.assign(op, { state: PENDING[c.write_action], updated_at: at, reason_code: null, current_action: c.write_action, current_request_id: c.request_id });", 1],
  ],
  directoryCommand: [
    ["const work = this.queue.then(() => this.run(command));", 1],
    ["this.queue = work.catch(() => {});", 1],
    ["return work;", 1],
  ],
  directoryRun: [
    ["const stored = await this.storage.get(STATE_KEY) || await sharedManifest(this.store);", 1],
    ["const state = stored || { keys: [], complete: false, cursor: null, retry_at: 0, failures: 0, };", 1],
    ['if (command.action !== "read" || !indexedKey(command.prefix)) throw Error("kv_directory_invalid_request");', 1],
    ["if (!state.complete) return this.unavailable(state);", 1],
    ["const keys = state.keys.filter(key => key.startsWith(command.prefix)).sort();", 1],
    ["const limit = bounded(command.limit, 100, 1, 100000);", 1],
    ['if (keys.length > limit) return { ok: false, error: "kv_directory_truncated", retry_after: 300 };', 1],
    ["return { ok: true, keys: keys.map(name => ({ name })), list_complete: true };", 1],
  ],
};

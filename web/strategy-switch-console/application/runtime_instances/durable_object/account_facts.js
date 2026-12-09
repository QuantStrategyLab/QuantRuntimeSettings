// account_facts methods for RuntimeInstances, extracted from durable_object.js.
// Executed inside RuntimeInstances.fetch storage.transactionSync(() => this.accountFactsCommand(command)).
import { ACCOUNT_FACTS_HISTORY_MAX_DAYS, ACCOUNT_FACTS_RETURN_UNAVAILABLE, AccountFactsError, canonicalizeAccountFactsHistory, decideAccountFactsDailyUpsert, decideAccountFactsPut, historyRetentionCutoff, normalizeIbkrPeriodReturn, publicIbkrPeriodReturn } from "../../../account_facts.js";
import { BINANCE_WALLET_HISTORY_MAX_DAYS, normalizeBinanceWalletHistoryEntry } from "../../../binance_account_facts.js";
import { binanceDetailCommand } from "../../../binance_detail_archive.js";
import { putExecutions, readExecutions } from "../../account_facts/executions.js";
import { dateOnlyExternalFlow, normalizeExternalFlow, putExternalFlow, readExternalFlow } from "../../account_facts/external_flow.js";
import { HttpError } from "../../http_error.js";
import { canonicalResearchTaskJson } from "../../research_task/helpers.js";
import { runtimeDailyCalendarDate } from "../../runtime_daily_projection/helpers.js";
import { accountFactsStorageContext, listAccountFactsObservations, readAccountFactsHistory, readAccountFactsRow, validateAccountFactsStoragePayload } from "../desk_n1_readback.js";

export const account_factsMethods = {
  accountFactsCommand(command) {
    if (!command || typeof command.action !== "string") throw new HttpError("unsupported_account_facts_action", 400);
    if (command.action === "account_daily_native_return_research_read") return this.researchNativeDailyReturns(command);
    if (["binance_detail_put", "binance_detail_read"].includes(command.action)) return binanceDetailCommand(this.sql, command);
    if (command.action === "binance_wallet_history_put" || command.action === "binance_wallet_history_read") {
      return this.binanceWalletHistoryCommand(command);
    }
    if (command.action === "account_period_return_put" || command.action === "account_period_return_read") return this.accountPeriodReturnCommand(command);
    if (["account_executions_put", "account_executions_read"].includes(command.action)) {
      const context = this.accountFactsStorageContext(command);
      if (context.platform !== "ibkr") throw new HttpError("invalid_execution_platform", 400);
      return command.action === "account_executions_read"
        ? { ok: true, executions: readExecutions(this.sql, context) }
        : { ok: true, ...putExecutions(this.sql, context, command.payload) };
    }
    if (command.action === "account_external_flow_put") {
      const context = this.accountFactsStorageContext(command);
      const flow = normalizeExternalFlow(command.externalFlow);
      if (!this.externalFlowEnabled && !dateOnlyExternalFlow(flow)) throw new HttpError("external_flow_disabled", 409);
      const source = { ibkr: "ibkr_flex", schwab: "schwab_transactions", longbridge: "longbridge_cashflow" }[context.platform];
      if (!source || flow.windows.some(w => w.source !== source)) throw new HttpError("external_flow_source_mismatch", 409);
      const stored = putExternalFlow(this.sql, context, flow);
      const readback = readExternalFlow(this.sql, context);
      const readbackVerified = flow.windows.every(w => readback?.windows.some(saved => JSON.stringify(saved) === JSON.stringify(w)));
      if (!readbackVerified) throw new HttpError("external_flow_readback_failed", 503);
      return { ok: true, ...stored, readback_verified: true };
    }
    if (command.action === "account_facts_put") return this.putAccountFactsObservation(command);
    if (command.action === "account_facts_history_put") return this.putAccountFactsHistoricalObservation(command);
    if (command.action === "account_facts_read") return this.readAccountFactsObservation(command);
    if (command.action === "account_facts_list") return this.listAccountFactsObservations(command);
    if (command.action === "account_facts_history_read") return this.readAccountFactsDailyHistory(command);
    throw new HttpError("unsupported_account_facts_action", 400);
  },

  binanceWalletHistoryContext(command) {
    const accountKey = command?.account_key;
    const sourceBindingId = command?.source_binding_id;
    if (typeof accountKey !== "string" || !accountKey
        || typeof sourceBindingId !== "string" || !/^[a-f0-9]{64}$/.test(sourceBindingId)
        || command.storage_account_key !== `${accountKey}:${sourceBindingId}`
        || typeof command.target_id !== "string" || !command.target_id
        || typeof command.account_scope !== "string" || !command.account_scope) {
      throw new HttpError("invalid_binance_wallet_history_account", 400);
    }
    return {
      account_key: command.storage_account_key,
      target_id: command.target_id,
      account_scope: command.account_scope,
      source_binding_id: sourceBindingId,
      binding: {
        target_id: command.target_id,
        account_scope: command.account_scope,
        source_binding: { kind: "binance_readonly_scope_revision", id: sourceBindingId },
      },
    };
  },

  binanceWalletHistoryCommand(command) {
    const context = this.binanceWalletHistoryContext(command);
    if (command.action === "binance_wallet_history_read") {
      const rows = this.sql.exec(
        `SELECT payload_json, target_id, source_binding_id, account_scope FROM account_facts_daily
         WHERE platform = 'binance' AND account_key = ? ORDER BY observation_date ASC`,
        context.account_key,
      ).toArray();
      const days = [];
      for (const row of rows) {
        if (row.target_id !== context.target_id || row.source_binding_id !== context.source_binding_id
            || row.account_scope !== context.account_scope) {
          throw new HttpError("binance_wallet_history_identity_mismatch", 409);
        }
        let payload;
        try { payload = JSON.parse(row.payload_json); }
        catch { throw new HttpError("binance_wallet_history_stored_invalid", 409); }
        try { days.push(normalizeBinanceWalletHistoryEntry(payload, context.binding)); }
        catch { throw new HttpError("binance_wallet_history_stored_invalid", 409); }
      }
      return { ok: true, days };
    }

    let history;
    try { history = normalizeBinanceWalletHistoryEntry(command.history, context.binding); }
    catch { throw new HttpError("invalid_binance_wallet_history", 400); }
    const row = this.sql.exec(
      `SELECT payload_json, target_id, source_binding_id, account_scope FROM account_facts_daily
       WHERE platform = 'binance' AND account_key = ? AND observation_date = ?`,
      context.account_key,
      history.observation_date,
    ).toArray()[0];
    let existing = null;
    if (row) {
      if (row.target_id !== context.target_id || row.source_binding_id !== context.source_binding_id
          || row.account_scope !== context.account_scope) {
        throw new HttpError("binance_wallet_history_identity_mismatch", 409);
      }
      try { existing = normalizeBinanceWalletHistoryEntry(JSON.parse(row.payload_json), context.binding); }
      catch { throw new HttpError("binance_wallet_history_stored_invalid", 409); }
    }
    if (existing) {
      const existingTime = Date.parse(existing.report_observed_finished_at);
      const incomingTime = Date.parse(history.report_observed_finished_at);
      if (incomingTime < existingTime) return { ok: true, unchanged: true };
      if (incomingTime === existingTime) {
        if (JSON.stringify(existing) !== JSON.stringify(history)) {
          throw new HttpError("binance_wallet_history_conflict", 409);
        }
        return { ok: true, unchanged: true };
      }
    }
    const updatedAt = new Date().toISOString();
    this.sql.exec(
      `INSERT INTO account_facts_daily (
        platform, account_key, observation_date, payload_json, observed_finished_at,
        target_id, source_binding_id, account_scope, updated_at
      ) VALUES ('binance', ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(platform, account_key, observation_date) DO UPDATE SET
        payload_json = excluded.payload_json,
        observed_finished_at = excluded.observed_finished_at,
        target_id = excluded.target_id,
        source_binding_id = excluded.source_binding_id,
        account_scope = excluded.account_scope,
        updated_at = excluded.updated_at`,
      context.account_key,
      history.observation_date,
      JSON.stringify(history),
      history.report_observed_finished_at,
      context.target_id,
      context.source_binding_id,
      context.account_scope,
      updatedAt,
    );
    const latestDate = this.sql.exec(
      "SELECT MAX(observation_date) AS latest_date FROM account_facts_daily WHERE platform = 'binance' AND account_key = ?",
      context.account_key,
    ).toArray()[0]?.latest_date;
    const cutoff = historyRetentionCutoff(latestDate, BINANCE_WALLET_HISTORY_MAX_DAYS);
    if (cutoff) {
      this.sql.exec("DELETE FROM account_facts_daily WHERE platform = 'binance' AND account_key = ? AND observation_date < ?",
        context.account_key, cutoff);
    }
    return { ok: true, unchanged: false };
  },

  accountPeriodReturnCommand(command) {
    const context = this.accountFactsStorageContext(command);
    if (context.platform !== "ibkr") throw new HttpError("invalid_account_period_return", 400);
    const binding = { ...context, source_binding: { id: context.source_binding_id } };
    const sourceIds = [context.source_binding_id, ...(context.history_source_binding_ids || [])];
    const sources = new Set(sourceIds);
    const readStored = (payloadJson) => {
      const payload = JSON.parse(payloadJson);
      if (!sources.has(payload?.source_binding_id)) throw new HttpError("account_period_return_source_unqualified", 409);
      return normalizeIbkrPeriodReturn(payload, {
        binding: { ...binding, source_binding: { id: payload.source_binding_id } }, enforceFresh: false,
      });
    };
    const existing = this.sql.exec("SELECT payload_json FROM account_period_return WHERE account_key = ?", context.account_key).toArray()[0];
    let prior = null;
    if (existing) {
      try { prior = readStored(existing.payload_json); }
      catch { /* Keep the latest interval unavailable; independently qualify daily rows below. */ }
    }
    if (command.action === "account_period_return_read") {
      const dailyByDay = new Map();
      let conflictingDailyValues = false;
      const conflictingNav = new Set();
      const navByDay = new Map();
      const addDaily = (row) => {
        const key = `${row.currency}:${row.period.to}`;
        const old = dailyByDay.get(key);
        if (old && Number(old.value) !== Number(row.value)) {
          conflictingDailyValues = true;
          return;
        }
        if (row.nav_change) {
          const nav = canonicalResearchTaskJson(row.nav_change);
          if (navByDay.has(key) && navByDay.get(key) !== nav) conflictingNav.add(key);
          else navByDay.set(key, nav);
        }
        if (!old || row.source_binding_id === context.source_binding_id
            || (old.source_binding_id !== context.source_binding_id
              && Date.parse(row.observed_at) > Date.parse(old.observed_at))) dailyByDay.set(key, row);
      };
      const rows = this.sql.exec(`SELECT payload_json FROM account_daily_native_return
        WHERE account_key = ? AND source_binding_id IN (${sourceIds.map(() => "?").join(",")})
        ORDER BY observation_date DESC LIMIT ?`, context.account_key, ...sourceIds, 366 * sourceIds.length);
      for (const stored of rows) {
        let row;
        try { row = readStored(stored.payload_json); } catch { continue; }
        addDaily(row);
      }
      if (prior && prior.period.from === prior.period.to) addDaily(prior);
      if (conflictingDailyValues) return { ok: true, return: {
        ...ACCOUNT_FACTS_RETURN_UNAVAILABLE, reason: "native_return_history_conflict",
      } };
      const daily = [...dailyByDay.values()].sort((a, b) => b.period.to.localeCompare(a.period.to)).slice(0, 366);
      const latest = prior ? publicIbkrPeriodReturn(prior) : { ...ACCOUNT_FACTS_RETURN_UNAVAILABLE };
      if (prior && prior.period.from === prior.period.to && conflictingNav.has(`${prior.currency}:${prior.period.to}`)) delete latest.nav_change;
      return { ok: true, return: { ...latest,
        daily: daily.sort((a, b) => a.period.to.localeCompare(b.period.to)).map(row => {
          const projected = publicIbkrPeriodReturn(row);
          if (conflictingNav.has(`${row.currency}:${row.period.to}`)) delete projected.nav_change;
          return projected;
        }) } };
    }
    const incoming = normalizeIbkrPeriodReturn(command.payload, { binding });
    const historical = command.historical === true;
    if (historical && (incoming.period.from !== incoming.period.to || Date.now() - Date.parse(incoming.period.to + "T00:00:00Z") > 366 * 86400000)) throw new HttpError("invalid_account_daily_return", 400);
    if (prior && !historical) {
      if (incoming.period.to < prior.period.to || Date.parse(incoming.observed_at) < Date.parse(prior.observed_at)) throw new HttpError("account_period_return_stale_write", 409);
      if (incoming.observed_at === prior.observed_at && canonicalResearchTaskJson(incoming) !== canonicalResearchTaskJson(prior)) throw new HttpError("account_period_return_conflict", 409);
    }
    if (incoming.period.from === incoming.period.to) {
      const oldDay = this.sql.exec("SELECT payload_json FROM account_daily_native_return WHERE account_key = ? AND source_binding_id = ? AND currency = ? AND observation_date = ?", context.account_key, context.source_binding_id, incoming.currency, incoming.period.to).toArray()[0];
      if (oldDay) {
        const old = normalizeIbkrPeriodReturn(JSON.parse(oldDay.payload_json), { binding, enforceFresh: false });
        if (Date.parse(incoming.observed_at) < Date.parse(old.observed_at)) throw new HttpError("account_daily_return_stale_write", 409);
        if (incoming.observed_at === old.observed_at && canonicalResearchTaskJson(incoming) !== canonicalResearchTaskJson(old)) throw new HttpError("account_daily_return_conflict", 409);
      }
      this.sql.exec("INSERT INTO account_daily_native_return (account_key, source_binding_id, currency, observation_date, payload_json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_key, source_binding_id, currency, observation_date) DO UPDATE SET payload_json = excluded.payload_json", context.account_key, context.source_binding_id, incoming.currency, incoming.period.to, JSON.stringify(incoming));
    }
    if (historical && prior && (incoming.period.to < prior.period.to || Date.parse(incoming.observed_at) < Date.parse(prior.observed_at))) return { ok: true, unchanged: false };
    if (prior && canonicalResearchTaskJson(incoming) === canonicalResearchTaskJson(prior)) return { ok: true, unchanged: true };
    this.sql.exec("INSERT INTO account_period_return (account_key, payload_json) VALUES (?, ?) ON CONFLICT(account_key) DO UPDATE SET payload_json = excluded.payload_json", context.account_key, JSON.stringify(incoming));
    return { ok: true, unchanged: false };
  },

  researchNativeDailyReturns(command) {
    const context = this.accountFactsStorageContext(command);
    const from = runtimeDailyCalendarDate(command.from), to = runtimeDailyCalendarDate(command.to);
    const start = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`);
    if (context.platform !== "ibkr" || !/^[a-f0-9]{64}$/.test(context.source_binding_id)
      || !context.account_scope || !context.account_selector || !context.target_id
      || typeof command.currency !== "string" || !/^[A-Z]{3}$/.test(command.currency)
      || !from || !to || end < start || (end - start) / 86400000 >= 366)
      throw new HttpError("invalid_native_return_research_range", 400);
    const sources = new Set([context.source_binding_id, ...(context.history_source_binding_ids || [])]);
    let stored;
    try {
      stored = this.sql.exec(`SELECT source_binding_id, currency, observation_date, payload_json
        FROM account_daily_native_return WHERE account_key = ? AND currency = ? AND observation_date >= ? AND observation_date <= ?
        ORDER BY observation_date, source_binding_id LIMIT ?`, context.account_key, command.currency, from, to, 366 * 65 + 1).toArray();
    } catch { throw new HttpError("native_return_read_failed", 503); }
    if (stored.length > 366 * 65) throw new HttpError("native_return_read_limit_exceeded", 503);
    const byDate = new Map();
    const navByDate = new Map();
    const decimal = text => {
      const [whole, fraction = ""] = text.split(".");
      return { number: BigInt(whole + fraction), scale: fraction.length };
    };
    const decimalEqual = (left, right) => {
      const a = decimal(left), b = decimal(right);
      return a.number * 10n ** BigInt(b.scale) === b.number * 10n ** BigInt(a.scale);
    };
    const navFields = ["startingValue", "endingValue", "depositsWithdrawals", "internalCashTransfers", "assetTransfers", "linkingAdjustments"];
    for (const item of stored) {
      const date = runtimeDailyCalendarDate(item.observation_date);
      if (!date) return { ok: false, error: "native_return_record_invalid", date: null };
      if (!sources.has(item.source_binding_id)) return { ok: false, error: "native_return_source_unqualified", date };
      let raw;
      try {
        raw = JSON.parse(item.payload_json);
        const validated = normalizeIbkrPeriodReturn(raw, { binding: { ...context, source_binding: { id: item.source_binding_id } }, enforceFresh: false });
        if (validated.currency !== item.currency || validated.period.from !== date || validated.period.to !== date) throw Error();
      } catch { return { ok: false, error: "native_return_record_invalid", date }; }
      const previous = byDate.get(date);
      if (previous) {
        if (!decimalEqual(previous.value, raw.value))
          return { ok: false, error: "native_return_history_conflict", date };
      }
      if (raw.nav_change) {
        const priorNav = navByDate.get(date), nav = raw.nav_change;
        if (priorNav && (!decimalEqual(priorNav.amount, nav.amount)
          || navFields.some(field => !decimalEqual(priorNav.components[field], nav.components[field]))))
          return { ok: false, error: "native_return_nav_conflict", date };
        navByDate.set(date, nav);
      }
      // SQL order is deterministic; prefer the currently configured source.
      if (!previous || raw.source_binding_id === context.source_binding_id) byDate.set(date, raw);
    }
    const rows = [...byDate.values()];
    const datesWithoutRecords = [];
    for (let day = start; day <= end; day += 86400000) {
      const date = new Date(day).toISOString().slice(0, 10);
      if (!byDate.has(date)) datesWithoutRecords.push(date);
    }
    return { ok: true, status: "ok", currency: command.currency, from, to, rows,
      source_row_count: stored.length, duplicate_row_count: stored.length - rows.length,
      returned_from: rows[0]?.period.to || null, returned_to: rows.at(-1)?.period.to || null,
      dates_without_records: datesWithoutRecords, calendar_qualification: "unknown", published_at: null, historical_pit: "unknown" };
  },

  accountFactsStorageContext(command) {
    return accountFactsStorageContext(command);
  },

  validateAccountFactsStoragePayload(payload, context, options = {}) {
    return validateAccountFactsStoragePayload(payload, context, options);
  },

  validatePriorAccountFactsForAccount(row, context) {
    if (!row) return null;
    if (row.platform !== context.platform || row.account_key !== context.account_key
        || row.account_scope !== context.account_scope || row.target_id !== context.target_id) {
      throw new HttpError("account_facts_identity_mismatch", 409);
    }
    const priorBindingId = row.payload?.source_binding?.id;
    if (typeof priorBindingId !== "string") throw new HttpError("account_facts_stored_invalid", 409);
    const priorContext = { ...context, source_binding_id: priorBindingId };
    const payload = this.validateAccountFactsStoragePayload(row.payload, priorContext);
    if (row.source_binding_id !== priorBindingId
        || payload.target_id !== row.target_id
        || payload.source_binding.id !== row.source_binding_id) {
      throw new HttpError("account_facts_identity_mismatch", 409);
    }
    return { ...row, payload };
  },

  readAccountFactsRow(platform, accountKey, context = null, options = {}) {
    return readAccountFactsRow(this.sql, platform, accountKey, context, options);
  },

  putAccountFactsObservation(command) {
    const context = this.accountFactsStorageContext(command);
    if (!command.history || typeof command.history !== "object" || Array.isArray(command.history)) {
      throw new HttpError("invalid_account_facts_history", 400);
    }
    let history;
    try {
      history = this.validateAccountFactsStoragePayload(command.history, context);
    } catch (error) {
      if (error instanceof AccountFactsError) throw new HttpError(error.code, error.status || 400);
      throw error;
    }
    const existingRow = this.validatePriorAccountFactsForAccount(
      this.readAccountFactsRow(command.platform, command.account_key),
      context,
    );
    const decision = decideAccountFactsPut(existingRow?.payload || null, history);
    if (decision.action === "reject") throw new HttpError(decision.reason, decision.status || 409);
    let flowChanged = false;
    if (command.externalFlow !== undefined) {
      if (!this.externalFlowEnabled) throw new HttpError("external_flow_disabled", 409);
      const flow = normalizeExternalFlow(command.externalFlow);
      const source = { ibkr: "ibkr_flex", schwab: "schwab_transactions", longbridge: "longbridge_cashflow" }[context.platform];
      const currencies = new Set(history.broker_reported_balances.map(b => b.currency));
      if (flow.windows.some(w => w.source !== source || !currencies.has(w.currency)
          || Date.parse(w.period_end) > Date.parse(history.observed_finished_at))) {
        throw new HttpError("external_flow_observation_mismatch", 409);
      }
      flowChanged = !putExternalFlow(this.sql, context, flow).unchanged;
    }
    if (decision.action === "keep") {
      // Latest table unchanged; still ensure the accepted day is retained.
      this.upsertAccountFactsDaily(context, history);
      return {
        ok: true,
        stored: true,
        unchanged: !flowChanged,
        platform: command.platform,
        account_key: command.account_key,
        observation_date: existingRow.observation_date,
        observed_finished_at: existingRow.observed_finished_at,
      };
    }
    const updatedAt = new Date().toISOString();
    const payloadJson = JSON.stringify(history);
    this.sql.exec(
      `INSERT INTO account_facts_observation (
        platform, account_key, payload_json, observed_finished_at, observation_date,
        target_id, source_binding_id, account_scope, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(platform, account_key) DO UPDATE SET
        payload_json = excluded.payload_json,
        observed_finished_at = excluded.observed_finished_at,
        observation_date = excluded.observation_date,
        target_id = excluded.target_id,
        source_binding_id = excluded.source_binding_id,
        account_scope = excluded.account_scope,
        updated_at = excluded.updated_at`,
      command.platform,
      command.account_key,
      payloadJson,
      history.observed_finished_at,
      history.observation_date,
      history.target_id,
      history.source_binding.id,
      command.account_scope,
      updatedAt,
    );
    this.upsertAccountFactsDaily(context, history);
    return {
      ok: true,
      stored: true,
      unchanged: false,
      platform: command.platform,
      account_key: command.account_key,
      observation_date: history.observation_date,
      observed_finished_at: history.observed_finished_at,
    };
  },

  putAccountFactsHistoricalObservation(command) {
    const context = this.accountFactsStorageContext(command);
    const sourceId = command.history?.source_binding?.id;
    if (![context.source_binding_id, ...(context.history_source_binding_ids || [])].includes(sourceId)) {
      throw new HttpError("account_facts_binding_unmatched", 409);
    }
    const history = this.validateAccountFactsStoragePayload(command.history,
      { ...context, source_binding_id: sourceId }, { historical: true });
    // Deliberately bypass latest observation and external-flow writes. Reuse
    // daily storage with replacement and retention deletion disabled.
    return { ok: true, stored: true, ...this.upsertAccountFactsDaily(context, history, { appendOnly: true }) };
  },

  readAccountFactsDailyRow(platform, accountKey, observationDate, context = null) {
    const row = this.sql.exec(
      `SELECT payload_json, observed_finished_at, observation_date, target_id, source_binding_id, account_scope
       FROM account_facts_daily WHERE platform = ? AND account_key = ? AND observation_date = ?`,
      platform,
      accountKey,
      observationDate,
    ).toArray()[0];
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
      payload = this.validateAccountFactsStoragePayload(payload, context);
    }
    return {
      platform,
      account_key: accountKey,
      observation_date: row.observation_date,
      payload,
      observed_finished_at: row.observed_finished_at,
      target_id: row.target_id,
      source_binding_id: row.source_binding_id,
      account_scope: row.account_scope,
    };
  },

  upsertAccountFactsDaily(context, history, { appendOnly = false } = {}) {
    const { platform, account_key: accountKey, account_scope: accountScope } = context;
    const existing = this.validatePriorAccountFactsForAccount(
      this.readAccountFactsDailyRow(platform, accountKey, history.observation_date),
      context,
    );
    if (appendOnly && existing) {
      if (existing.observed_finished_at !== history.observed_finished_at
          || canonicalizeAccountFactsHistory(existing.payload) !== canonicalizeAccountFactsHistory(history)) {
        throw new HttpError("account_facts_daily_conflict", 409);
      }
      return { unchanged: true };
    }
    let decision;
    try {
      decision = decideAccountFactsDailyUpsert(existing?.payload || null, history);
    } catch (error) {
      if (error instanceof AccountFactsError) throw new HttpError(error.code, error.status || 400);
      throw error;
    }
    if (decision.action === "reject") throw new HttpError(decision.reason, decision.status || 409);
    if (decision.action === "skip" || decision.action === "keep") {
      this.pruneAccountFactsDaily(platform, accountKey, history.observation_date);
      return { unchanged: true };
    }
    const updatedAt = new Date().toISOString();
    this.sql.exec(
      `INSERT INTO account_facts_daily (
        platform, account_key, observation_date, payload_json, observed_finished_at,
        target_id, source_binding_id, account_scope, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ${appendOnly ? "" : `ON CONFLICT(platform, account_key, observation_date) DO UPDATE SET
        payload_json = excluded.payload_json,
        observed_finished_at = excluded.observed_finished_at,
        target_id = excluded.target_id,
        source_binding_id = excluded.source_binding_id,
        account_scope = excluded.account_scope,
        updated_at = excluded.updated_at`}`,
      platform,
      accountKey,
      history.observation_date,
      JSON.stringify(history),
      history.observed_finished_at,
      history.target_id,
      history.source_binding.id,
      accountScope,
      updatedAt,
    );
    if (!appendOnly) this.pruneAccountFactsDaily(platform, accountKey, history.observation_date);
    return { unchanged: false };
  },

  pruneAccountFactsDaily(platform, accountKey, latestDate) {
    const cutoff = historyRetentionCutoff(latestDate, ACCOUNT_FACTS_HISTORY_MAX_DAYS);
    if (!cutoff) return;
    this.sql.exec(
      "DELETE FROM account_facts_daily WHERE platform = ? AND account_key = ? AND observation_date < ?",
      platform,
      accountKey,
      cutoff,
    );
  },

  readAccountFactsDailyHistory(command) {
    return readAccountFactsHistory(this.sql, command, this.externalFlowEnabled);
  },

  readAccountFactsObservation(command) {
    const context = this.accountFactsStorageContext(command);
    const row = this.readAccountFactsRow(context.platform, context.account_key, context, { allowMissingTable: true });
    return { ok: true, observation: row };
  },

  listAccountFactsObservations(command) {
    return listAccountFactsObservations(this.sql, command);
  },
};

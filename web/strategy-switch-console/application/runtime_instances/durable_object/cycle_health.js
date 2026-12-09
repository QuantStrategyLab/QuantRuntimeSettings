// cycle_health methods for RuntimeInstances, extracted from durable_object.js.
// Executed inside RuntimeInstances.fetch storage.transactionSync(() => this.cycleHealthCommand(command)).
import { ACCOUNT_FACTS_FUTURE_SKEW_MS, ACCOUNT_FACTS_STALE_MS } from "../../../account_facts.js";
import { canonicalCycleJson, compareCycleInstants, cycleCoverageComplete, cycleHealthAttemptKey, cycleHealthFaultCategory, cycleHealthFaultTime, normalizeCycleInstant } from "../../../runtime_cycle_health.js";
import { HttpError } from "../../http_error.js";
import { normalizeControlPlaneIdentifier } from "../../control_plane/helpers.js";
import { CYCLE_HEALTH_HISTORY_PAGE_SIZE, CYCLE_HEALTH_SUMMARY_SCHEMA_VERSION } from "../shared_constants.js";

export const cycle_healthMethods = {
  emptyCycleHealthState(targetId, bindingId) {
    return {
      schema_version: CYCLE_HEALTH_SUMMARY_SCHEMA_VERSION,
      target_id: targetId, source_binding_id: bindingId,
      incident_count: 0, fault_attempt_count: 0, unresolved_count: 0,
      highest_severity: null, active_category: null, latest_fault_at: null,
      resolution_history_count: 0, history_complete: false,
      execution_authority_granted: false,
    };
  },

  cycleHealthHistoryCursor(sourceId, targetId, bindingFingerprint, throughId, afterId) {
    return [sourceId, targetId, bindingFingerprint, throughId, afterId].join(":");
  },

  cycleHealthHistoryPage(sourceId, targetId, bindingFingerprint, cursor = null) {
    let throughId, afterId;
    if (cursor) {
      const parts = cursor.split(":");
      if (parts.length !== 5 || parts[0] !== sourceId || parts[1] !== targetId || parts[2] !== bindingFingerprint) {
        throw new HttpError("cycle_health_history_cursor_mismatch", 400);
      }
      throughId = Number(parts[3]); afterId = Number(parts[4]);
      if (!Number.isSafeInteger(throughId) || throughId < 0 || !Number.isSafeInteger(afterId) || afterId < 0 || afterId > throughId) {
        throw new HttpError("cycle_health_history_cursor_invalid", 400);
      }
    } else {
      throughId = Number(this.sql.exec("SELECT COALESCE(MAX(history_id), 0) AS highwater FROM runtime_cycle_health_attempt WHERE target_id = ? AND source_id = ?", targetId, sourceId).toArray()[0]?.highwater || 0);
      afterId = 0;
    }
    const rows = this.sql.exec(`SELECT a.history_id, a.binding_fingerprint, a.cycle_id, a.attempt_key, a.fault_at,
        a.category, a.configuration_sha256, a.cycle_json, a.resolution_ref, i.resolution_history_json
      FROM runtime_cycle_health_attempt a JOIN runtime_cycle_health_incident i
        ON i.target_id = a.target_id AND i.binding_fingerprint = a.binding_fingerprint
        AND i.source_id = a.source_id AND i.cycle_id = a.cycle_id
      WHERE a.target_id = ? AND a.source_id = ? AND a.history_id > ? AND a.history_id <= ?
      ORDER BY a.history_id ASC LIMIT ?`, targetId, sourceId, afterId, throughId, CYCLE_HEALTH_HISTORY_PAGE_SIZE + 1).toArray();
    const hasMore = rows.length > CYCLE_HEALTH_HISTORY_PAGE_SIZE;
    const selected = rows.slice(0, CYCLE_HEALTH_HISTORY_PAGE_SIZE);
    const items = selected.map(row => {
      let cycle, resolutionHistory;
      try { cycle = JSON.parse(row.cycle_json); resolutionHistory = JSON.parse(row.resolution_history_json); }
      catch { throw new HttpError("cycle_health_history_stored_invalid", 409); }
      return {
        history_id: row.history_id, binding_fingerprint: row.binding_fingerprint,
        continuity: row.binding_fingerprint === bindingFingerprint ? "same_binding" : "unconfirmed",
        cycle_id: row.cycle_id, attempt_key: row.attempt_key, fault_at: row.fault_at,
        category: row.category, configuration_sha256: row.configuration_sha256,
        cycle, resolution_ref: row.resolution_ref, resolution_history: resolutionHistory,
      };
    });
    const nextCursor = hasMore && selected.length
      ? this.cycleHealthHistoryCursor(sourceId, targetId, bindingFingerprint, throughId, selected.at(-1).history_id)
      : null;
    return {
      items, snapshot_through_id: throughId, complete: !hasMore,
      next_cursor: nextCursor,
    };
  },

  cycleHealthRecordAttempt({ targetId, bindingFingerprint, sourceId, configurationSha, cycle, resolutionRef = null, resolutionHistory = null, state }) {
    const category = cycleHealthFaultCategory(cycle);
    const attemptKey = cycleHealthAttemptKey(cycle);
    const cycleJson = canonicalCycleJson(cycle);
    const oldAttempt = this.sql.exec(`SELECT cycle_json FROM runtime_cycle_health_attempt
      WHERE target_id = ? AND binding_fingerprint = ? AND source_id = ? AND attempt_key = ?`,
    targetId, bindingFingerprint, sourceId, attemptKey).toArray()[0];
    if (oldAttempt) {
      if (oldAttempt.cycle_json !== cycleJson) throw new HttpError("cycle_health_fault_receipt_conflict", 409);
      return { state, inserted: false };
    }
    if (!category) return { state, inserted: false };
    const faultAt = cycleHealthFaultTime(cycle);
    const prior = this.sql.exec(`SELECT * FROM runtime_cycle_health_incident
      WHERE target_id = ? AND binding_fingerprint = ? AND source_id = ? AND cycle_id = ?`,
    targetId, bindingFingerprint, sourceId, cycle.cycle_id).toArray()[0] || null;
    let incidentCycle = cycle, incidentCategory = category, latestFaultAt = faultAt;
    let activeCategory = resolutionRef === null ? category : null;
    let attemptCount = 1;
    let history = resolutionHistory || [];
    if (prior) {
      let oldCycle;
      try { oldCycle = JSON.parse(prior.cycle_json); history = JSON.parse(prior.resolution_history_json); }
      catch { throw new HttpError("cycle_health_checkpoint_invalid", 409); }
      const oldRank = prior.category === "execution_uncertainty" ? 2 : 1;
      const newRank = category === "execution_uncertainty" ? 2 : 1;
      const timeOrder = compareCycleInstants(faultAt, prior.latest_fault_at);
      if (newRank > oldRank || (newRank === oldRank && (timeOrder > 0 || (timeOrder === 0 && attemptKey > cycleHealthAttemptKey(oldCycle))))) {
        incidentCycle = cycle;
      } else {
        incidentCycle = oldCycle;
      }
      incidentCategory = newRank > oldRank ? category : prior.category;
      latestFaultAt = timeOrder > 0 ? faultAt : prior.latest_fault_at;
      attemptCount = prior.attempt_count + 1;
      if (resolutionRef === null) {
        const priorActiveRank = prior.active_category === "execution_uncertainty" ? 2 : prior.active_category === "operational" ? 1 : 0;
        activeCategory = newRank > priorActiveRank ? category : prior.active_category;
      } else activeCategory = prior.active_category;
    }
    this.sql.exec(`INSERT INTO runtime_cycle_health_attempt (
      target_id, binding_fingerprint, source_id, cycle_id, attempt_key, fault_at,
      category, configuration_sha256, cycle_json, resolution_ref
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, targetId, bindingFingerprint, sourceId,
    cycle.cycle_id, attemptKey, faultAt, category, configurationSha, cycleJson, resolutionRef);
    this.sql.exec(`INSERT INTO runtime_cycle_health_incident (
      target_id, binding_fingerprint, source_id, cycle_id, cycle_json, category,
      active_category, latest_fault_at, attempt_count, resolution_history_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(target_id, binding_fingerprint, source_id, cycle_id) DO UPDATE SET
      cycle_json = excluded.cycle_json, category = excluded.category,
      active_category = excluded.active_category, latest_fault_at = excluded.latest_fault_at,
      attempt_count = excluded.attempt_count, resolution_history_json = excluded.resolution_history_json`,
    targetId, bindingFingerprint, sourceId, cycle.cycle_id, canonicalCycleJson(incidentCycle), incidentCategory,
    activeCategory, latestFaultAt, attemptCount, JSON.stringify(history));
    const next = { ...state };
    if (!prior) next.incident_count += 1;
    next.fault_attempt_count += 1;
    if (activeCategory !== null && (!prior || prior.active_category === null)) next.unresolved_count += 1;
    if (!prior && Array.isArray(history)) next.resolution_history_count += history.length;
    if (activeCategory !== null && !next.active_category) next.active_category = activeCategory;
    const stateRank = next.highest_severity === "execution_uncertainty" ? 2 : next.highest_severity === "operational" ? 1 : 0;
    const incidentRank = incidentCategory === "execution_uncertainty" ? 2 : 1;
    if (incidentRank > stateRank) next.highest_severity = incidentCategory;
    const activeRank = next.active_category === "execution_uncertainty" ? 2 : next.active_category === "operational" ? 1 : 0;
    const nextActiveRank = activeCategory === "execution_uncertainty" ? 2 : activeCategory === "operational" ? 1 : 0;
    if (nextActiveRank > activeRank) next.active_category = activeCategory;
    if (!next.latest_fault_at || compareCycleInstants(faultAt, next.latest_fault_at) > 0) next.latest_fault_at = faultAt;
    next.history_complete = false;
    return { state: next, inserted: true };
  },

  cycleHealthCommand(command) {
    const rows = [...this.sql.exec("SELECT * FROM runtime_cycle_health_source WHERE source_id = ?", command.source_id)];
    const a = rows[0];
    if (!a || a.target_id !== command.target_id || a.binding_fingerprint !== command.binding_fingerprint
      || !/^[a-f0-9]{64}$/.test(a.configuration_sha256)
      || !Number.isSafeInteger(a.authority_revision) || a.authority_revision < 1) throw new HttpError("cycle_health_source_not_admitted", 409);
    try { normalizeCycleInstant(a.required_from); } catch { throw new HttpError("cycle_health_baseline_not_admitted", 409); }
    if (command.action === "cycle_health_admission") return {
      authority_revision: a.authority_revision, configuration_sha256: a.configuration_sha256, required_from: a.required_from,
    };
    if (command.authority_revision !== a.authority_revision || command.configuration_sha256 !== a.configuration_sha256
      || command.required_from !== a.required_from) throw new HttpError("cycle_health_admission_changed", 409);
    let partitions = [...this.sql.exec("SELECT * FROM runtime_cycle_health_checkpoint WHERE target_id = ? AND source_id = ?", a.target_id, a.source_id)];
    const owner = [...this.sql.exec("SELECT source_id FROM runtime_cycle_health_checkpoint WHERE target_id = ? AND binding_fingerprint = ?", a.target_id, a.binding_fingerprint)][0];
    if (owner && owner.source_id !== a.source_id) throw new HttpError("cycle_health_source_partition_conflict", 409);
    partitions = partitions.map(row => ({ ...row, checkpoint: this.migrateCycleHealthCheckpoint(row) }));
    const row = partitions.find(p => p.binding_fingerprint === a.binding_fingerprint) || null;
    const previous = row?.checkpoint || null;
    const priorPartitions = partitions.filter(p => p.binding_fingerprint !== a.binding_fingerprint).map(p => ({
      checkpoint_revision: p.revision, checkpoint: p.checkpoint,
    }));
    if (row && a.checkpoint_revision !== row.revision) throw new HttpError("cycle_health_checkpoint_revision_conflict", 409);
    const state = previous?.state || this.emptyCycleHealthState(a.target_id, command.source_binding_id);
    const admissionTransition = previous && (previous.configuration_sha256 !== a.configuration_sha256 || previous.required_from !== a.required_from);
    const effectiveCheckpoint = admissionTransition ? {
      ...previous, baseline_established: false, covered_through: null, coverage_complete: false,
      coverage_incomplete_reason: "admission_changed",
    } : previous;
    const result = (status, checkpoint = previous, revision = row?.revision || 0) => ({
      ok: true, schema_version: "qsl_runtime_cycle_health_checkpoint.v2", status,
      source_id: a.source_id, target_id: a.target_id, authority_revision: a.authority_revision,
      configuration_sha256: a.configuration_sha256, source_binding_id: command.source_binding_id,
      checkpoint_revision: revision, observed_at: a.observed_at, observation_sha256: a.observation_sha256,
      received_at: a.received_at, required_from: a.required_from, checkpoint,
      covered_through: checkpoint?.covered_through || null,
      coverage_complete: checkpoint?.coverage_complete === true,
      coverage_incomplete_reason: checkpoint?.coverage_incomplete_reason || null,
      ...(command.action === "cycle_health_read"
        ? { history_page: this.cycleHealthHistoryPage(a.source_id, a.target_id, a.binding_fingerprint, command.history_cursor || null) }
        : {}),
      prior_partitions: priorPartitions, continuity: priorPartitions.length ? "unconfirmed" : "same_binding",
      adopted: false, no_order: true, execution_authority_granted: false,
    });
    if (command.action === "cycle_health_read") {
      const r = result(!previous ? "uninitialized" : state.unresolved_count || priorPartitions.length ? "blocked"
        : !effectiveCheckpoint.baseline_established || effectiveCheckpoint.coverage_complete !== true ? "incomplete" : "complete", effectiveCheckpoint);
      if (a.observed_at && (Date.now() - Date.parse(a.observed_at) > ACCOUNT_FACTS_STALE_MS || Date.parse(a.observed_at) - Date.now() > ACCOUNT_FACTS_FUTURE_SKEW_MS)) r.status = "stale";
      if (previous && (previous.configuration_sha256 !== a.configuration_sha256 || previous.required_from !== a.required_from)) r.status = "incomplete";
      if (priorPartitions.length || state.unresolved_count) r.status = "blocked";
      return r;
    }
    if (command.action !== "cycle_health_put") throw new HttpError("unsupported_cycle_health_action", 400);
    const packet = command.observation;
    if (packet.targets[0].cycle_health.configuration_sha256 !== a.configuration_sha256) throw new HttpError("cycle_health_configuration_not_admitted", 409);
    const order = a.observed_at ? compareCycleInstants(packet.computed_at, a.observed_at) : 1;
    if (order < 0) throw new HttpError("cycle_health_stale_observation", 409);
    if (order === 0) {
      if (command.observation_json !== a.observation_json || command.observation_sha256 !== a.observation_sha256) throw new HttpError("cycle_health_observation_conflict", 409);
      return { ...result("unchanged"), schema_version: "qsl_runtime_cycle_health_ack.v1", result: "unchanged" };
    }
    const h = packet.targets[0].cycle_health;
    const transition = previous && (previous.configuration_sha256 !== a.configuration_sha256 || previous.required_from !== a.required_from);
    const expectedCoverageFrom = !transition && previous?.covered_through ? previous.covered_through : a.required_from;
    const scanComplete = cycleCoverageComplete(h.coverage);
    const coverageContinuous = scanComplete
      && compareCycleInstants(h.coverage.from, expectedCoverageFrom) <= 0
      && compareCycleInstants(h.coverage.through, expectedCoverageFrom) >= 0;
    const coveredThrough = coverageContinuous ? h.coverage.through : transition ? null : previous?.covered_through || null;
    const incompleteReason = coverageContinuous ? null : !scanComplete ? "scan_incomplete"
      : compareCycleInstants(h.coverage.from, expectedCoverageFrom) > 0 ? "coverage_gap" : "coverage_not_advanced";
    let nextState = structuredClone(state);
    for (const cycle of h.cycles) {
      nextState = this.cycleHealthRecordAttempt({ targetId: a.target_id, bindingFingerprint: a.binding_fingerprint,
        sourceId: a.source_id, configurationSha: h.configuration_sha256, cycle, state: nextState }).state;
    }
    const baselineEstablished = coverageContinuous
      ? (!previous || transition || previous.baseline_established || !previous.covered_through)
      : Boolean(previous && !transition && previous.baseline_established);
    const checkpoint = {
      schema_version: "qsl_runtime_cycle_health_checkpoint_state.v2",
      configuration_sha256: a.configuration_sha256, required_from: a.required_from,
      baseline_established: baselineEstablished,
      covered_through: coveredThrough, coverage_complete: coverageContinuous,
      coverage_incomplete_reason: incompleteReason,
      state: nextState,
    };
    const revision = (row?.revision || 0) + 1;
    this.sql.exec("UPDATE runtime_cycle_health_source SET observed_at = ?, observation_json = ?, observation_sha256 = ?, received_at = ?, checkpoint_revision = ? WHERE source_id = ?",
      packet.computed_at, command.observation_json, command.observation_sha256, command.received_at, revision, a.source_id);
    this.sql.exec(`INSERT INTO runtime_cycle_health_checkpoint (target_id, binding_fingerprint, source_id, revision, payload_json)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(target_id, binding_fingerprint) DO UPDATE SET revision = excluded.revision, payload_json = excluded.payload_json`,
    a.target_id, a.binding_fingerprint, a.source_id, revision, JSON.stringify(checkpoint));
    a.observed_at = packet.computed_at; a.observation_sha256 = command.observation_sha256; a.received_at = command.received_at;
    return { ...result("stored", checkpoint, revision), schema_version: "qsl_runtime_cycle_health_ack.v1", result: "stored" };
  },

  cycleHealthProvisionCommand(command) {
    const { source_id: sourceId, target_id: targetId, binding_fingerprint: bindingFingerprint,
      configuration_sha256: configurationSha, required_from: requiredFrom,
      expected_authority_revision: expectedRevision } = command || {};
    if (targetId !== "longbridge.paper" || !/^[a-f0-9]{64}$/.test(bindingFingerprint || "")
      || !/^[a-f0-9]{64}$/.test(configurationSha || "")
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new HttpError("cycle_health_admission_request_invalid", 400);
    }
    const normalizedSourceId = normalizeControlPlaneIdentifier(sourceId, "source_id", false);
    let normalizedRequiredFrom;
    try { normalizedRequiredFrom = normalizeCycleInstant(requiredFrom); }
    catch { throw new HttpError("cycle_health_baseline_not_admitted", 400); }
    const current = [...this.sql.exec("SELECT * FROM runtime_cycle_health_source WHERE target_id = ?", targetId)][0] || null;
    const sourceOwner = [...this.sql.exec("SELECT * FROM runtime_cycle_health_source WHERE source_id = ?", normalizedSourceId)][0] || null;
    if (sourceOwner && sourceOwner.target_id !== targetId) throw new HttpError("cycle_health_source_target_conflict", 409);
    if (current && current.source_id !== normalizedSourceId) throw new HttpError("cycle_health_source_id_change_requires_support", 409);
    if (current?.binding_fingerprint !== bindingFingerprint
      && [...this.sql.exec("SELECT 1 AS found FROM runtime_cycle_health_checkpoint WHERE target_id = ? AND binding_fingerprint = ?", targetId, bindingFingerprint)][0]) {
      throw new HttpError("cycle_health_binding_partition_reuse_requires_support", 409);
    }
    const currentRevision = current?.authority_revision || 0;
    const sameAdmission = current && current.binding_fingerprint === bindingFingerprint
      && current.configuration_sha256 === configurationSha && current.required_from === normalizedRequiredFrom;
    if (sameAdmission) {
      if (expectedRevision > currentRevision || expectedRevision < currentRevision - 1) {
        throw new HttpError("cycle_health_admission_revision_conflict", 409);
      }
      return {
      ok: true, schema_version: "qsl_runtime_cycle_health_admission.v1", result: "unchanged",
      source_id: normalizedSourceId, target_id: targetId, authority_revision: currentRevision,
      configuration_sha256: configurationSha, required_from: normalizedRequiredFrom,
      status: "admission_unchanged", adopted: false, no_order: true,
      execution_authority_granted: false,
      };
    }
    if (expectedRevision !== currentRevision) throw new HttpError("cycle_health_admission_revision_conflict", 409);
    if (current && compareCycleInstants(normalizedRequiredFrom, current.required_from) > 0) {
      throw new HttpError("cycle_health_baseline_range_shrink_rejected", 409);
    }
    const nextRevision = currentRevision + 1;
    if (!Number.isSafeInteger(nextRevision)) throw new HttpError("cycle_health_admission_revision_exhausted", 409);
    if (!current) {
      this.sql.exec(`INSERT INTO runtime_cycle_health_source (
        source_id, target_id, binding_fingerprint, configuration_sha256,
        authority_revision, required_from, observed_at, observation_json,
        observation_sha256, received_at, checkpoint_revision
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL)`,
      normalizedSourceId, targetId, bindingFingerprint, configurationSha, nextRevision, normalizedRequiredFrom);
    } else {
      const bindingChanged = current.binding_fingerprint !== bindingFingerprint;
      this.sql.exec(`UPDATE runtime_cycle_health_source SET binding_fingerprint = ?, configuration_sha256 = ?,
        authority_revision = ?, required_from = ?, observed_at = ?, observation_json = ?, observation_sha256 = ?,
        received_at = ?, checkpoint_revision = ? WHERE source_id = ? AND authority_revision = ?`,
      bindingFingerprint, configurationSha, nextRevision, normalizedRequiredFrom,
      bindingChanged ? null : current.observed_at,
      bindingChanged ? null : current.observation_json,
      bindingChanged ? null : current.observation_sha256,
      bindingChanged ? null : current.received_at,
      bindingChanged ? null : current.checkpoint_revision,
      normalizedSourceId, currentRevision);
      if (this.sql.exec("SELECT changes() AS changed").toArray()[0]?.changed !== 1) {
        throw new HttpError("cycle_health_admission_revision_conflict", 409);
      }
    }
    return {
      ok: true, schema_version: "qsl_runtime_cycle_health_admission.v1", result: "stored",
      source_id: normalizedSourceId, target_id: targetId, authority_revision: nextRevision,
      configuration_sha256: configurationSha, required_from: normalizedRequiredFrom,
      status: "admission_configured", adopted: false, no_order: true,
      execution_authority_granted: false,
    };
  },
};

// market_benchmark methods for RuntimeInstances, extracted from durable_object.js.
// Executed inside RuntimeInstances.fetch storage.transactionSync(() => this.marketBenchmarkCommand(command)).
import { PRIMARY_SOURCE, withinRelativeTolerance, MARKET_BENCHMARK_SCHEMA, MarketBenchmarkError, normalizeMarketBenchmarkSyncPayload, publicMarketBenchmarkReadModel } from "../../../infrastructure/market_benchmark/market_benchmark.js";
import { HttpError } from "../../http_error.js";

function toleratedRaw(point, stored) {
  return point.seriesId.startsWith("raw.") && point.source === PRIMARY_SOURCE
    && stored.source === PRIMARY_SOURCE && withinRelativeTolerance(stored.close, point.close);
}

export const market_benchmarkMethods = {
  marketBenchmarkCommand(command) {
    if (!command || typeof command.action !== "string") throw new HttpError("unsupported_market_benchmark_action", 400);
    if (command.action === "market_benchmark_read") return this.readMarketBenchmarkPoints(command);
    if (command.action === "market_benchmark_put") return this.putMarketBenchmarkPoints(command);
    if (command.action === "market_benchmark_revise") return this.reviseMarketBenchmarkPoints(command);
    throw new HttpError("unsupported_market_benchmark_action", 400);
  },

  readMarketBenchmarkPoints(command = {}) {
    const rows = this.sql.exec(
      `SELECT series_id, observation_date, close, source FROM market_benchmark_daily
       WHERE series_id NOT LIKE '%.%' ORDER BY series_id ASC, observation_date ASC`,
    ).toArray();
    const points = rows.map((row) => ({
      seriesId: row.series_id,
      observationDate: row.observation_date,
      close: row.close,
      ...(row.source ? { source: row.source } : {}),
    }));
    if (command.performance === true) return { ok: true, points };
    return { ok: true, ...publicMarketBenchmarkReadModel(points) };
  },

  putMarketBenchmarkPoints(command) {
    let normalized;
    try {
      normalized = normalizeMarketBenchmarkSyncPayload(command.payload || command);
    } catch (error) {
      if (error instanceof MarketBenchmarkError) throw new HttpError(error.code, error.status || 400);
      throw error;
    }
    const updatedAt = new Date().toISOString();
    let written = 0;
    let unchanged = 0;
    const differences = [];
    for (const point of normalized.points) {
      const existing = this.sql.exec(
        `SELECT close, source FROM market_benchmark_daily WHERE series_id = ? AND observation_date = ?`,
        point.seriesId,
        point.observationDate,
      ).toArray()[0];
      if (existing?.close === point.close && (existing.source || null) === (point.source || null)) {
        unchanged += 1;
        continue;
      }
      if (existing && existing.close !== point.close) {
        if (/^(split|dividend)\./.test(point.seriesId)) {
          differences.push({ seriesId: point.seriesId, observationDate: point.observationDate });
        } else if (!toleratedRaw(point, existing)) {
          throw new HttpError("market_benchmark_point_conflict", 409);
        }
        unchanged++;
        continue;
      }
      this.sql.exec(
        `INSERT INTO market_benchmark_daily (series_id, observation_date, close, source, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(series_id, observation_date) DO UPDATE SET
           close = excluded.close,
           source = excluded.source,
           updated_at = excluded.updated_at`,
        point.seriesId,
        point.observationDate,
        point.close,
        point.source || null,
        updatedAt,
      );
      written += 1;
    }
    return {
      ok: true,
      stored: true,
      schema_version: MARKET_BENCHMARK_SCHEMA,
      inception_date: this.readMarketBenchmarkPoints().inception_date,
      written,
      unchanged,
      differences,
      points: normalized.points.length,
    };
  },

  reviseMarketBenchmarkPoints(command) {
    const appliedAt = typeof command.applied_at === "string" && !Number.isNaN(Date.parse(command.applied_at))
      ? command.applied_at
      : new Date().toISOString();
    // Plan is validated by the HTTP layer (hashes + concrete updates); DO only applies.
    const plan = command.plan;
    if (!plan || !Array.isArray(plan.updates) || !Array.isArray(plan.ledger_entries)) {
      throw new HttpError("benchmark_revision_plan_required", 400);
    }
    if (plan.overwrites !== plan.updates.length || plan.deletes !== 0) {
      throw new HttpError("benchmark_revision_plan_invalid", 400);
    }
    const existingProposal = this.sql.exec(
      `SELECT proposal_sha256 FROM market_benchmark_revision_ledger WHERE proposal_sha256 = ? LIMIT 1`,
      plan.proposal_sha256,
    ).toArray()[0];
    if (existingProposal) throw new HttpError("benchmark_revision_already_applied", 409);
    let written = 0;
    for (const point of plan.updates) {
      const existing = this.sql.exec(
        `SELECT close, source FROM market_benchmark_daily WHERE series_id = ? AND observation_date = ?`,
        point.seriesId,
        point.observationDate,
      ).toArray()[0];
      if (!existing) throw new HttpError("benchmark_revision_target_missing", 404);
      if (existing.close === point.close) throw new HttpError("benchmark_revision_noop", 400);
      this.sql.exec(
        `UPDATE market_benchmark_daily SET close = ?, source = ?, updated_at = ? WHERE series_id = ? AND observation_date = ?`,
        point.close,
        point.source || null,
        appliedAt,
        point.seriesId,
        point.observationDate,
      );
      written += 1;
    }
    for (const entry of plan.ledger_entries) {
      this.sql.exec(
        `INSERT INTO market_benchmark_revision_ledger (
           proposal_sha256, entry_index, series_id_sha256, observation_date,
           prior_close_sha256, new_close_sha256, candidate_source, reason, applied_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        entry.proposal_sha256,
        entry.entry_index,
        entry.series_id_sha256,
        entry.observation_date,
        entry.prior_close_sha256,
        entry.new_close_sha256,
        entry.candidate_source,
        entry.reason,
        entry.applied_at || appliedAt,
      );
    }
    return {
      ok: true,
      applied: true,
      proposal_sha256: plan.proposal_sha256,
      overwrites: written,
      deletes: 0,
      ledger_entries: plan.ledger_entries.length,
    };
  },
};

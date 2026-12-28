#!/usr/bin/env node
/**
 * Post public Yahoo daily closes and report corporate actions to the console.
 *
 * Keep real completed New York dates and positive closes. Historical requests
 * append to the same frozen store; existing closes are never silently replaced.
 *
 * Env:
 *   MARKET_BENCHMARK_SYNC_URL  required HTTPS sync endpoint
 *   MARKET_BENCHMARK_SYNC_TOKEN  required bearer
 *   MARKET_BENCHMARK_SERIES_SET  overview (default) or performance (ETFs and report funds)
 *   MARKET_BENCHMARK_RANGE     Yahoo range query, default 10d
 *   MARKET_BENCHMARK_FROM_DATE / MARKET_BENCHMARK_THROUGH_DATE  optional paired
 *     inclusive New York dates; both must be completed days, at most 64 points
 *     across legacy series, mutually exclusive with apply-revision.
 *   MARKET_BENCHMARK_DRY_RUN   when "true", compare conflict counts without POST
 *   MARKET_BENCHMARK_APPLY_REVISION  when "true", POST an owner-approved revision
 *     (requires MARKET_BENCHMARK_REVISION_TOKEN + MARKET_BENCHMARK_REVISION_PAYLOAD_JSON).
 *     Normal sync never reads the revision token.
 *   MARKET_BENCHMARK_APPROVED_PROPOSAL_SHA256  apply-revision from upstream: when set
 *     (and no payload JSON is given), the job re-fetches Yahoo closes, rebuilds the
 *     revision proposal and replacements in-process, and refuses unless the rebuilt
 *     proposal_sha256 equals this owner-approved hash. With MARKET_BENCHMARK_DRY_RUN=true
 *     only the apply plan is logged (hashes/counts); the revision token is not needed.
 */

import { resolveSession } from "../web/strategy-switch-console/application/market_sessions/xnys_calendar.js";
import { pathToFileURL } from "node:url";
import {
  MARKET_BENCHMARK_SCHEMA,
  REPORT_FUNDS,
  REPORT_SERIES,
  MARKET_BENCHMARK_YAHOO_SYMBOLS,
  benchmarkSymbolsForSet,
  MARKET_BENCHMARK_MAX_POINTS,
  isMarketBenchmarkDate,
  parseYahooChartDailyCloses,
  normalizeMarketBenchmarkPoint,
} from "../web/strategy-switch-console/infrastructure/market_benchmark/market_benchmark.js";
import {
  PRIMARY_SOURCE,
  RELATIVE_TOLERANCE,
  planBenchmarkRevision,
} from "./market_benchmark_revision_policy.mjs";
import { createHash } from "node:crypto";
import {
  MARKET_BENCHMARK_REVISION_PATH,
  planRevisionApply,
  revisionApplyLogSummary,
} from "../web/strategy-switch-console/infrastructure/market_benchmark/market_benchmark_revision.js";

const SYNC_URL = process.env.MARKET_BENCHMARK_SYNC_URL || "";
const TOKEN = process.env.MARKET_BENCHMARK_SYNC_TOKEN || "";
const RANGE = process.env.MARKET_BENCHMARK_RANGE || "10d";
const FROM_DATE = process.env.MARKET_BENCHMARK_FROM_DATE || "";
const THROUGH_DATE = process.env.MARKET_BENCHMARK_THROUGH_DATE || "";
const DRY_RUN = process.env.MARKET_BENCHMARK_DRY_RUN === "true";
const APPLY_REVISION = process.env.MARKET_BENCHMARK_APPLY_REVISION === "true";
const REVISION_TOKEN = process.env.MARKET_BENCHMARK_REVISION_TOKEN || "";
const REVISION_PAYLOAD_JSON = process.env.MARKET_BENCHMARK_REVISION_PAYLOAD_JSON || "";
const APPROVED_PROPOSAL_SHA256 = (process.env.MARKET_BENCHMARK_APPROVED_PROPOSAL_SHA256 || "").trim();

function yahooUrl(symbol, window) {
  const encoded = encodeURIComponent(symbol);
  if (window) {
    // UTC padding includes the entire last New York date across DST. The
    // resulting bars are always clipped again by their New York session date.
    const period1 = Date.parse(`${window.from}T00:00:00Z`) / 1000;
    const period2 = Date.parse(`${window.through}T00:00:00Z`) / 1000 + 2 * 86400;
    return `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?interval=1d&period1=${period1}&period2=${period2}`;
  }
  return `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?interval=1d&range=${encodeURIComponent(RANGE)}`;
}

async function fetchSeries(seriesId, symbol, window, report = false) {
  // Even a historical slice needs the subsequent split events up to today.
  const range = report && window ? { ...window, through: newYorkDate() } : window;
  const url = yahooUrl(symbol, range) + (report ? "&events=div%2Csplits" : "");
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": "QuantStrategyLab-market-benchmark/1.0",
    },
  });
  if (!response.ok) {
    throw new Error(`yahoo_http_${response.status}:${seriesId}`);
  }
  const payload = await response.json();
  return report ? reportPoints(payload, symbol, window) : parseYahooChartDailyCloses(payload, { seriesId });
}

/** Calendar date (YYYY-MM-DD) in America/New_York for the given instant. */
export function newYorkDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function actions(events = {}) {
  const days = new Map();
  for (const type of ["splits", "dividends"]) {
    for (const event of Object.values(events[type] ?? {})) {
      if (!Number.isFinite(event.date)) throw new Error("market_benchmark_upstream_invalid");
      const date = newYorkDate(new Date(event.date * 1000));
      const row = days.get(date) ?? { split: 1, dividend: 0 };
      if (type === "splits") row.split *= event.numerator / event.denominator;
      else if (Number.isFinite(event.amount) && event.amount >= 0) row.dividend += event.amount;
      else throw new Error("market_benchmark_upstream_invalid");
      if (!(row.split > 0 && Number.isFinite(row.split))) {
        throw new Error("market_benchmark_upstream_invalid");
      }
      days.set(date, row);
    }
  }
  return days;
}

export function reportPoints(payload, symbol, window = null, now = Date.now()) {
  const bars = parseYahooChartDailyCloses(payload, { seriesId: symbol, report: true });
  const events = actions(payload.chart.result[0].events);
  return bars.flatMap(({ observationDate: date, close }) => {
    const session = resolveSession("XNYS", date);
    if (!session.is_trading_day || session.blocks_eligibility || Date.parse(session.close_utc) > now) return [];
    if (window && (date < window.from || date > window.through)) return [];
    let later = 1;
    for (const [ex, row] of events) if (ex > date) later *= row.split;
    const { split, dividend } = events.get(date) ?? { split: 1, dividend: 0 };
    const values = { raw: Number(close) * later, split, dividend: dividend * later * split };
    return Object.entries(values).map(([field, value]) => normalizeMarketBenchmarkPoint({
      seriesId: field + "." + symbol, observationDate: date, close: String(value), source: PRIMARY_SOURCE,
    }, { report: true }));
  });
}

async function syncReport(window) {
  const points = [];
  for (const symbol of REPORT_FUNDS) {
    try {
      const rows = await fetchSeries(symbol, symbol, window, true);
      if (!rows.length) throw new Error("benchmark_history_no_points");
      points.push(...rows);
    } catch {
      console.error("report_fetch_failed", symbol);
      process.exitCode = 1;
    }
  }
  // Stable sort keeps each three-point fund observation in one request.
  points.sort((a, b) => a.observationDate.localeCompare(b.observationDate));
  console.log(`report_points=${points.length}`);
  if (DRY_RUN) return;
  const size = MARKET_BENCHMARK_MAX_POINTS - MARKET_BENCHMARK_MAX_POINTS % 3;
  for (let i = 0; i < points.length; i += size) {
    try { await postPoints(points.slice(i, i + size)); }
    catch {
      console.error("report_batch_failed", i);
      process.exitCode = 1;
    }
  }
}

export function benchmarkHistoryWindow(from, through, now = new Date()) {
  if (!from && !through) return null;
  if (!isMarketBenchmarkDate(from) || !isMarketBenchmarkDate(through) || from > through) {
    throw new Error("benchmark_history_window_invalid");
  }
  if (through >= newYorkDate(now)) throw new Error("benchmark_history_window_not_closed");
  return { from, through };
}

/**
 * Conservative closed-session filter: keep only observation dates strictly
 * before the current New York date. Today's bar may be intraday (or a half
 * day / holiday quirk), so it is never stored; it is picked up next day.
 */
export function closedSessionPoints(points, now = new Date()) {
  const today = newYorkDate(now);
  return points.filter((point) => point.observationDate < today);
}

export function diagnoseBenchmarkPoints(points, storedPoints) {
  const candidates = new Map();
  const stored = new Map();
  const key = (point) => `${point.seriesId}\0${point.observationDate}`;
  for (const raw of points) {
    const point = normalizeMarketBenchmarkPoint(raw);
    const values = candidates.get(key(point)) || [];
    values.push(point.close);
    candidates.set(key(point), values);
  }
  for (const raw of storedPoints) {
    const point = normalizeMarketBenchmarkPoint(raw);
    if (stored.has(key(point))) throw new Error("benchmark_stored_duplicate_key");
    stored.set(key(point), point.close);
  }
  return {
    dry_run: true,
    post_attempts: 0,
    candidate_points: points.length,
    candidate_keys: candidates.size,
    candidate_duplicate_keys: [...candidates.values()].filter((values) => values.length > 1).length,
    candidate_conflicting_keys: [...candidates.values()].filter((values) => new Set(values).size > 1).length,
    stored_points: stored.size,
    stored_overlap_keys: [...candidates.keys()].filter((value) => stored.has(value)).length,
    stored_differing_keys: [...candidates].filter(([value, closes]) => stored.has(value) && closes.some((close) => close !== stored.get(value))).length,
    unseen_keys: [...candidates.keys()].filter((value) => !stored.has(value)).length,
    // Per differing key: identifiers and relative difference only; never closes.
    differing_keys: [...candidates]
      .filter(([value, closes]) => stored.has(value) && closes.some((close) => close !== stored.get(value)))
      .map(([value, closes]) => {
        const [seriesId, observationDate] = value.split("\0");
        const base = Number(stored.get(value));
        const worst = Math.max(...closes.map((close) => Math.abs(Number(close) - base)));
        const pct = base > 0 && Number.isFinite(worst) ? (worst / base) * 100 : null;
        return {
          series_id: seriesId,
          symbol: MARKET_BENCHMARK_YAHOO_SYMBOLS[seriesId] || null,
          observation_date: observationDate,
          relative_diff_pct: pct === null ? null : Number(pct.toFixed(6)),
        };
      })
      .sort((a, b) => `${a.observation_date}${a.series_id}`.localeCompare(`${b.observation_date}${b.series_id}`)),
  };
}

/**
 * Rebuild an owner-approved revision payload from freshly fetched candidates.
 * Pure: throws unless the rebuilt proposal hash equals the approved hash, so a
 * changed upstream (or stored) value can never be applied under an old approval.
 * Returned replacements carry closes and must never be logged.
 */
export function buildUpstreamRevisionPayload(candidatePoints, storedPoints, approvedProposalSha256, detectedAt) {
  if (!/^[a-f0-9]{64}$/.test(String(approvedProposalSha256 || ""))) {
    throw new Error("benchmark_revision_approval_required");
  }
  const plan = planBenchmarkRevision(
    candidatePoints.map((point) => normalizeMarketBenchmarkPoint(point)),
    storedPoints.map((point) => normalizeMarketBenchmarkPoint(point)),
    {
      relativeTolerance: RELATIVE_TOLERANCE,
      primarySource: PRIMARY_SOURCE,
      policy: "revision_proposal",
      detectedAt,
    },
  );
  if (!plan.revision_proposal) throw new Error("benchmark_revision_nothing_to_apply");
  if (plan.revision_proposal.proposal_sha256 !== approvedProposalSha256) {
    throw new Error("benchmark_revision_approval_mismatch");
  }
  return {
    proposal: plan.revision_proposal,
    approved_proposal_sha256: approvedProposalSha256,
    replacements: plan.revision_candidates.map((point) => ({
      seriesId: point.seriesId,
      observationDate: point.observationDate,
      close: point.close,
      source: point.source || PRIMARY_SOURCE,
    })),
    summary: {
      identical_keys: plan.identical_keys,
      tolerated_keys: plan.tolerated_keys,
      unseen_keys: plan.unseen_keys,
      differing_keys: plan.differing_keys,
    },
  };
}

async function fetchCandidatePoints(window = null) {
  const symbols = benchmarkSymbolsForSet(process.env.MARKET_BENCHMARK_SERIES_SET || "overview");
  const points = [];
  for (const [seriesId, symbol] of Object.entries(symbols)) {
    const fetched = await fetchSeries(seriesId, symbol, window);
    const closed = closedSessionPoints(fetched);
    const seriesPoints = closed.filter(point => !window
      || (point.observationDate >= window.from && point.observationDate <= window.through));
    console.log(`fetched series=${seriesId} symbol=${symbol} points=${seriesPoints.length} skipped_open_session=${fetched.length - closed.length} skipped_outside_window=${closed.length - seriesPoints.length}`);
    points.push(...seriesPoints);
  }
  if (window && points.length > MARKET_BENCHMARK_MAX_POINTS) throw new Error("market_benchmark_points_limit");
  return points;
}

function readUrl() {
  const url = new URL(SYNC_URL);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash
      || url.pathname !== "/api/market-benchmark/sync") {
    throw new Error("benchmark_read_url_invalid");
  }
  url.pathname = "/api/market-benchmark";
  return url;
}

async function readStoredPoints() {
  const response = await fetch(readUrl(), {
    method: "GET", headers: { Accept: "application/json" },
    redirect: "manual", signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`benchmark_read_http_${response.status}`);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("benchmark_read_body_missing");
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4 * 1024 * 1024) {
        await reader.cancel();
        throw new Error("benchmark_read_body_too_large");
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (parsed?.ok !== true || parsed.schema_version !== MARKET_BENCHMARK_SCHEMA
      || (parsed.inception_date !== null && !isMarketBenchmarkDate(parsed.inception_date))
      || !Array.isArray(parsed.points) || parsed.points.length > 4096) {
    throw new Error("benchmark_read_model_invalid");
  }
  return parsed.points;
}

export async function main() {
  const seriesSet = process.env.MARKET_BENCHMARK_SERIES_SET || "overview";
  benchmarkSymbolsForSet(seriesSet);
  if (seriesSet !== "overview" && APPLY_REVISION) throw new Error("benchmark_revision_series_set_unsupported");
  if (!SYNC_URL) throw new Error("MARKET_BENCHMARK_SYNC_URL is required");
  const window = benchmarkHistoryWindow(FROM_DATE, THROUGH_DATE);
  if (window && APPLY_REVISION) throw new Error("benchmark_history_revision_exclusive");

function nodeDigest(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

async function applyApprovedRevision() {
  // The token is only needed for the real POST; an apply dry run never reads it.
  if (!DRY_RUN && !REVISION_TOKEN) {
    console.error("MARKET_BENCHMARK_REVISION_TOKEN is required for apply-revision");
    process.exit(2);
  }
  if (!REVISION_PAYLOAD_JSON && !APPROVED_PROPOSAL_SHA256) {
    console.error("MARKET_BENCHMARK_REVISION_PAYLOAD_JSON or MARKET_BENCHMARK_APPROVED_PROPOSAL_SHA256 is required for apply-revision");
    process.exit(2);
  }
  const rawStored = await readStoredPoints();
  const storedPoints = rawStored.map((point) => normalizeMarketBenchmarkPoint(point));
  let payload;
  if (REVISION_PAYLOAD_JSON) {
    try { payload = JSON.parse(REVISION_PAYLOAD_JSON); }
    catch { console.error("benchmark_revision_payload_invalid"); process.exit(2); }
  } else {
    const candidates = await fetchCandidatePoints();
    payload = buildUpstreamRevisionPayload(candidates, rawStored, APPROVED_PROPOSAL_SHA256, new Date().toISOString());
    // Hash/count-only evidence that the rebuilt proposal matches the approval.
    console.log(JSON.stringify({
      rebuilt_proposal_sha256: payload.proposal.proposal_sha256,
      approved_proposal_sha256_match: payload.proposal.proposal_sha256 === APPROVED_PROPOSAL_SHA256,
      proposal_entries: payload.proposal.entries.length,
      replacements: payload.replacements.length,
      ...payload.summary,
    }));
  }
  const plan = planRevisionApply({
    proposal: payload.proposal,
    approvedProposalSha256: payload.approved_proposal_sha256,
    replacements: (payload.replacements || []).map((point) => normalizeMarketBenchmarkPoint(point)),
    storedPoints,
    digest: nodeDigest,
    appliedAt: payload.applied_at || new Date().toISOString(),
    previouslyAppliedProposalSha256s: payload.previously_applied_proposal_sha256s || [],
  });
  console.log(JSON.stringify({
    ...revisionApplyLogSummary(plan),
    stored_points: storedPoints.length,
    untouched_points: storedPoints.length - plan.overwrites,
  }));
  if (DRY_RUN) {
    console.log(JSON.stringify({ dry_run: true, post_attempts: 0, revision_overwrites: plan.overwrites }));
    process.exit(0);
  }
  const url = new URL(SYNC_URL);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash
      || url.pathname !== "/api/market-benchmark/sync") {
    throw new Error("benchmark_revision_url_invalid");
  }
  url.pathname = MARKET_BENCHMARK_REVISION_PATH;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${REVISION_TOKEN}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      schema_version: "qsl.market_benchmark_revision_apply.v1",
      approved_proposal_sha256: payload.approved_proposal_sha256,
      proposal: payload.proposal,
      replacements: plan.updates,
      applied_at: plan.ledger_entries[0].applied_at,
    }),
    redirect: "manual",
  });
  const text = await response.text();
  console.log(`revision_status=${response.status}`);
  // Never echo body prices; only status and ok flag if present.
  let ok = false;
  try {
    const parsed = JSON.parse(text);
    ok = parsed?.ok === true && parsed?.applied === true;
    console.log(JSON.stringify({
      ok: parsed?.ok === true,
      applied: parsed?.applied === true,
      overwrites: parsed?.overwrites,
      proposal_sha256: parsed?.proposal_sha256,
    }));
  } catch {
    console.log(JSON.stringify({ ok: false, applied: false }));
  }
  process.exit(ok ? 0 : 1);
}

  if (APPLY_REVISION) {
    await applyApprovedRevision();
    return;
  }
  if (!DRY_RUN && !TOKEN) {
    console.error("MARKET_BENCHMARK_SYNC_TOKEN is required unless MARKET_BENCHMARK_DRY_RUN=true");
    process.exit(2);
  }
  readUrl();
  try { await syncCloses(window); }
  finally { if (seriesSet === "performance") await syncReport(window); }
}

async function syncCloses(window) {
  const points = await fetchCandidatePoints(window);
  console.log(`payload_points=${points.length}`);
  if (points.length === 0) {
    if (window) throw new Error("benchmark_history_no_points");
    console.log("no_closed_points_yet");
    // Preserve ordinary scheduled runs that have no completed-session bars yet.
    return;
  }
  const storedPoints = await readStoredPoints();
  const plan = planBenchmarkRevision(
    points,
    storedPoints.map((point) => normalizeMarketBenchmarkPoint(point)),
    {
      relativeTolerance: RELATIVE_TOLERANCE,
      primarySource: PRIMARY_SOURCE,
      // Dry runs also emit a hash-only revision proposal for owner review; never applied here.
      ...(DRY_RUN ? { policy: "revision_proposal", detectedAt: new Date().toISOString() } : {}),
    },
  );
  const planSummary = {
    policy: plan.policy, primary_source: PRIMARY_SOURCE, relative_tolerance: RELATIVE_TOLERANCE,
    post_allowed: plan.post_allowed, post_points: plan.post_points, identical_keys: plan.identical_keys,
    unseen_keys: plan.unseen_keys, tolerated_keys: plan.tolerated_keys, differing_keys: plan.differing_keys,
    overwrites: plan.overwrites, deletes: plan.deletes, block_reason: plan.block_reason,
  };
  if (DRY_RUN) {
    console.log(JSON.stringify(diagnoseBenchmarkPoints(points, storedPoints)));
    // Proposal entries carry SHA-256 digests only, never closes.
    console.log(JSON.stringify({ revision_plan: planSummary, revision_proposal: plan.revision_proposal }));
    return;
  }
  console.log(JSON.stringify({ revision_plan: planSummary }));
  if (!plan.post_allowed) {
    console.error("frozen_history_conflict");
    process.exitCode = 1;
    return;
  }
  if (plan.post_candidates.length === 0) {
    console.log("nothing_to_post");
    return;
  }
  if (plan.post_candidates.length > MARKET_BENCHMARK_MAX_POINTS) throw new Error("market_benchmark_points_limit");
  await postPoints(plan.post_candidates);
}

async function postPoints(points) {
  const response = await fetch(SYNC_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ schema_version: MARKET_BENCHMARK_SCHEMA, points }),
    redirect: "manual",
  });
  console.log(`sync_status=${response.status}`);
  const parsed = await response.json();
  if (response.status !== 200 || parsed?.ok !== true || parsed.stored !== true) throw new Error("benchmark_sync_failed");
  for (const { seriesId, observationDate } of parsed.differences ?? []) {
    if (REPORT_SERIES.test(seriesId) && isMarketBenchmarkDate(observationDate)) {
      console.warn("report_action_kept", seriesId, observationDate);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    const message = String(error && error.message ? error.message : error);
    const fixed = new Set([
      "MARKET_BENCHMARK_SYNC_URL is required",
      "benchmark_stored_duplicate_key", "benchmark_read_url_invalid", "benchmark_read_body_missing",
      "benchmark_read_body_too_large", "benchmark_read_model_invalid",
      "invalid_market_benchmark_point", "invalid_market_benchmark_series", "invalid_market_benchmark_date",
      "invalid_market_benchmark_close", "invalid_market_benchmark_source", "market_benchmark_zero_close_rejected",
      "market_benchmark_upstream_invalid", "market_benchmark_points_limit",
      "benchmark_history_window_invalid", "benchmark_history_window_not_closed",
      "benchmark_history_revision_exclusive", "benchmark_history_no_points",
      "benchmark_candidate_conflicting_key", "benchmark_close_not_decimal",
      "benchmark_revision_approval_required", "benchmark_revision_approval_mismatch",
      "benchmark_revision_already_applied", "benchmark_revision_url_invalid",
      "benchmark_revision_nothing_to_apply",
    ]);
    const yahoo = message.match(/^yahoo_http_([1-5]\d{2}):(.+)$/);
    const readHttp = message.match(/^benchmark_read_http_([1-5]\d{2})$/);
    // Revision error codes are fixed identifiers (never values), safe to surface.
    const revisionCode = /^benchmark_revision_[a-z_]+$/.test(message);
    console.error(fixed.has(message) || revisionCode ? message : readHttp ? `benchmark_read_http_${readHttp[1]}`
      : yahoo && Object.keys(MARKET_BENCHMARK_YAHOO_SYMBOLS).includes(yahoo[2])
        ? `yahoo_http_${yahoo[1]}` : "benchmark_sync_failed");
    process.exit(1);
  });
}

/**
 * Market benchmark daily closes for the overview (additive read model).
 *
 * Real historical closes may precede the product's launch. Inception is the
 * earliest valid stored observation, not a fixed admission boundary.
 */

export const MARKET_BENCHMARK_MAX_POINTS = 64;
export const MARKET_BENCHMARK_API_PATH = "/api/market-benchmark";
export const MARKET_BENCHMARK_SYNC_PATH = "/api/market-benchmark/sync";
export const MARKET_BENCHMARK_SCHEMA = "qsl.market_benchmark_points.v1";
export const MARKET_BENCHMARK_SERIES_IDS = Object.freeze([
  "标普500",
  "纳斯达克100",
  "道琼斯工业平均指数",
  "罗素2000",
]);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CLOSE_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const SOURCE_RE = /^[A-Za-z0-9._:-]{1,64}$/;

export function isMarketBenchmarkDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value) || value.startsWith("0000-")) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function firstObservationDate(points) {
  return points.reduce((first, point) => first === null || point.observationDate < first ? point.observationDate : first, null);
}

export class MarketBenchmarkError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function isMarketBenchmarkSeriesId(value) {
  return typeof value === "string" && (MARKET_BENCHMARK_SERIES_IDS.includes(value) || Object.hasOwn(PERFORMANCE_BENCHMARK_SYMBOLS, value));
}

/** Reject zero and non-positive closes; keep decimal text as stored. */
export function normalizeMarketBenchmarkClose(raw) {
  if (typeof raw !== "string" || raw.length > 32 || !CLOSE_RE.test(raw)) {
    throw new MarketBenchmarkError("invalid_market_benchmark_close");
  }
  if (/^0+(?:\.0+)?$/.test(raw)) {
    throw new MarketBenchmarkError("market_benchmark_zero_close_rejected");
  }
  // Strip leading zeros on the integer part without inventing precision.
  const [integer, fraction] = raw.split(".");
  const normalizedInteger = integer.replace(/^0+(?=\d)/, "") || "0";
  if (normalizedInteger === "0" && (!fraction || /^0+$/.test(fraction))) {
    throw new MarketBenchmarkError("market_benchmark_zero_close_rejected");
  }
  return fraction === undefined ? normalizedInteger : `${normalizedInteger}.${fraction}`;
}

// Independent statement inputs. Never mix these with the legacy price-return curves.
export const REPORT_FUNDS = Object.freeze("QQQ SHY SPY DIA IWM QLD SCHD GLD IEF XLK DBMF TQQQ SQQQ".split(" "));
export const REPORT_SERIES = new RegExp(`^(raw|split|dividend|volume)\\.(${REPORT_FUNDS.join("|")})$`);

function pointClose(field, close) {
  const allowZero = field === "dividend" || field === "volume";
  return allowZero && typeof close === "string" && /^0(?:\.0{1,30})?$/.test(close)
    ? "0" : normalizeMarketBenchmarkClose(close);
}

export function normalizeMarketBenchmarkPoint(raw, { report = false } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new MarketBenchmarkError("invalid_market_benchmark_point");
  }
  const seriesId = raw.seriesId ?? raw.series_id;
  const observationDate = raw.observationDate ?? raw.observation_date;
  const close = raw.close;
  const source = raw.source;
  const field = report && typeof seriesId === "string" && REPORT_SERIES.exec(seriesId)?.[1];
  if (!field && !isMarketBenchmarkSeriesId(seriesId)) {
    throw new MarketBenchmarkError("invalid_market_benchmark_series");
  }
  if (!isMarketBenchmarkDate(observationDate)) {
    throw new MarketBenchmarkError("invalid_market_benchmark_date");
  }
  if (source != null) {
    if (typeof source !== "string" || !SOURCE_RE.test(source)) {
      throw new MarketBenchmarkError("invalid_market_benchmark_source");
    }
  }
  return {
    seriesId,
    observationDate,
    close: pointClose(field, close),
    ...(typeof source === "string" ? { source } : {}),
  };
}

/**
 * Normalize a sync body: { schema_version, points: [...] }.
 * Historical points use the same date, positive-decimal and conflict rules.
 */
export function normalizeMarketBenchmarkSyncPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new MarketBenchmarkError("invalid_market_benchmark_payload");
  }
  if (raw.schema_version !== MARKET_BENCHMARK_SCHEMA) {
    throw new MarketBenchmarkError("invalid_market_benchmark_schema");
  }
  if (!Array.isArray(raw.points) || raw.points.length === 0 || raw.points.length > MARKET_BENCHMARK_MAX_POINTS) {
    throw new MarketBenchmarkError("invalid_market_benchmark_points");
  }
  const byKey = new Map();
  for (const item of raw.points) {
    const point = normalizeMarketBenchmarkPoint(item, { report: true });
    const key = `${point.seriesId}\0${point.observationDate}`;
    const prior = byKey.get(key);
    if (prior && prior.close !== point.close) {
      throw new MarketBenchmarkError("market_benchmark_point_conflict", 409);
    }
    byKey.set(key, point);
  }
  const points = [...byKey.values()].sort((left, right) => {
    const seriesCmp = left.seriesId.localeCompare(right.seriesId);
    return seriesCmp !== 0 ? seriesCmp : left.observationDate.localeCompare(right.observationDate);
  });
  return {
    schema_version: MARKET_BENCHMARK_SCHEMA,
    inception_date: firstObservationDate(points),
    points,
  };
}

export function publicMarketBenchmarkReadModel(points) {
  const filtered = [];
  for (const point of points || []) {
    try {
      filtered.push(normalizeMarketBenchmarkPoint(point));
    } catch {
      // Stored rows that fail closed stay out of the public read model.
    }
  }
  filtered.sort((left, right) => {
    const seriesCmp = left.seriesId.localeCompare(right.seriesId);
    return seriesCmp !== 0 ? seriesCmp : left.observationDate.localeCompare(right.observationDate);
  });
  return {
    ok: true,
    schema_version: MARKET_BENCHMARK_SCHEMA,
    // Preserve the legacy index inception even when ETF history starts earlier.
    inception_date: firstObservationDate(filtered.filter(point => MARKET_BENCHMARK_SERIES_IDS.includes(point.seriesId))),
    timezone: "Asia/Shanghai",
    points: filtered.map(({ seriesId, observationDate, close }) => ({
      seriesId,
      observationDate,
      close,
    })),
  };
}

/** Yahoo chart symbol map for the four legend series (price index, not total return). */
export const MARKET_BENCHMARK_YAHOO_SYMBOLS = Object.freeze({
  "标普500": "^GSPC",
  "纳斯达克100": "^NDX",
  "道琼斯工业平均指数": "^DJI",
  "罗素2000": "^RUT",
});

/**
 * Parse a Yahoo v8 finance chart payload into { observationDate, close } using
 * America/New_York session calendar dates (exchange trading day).
 */
export function parseYahooChartDailyCloses(payload, { seriesId, report = false } = {}) {
  if (report ? !REPORT_FUNDS.includes(seriesId) : !isMarketBenchmarkSeriesId(seriesId)) {
    throw new MarketBenchmarkError("invalid_market_benchmark_series");
  }
  const result = payload?.chart?.result?.[0];
  const timestamps = result?.timestamp;
  const closes = result?.indicators?.quote?.[0]?.close;
  if (!Array.isArray(timestamps) || !Array.isArray(closes) || timestamps.length !== closes.length) {
    throw new MarketBenchmarkError("market_benchmark_upstream_invalid");
  }
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const points = [];
  for (let index = 0; index < timestamps.length; index += 1) {
    const ts = timestamps[index];
    const closeNum = closes[index];
    if (!Number.isFinite(ts) || !Number.isFinite(closeNum) || closeNum <= 0) continue;
    const instant = new Date(ts * 1000);
    if (!Number.isFinite(instant.getTime())) continue;
    const observationDate = formatter.format(instant);
    if (!isMarketBenchmarkDate(observationDate)) continue;
    // Keep up to 6 decimal places as decimal text; trim trailing zeros carefully.
    const close = String(closeNum);
    try {
      points.push(normalizeMarketBenchmarkPoint({
        seriesId: report ? "raw." + seriesId : seriesId,
        observationDate,
        close,
        source: "yahoo_chart_v8",
      }, { report }));
    } catch {
      // Skip malformed closes rather than inventing values.
    }
  }
  return points;
}


/** Separate ETF identities: index levels must never stand in for ETF prices. */
export const PERFORMANCE_BENCHMARK_SYMBOLS = Object.freeze({
  SPY: "SPY", QQQ: "QQQ", IWM: "IWM", DIA: "DIA",
});

export function benchmarkSymbolsForSet(name = "overview") {
  if (name === "overview") return MARKET_BENCHMARK_YAHOO_SYMBOLS;
  if (name === "performance") return PERFORMANCE_BENCHMARK_SYMBOLS;
  throw new MarketBenchmarkError("invalid_market_benchmark_series_set");
}

// Owner-approved tolerance: same-source closes within 0.01% are treated as
// consistent. The stored value is kept; the candidate is never posted.
export const PRIMARY_SOURCE = "yahoo_chart_v8";
export const RELATIVE_TOLERANCE = "0.0001";

function decimalParts(value) {
  const text = String(value);
  if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error("benchmark_close_not_decimal");
  const [i, f = ""] = text.split(".");
  return { digits: BigInt(i + f), scale: f.length };
}

/** Exact decimal check: |candidate - stored| <= tolerance * stored (inclusive). */
export function withinRelativeTolerance(stored, candidate, tolerance = RELATIVE_TOLERANCE) {
  const s = decimalParts(stored);
  const c = decimalParts(candidate);
  const t = decimalParts(tolerance);
  if (s.digits <= 0n) return false;
  const scale = Math.max(s.scale, c.scale);
  const sv = s.digits * 10n ** BigInt(scale - s.scale);
  const cv = c.digits * 10n ** BigInt(scale - c.scale);
  const diff = cv > sv ? cv - sv : sv - cv;
  // diff / sv <= t.digits / 10^t.scale  <=>  diff * 10^t.scale <= t.digits * sv
  return diff * 10n ** BigInt(t.scale) <= t.digits * sv;
}

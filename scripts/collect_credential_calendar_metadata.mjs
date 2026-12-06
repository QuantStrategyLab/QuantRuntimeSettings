import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { REGISTERED_CREDENTIALS } from "../web/strategy-switch-console/application/credential_calendar/registry.js";

/**
 * Production allowlist mapping auto-synced registered credentials to their
 * expected read-only metadata source type (concrete GCP project/bucket names
 * live exclusively in the protected CRED_CALENDAR_SOURCES_JSON secret).
 */
export const AUTOSYNC_CREDENTIAL_SOURCE_TYPES = Object.freeze({
  cred_schwab_live_main: "gcp_secret_version_ttl",
  cred_longbridge_paper_pilot_90d: "gcp_secret_version_ttl",
  cred_longbridge_live_sg: "gcs_oauth2_expires_at",
  cred_longbridge_live_hk: "gcs_oauth2_expires_at",
  cred_firstrade_live_main: "gcs_object_updated_ttl",
});

const DAY_MS = 86_400_000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_SECRET_PAGES = 10;
const SAFE_PROJECT_RE = /^[a-z][a-z0-9-]{4,30}$/;
const SAFE_SECRET_RE = /^[A-Za-z0-9_-]{1,255}$/;
const SAFE_BUCKET_RE = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
const SAFE_OBJECT_RE = /^oauth2\/[A-Za-z0-9._-]+\.json$/;
const SAFE_SESSION_OBJECT_RE = /^firstrade-platform\/sessions\/[a-f0-9]{8,64}\/latest\.json$/;
const ALLOWED_OVERRIDE_KEYS = new Set([
  "credential_id",
  "expires_at",
  "observed_at",
  "evidence_source",
  "applicability",
  "suppression_reason",
]);

function toIso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Compute expiry from Secret Manager version metadata (non-secret createTime + ttlDays).
 * Picks the newest ENABLED version by createTime. Fails closed (returns null) if absent/invalid.
 */
export function parseSecretVersionExpiry(versionsPayload, ttlDays, observedAt) {
  if (!versionsPayload || typeof versionsPayload !== "object") return null;
  const ttl = Number(ttlDays);
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 3650) return null;
  const versions = Array.isArray(versionsPayload.versions) ? versionsPayload.versions : [];
  let newestCreateMs = NaN;
  for (const version of versions) {
    if (!version || typeof version !== "object") continue;
    if (version.state !== "ENABLED") continue;
    const ms = typeof version.createTime === "string" ? Date.parse(version.createTime) : NaN;
    if (!Number.isFinite(ms)) continue;
    if (!Number.isFinite(newestCreateMs) || ms > newestCreateMs) newestCreateMs = ms;
  }
  if (!Number.isFinite(newestCreateMs)) return null;
  const expiresAt = toIso(newestCreateMs + ttl * DAY_MS);
  if (!expiresAt) return null;
  return {
    expires_at: expiresAt,
    observed_at: observedAt,
    evidence_source: "platform_metadata",
    applicability: "applicable",
  };
}

/**
 * Extract only the non-secret expires_at timestamp from a GCS OAuth2 token object.
 * The full object is parsed in runner memory solely to read expires_at; all other fields
 * (including token values) are immediately discarded and never retained, logged, or persisted.
 */
export function parseOauth2Expiry(objectPayload, observedAt) {
  if (!objectPayload || typeof objectPayload !== "object" || Array.isArray(objectPayload)) return null;
  const raw = objectPayload.expires_at;
  let expiresMs = NaN;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    expiresMs = raw > 1e12 ? raw : raw * 1000;
  } else if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      expiresMs = numeric > 1e12 ? numeric : numeric * 1000;
    } else {
      expiresMs = Date.parse(trimmed);
    }
  }
  if (!Number.isFinite(expiresMs) || expiresMs <= 0) return null;
  const expiresAt = toIso(expiresMs);
  if (!expiresAt) return null;
  return {
    expires_at: expiresAt,
    observed_at: observedAt,
    evidence_source: "platform_metadata",
    applicability: "applicable",
  };
}

/**
 * Compute rolling session expiry from GCS object metadata (`updated` or `timeCreated` + ttlDays).
 * Uses GCS JSON metadata API without `?alt=media`, so zero session/cookie payload bytes are read.
 */
export function parseGcsObjectUpdatedExpiry(metadataPayload, ttlDays, observedAt) {
  if (!metadataPayload || typeof metadataPayload !== "object" || Array.isArray(metadataPayload)) return null;
  const ttl = Number(ttlDays);
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 3650) return null;
  const raw = typeof metadataPayload.updated === "string" && metadataPayload.updated.trim()
    ? metadataPayload.updated.trim()
    : (typeof metadataPayload.timeCreated === "string" ? metadataPayload.timeCreated.trim() : "");
  const updatedMs = raw ? Date.parse(raw) : NaN;
  if (!Number.isFinite(updatedMs) || updatedMs <= 0) return null;
  const expiresAt = toIso(updatedMs + ttl * DAY_MS);
  if (!expiresAt) return null;
  return {
    expires_at: expiresAt,
    observed_at: observedAt,
    evidence_source: "platform_metadata",
    applicability: "applicable",
  };
}

/**
 * Merge incoming credential override records into existing KV records by credential_id.
 * Preserves existing manual records (such as IBKR Flex) whose credential_id is not in incomingRecords.
 */
export function mergeCredentialOverrideRecords(existingRecords, incomingRecords) {
  const byId = new Map();
  const existing = Array.isArray(existingRecords) ? existingRecords : [];
  const incoming = Array.isArray(incomingRecords) ? incomingRecords : [];
  for (const item of existing) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (typeof item.credential_id !== "string" || !item.credential_id.trim()) continue;
    byId.set(item.credential_id, item);
  }
  for (const item of incoming) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (typeof item.credential_id !== "string" || !item.credential_id.trim()) continue;
    byId.set(item.credential_id, item);
  }
  return [...byId.values()];
}

function toCleanOverride(norm) {
  const clean = {
    credential_id: norm.credential_id,
    expires_at: norm.expires_at,
    observed_at: norm.observed_at,
    evidence_source: norm.evidence_source,
    applicability: norm.applicability,
  };
  if (norm.suppression_reason !== undefined) clean.suppression_reason = norm.suppression_reason;
  return clean;
}

/**
 * Strictly validate incoming records while tolerantly normalizing pre-existing KV records so
 * an aged-out or deregistered legacy KV entry is pruned with a warning instead of wedging daily sync.
 */
export async function buildMergedOverrides(
  existingRaw,
  incomingRecords,
  { loadSafeOverrides, registeredCredentials, evaluatedAt = new Date().toISOString() },
) {
  if (!Array.isArray(incomingRecords) || incomingRecords.length === 0) {
    throw new Error("incomingRecords must be a non-empty array");
  }
  for (const item of incomingRecords) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("each incoming record must be an object");
    }
    for (const key of Object.keys(item)) {
      if (!ALLOWED_OVERRIDE_KEYS.has(key)) throw new Error(`unexpected key: ${key}`);
    }
    if (!Object.hasOwn(registeredCredentials, item.credential_id)) {
      throw new Error(`unknown credential_id: ${item.credential_id}`);
    }
  }
  const normalizedIncoming = await loadSafeOverrides(async () => incomingRecords, {}, evaluatedAt);
  if (normalizedIncoming.length !== incomingRecords.length) {
    throw new Error(`validation dropped ${incomingRecords.length - normalizedIncoming.length} incoming record(s)`);
  }
  const cleanIncoming = incomingRecords.map((item, idx) => {
    const norm = normalizedIncoming[idx];
    if (item.expires_at !== undefined && item.expires_at !== null && norm.expires_at === null) {
      throw new Error(`invalid expires_at for ${item.credential_id}`);
    }
    if (item.observed_at !== undefined && item.observed_at !== null && norm.observed_at === null) {
      throw new Error(`invalid observed_at for ${item.credential_id}`);
    }
    if (item.evidence_source !== undefined && norm.evidence_source !== item.evidence_source) {
      throw new Error(`invalid evidence_source for ${item.credential_id}`);
    }
    if (item.applicability !== undefined && norm.applicability !== item.applicability) {
      throw new Error(`invalid applicability for ${item.credential_id}`);
    }
    return toCleanOverride(norm);
  });

  let existingList;
  if (existingRaw === null || existingRaw === undefined) {
    existingList = [];
  } else if (Array.isArray(existingRaw)) {
    existingList = existingRaw;
  } else if (typeof existingRaw === "object" && Array.isArray(existingRaw.records)) {
    existingList = existingRaw.records;
  } else {
    throw new Error("existing credential_calendar_overrides in KV has unexpected shape");
  }
  const normalizedExisting = existingList.length > 0
    ? await loadSafeOverrides(async () => existingList, {}, evaluatedAt)
    : [];
  const cleanExisting = normalizedExisting.map(toCleanOverride);
  const prunedExistingCount = Math.max(0, existingList.length - cleanExisting.length);

  return {
    records: mergeCredentialOverrideRecords(cleanExisting, cleanIncoming),
    prunedExistingCount,
  };
}

function validateSourceEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error("source entry must be an object");
  }
  const credentialId = typeof entry.credential_id === "string" ? entry.credential_id.trim() : "";
  if (!credentialId) throw new Error("source entry missing credential_id");
  if (!Object.hasOwn(REGISTERED_CREDENTIALS, credentialId) || !Object.hasOwn(AUTOSYNC_CREDENTIAL_SOURCE_TYPES, credentialId)) {
    throw new Error(`unregistered autosync credential_id: ${credentialId}`);
  }
  const expectedType = AUTOSYNC_CREDENTIAL_SOURCE_TYPES[credentialId];
  if (entry.source_type !== expectedType) {
    throw new Error(`unexpected source_type for ${credentialId}: expected ${expectedType}`);
  }
  if (entry.source_type === "gcp_secret_version_ttl") {
    if (typeof entry.project !== "string" || !SAFE_PROJECT_RE.test(entry.project)) {
      throw new Error(`invalid project for ${credentialId}`);
    }
    if (typeof entry.secret !== "string" || !SAFE_SECRET_RE.test(entry.secret)) {
      throw new Error(`invalid secret name for ${credentialId}`);
    }
    const ttlDays = Number(entry.ttl_days);
    if (!Number.isFinite(ttlDays) || ttlDays <= 0 || ttlDays > 3650) {
      throw new Error(`invalid ttl_days for ${credentialId}`);
    }
    return { credentialId, sourceType: "gcp_secret_version_ttl", project: entry.project, secret: entry.secret, ttlDays };
  }
  if (entry.source_type === "gcs_oauth2_expires_at") {
    if (typeof entry.bucket !== "string" || !SAFE_BUCKET_RE.test(entry.bucket)) {
      throw new Error(`invalid bucket for ${credentialId}`);
    }
    if (typeof entry.object !== "string" || !SAFE_OBJECT_RE.test(entry.object)) {
      throw new Error(`invalid object path for ${credentialId}`);
    }
    return { credentialId, sourceType: "gcs_oauth2_expires_at", bucket: entry.bucket, object: entry.object };
  }
  if (entry.source_type === "gcs_object_updated_ttl") {
    if (typeof entry.bucket !== "string" || !SAFE_BUCKET_RE.test(entry.bucket)) {
      throw new Error(`invalid bucket for ${credentialId}`);
    }
    if (typeof entry.object !== "string" || !SAFE_SESSION_OBJECT_RE.test(entry.object)) {
      throw new Error(`invalid session object path for ${credentialId}`);
    }
    const ttlDays = Number(entry.ttl_days);
    if (!Number.isFinite(ttlDays) || ttlDays <= 0 || ttlDays > 3650) {
      throw new Error(`invalid ttl_days for ${credentialId}`);
    }
    return { credentialId, sourceType: "gcs_object_updated_ttl", bucket: entry.bucket, object: entry.object, ttlDays };
  }
  throw new Error(`unsupported source_type for ${credentialId}`);
}

async function fetchAllEnabledSecretVersions(source, accessToken, fetchImpl) {
  const versions = [];
  let pageToken = "";
  for (let page = 0; page < MAX_SECRET_PAGES; page += 1) {
    const query = pageToken
      ? `filter=state%3AENABLED&pageSize=100&pageToken=${encodeURIComponent(pageToken)}`
      : "filter=state%3AENABLED&pageSize=100";
    const url = `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(source.project)}/secrets/${encodeURIComponent(source.secret)}/versions?${query}`;
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return { ok: false, status: response.status };
    const payload = await response.json();
    if (Array.isArray(payload?.versions)) versions.push(...payload.versions);
    const next = typeof payload?.nextPageToken === "string" ? payload.nextPageToken.trim() : "";
    if (!next) break;
    pageToken = next;
  }
  return { ok: true, payload: { versions } };
}

/**
 * Collect non-secret expiry metadata from configured GCP Secret Manager version metadata
 * and scoped GCS OAuth2 metadata objects. Never logs or returns secret payloads.
 */
export async function collectCredentialMetadata(sources, { accessToken, fetchImpl = fetch, nowIso = new Date().toISOString() } = {}) {
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new Error("sources must be a non-empty array");
  }
  if (typeof accessToken !== "string" || !accessToken.trim()) {
    throw new Error("GCP access token is required for automatic metadata collection");
  }
  const records = [];
  const errors = [];
  for (const raw of sources) {
    const source = validateSourceEntry(raw);
    try {
      if (source.sourceType === "gcp_secret_version_ttl") {
        const res = await fetchAllEnabledSecretVersions(source, accessToken, fetchImpl);
        if (!res.ok) {
          errors.push({ credential_id: source.credentialId, reason: `http_${res.status}` });
          continue;
        }
        const parsed = parseSecretVersionExpiry(res.payload, source.ttlDays, nowIso);
        if (!parsed) {
          errors.push({ credential_id: source.credentialId, reason: "invalid_expiry_metadata" });
          continue;
        }
        records.push({ credential_id: source.credentialId, ...parsed });
      } else if (source.sourceType === "gcs_object_updated_ttl") {
        const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(source.bucket)}/o/${encodeURIComponent(source.object)}`;
        const response = await fetchImpl(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!response.ok) {
          errors.push({ credential_id: source.credentialId, reason: `http_${response.status}` });
          continue;
        }
        const payload = await response.json();
        const parsed = parseGcsObjectUpdatedExpiry(payload, source.ttlDays, nowIso);
        if (!parsed) {
          errors.push({ credential_id: source.credentialId, reason: "invalid_expiry_metadata" });
          continue;
        }
        records.push({ credential_id: source.credentialId, ...parsed });
      } else {
        const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(source.bucket)}/o/${encodeURIComponent(source.object)}?alt=media`;
        const response = await fetchImpl(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!response.ok) {
          errors.push({ credential_id: source.credentialId, reason: `http_${response.status}` });
          continue;
        }
        const payload = await response.json();
        const parsed = parseOauth2Expiry(payload, nowIso);
        if (!parsed) {
          errors.push({ credential_id: source.credentialId, reason: "invalid_expiry_metadata" });
          continue;
        }
        records.push({ credential_id: source.credentialId, ...parsed });
      }
    } catch (err) {
      errors.push({ credential_id: source.credentialId, reason: err instanceof Error ? err.name : "fetch_error" });
    }
  }
  return { records, errors };
}

async function runCli() {
  const args = process.argv.slice(2);
  let outPath = "";
  let tokenFromStdin = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--out" && args[i + 1]) {
      outPath = args[i + 1];
      i += 1;
    } else if (args[i] === "--token-stdin") {
      tokenFromStdin = true;
    }
  }
  if (!outPath) throw new Error("--out <path> is required");
  const sourcesRaw = process.env.CRED_CALENDAR_SOURCES_JSON || "";
  if (!sourcesRaw.trim()) throw new Error("CRED_CALENDAR_SOURCES_JSON is required");
  let sources;
  try {
    sources = JSON.parse(sourcesRaw);
  } catch {
    throw new Error("CRED_CALENDAR_SOURCES_JSON is not valid JSON");
  }
  const accessToken = tokenFromStdin
    ? readFileSync(0, "utf8").trim()
    : (process.env.GCP_ACCESS_TOKEN || "").trim();
  const { records, errors } = await collectCredentialMetadata(sources, { accessToken });
  if (errors.length > 0) {
    for (const err of errors) {
      console.log(`::warning::Credential metadata source failed for ${err.credential_id}: ${err.reason}`);
    }
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      "### Credential Calendar Auto-Sync",
      "",
      "| Credential | Status | Expires At |",
      "| --- | --- | --- |",
      ...records.map(r => `| \`${r.credential_id}\` | collected | \`${r.expires_at}\` |`),
      ...errors.map(e => `| \`${e.credential_id}\` | warning (\`${e.reason}\`) | preserved existing |`),
      "",
    ];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`, "utf8");
  }
  if (records.length === 0) {
    throw new Error(`automatic credential collection produced 0 records (${JSON.stringify(errors)})`);
  }
  writeFileSync(outPath, `${JSON.stringify(records, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({
    collected: records.map(r => ({ credential_id: r.credential_id, expires_at: r.expires_at })),
    errors,
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch(err => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

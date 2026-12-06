import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DAY_MS = 86_400_000;
const FETCH_TIMEOUT_MS = 15_000;
const SAFE_PROJECT_RE = /^[a-z][a-z0-9-]{4,30}$/;
const SAFE_SECRET_RE = /^[A-Za-z0-9_-]{1,255}$/;
const SAFE_BUCKET_RE = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
const SAFE_OBJECT_RE = /^oauth2\/[A-Za-z0-9._-]+\.json$/;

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
 * Extract only the non-secret expires_at timestamp from a GCS OAuth2 token metadata object.
 * Supports Unix epoch seconds (number or numeric string) and ISO-8601 strings.
 * Never reads, retains, or returns any token/secret field.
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

function validateSourceEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error("source entry must be an object");
  }
  const credentialId = typeof entry.credential_id === "string" ? entry.credential_id.trim() : "";
  if (!credentialId) throw new Error("source entry missing credential_id");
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
  throw new Error(`unsupported source_type for ${credentialId}`);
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
      const url = source.sourceType === "gcp_secret_version_ttl"
        ? `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(source.project)}/secrets/${encodeURIComponent(source.secret)}/versions?filter=state%3DENABLED&pageSize=10`
        : `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(source.bucket)}/o/${encodeURIComponent(source.object)}?alt=media`;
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
      const parsed = source.sourceType === "gcp_secret_version_ttl"
        ? parseSecretVersionExpiry(payload, source.ttlDays, nowIso)
        : parseOauth2Expiry(payload, nowIso);
      if (!parsed) {
        errors.push({ credential_id: source.credentialId, reason: "invalid_expiry_metadata" });
        continue;
      }
      records.push({ credential_id: source.credentialId, ...parsed });
    } catch (err) {
      errors.push({ credential_id: source.credentialId, reason: err instanceof Error ? err.name : "fetch_error" });
    }
  }
  return { records, errors };
}

async function runCli() {
  const args = process.argv.slice(2);
  let outPath = "";
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--out" && args[i + 1]) {
      outPath = args[i + 1];
      i += 1;
    }
  }
  if (!outPath) throw new Error("--out <path> is required");
  const sourcesRaw = process.env.CRED_CALENDAR_SOURCES_JSON || "";
  if (!sourcesRaw.trim()) throw new Error("CRED_CALENDAR_SOURCES_JSON is required");
  const sources = JSON.parse(sourcesRaw);
  const accessToken = process.env.GCP_ACCESS_TOKEN || "";
  const { records, errors } = await collectCredentialMetadata(sources, { accessToken });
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

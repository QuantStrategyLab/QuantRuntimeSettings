import assert from "node:assert/strict";
import {
  AUTOSYNC_CREDENTIAL_SOURCE_TYPES,
  buildMergedOverrides,
  collectCredentialMetadata,
  mergeCredentialOverrideRecords,
  parseGcsObjectUpdatedExpiry,
  parseOauth2Expiry,
  parseSecretVersionExpiry,
} from "../scripts/collect_credential_calendar_metadata.mjs";
import { REGISTERED_CREDENTIALS } from "../web/strategy-switch-console/application/credential_calendar/registry.js";
import { loadSafeCredentialOverrides } from "../web/strategy-switch-console/application/desk/credentials.js";

const NOW = "2026-12-06T22:17:00.000Z";

// 1. Secret Manager version TTL parsing: selects newest ENABLED, skips DESTROYED/DISABLED, fails closed.
const secretResult = parseSecretVersionExpiry({
  versions: [
    { name: "projects/example-proj/secrets/example-token/versions/8", state: "ENABLED", createTime: "2026-12-04T21:16:31Z" },
    { name: "projects/example-proj/secrets/example-token/versions/7", state: "DESTROYED", createTime: "2026-12-05T21:16:31Z" },
    { name: "projects/example-proj/secrets/example-token/versions/6", state: "ENABLED", createTime: "2026-12-01T00:00:00Z" },
  ],
}, 7, NOW);
assert.deepEqual(secretResult, {
  expires_at: "2026-12-11T21:16:31.000Z",
  observed_at: NOW,
  evidence_source: "platform_metadata",
  applicability: "applicable",
});
assert.equal(parseSecretVersionExpiry({ versions: [{ state: "DESTROYED", createTime: "2026-12-04T21:16:31Z" }] }, 7, NOW), null);
assert.equal(parseSecretVersionExpiry({ versions: [] }, 0, NOW), null);

// 2. OAuth2 JSON expiry parsing: handles Unix seconds and ISO, never retains secret token fields.
const epochSec = Math.floor(Date.parse("2026-12-19T20:02:58Z") / 1000);
const oauthEpoch = parseOauth2Expiry({
  access_token: "stub",
  refresh_token: "stub",
  expires_at: epochSec,
}, NOW);
assert.deepEqual(oauthEpoch, {
  expires_at: "2026-12-19T20:02:58.000Z",
  observed_at: NOW,
  evidence_source: "platform_metadata",
  applicability: "applicable",
});
assert.equal("access_token" in oauthEpoch, false);
const oauthIso = parseOauth2Expiry({ expires_at: "2026-12-20T16:27:44Z" }, NOW);
assert.equal(oauthIso.expires_at, "2026-12-20T16:27:44.000Z");
assert.equal(parseOauth2Expiry({ expires_at: "not-a-timestamp" }, NOW), null);

// 2b. GCS object metadata-only expiry parsing (zero media download).
const gcsMeta = parseGcsObjectUpdatedExpiry({ updated: "2026-12-06T11:56:14.000Z" }, 7, NOW);
assert.deepEqual(gcsMeta, {
  expires_at: "2026-12-13T11:56:14.000Z",
  observed_at: NOW,
  evidence_source: "platform_metadata",
  applicability: "applicable",
});
assert.equal(parseGcsObjectUpdatedExpiry({ updated: "bad-date" }, 7, NOW), null);

// 3. KV merge preserves manually recorded entries (e.g., IBKR Flex) while updating matching IDs.
const merged = mergeCredentialOverrideRecords(
  [
    { credential_id: "cred_ibkr_flex_live_a1", expires_at: "2027-09-14T19:24:01.000Z", observed_at: "2026-12-06T16:50:00.000Z", evidence_source: "operator_declared", applicability: "applicable" },
    { credential_id: "cred_schwab_live_main", expires_at: "2026-12-11T21:16:31.000Z", observed_at: "2026-12-06T15:55:00.000Z", evidence_source: "platform_metadata", applicability: "applicable" },
  ],
  [
    { credential_id: "cred_schwab_live_main", expires_at: "2026-12-14T21:16:31.000Z", observed_at: NOW, evidence_source: "platform_metadata", applicability: "applicable" },
    { credential_id: "cred_longbridge_live_sg", expires_at: "2026-12-19T20:02:58.000Z", observed_at: NOW, evidence_source: "platform_metadata", applicability: "applicable" },
  ],
);
assert.equal(merged.length, 3);
assert.equal(merged.find(r => r.credential_id === "cred_ibkr_flex_live_a1").expires_at, "2027-09-14T19:24:01.000Z");
assert.equal(merged.find(r => r.credential_id === "cred_schwab_live_main").expires_at, "2026-12-14T21:16:31.000Z");
assert.equal(merged.find(r => r.credential_id === "cred_longbridge_live_sg").expires_at, "2026-12-19T20:02:58.000Z");

// 4. Full KV-read -> tolerant existing validation -> strict incoming validation -> merge.
const mergedPipeline = await buildMergedOverrides(
  [
    { credential_id: "cred_ibkr_flex_live_a1", expires_at: "2027-09-14T19:24:01.000Z", observed_at: "2026-12-06T16:50:00.000Z", evidence_source: "operator_declared", applicability: "applicable" },
    { credential_id: "cred_legacy_removed_platform", expires_at: "2025-01-01T00:00:00.000Z", observed_at: "2025-01-01T00:00:00.000Z", evidence_source: "operator_declared", applicability: "applicable" },
  ],
  [
    { credential_id: "cred_schwab_live_main", expires_at: "2026-12-14T21:16:31.000Z", observed_at: NOW, evidence_source: "platform_metadata", applicability: "applicable" },
  ],
  {
    loadSafeOverrides: loadSafeCredentialOverrides,
    registeredCredentials: REGISTERED_CREDENTIALS,
    evaluatedAt: NOW,
  },
);
assert.equal(mergedPipeline.prunedExistingCount, 1, "unregistered legacy KV entry is pruned without aborting daily sync");
assert.equal(mergedPipeline.records.length, 2);
assert.equal(mergedPipeline.records.find(r => r.credential_id === "cred_ibkr_flex_live_a1").expires_at, "2027-09-14T19:24:01.000Z");
assert.equal(mergedPipeline.records.find(r => r.credential_id === "cred_schwab_live_main").expires_at, "2026-12-14T21:16:31.000Z");

await assert.rejects(
  () => buildMergedOverrides(
    { cred_ibkr_flex_live_a1: { expires_at: "2027-09-14T19:24:01.000Z" } },
    [{ credential_id: "cred_schwab_live_main", expires_at: "2026-12-14T21:16:31.000Z", observed_at: NOW, evidence_source: "platform_metadata", applicability: "applicable" }],
    { loadSafeOverrides: loadSafeCredentialOverrides, registeredCredentials: REGISTERED_CREDENTIALS, evaluatedAt: NOW },
  ),
  /unexpected shape/,
);

await assert.rejects(
  () => buildMergedOverrides(
    [],
    [{ credential_id: "cred_schwab_live_main", expires_at: "not-a-date", observed_at: NOW, evidence_source: "platform_metadata", applicability: "applicable" }],
    { loadSafeOverrides: loadSafeCredentialOverrides, registeredCredentials: REGISTERED_CREDENTIALS, evaluatedAt: NOW },
  ),
  /invalid expires_at/,
);

// 5. End-to-end collector with mocked fetch including Secret Manager pagination (zero network).
const seenUrls = [];
const hkEpochSec = Math.floor(Date.parse("2026-12-20T16:27:44Z") / 1000);
const collected = await collectCredentialMetadata(
  [
    { credential_id: "cred_schwab_live_main", source_type: "gcp_secret_version_ttl", project: "example-schwab", secret: "example-oauth", ttl_days: 7 },
    { credential_id: "cred_longbridge_live_sg", source_type: "gcs_oauth2_expires_at", bucket: "example-monitor-state", object: "oauth2/sg-token.json" },
    { credential_id: "cred_longbridge_live_hk", source_type: "gcs_oauth2_expires_at", bucket: "example-monitor-state", object: "oauth2/hk-token.json" },
    { credential_id: "cred_firstrade_live_main", source_type: "gcs_object_updated_ttl", bucket: "example-ft-state", object: "firstrade-platform/sessions/abcdef1234567890/latest.json", ttl_days: 7 },
    { credential_id: "cred_longbridge_paper_pilot_90d", source_type: "gcp_secret_version_ttl", project: "example-lb", secret: "example-paper-token", ttl_days: 90 },
  ],
  {
    accessToken: "stub",
    nowIso: NOW,
    fetchImpl: async (url) => {
      seenUrls.push(url);
      if (url.includes("example-oauth") && !url.includes("pageToken=")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            versions: [{ state: "ENABLED", createTime: "2026-12-01T00:00:00Z" }],
            nextPageToken: "page-2",
          }),
        };
      }
      if (url.includes("pageToken=page-2")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            versions: [{ state: "ENABLED", createTime: "2026-12-04T21:16:31Z" }],
          }),
        };
      }
      if (url.includes("oauth2%2Fsg-token.json")) {
        return { ok: true, status: 200, json: async () => ({ expires_at: epochSec, access_token: "stub" }) };
      }
      if (url.includes("oauth2%2Fhk-token.json")) {
        return { ok: true, status: 200, json: async () => ({ expires_at: hkEpochSec, access_token: "stub" }) };
      }
      if (url.includes("firstrade-platform%2Fsessions%2Fabcdef1234567890%2Flatest.json")) {
        assert.equal(url.includes("alt=media"), false, "session metadata sync must never request ?alt=media");
        return { ok: true, status: 200, json: async () => ({ updated: "2026-12-06T11:56:14.000Z" }) };
      }
      return { ok: false, status: 403, json: async () => ({}) };
    },
  },
);
assert.equal(seenUrls.length, 6, "follows nextPageToken on Secret Manager versions list and fetches SG/HK OAuth2 + Firstrade metadata");
assert.ok(seenUrls[0].includes("filter=state%3AENABLED"), "uses documented Secret Manager state:ENABLED filter syntax");
assert.equal(collected.records.length, 4);
assert.equal(collected.errors.length, 1);
assert.deepEqual(collected.errors[0], { credential_id: "cred_longbridge_paper_pilot_90d", reason: "http_403" });
assert.equal(collected.records[0].expires_at, "2026-12-11T21:16:31.000Z");
assert.equal(collected.records[1].expires_at, "2026-12-19T20:02:58.000Z");
assert.equal(collected.records[2].expires_at, "2026-12-20T16:27:44.000Z");
assert.equal(collected.records[3].expires_at, "2026-12-13T11:56:14.000Z");

// 6. Production autosync allowlist covers SG/HK OAuth2 + Firstrade metadata and rejects path traversal / mismatched source types.
assert.equal(AUTOSYNC_CREDENTIAL_SOURCE_TYPES.cred_longbridge_live_sg, "gcs_oauth2_expires_at");
assert.equal(AUTOSYNC_CREDENTIAL_SOURCE_TYPES.cred_longbridge_live_hk, "gcs_oauth2_expires_at");
assert.equal(AUTOSYNC_CREDENTIAL_SOURCE_TYPES.cred_firstrade_live_main, "gcs_object_updated_ttl");
assert.equal(AUTOSYNC_CREDENTIAL_SOURCE_TYPES.cred_schwab_live_main, "gcp_secret_version_ttl");
assert.equal(AUTOSYNC_CREDENTIAL_SOURCE_TYPES.cred_longbridge_paper_pilot_90d, "gcp_secret_version_ttl");
await assert.rejects(
  () => collectCredentialMetadata(
    [{ credential_id: "cred_firstrade_live_main", source_type: "gcs_object_updated_ttl", bucket: "example-bucket", object: "other/path.json", ttl_days: 7 }],
    { accessToken: "stub", fetchImpl: async () => ({ ok: true, json: async () => ({}) }) },
  ),
  /invalid session object path/,
);
await assert.rejects(
  () => collectCredentialMetadata(
    [{ credential_id: "cred_longbridge_live_hk", source_type: "gcp_secret_version_ttl", project: "example-proj", secret: "example-secret", ttl_days: 14 }],
    { accessToken: "stub", fetchImpl: async () => ({ ok: true, json: async () => ({}) }) },
  ),
  /unexpected source_type/,
);
await assert.rejects(
  () => collectCredentialMetadata(
    [{ credential_id: "cred_longbridge_live_sg", source_type: "gcs_oauth2_expires_at", bucket: "example-bucket", object: "other/secret.json" }],
    { accessToken: "stub", fetchImpl: async () => ({ ok: true, json: async () => ({}) }) },
  ),
  /invalid object path/,
);

console.log("credential_calendar_autosync_validation: PASS");

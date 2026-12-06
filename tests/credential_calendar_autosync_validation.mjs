import assert from "node:assert/strict";
import {
  collectCredentialMetadata,
  mergeCredentialOverrideRecords,
  parseOauth2Expiry,
  parseSecretVersionExpiry,
} from "../scripts/collect_credential_calendar_metadata.mjs";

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
  access_token: "synthetic-redacted-access-token",
  refresh_token: "synthetic-redacted-refresh-token",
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

// 4. End-to-end collector with mocked fetch (zero network, synthetic identifiers only).
const seenUrls = [];
const collected = await collectCredentialMetadata(
  [
    { credential_id: "cred_schwab_live_main", source_type: "gcp_secret_version_ttl", project: "example-schwab", secret: "example-oauth", ttl_days: 7 },
    { credential_id: "cred_longbridge_live_sg", source_type: "gcs_oauth2_expires_at", bucket: "example-monitor-state", object: "oauth2/sg-token.json" },
    { credential_id: "cred_longbridge_paper_pilot_90d", source_type: "gcp_secret_version_ttl", project: "example-lb", secret: "example-paper-token", ttl_days: 90 },
  ],
  {
    accessToken: "synthetic-access-token",
    nowIso: NOW,
    fetchImpl: async (url) => {
      seenUrls.push(url);
      if (url.includes("example-oauth")) {
        return { ok: true, status: 200, json: async () => ({ versions: [{ state: "ENABLED", createTime: "2026-12-04T21:16:31Z" }] }) };
      }
      if (url.includes("oauth2%2Fsg-token.json")) {
        return { ok: true, status: 200, json: async () => ({ expires_at: epochSec, access_token: "synthetic-ignored" }) };
      }
      return { ok: false, status: 403, json: async () => ({}) };
    },
  },
);
assert.equal(seenUrls.length, 3);
assert.equal(collected.records.length, 2);
assert.equal(collected.errors.length, 1);
assert.deepEqual(collected.errors[0], { credential_id: "cred_longbridge_paper_pilot_90d", reason: "http_403" });
assert.equal(collected.records[0].expires_at, "2026-12-11T21:16:31.000Z");
assert.equal(collected.records[1].expires_at, "2026-12-19T20:02:58.000Z");

// 5. Rejects path traversal outside oauth2/*.json.
await assert.rejects(
  () => collectCredentialMetadata(
    [{ credential_id: "cred_longbridge_live_sg", source_type: "gcs_oauth2_expires_at", bucket: "example-bucket", object: "other/secret.json" }],
    { accessToken: "synthetic-access-token", fetchImpl: async () => ({ ok: true, json: async () => ({}) }) },
  ),
  /invalid object path/,
);

console.log("credential_calendar_autosync_validation: PASS");

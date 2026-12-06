import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import {
  credentialExpiry, credentialItems, credentialPhase, credentialRotatedAt, deskCredentialsResponse,
} from "../web/strategy-switch-console/application/desk/credentials.js";
import { DeskError } from "../web/strategy-switch-console/application/desk/http.js";

const require = createRequire(new URL("../web/strategy-switch-console/package.json", import.meta.url));
const ajv = new (require("ajv/dist/2020").default)({ strict: false });
require("ajv-formats")(ajv);
for (const name of ["common", "credentials", "error"]) {
  ajv.addSchema(JSON.parse(readFileSync(new URL(`../schemas/desk/${name}.json`, import.meta.url))));
}
const conforms = (name, data) => {
  const check = ajv.getSchema(`https://schemas.example.invalid/qsl/desk/${name}.json`);
  assert.ok(check(data), ajv.errorsText(check.errors));
};

const record = {
  id: "ibkr_flex", metadata_source: "operator_provided", metadata_revision: 4,
  expires_at: "2030-01-09T12:00:00.000Z", phase: "7", days_remaining: 7,
  severity: "urgent", requires_action: true, delivery: "not_reserved",
};

// §3.20 vocabulary: every bucket the contract can express is passed through.
for (const [phase, action] of [["30", true], ["7", true], ["1", true], ["expired", true],
  ["not_due", false], ["unknown", false]]) {
  assert.equal(credentialPhase(phase), phase);
  const [item] = credentialItems({ ...record, phase });
  assert.equal(item.phase, phase);
  assert.equal(item.requires_action, action, `phase ${phase}`);
  conforms("credentials", { ok: true, schema_version: "qsl.desk.credentials.v1", generated_at: new Date().toISOString(), items: [item] });
}
// The maintenance module buckets 14 days; the desk contract has no 14 and the UI
// already folds it into 30 (normalizeCredentialPhase). The backend must apply the
// same rule, or the guard rejects the payload before the UI can normalise it.
assert.equal(credentialPhase("14"), "30");
const folded = credentialItems({ ...record, phase: "14" })[0];
assert.equal(folded.phase, "30");
assert.equal(folded.requires_action, true, "a 14-day credential is inside the action window");
conforms("credentials", { ok: true, schema_version: "qsl.desk.credentials.v1", generated_at: new Date().toISOString(), items: [folded] });
// An out-of-vocabulary phase is unknown, never a neighbouring bucket.
assert.equal(credentialPhase("14d"), "unknown");
assert.equal(credentialPhase(14), "unknown");
assert.equal(credentialPhase(undefined), "unknown");
assert.equal(credentialPhase("5"), "unknown");
const coerced = credentialItems({ ...record, phase: "5" })[0];
assert.equal(coerced.phase, "unknown");
assert.equal(coerced.requires_action, false);

// Absence of metadata is unknown, not "does not expire".
assert.deepEqual(credentialExpiry({ expires_at: null }), { status: "unknown", reason: "never_read" });
assert.deepEqual(credentialExpiry({}), { status: "unknown", reason: "never_read" });
assert.deepEqual(credentialExpiry({ expires_at: "not a date" }), { status: "unknown", reason: "never_read" });
// The record is operator-supplied metadata; the projection must not upgrade it
// into a broker-validated fact.
assert.deepEqual(credentialExpiry(record), {
  status: "known", at: "2030-01-09T12:00:00.000Z", source: "operator_provided",
});

// A record without an id proves nothing; surface a failure instead of an empty list.
for (const bad of [null, undefined, [], {}, { id: "" }, { id: 7 }]) {
  assert.throws(() => credentialItems(bad), error => error instanceof DeskError && error.status === 502);
}

// A completed rotation is persisted by finalizeCredentialMaintenance and the UI
// renders it; reporting null would claim "Never rotated" after a real rotation.
assert.equal(credentialRotatedAt({ last_rotated_at: "2029-12-01T09:30:00Z" }), "2029-12-01T09:30:00.000Z");
assert.equal(credentialRotatedAt({}), null);
assert.equal(credentialRotatedAt({ last_rotated_at: null }), null);
assert.equal(credentialRotatedAt({ last_rotated_at: "not a date" }), null);
const rotated = credentialItems({ ...record, last_rotated_at: "2029-12-01T09:30:00Z" })[0];
assert.equal(rotated.last_rotated_at, "2029-12-01T09:30:00.000Z");
assert.equal(credentialItems(record)[0].last_rotated_at, null);
conforms("credentials", { ok: true, schema_version: "qsl.desk.credentials.v1", generated_at: new Date().toISOString(), items: [rotated] });

const env = {};
const get = (deps) => deskCredentialsResponse(new Request("https://console.example/api/desk/credentials"), env, deps);
const body = async (deps) => { const response = await get(deps); return [response.status, await response.json()]; };
const okDeps = { auth: async () => ({ allowed: true, login: "synthetic" }), command: async () => record };

// Unauthenticated callers are rejected before the store is touched.
assert.deepEqual(await body({ auth: async () => { throw new DeskError("login_required", 401); }, command: async () => { throw new Error("must not run"); } }),
  [401, { ok: false, error: "login required", reason_code: "login_required" }]);
// Store failures are reported as a desk failure, never as an empty healthy list.
const [failedStatus, failed] = await body({ auth: async () => ({ allowed: true }), command: async () => { throw new Error("sqlite exploded at /secret/path"); } });
assert.equal(failedStatus, 502);
assert.deepEqual(failed, { ok: false, error: "read_failed", reason_code: "read_failed" });
// Methods other than GET are not served.
assert.equal((await deskCredentialsResponse(new Request("https://console.example/api/desk/credentials", { method: "POST" }), env, okDeps)).status, 404);

const [status, payload] = await body(okDeps);
assert.equal(status, 200);
conforms("credentials", payload);
assert.equal(payload.schema_version, "qsl.desk.credentials.v1");
assert.equal(payload.items.length, 1);
assert.equal(payload.items[0].id, "ibkr_flex");
assert.equal(payload.items[0].platform, "ibkr");
assert.equal(payload.items[0].kind, "flex_token");
assert.equal(payload.items[0].expiry.at, "2030-01-09T12:00:00.000Z");
assert.equal(payload.items[0].rotation.supported, true);
// Neither the legacy list nor the additive calendar carries database revision
// or delivery bookkeeping: the whole payload is checked, not just `items`.
assert.ok(!JSON.stringify(payload).includes("metadata_revision"), "no database revision in the whole payload");
assert.ok(!JSON.stringify(payload).includes("typed_metadata"), "no storage metadata in the whole payload");
assert.ok(!JSON.stringify(payload).includes("not_reserved"));
// The additive calendar surfaces all seven registered types on the same read.
assert.equal(payload.credential_calendar.schema_version, "qsl.credential_calendar.v1");
assert.deepEqual(payload.credential_calendar.records.map(record => record.credential_id).sort(), [
  "cred_binance_live_dormant", "cred_firstrade_live_main", "cred_ibkr_flex_live_a1",
  "cred_longbridge_live_hk", "cred_longbridge_live_sg", "cred_longbridge_paper_pilot_90d", "cred_schwab_live_main",
]);
// Display facts ride the same record so the UI never re-encodes the registry.
for (const record of payload.credential_calendar.records) {
  assert.ok(record.label && !record.label.includes(record.credential_type), `${record.credential_id}: label is public copy`);
  assert.ok(record.kind && record.kind !== "other", `${record.credential_id}: desk kind is projected`);
}
assert.equal(payload.items[0].credential_id, "cred_ibkr_flex_live_a1", "the legacy item carries the stable calendar id");

// Optional KV overrides populate real non-IBKR expiry records while failing closed on malformed entries
// and never shadowing an existing DO IBKR expiry record.
{
  const evalNow = Date.parse("2030-01-01T00:00:00Z");
  const [ovStatus, ovPayload] = await body({
    ...okDeps,
    now: () => evalNow,
    loadOverrides: async () => [
      { credential_id: "cred_longbridge_live_sg", expires_at: "2030-01-20T00:00:00Z", observed_at: "2030-01-01T00:00:00Z", evidence_source: "platform_metadata" },
      { credential_id: "cred_longbridge_live_hk", expires_at: "2030-01-13T00:00:00Z", observed_at: "2030-01-01T00:00:00Z", evidence_source: "platform_metadata" },
      { credential_id: "cred_schwab_live_main", expires_at: "2030-01-06T00:00:00Z", observed_at: "2029-12-30T00:00:00Z", evidence_source: "platform_metadata" },
      { credential_id: "cred_ibkr_flex_live_a1", expires_at: "2099-01-01T00:00:00Z", observed_at: "2030-01-01T00:00:00Z", evidence_source: "operator_declared" },
      { credential_id: "unknown_id", expires_at: "2030-02-01T00:00:00Z" },
      "malformed",
    ],
  });
  assert.equal(ovStatus, 200);
  conforms("credentials", ovPayload);
  const byId = new Map(ovPayload.credential_calendar.records.map(r => [r.credential_id, r]));
  assert.equal(byId.get("cred_longbridge_live_sg").expires_at, "2030-01-20T00:00:00.000Z");
  assert.equal(byId.get("cred_longbridge_live_sg").evidence_source, "platform_metadata");
  assert.equal(byId.get("cred_longbridge_live_sg").kind, "oauth_refresh");
  assert.equal(byId.get("cred_longbridge_live_sg").limit_days, 14);
  assert.equal(byId.get("cred_longbridge_live_hk").expires_at, "2030-01-13T00:00:00.000Z");
  assert.equal(byId.get("cred_longbridge_live_hk").label, "LongBridge HK");
  assert.equal(byId.get("cred_longbridge_live_hk").kind, "oauth_refresh");
  assert.equal(byId.get("cred_longbridge_live_hk").limit_days, 14);
  assert.equal(byId.get("cred_schwab_live_main").phase, "due_7d");
  assert.equal(byId.get("cred_ibkr_flex_live_a1").expires_at, "2030-01-09T12:00:00.000Z", "DO IBKR expiry takes precedence over KV override");

  // Unparseable expires_at fails closed to null / unknown phase instead of leaking raw strings.
  const [badStatus, badPayload] = await body({
    ...okDeps,
    now: () => evalNow,
    loadOverrides: async () => [
      { credential_id: "cred_longbridge_live_sg", expires_at: "not-a-date", observed_at: "2030-01-01T00:00:00Z", evidence_source: "operator_declared" },
    ],
  });
  assert.equal(badStatus, 200);
  conforms("credentials", badPayload);
  const badSg = badPayload.credential_calendar.records.find(r => r.credential_id === "cred_longbridge_live_sg");
  assert.equal(badSg.expires_at, null);
  assert.equal(badSg.phase, "unknown");
}

console.log("desk_credentials_validation: PASS");

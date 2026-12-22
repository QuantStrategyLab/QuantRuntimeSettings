import test from "node:test";
import assert from "node:assert/strict";

import {
  hmac,
  isReadonlyVerifyMutation,
  readPrimarySession,
  readReadonlyVerifySession,
  READONLY_VERIFY_MUTATION_ERROR,
  readSession,
} from "../web/strategy-switch-console/application/auth/session.js";
import { createDeskAuth, DeskError, deskErrorResponse } from "../web/strategy-switch-console/application/desk/http.js";
import { BROKER_READONLY_KEYS } from "../web/strategy-switch-console/application/auth/broker_session.js";
import { base64UrlDecodeBytes, base64UrlEncodeBytes, base64UrlEncodeJson } from "../web/strategy-switch-console/application/auth/cookies.js";
import { PUBLIC_ROUTES } from "../web/strategy-switch-console/application/read_contracts.js";
import worker from "../web/strategy-switch-console/worker.js";

const VERIFY_SECRET = "test-readonly-verify-secret-32-chars!";
const ORIGIN = "https://console.example.workers.dev";

async function makeReadonlyCookie(overrides = {}, secret = VERIFY_SECRET) {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = base64UrlEncodeJson({
    iss: "cloud-deploy-kit",
    role: "readonly_verify",
    aud: ORIGIN,
    iat: nowSec,
    exp: nowSec + 300,
    ...overrides,
  });
  const sig = await hmac(payload, secret);
  return `__readonly_verify=${encodeURIComponent(`${payload}.${sig}`)}`;
}

function testEnv() {
  return {
    VERIFY_SESSION_SECRET: VERIFY_SECRET,
    RUNTIME_SETTINGS_DISPATCH_TOKEN: "test-dispatch-token",
    STRATEGY_SWITCH_RUNTIME_INSTANCES: {},
    STRATEGY_SWITCH_CONFIG: {},
    MARKET_BENCHMARK_REVISION_TOKEN: "test-market-benchmark-revision-token",
    MARKET_BENCHMARK_SYNC_TOKEN: "test-market-benchmark-sync-token",
    STRATEGY_SWITCH_SYNC_TOKEN: "test-strategy-switch-sync-token",
    CONTROL_PLANE_SYNC_TOKEN: "test-control-plane-sync-token",
    ADAPTIVE_SELECTION_SYNC_TOKEN: "test-adaptive-selection-sync-token",
    M0_RESEARCH_SYNC_TOKEN: "test-m0-research-sync-token",
    RECONCILIATION_RECOVERY_SYNC_TOKEN: "test-reconciliation-recovery-sync-token",
    RECONCILIATION_RECOVERY_CONTROLLER_TOKEN: "test-reconciliation-controller-token",
    EXECUTION_EVIDENCE_SYNC_TOKEN: "test-execution-evidence-sync-token",
    IBKR_RUNTIME_DAILY_SYNC_TOKEN: "test-ibkr-runtime-daily-sync-token",
    ACCOUNT_FACTS_SYNC_TOKEN: "test-account-facts-sync-token",
    BINANCE_ACCOUNT_FACTS_SYNC_TOKEN: "test-binance-account-facts-sync-token",
    ACCOUNT_DIAGNOSIS_SYNC_TOKEN: "test-account-diagnosis-sync-token",
    RESEARCH_TASK_SYNC_TOKEN: "test-research-task-sync-token",
    RESEARCH_PROMOTION_SYNC_TOKEN: "test-research-promotion-sync-token",
    UX1_RESEARCH_JOB_TOKEN: "test-ux1-job-token",
  };
}

function resolvePostPaths(route) {
  switch (route.id) {
    case "console api group":
      return ["/api/account-settings/draft"];
    case "MARKET_BENCHMARK_SYNC_PATH":
      return ["/api/market-benchmark/sync"];
    case "MARKET_BENCHMARK_REVISION_PATH":
      return ["/api/market-benchmark/revision"];
    case "ACCOUNT_SETTINGS_PROFILE_APPLICATION_OIDC_PATH":
      return ["/api/internal/account-settings/profile-application/claim"];
    case "ACCOUNT_DIAGNOSIS_REQUEST_PATH":
      return ["/api/account-diagnosis"];
    case "ACCOUNT_DIAGNOSIS_INTERNAL_PREFIX":
      return ["/api/internal/account-diagnosis/00000000-0000-4000-8000-000000000000"];
    case "/api/decisions/":
      return ["/api/decisions/sample-id/actions"];
    case "/api/credential-rotation/":
      return ["/api/credential-rotation/ibkr_flex/stage"];
    case "/api/internal/research-promotion-application/":
      return ["/api/internal/research-promotion-application/sample-id"];
    case "credential maintenance group":
      return [
        "/api/credential-maintenance",
        "/api/internal/credential-maintenance",
        "/api/internal/credential-maintenance/claim",
        "/api/internal/credential-maintenance/ack",
      ];
    case "pilot commands":
      return [
        "/api/desk/pilot/stop",
        "/api/desk/pilot/resume-paper",
        "/api/desk/pilot/reset-paper",
        "/api/desk/pilot/register-capture",
        "/api/desk/pilot/cancel-all",
        "/api/desk/pilot/zero-check",
        "/api/desk/pilot/reconcile-reset",
      ];
    default:
      return [route.id];
  }
}

test("valid __readonly_verify cookie yields non-admin readonly session", async () => {
  const cookie = await makeReadonlyCookie();
  const req = new Request(`${ORIGIN}/api/desk/overview`, { headers: { Cookie: cookie } });
  const env = { VERIFY_SESSION_SECRET: VERIFY_SECRET };

  const primary = await readPrimarySession(req, env);
  assert.equal(primary, null);

  const readonlySession = await readReadonlyVerifySession(req, env);
  assert.deepEqual(readonlySession, {
    login: "readonly-verify",
    orgs: [],
    allowed: true,
    admin: false,
    readonlyVerify: true,
  });

  const session = await readSession(req, env);
  assert.equal(session?.allowed, true);
  assert.equal(session?.admin, false);
  assert.equal(session?.readonlyVerify, true);
  assert.equal(isReadonlyVerifyMutation(req, session), false);
});

async function brokerSigner() {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const keys = { k1: base64UrlEncodeBytes(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))) };
  const sign = async (overrides = {}) => {
    const iat = Math.floor(Date.now() / 1000);
    const signed = `ed1.${base64UrlEncodeJson({
      iss: "agentops-broker", role: "readonly_verify", kid: "k1", aud: ORIGIN, iat, exp: iat + 300, ...overrides,
    })}`;
    const signature = await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(signed));
    return `${signed}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;
  };
  const read = (token, env = {}, trusted = keys) => readReadonlyVerifySession(
    new Request(`${ORIGIN}/api/desk/overview`, { headers: { Cookie: `__readonly_verify=${token}` } }), env, trusted,
  );
  return { sign, read };
}

test("a broker session has exactly the rights of the shared-secret session and needs no secret", async () => {
  const { sign, read } = await brokerSigner();
  const shared = await readReadonlyVerifySession(
    new Request(`${ORIGIN}/api/desk/overview`, { headers: { Cookie: await makeReadonlyCookie() } }), { VERIFY_SESSION_SECRET: VERIFY_SECRET },
  );
  assert.deepEqual(await read(await sign()), shared);
  assert.equal(shared.admin, false);
});

test("broker sessions are refused for a wrong key, origin, claim, lifetime or format", async () => {
  const { sign, read } = await brokerSigner();
  const nowSec = Math.floor(Date.now() / 1000);
  for (const overrides of [
    { aud: "https://other.example.workers.dev" }, { aud: `${ORIGIN}/` }, { kid: "k2" }, { kid: "toString" }, { kid: 1 },
    { iss: "cloud-deploy-kit" }, { role: "admin" }, { exp: nowSec - 1 }, { exp: nowSec + 400 }, { iat: nowSec + 120 }, { iat: "1" },
  ]) {
    assert.equal(await read(await sign(overrides)), null, JSON.stringify(overrides));
  }
  const token = await sign();
  for (const bad of [`${token}.extra`, "ed1..", "ed1.a.b", `${token.slice(0, -4)}AAAA`, token.replace("ed1.", "ed2.")]) {
    assert.equal(await read(bad), null);
  }
  // The deployed key did not sign this token, and the shared secret cannot vouch for it either.
  assert.equal(await read(token, { VERIFY_SESSION_SECRET: VERIFY_SECRET }, BROKER_READONLY_KEYS), null);
  const res = await worker.fetch(new Request(`${ORIGIN}/api/desk/pilot/status`, { headers: { Cookie: `__readonly_verify=${token}` } }), testEnv(), {});
  assert.equal(res.status, 401);
});

test("deployed broker keys are valid Ed25519 public keys", async () => {
  for (const key of Object.values(BROKER_READONLY_KEYS)) {
    const imported = await crypto.subtle.importKey("raw", base64UrlDecodeBytes(key), "Ed25519", false, ["verify"]);
    assert.equal(imported.type, "public");
  }
});

test("invalid, expired, future-iat, wrong-aud, excessive-ttl, or bad-sig tokens are rejected", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const env = { VERIFY_SESSION_SECRET: VERIFY_SECRET };

  const badTokens = [
    await makeReadonlyCookie({ exp: nowSec - 10 }),
    await makeReadonlyCookie({ iat: nowSec + 120, exp: nowSec + 420 }),
    await makeReadonlyCookie({ iat: nowSec, exp: nowSec + 1200 }),
    await makeReadonlyCookie({ aud: "https://other.example.workers.dev" }),
    await makeReadonlyCookie({ iss: "other-issuer" }),
    await makeReadonlyCookie({}, "wrong-signing-secret-32-chars!!"),
  ];

  const validRaw = await makeReadonlyCookie();
  badTokens.push(`${validRaw}.extra`);

  for (const cookie of badTokens) {
    const req = new Request(`${ORIGIN}/api/accounts`, { headers: { Cookie: cookie } });
    assert.equal(await readSession(req, env), null);
  }

  const validCookie = await makeReadonlyCookie();
  const missingSecretReq = new Request(`${ORIGIN}/api/accounts`, { headers: { Cookie: validCookie } });
  assert.equal(await readSession(missingSecretReq, {}), null);
});

test("worker rejects admin and non-admin POST routes carrying __readonly_verify with HTTP 403", async () => {
  const cookie = await makeReadonlyCookie();
  const env = testEnv();
  const cases = [
    { path: "/api/admin/kv-directory", pattern: /admin required/i },
    { path: "/api/switch", pattern: /readonly/i },
    { path: "/api/ux1/draft", pattern: /readonly/i },
    { path: "/api/account-diagnosis", pattern: /readonly/i },
    { path: "/api/desk/readbacks", pattern: /readonly/i },
  ];

  for (const entry of cases) {
    const req = new Request(`${ORIGIN}${entry.path}`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: "{}",
    });
    const res = await worker.fetch(req, env, {});
    assert.equal(res.status, 403, `${entry.path} expected 403, got ${res.status}`);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.match(String(body.error || ""), entry.pattern);
  }
});

test("worker rejects admin-only GET routes under __readonly_verify with HTTP 403", async () => {
  const cookie = await makeReadonlyCookie();
  const env = testEnv();
  const adminGetRoutes = [
    ...new Set([
      ...PUBLIC_ROUTES.filter((r) => r.id.startsWith("/api/admin/") && r.effects?.GET).map((r) => r.id),
      "/api/binance-private-scope",
      "/api/risk-profiles",
    ]),
  ];
  assert.ok(adminGetRoutes.includes("/api/admin/kv-directory"));
  for (const path of adminGetRoutes) {
    const req = new Request(`${ORIGIN}${path}`, { headers: { Cookie: cookie } });
    const res = await worker.fetch(req, env, {});
    assert.equal(res.status, 403, `GET ${path} expected 403, got ${res.status}`);
  }
});

test("the pilot status is the one admin read open to __readonly_verify", async () => {
  const cookie = await makeReadonlyCookie();
  const env = testEnv();
  const send = (path, headers, method = "GET") => worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers }), env, {});
  const read = await send("/api/desk/pilot/status", { Cookie: cookie });
  assert.equal(read.status, 200);
  assert.deepEqual((await read.json()).services, { paper: null, live: null });
  assert.equal((await send("/api/desk/pilot/status", {})).status, 401);
  const session = await (await send("/api/session", { Cookie: cookie })).json();
  assert.equal(session.admin, false);
  assert.equal(session.readonly_verify, true);
  assert.ok(!("readonly_verify" in await (await send("/api/session", {})).json()));

  const auth = who => createDeskAuth({ readSession: async () => who, requireSameOrigin: () => {} });
  const request = method => new Request(`${ORIGIN}/api/desk/pilot/status`, { method });
  const verifier = { allowed: true, admin: false, readonlyVerify: true };
  const denied = error => error instanceof DeskError && error.message === "admin_required";
  await assert.rejects(auth({ allowed: true, admin: false, readonlyVerify: false })(request("GET"), env, { admin: true, readonlyVerify: true }), denied);
  await assert.rejects(auth(verifier)(request("GET"), env, { admin: true }), denied);
  await assert.rejects(auth(verifier)(request("POST"), env, { admin: true, readonlyVerify: true }), denied);
  await assert.rejects(auth(verifier)(request("GET"), env, { admin: true, write: true, readonlyVerify: true }), denied);
});

test("createDeskAuth rejects non-admin write under __readonly_verify with readonly_verify_forbidden", async () => {
  const cookie = await makeReadonlyCookie();
  const env = testEnv();
  const deskAuth = createDeskAuth({ readSession, requireSameOrigin: () => {} });
  const req = new Request(`${ORIGIN}/api/desk/readbacks`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: ORIGIN },
    body: "{}",
  });
  await assert.rejects(
    deskAuth(req, env, { admin: false, write: true }),
    error => error instanceof DeskError && error.message === "readonly_verify_forbidden" && error.status === 403,
  );
  const res = deskErrorResponse(new DeskError("readonly_verify_forbidden", 403));
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.error, READONLY_VERIFY_MUTATION_ERROR);
});

test("every mutating POST route in PUBLIC_ROUTES fails closed under __readonly_verify", async () => {
  const cookie = await makeReadonlyCookie();
  const env = testEnv();
  const postRoutes = PUBLIC_ROUTES.filter(
    (route) => route.effects?.POST === "command" && route.id !== "/api/logout",
  );
  assert.ok(postRoutes.length > 0);

  for (const route of postRoutes) {
    for (const path of resolvePostPaths(route)) {
      const req = new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
        body: "{}",
      });
      const res = await worker.fetch(req, env, {});
      const machineOnly = path.startsWith("/api/internal/") || path.endsWith("/sync");
      if (machineOnly) {
        assert.ok(
          [401, 403, 404, 503].includes(res.status),
          `${route.id} (${path}) returned ${res.status} under __readonly_verify`,
        );
        const body = await res.json();
        assert.equal(body.ok, false);
      } else {
        assert.ok(
          res.status === 401 || res.status === 403,
          `${route.id} (${path}) returned ${res.status} under __readonly_verify; expected 401 or 403`,
        );
      }
    }
  }
});

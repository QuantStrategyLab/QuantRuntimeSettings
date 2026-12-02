import assert from "node:assert/strict";
import { base64UrlEncodeBytes, base64UrlEncodeJson, parseCookies } from "../web/strategy-switch-console/application/auth/cookies.js";
import { hmac, makeSession, readSession } from "../web/strategy-switch-console/application/auth/session.js";
import { startLogin, finishLogin } from "../web/strategy-switch-console/application/auth/login.js";

// 1. Malformed percent-encoded cookies never crash request handling.
const parsed = parseCookies("good=hello%20world; broken=%E0%A4%A; other=1");
assert.equal(parsed.good, "hello world");
assert.equal(parsed.other, "1");
assert.equal("broken" in parsed, false);
assert.deepEqual(parseCookies(null), {});

// 2. Valid session round-trip succeeds and preserves login/admin/allowed flags.
const secret = "synthetic-session-secret-for-test-only";
const authEnv = {
  SESSION_SECRET: secret,
  ALLOWED_GITHUB_LOGINS: "synthetic-user",
  STRATEGY_SWITCH_ADMIN_LOGINS: "synthetic-user",
};
const validToken = await makeSession("synthetic-user", ["example-org"], authEnv);
const validReq = new Request("https://console.example.test/api/session", {
  headers: { Cookie: `qsl_switch_session=${validToken}` },
});
const resolved = await readSession(validReq, authEnv);
assert.ok(resolved);
assert.equal(resolved.login, "synthetic-user");
assert.deepEqual(resolved.orgs, ["example-org"]);
assert.equal(resolved.allowed, true);
assert.equal(resolved.admin, true);

// 3. Tampered signature, expired session, and signed non-JSON payload all fail closed.
const [validPayload, validSig] = validToken.split(".", 2);
const wrongSig = `${validSig.slice(0, -1)}${validSig.endsWith("A") ? "B" : "A"}`;
const wrongSigReq = new Request("https://console.example.test/api/session", {
  headers: { Cookie: `qsl_switch_session=${validPayload}.${wrongSig}` },
});
assert.equal(await readSession(wrongSigReq, authEnv), null);

const expiredPayload = base64UrlEncodeJson({
  login: "synthetic-user",
  orgs: ["example-org"],
  exp: Math.floor(Date.now() / 1000) - 60,
});
const expiredSig = await hmac(expiredPayload, secret);
const expiredReq = new Request("https://console.example.test/api/session", {
  headers: { Cookie: `qsl_switch_session=${expiredPayload}.${expiredSig}` },
});
assert.equal(await readSession(expiredReq, authEnv), null);

// Non-integer exp (string or float) must also fail closed under Number.isSafeInteger.
for (const badExp of ["9999999999", Math.floor(Date.now() / 1000) + 60.5]) {
  const badExpPayload = base64UrlEncodeJson({ login: "synthetic-user", orgs: ["example-org"], exp: badExp });
  const badExpSig = await hmac(badExpPayload, secret);
  const badExpReq = new Request("https://console.example.test/api/session", {
    headers: { Cookie: `qsl_switch_session=${badExpPayload}.${badExpSig}` },
  });
  assert.equal(await readSession(badExpReq, authEnv), null);
}

const nonJsonPayload = base64UrlEncodeBytes(new TextEncoder().encode("not-valid-json{"));
const nonJsonSig = await hmac(nonJsonPayload, secret);
const nonJsonReq = new Request("https://console.example.test/api/session", {
  headers: { Cookie: `qsl_switch_session=${nonJsonPayload}.${nonJsonSig}` },
});
assert.equal(await readSession(nonJsonReq, authEnv), null);

const badPayloadReq = new Request("https://console.example.test/api/session", {
  headers: { Cookie: `qsl_switch_session=!!!invalid!!!.${validSig}` },
});
assert.equal(await readSession(badPayloadReq, authEnv), null);

const badCookieReq = new Request("https://console.example.test/api/session", {
  headers: { Cookie: "junk=%ZZ; qsl_switch_session=not-a-token" },
});
assert.equal(await readSession(badCookieReq, authEnv), null);

// 4. Missing or partial OAuth secrets fail closed on BOTH /login and /callback with HTML 503.
for (const partialEnv of [
  {},
  { GITHUB_CLIENT_ID: "synthetic-client-id" },
  { GITHUB_CLIENT_ID: "synthetic-client-id", GITHUB_CLIENT_SECRET: "synthetic-client-secret" },
  { GITHUB_CLIENT_ID: "synthetic-client-id", SESSION_SECRET: secret },
]) {
  const startMissing = await startLogin(new Request("https://console.example.test/login"), partialEnv);
  assert.equal(startMissing.status, 503);
  assert.match(startMissing.headers.get("Content-Type") || "", /^text\/html/i);
  const startBody = await startMissing.text();
  assert.doesNotMatch(startBody, /GITHUB_CLIENT_ID|GITHUB_CLIENT_SECRET|SESSION_SECRET/);

  const finishMissing = await finishLogin(new Request("https://console.example.test/callback?code=x&state=y"), partialEnv);
  assert.equal(finishMissing.status, 503);
  assert.match(finishMissing.headers.get("Content-Type") || "", /^text\/html/i);
  const finishBody = await finishMissing.text();
  assert.doesNotMatch(finishBody, /GITHUB_CLIENT_ID|GITHUB_CLIENT_SECRET|SESSION_SECRET/);
}

// 5. Non-GET requests to /login and /callback return 405.
const fullOAuthEnv = {
  GITHUB_CLIENT_ID: "synthetic-client-id",
  GITHUB_CLIENT_SECRET: "synthetic-client-secret",
  SESSION_SECRET: secret,
};
const postLogin = await startLogin(new Request("https://console.example.test/login", { method: "POST" }), fullOAuthEnv);
assert.equal(postLogin.status, 405);
assert.equal(postLogin.headers.get("Allow"), "GET");

const postCallback = await finishLogin(new Request("https://console.example.test/callback", { method: "POST" }), fullOAuthEnv);
assert.equal(postCallback.status, 405);
assert.equal(postCallback.headers.get("Allow"), "GET");

// 5b. Happy-path GET /login redirects to GitHub authorize and sets OAuth state cookie.
const okLogin = await startLogin(new Request("https://console.example.test/login"), fullOAuthEnv);
assert.equal(okLogin.status, 302);
const loc = okLogin.headers.get("Location") || "";
assert.match(loc, /^https:\/\/github\.com\/login\/oauth\/authorize\?/);
assert.match(loc, /client_id=synthetic-client-id/);
assert.match(okLogin.headers.get("Set-Cookie") || "", /qsl_switch_oauth_state=/);

// 5c. Missing or mismatched OAuth state cookie fails closed with 400 (CSRF guard).
const noStateRes = await finishLogin(new Request("https://console.example.test/callback?code=synthetic-code&state=expected"), fullOAuthEnv);
assert.equal(noStateRes.status, 400);
const wrongStateRes = await finishLogin(
  new Request("https://console.example.test/callback?code=synthetic-code&state=expected", {
    headers: { Cookie: "qsl_switch_oauth_state=different" },
  }),
  fullOAuthEnv,
);
assert.equal(wrongStateRes.status, 400);

// 6. Non-JSON GitHub upstream responses during /callback fail closed with 502 instead of throwing.
const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => new Response("<html>Bad Gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } });
  const badTokenRes = await finishLogin(
    new Request("https://console.example.test/callback?code=synthetic-code&state=synthetic-state", {
      headers: { Cookie: "qsl_switch_oauth_state=synthetic-state" },
    }),
    fullOAuthEnv,
  );
  assert.equal(badTokenRes.status, 502);

  let callCount = 0;
  globalThis.fetch = async () => {
    callCount += 1;
    if (callCount === 1) {
      return new Response(JSON.stringify({ access_token: "synthetic-token" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("<html>Upstream Error</html>", { status: 502, headers: { "Content-Type": "text/html" } });
  };
  const badUserRes = await finishLogin(
    new Request("https://console.example.test/callback?code=synthetic-code&state=synthetic-state", {
      headers: { Cookie: "qsl_switch_oauth_state=synthetic-state" },
    }),
    fullOAuthEnv,
  );
  assert.equal(badUserRes.status, 502);

  // 7. Happy-path /callback sets signed session cookie and redirects to "/".
  let okStep = 0;
  globalThis.fetch = async () => {
    okStep += 1;
    if (okStep === 1) {
      return new Response(JSON.stringify({ access_token: "synthetic-token" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (okStep === 2) {
      return new Response(JSON.stringify({ login: "synthetic-user" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify([{ login: "example-org" }]), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const okCallback = await finishLogin(
    new Request("https://console.example.test/callback?code=synthetic-code&state=synthetic-state", {
      headers: { Cookie: "qsl_switch_oauth_state=synthetic-state" },
    }),
    { ...fullOAuthEnv, ALLOWED_GITHUB_LOGINS: "synthetic-user" },
  );
  assert.equal(okCallback.status, 302);
  assert.equal(okCallback.headers.get("Location"), "/");
  const sessionCookie = okCallback.headers.get("Set-Cookie") || "";
  assert.match(sessionCookie, /qsl_switch_session=/);
  assert.match(sessionCookie, /HttpOnly/i);
  assert.match(sessionCookie, /Secure/i);
  assert.match(sessionCookie, /SameSite=Lax/i);

  // 8. Non-JSON org response fails closed (denies org-only principal instead of throwing 500).
  let orgStep = 0;
  globalThis.fetch = async () => {
    orgStep += 1;
    if (orgStep === 1) {
      return new Response(JSON.stringify({ access_token: "synthetic-token" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (orgStep === 2) {
      return new Response(JSON.stringify({ login: "org-only-user" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("<html>Bad Proxy</html>", { status: 200, headers: { "Content-Type": "text/html" } });
  };
  const badOrgCallback = await finishLogin(
    new Request("https://console.example.test/callback?code=synthetic-code&state=synthetic-state", {
      headers: { Cookie: "qsl_switch_oauth_state=synthetic-state" },
    }),
    { ...fullOAuthEnv, ALLOWED_GITHUB_ORGS: "example-org" },
  );
  assert.equal(badOrgCallback.status, 403);
} finally {
  globalThis.fetch = originalFetch;
}

console.log("auth_login_and_cookie_hardening_validation: OK");

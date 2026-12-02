import assert from "node:assert/strict";
import { parseCookies } from "../web/strategy-switch-console/application/auth/cookies.js";
import { makeSession, readSession } from "../web/strategy-switch-console/application/auth/session.js";
import { startLogin, finishLogin } from "../web/strategy-switch-console/application/auth/login.js";

// 1. Malformed percent-encoded cookies never crash request handling.
const parsed = parseCookies("good=hello%20world; broken=%E0%A4%A; other=1");
assert.equal(parsed.good, "hello world");
assert.equal(parsed.other, "1");
assert.equal("broken" in parsed, false);

// 2. Malformed session payload fails closed to null without throwing.
const secret = "synthetic-session-secret-for-test-only";
const validToken = await makeSession("synthetic-user", ["example-org"], { SESSION_SECRET: secret });
const badPayloadReq = new Request("https://console.example.test/api/session", {
  headers: { Cookie: `qsl_switch_session=!!!invalid!!!.${validToken.split(".")[1]}` },
});
assert.equal(await readSession(badPayloadReq, { SESSION_SECRET: secret }), null);

const badCookieReq = new Request("https://console.example.test/api/session", {
  headers: { Cookie: "junk=%ZZ; qsl_switch_session=not-a-token" },
});
assert.equal(await readSession(badCookieReq, { SESSION_SECRET: secret }), null);

// 3. Missing OAuth secrets return clean HTML 503 without leaking env var names.
const startMissing = await startLogin(new Request("https://console.example.test/login"), {});
assert.equal(startMissing.status, 503);
assert.match(startMissing.headers.get("Content-Type") || "", /^text\/html/i);
const startBody = await startMissing.text();
assert.doesNotMatch(startBody, /GITHUB_CLIENT_ID/);

const finishMissing = await finishLogin(new Request("https://console.example.test/callback?code=x&state=y"), {});
assert.equal(finishMissing.status, 503);
assert.match(finishMissing.headers.get("Content-Type") || "", /^text\/html/i);
const finishBody = await finishMissing.text();
assert.doesNotMatch(finishBody, /GITHUB_CLIENT_SECRET|SESSION_SECRET/);

// 4. Non-GET requests to /login and /callback return 405.
const postLogin = await startLogin(new Request("https://console.example.test/login", { method: "POST" }), {
  GITHUB_CLIENT_ID: "synthetic-client-id",
});
assert.equal(postLogin.status, 405);
assert.equal(postLogin.headers.get("Allow"), "GET");

const postCallback = await finishLogin(new Request("https://console.example.test/callback", { method: "POST" }), {
  GITHUB_CLIENT_ID: "synthetic-client-id",
  GITHUB_CLIENT_SECRET: "synthetic-client-secret",
  SESSION_SECRET: secret,
});
assert.equal(postCallback.status, 405);
assert.equal(postCallback.headers.get("Allow"), "GET");

console.log("auth_login_and_cookie_hardening_validation: OK");

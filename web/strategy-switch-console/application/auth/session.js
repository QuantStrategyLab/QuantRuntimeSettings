import { HttpError } from "../http_error.js";
import {
  SESSION_COOKIE,
  READONLY_VERIFY_COOKIE,
  READONLY_VERIFY_MAX_TTL_SECONDS,
  SESSION_TTL_SECONDS,
  AUTH_CONFIG_KEY,
} from "./constants.js";
import { BROKER_READONLY_PREFIX, readBrokerReadonlyClaims } from "./broker_session.js";
import { parseCookies, base64UrlEncodeJson, base64UrlEncodeBytes, base64UrlDecode } from "./cookies.js";
import { loadAuthConfig, isAllowedPrincipal, isAdminPrincipal } from "./principals.js";
import { normalizeOrgList, uniqueStrings } from "./identity_lists.js";

export async function makeSession(login, orgs, env) {
  const payload = base64UrlEncodeJson({
    login,
    orgs: uniqueStrings(orgs),
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  });
  const signature = await hmac(payload, env.SESSION_SECRET);
  return `${payload}.${signature}`;
}

function timingSafeEqualStrings(candidate, expected) {
  const right = String(expected || "");
  const left = String(candidate || "");
  let diff = left.length ^ right.length;
  for (let i = 0; i < right.length; i += 1) {
    diff |= (left.charCodeAt(i) || 0) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

export async function readPrimarySession(request, env) {
  if (!env.SESSION_SECRET) return null;
  const cookies = parseCookies(request.headers.get("Cookie") || "");
  const token = cookies[SESSION_COOKIE];
  if (!token || !token.includes(".")) return null;
  const [payload, signature] = token.split(".", 2);
  if (!payload || !signature) return null;
  const expected = await hmac(payload, env.SESSION_SECRET);
  if (!timingSafeEqualStrings(signature, expected)) return null;
  let session;
  try {
    session = JSON.parse(base64UrlDecode(payload));
  } catch {
    return null;
  }
  if (!session || typeof session !== "object" || Array.isArray(session) || !Number.isSafeInteger(session.exp) || session.exp < Math.floor(Date.now() / 1000)) return null;
  const login = String(session.login || "").toLowerCase();
  const orgs = normalizeOrgList(session.orgs || [], "session.orgs");
  const authConfig = await loadAuthConfig(env);
  const admin = isAdminPrincipal(login, orgs, authConfig);
  return { login, orgs, allowed: isAllowedPrincipal(login, orgs, authConfig), admin, readonlyVerify: false };
}

function readonlyVerifyIdentity() {
  return { login: "readonly-verify", orgs: [], allowed: true, admin: false, readonlyVerify: true };
}

export async function readReadonlyVerifySession(request, env, brokerKeys = undefined) {
  const token = parseCookies(request.headers.get("Cookie") || "")[READONLY_VERIFY_COOKIE];
  if (!token) return null;
  // Agents get a session from the broker. The deploy checks still sign with the shared secret.
  if (token.startsWith(BROKER_READONLY_PREFIX)) {
    const claims = await readBrokerReadonlyClaims(token, new URL(request.url).origin, brokerKeys);
    return claims ? readonlyVerifyIdentity() : null;
  }
  const secret = String(env?.VERIFY_SESSION_SECRET || "").trim();
  if (secret.length < 16) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadPart, signature] = parts;
  if (!payloadPart || !signature) return null;
  const expected = await hmac(payloadPart, secret);
  if (!timingSafeEqualStrings(signature, expected)) return null;
  let payload;
  try {
    payload = JSON.parse(base64UrlDecode(payloadPart));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (payload.iss !== "cloud-deploy-kit" || payload.role !== "readonly_verify") return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const iatSec = payload.iat;
  const expSec = payload.exp;
  if (!Number.isSafeInteger(iatSec) || !Number.isSafeInteger(expSec)) return null;
  if (expSec <= nowSec || iatSec > nowSec + 60 || expSec - iatSec <= 0 || expSec - iatSec > READONLY_VERIFY_MAX_TTL_SECONDS) {
    return null;
  }
  const tokenAud = String(payload.aud || "").trim().replace(/\/+$/, "");
  if (!tokenAud) return null;
  const requestOrigin = new URL(request.url).origin.replace(/\/+$/, "");
  if (tokenAud !== requestOrigin) {
    return null;
  }
  return readonlyVerifyIdentity();
}

export const READONLY_VERIFY_MUTATION_ERROR = "readonly verify session cannot mutate state";

export function isReadonlyVerifyMutation(request, session) {
  return Boolean(session?.readonlyVerify) && request.method !== "GET" && request.method !== "HEAD";
}

export async function readSession(request, env) {
  const primary = await readPrimarySession(request, env);
  if (primary) return primary;
  return await readReadonlyVerifySession(request, env);
}
export async function hmac(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return base64UrlEncodeBytes(new Uint8Array(signature));
}

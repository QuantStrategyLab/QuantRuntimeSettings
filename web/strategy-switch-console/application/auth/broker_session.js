// Read-only sessions signed by the AgentOps broker. The console holds only the
// public key, so it can check a session but never create one.
import { base64UrlDecodeBytes } from "./cookies.js";

// Raw Ed25519 public keys by key id. They are not secret.
export const BROKER_READONLY_KEYS = Object.freeze({ k1: "lI0X2ZBagKBPqFRhTLLk5F1yBxRkYXXhFhSMN0_-JZA" });
export const BROKER_READONLY_PREFIX = "ed1.";
const TOKEN_PATTERN = /^ed1\.([A-Za-z0-9_-]{1,1024})\.([A-Za-z0-9_-]{86})$/;
const MAX_TTL_SECONDS = 300;

/** Claims of a valid broker session for this origin, otherwise null. */
export async function readBrokerReadonlyClaims(token, origin, keys = BROKER_READONLY_KEYS) {
  const parts = TOKEN_PATTERN.exec(token);
  if (!parts) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecodeBytes(parts[1])));
    if (typeof claims?.kid !== "string" || !Object.hasOwn(keys, claims.kid)) return null;
    const key = await crypto.subtle.importKey("raw", base64UrlDecodeBytes(keys[claims.kid]), { name: "Ed25519" }, false, ["verify"]);
    const signed = new TextEncoder().encode(`${BROKER_READONLY_PREFIX}${parts[1]}`);
    if (!(await crypto.subtle.verify("Ed25519", key, base64UrlDecodeBytes(parts[2]), signed))) return null;
    const { iss, role, aud, iat, exp } = claims;
    const now = Math.floor(Date.now() / 1000);
    if (iss !== "agentops-broker" || role !== "readonly_verify" || aud !== origin) return null;
    if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) return null;
    if (iat > now + 60 || exp <= now || exp <= iat || exp - iat > MAX_TTL_SECONDS) return null;
    return claims;
  } catch {
    return null;
  }
}

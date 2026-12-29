export function assertExactFields(value, fields, fieldName) {
  if (!value || Array.isArray(value) || typeof value !== "object") {
    throw new Error(`${fieldName} must be an object`);
  }
  const actual = Object.keys(value).sort();
  const expected = [...fields].sort();
  if (actual.length !== expected.length || actual.some((item, index) => item !== expected[index])) {
    throw new Error(`${fieldName} has invalid fields`);
  }
  return value;
}

export function assertRequiredAndOptionalFields(value, requiredFields, optionalFields, fieldName) {
  if (!value || Array.isArray(value) || typeof value !== "object") {
    throw new Error(`${fieldName} must be an object`);
  }
  const allowed = new Set([...requiredFields, ...optionalFields]);
  const actual = Object.keys(value);
  if (
    requiredFields.some((field) => !Object.prototype.hasOwnProperty.call(value, field))
    || actual.some((field) => !allowed.has(field))
  ) {
    throw new Error(`${fieldName} has invalid fields`);
  }
  return value;
}

export function normalizeResearchTaskIdentity(value, fieldName) {
  const text = String(value || "").trim();
  if (!/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(text)) {
    throw new Error(`${fieldName} must be a stable identity`);
  }
  return text;
}

export function normalizeResearchTaskDigest(value, fieldName, nullable = false) {
  if ((value === null || value === undefined || value === "") && nullable) return null;
  const text = String(value || "").trim();
  if (!/^[0-9a-f]{64}$/.test(text)) throw new Error(`${fieldName} must be a lowercase SHA-256`);
  return text;
}

export function normalizeResearchTaskRevision(value, fieldName) {
  const text = String(value || "").trim();
  if (!/^[0-9a-f]{40}$/.test(text)) throw new Error(`${fieldName} must be a 40-character revision`);
  return text;
}

export function normalizeResearchTaskTimestamp(value, fieldName) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text) || Number.isNaN(Date.parse(text))) {
    throw new Error(`${fieldName} must be a UTC timestamp`);
  }
  return text;
}

export function canonicalResearchTaskJson(value) {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("research task must use finite JSON values");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalResearchTaskJson).join(",")}]`;
  if (!value || typeof value !== "object") throw new Error("research task must use JSON values");
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalResearchTaskJson(value[key])}`).join(",")}}`;
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function normalizeResearchTaskRepository(value, fieldName) {
  const text = String(value || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(text)) {
    throw new Error(`${fieldName} is invalid`);
  }
  return text;
}

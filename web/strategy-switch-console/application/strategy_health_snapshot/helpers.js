import { uniqueStrings } from "../auth/identity_lists.js";
import { cleanIsoTimestamp } from "../schema_validators.js";

// Shared by the source-snapshot normalizers (adaptive selection, execution evidence,
// runtime target lifecycle, research task).
export function normalizeStrategyHealthTimestamp(value, fieldName, nullable = false) {
  return cleanIsoTimestamp(value, fieldName, {
    nullable,
    emptyAsNull: nullable,
    maxLength: 64,
  });
}

export function normalizeStrategyHealthErrors(value) {
  if (!Array.isArray(value)) return [];
  return uniqueStrings(value.slice(0, 20).filter((item) => /^[a-z][a-z0-9_.-]{0,63}$/.test(String(item || ""))));
}

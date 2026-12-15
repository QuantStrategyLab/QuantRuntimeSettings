import { en, type DeskKey } from "./en.ts";

export type { DeskKey };
export type DeskParams = Record<string, string | number>;
export type DeskTranslate = (key: DeskKey, params?: DeskParams) => string;

/** Fills {name} placeholders; an unknown placeholder stays visible rather than vanishing. */
export function deskTranslate(key: DeskKey, params: DeskParams = {}): string {
  const template: string = en[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

/**
 * Live payloads carry display text, so it is shown verbatim. Synthetic fixtures carry a copy
 * key instead, which is translated here; a real server string is never mistaken for a key.
 */
export function deskText(value: string): string {
  return Object.prototype.hasOwnProperty.call(en, value) ? en[value as DeskKey] : value;
}

const READ_REASONS = new Set(["never_read", "read_failed", "kv_daily_limit", "source_unavailable", "identity_unverified", "not_supported", "insufficient_history"]);

/** Reason codes from newer backends fall back to a generic label instead of a raw code. */
export function readReasonKey(reason: string): DeskKey {
  return (READ_REASONS.has(reason) ? `read.reason.${reason}` : "read.reason.other") as DeskKey;
}

import type { Language } from "../../lib/prefs";
import { zh, type DeskKey } from "./zh-CN.ts";
import { en } from "./en.ts";

export type { DeskKey };
export type DeskParams = Record<string, string | number>;
export type DeskTranslate = (key: DeskKey, params?: DeskParams) => string;

export const DESK_MESSAGES: Record<Language, Record<DeskKey, string>> = { zh, en };

/** Fills {name} placeholders; an unknown placeholder stays visible rather than vanishing. */
export function deskTranslate(language: Language, key: DeskKey, params: DeskParams = {}): string {
  const template = DESK_MESSAGES[language][key] ?? DESK_MESSAGES.zh[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

export function deskTranslator(language: Language): DeskTranslate {
  return (key, params) => deskTranslate(language, key, params);
}

/**
 * A stored choice wins; with no stored choice the UI is English whatever the browser
 * language says (an explicit ?lang= override is applied separately by DeskApp).
 */
export function resolveDeskLanguage(stored: string | null, _browserLanguages: readonly string[] = []): Language {
  return stored === "zh" || stored === "zh-CN" ? "zh" : "en";
}

/**
 * Live payloads carry display text, so it is shown verbatim. Synthetic fixtures carry a copy
 * key instead, which is translated here; that keeps the mock pages bilingual without letting a
 * real server string be mistaken for a key.
 */
export function deskText(language: Language, value: string): string {
  return Object.prototype.hasOwnProperty.call(DESK_MESSAGES[language], value) ? DESK_MESSAGES[language][value as DeskKey] : value;
}

const READ_REASONS = new Set(["never_read", "read_failed", "source_unavailable", "identity_unverified", "not_supported", "insufficient_history"]);

/** Reason codes from newer backends fall back to a generic label instead of a raw code. */
export function readReasonKey(reason: string): DeskKey {
  return (READ_REASONS.has(reason) ? `read.reason.${reason}` : "read.reason.other") as DeskKey;
}

import { displayName } from "../../../display_names.js";

const LOCALE = "en";

export function accountName(alias: string | null | undefined, platform?: string | null, fallback = ""): string {
  return displayName("accounts", alias || "", LOCALE, displayName("account_aliases", alias || "", LOCALE, fallback || alias || ""), platform || "");
}
export function strategyName(profile: string, fallback = ""): string {
  return displayName("strategies", profile, LOCALE, fallback || "Unnamed strategy");
}
export function laneName(lane: string): string { return displayName("lanes", lane, LOCALE, "Unknown"); }

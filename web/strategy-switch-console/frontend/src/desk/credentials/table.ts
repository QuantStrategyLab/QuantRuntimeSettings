/**
 * The Credentials table model: urgency ordering.
 *
 * Ordering is "most urgent first" and never hides an item: credentials with a
 * readable expiry sort by the instant they expire (earliest first), then the ones
 * that could not be read, then the ones the platform says never expire. The sort is
 * stable, so items that tie keep the backend's order.
 */
import type { CredentialItem } from "../contract/types";

export type UrgencyGroup = "known" | "unreadable" | "none";

export interface UrgencyKey {
  group: UrgencyGroup;
  /** Expiry instant in ms for a readable expiry; null otherwise. */
  at: number | null;
}

export function urgencyKey(item: CredentialItem): UrgencyKey {
  if (item.expiry.status === "none") return { group: "none", at: null };
  if (item.expiry.status === "unknown") return { group: "unreadable", at: null };
  const at = Date.parse(item.expiry.at);
  // An expiry that claims to be known but carries no usable instant is unreadable, not distant.
  return Number.isFinite(at) ? { group: "known", at } : { group: "unreadable", at: null };
}

const GROUP_ORDER: Record<UrgencyGroup, number> = { known: 0, unreadable: 1, "none": 2 };

/** Stable most-urgent-first sort; the input array is never mutated. */
export function sortCredentials(items: readonly CredentialItem[]): CredentialItem[] {
  return items
    .map((item, index) => ({ item, index, key: urgencyKey(item) }))
    .sort((left, right) => {
      const group = GROUP_ORDER[left.key.group] - GROUP_ORDER[right.key.group];
      if (group !== 0) return group;
      if (left.key.at !== null && right.key.at !== null && left.key.at !== right.key.at) return left.key.at - right.key.at;
      return left.index - right.index;
    })
    .map(entry => entry.item);
}

/** Signed whole days between the read instant and expiry: 0 or negative is expired; null when either instant cannot be parsed. */
export function signedDaysLeft(at: string, readAt: string): number | null {
  const expiry = Date.parse(at);
  const read = Date.parse(readAt);
  if (!Number.isFinite(expiry) || !Number.isFinite(read)) return null;
  return Math.floor((expiry - read) / 86_400_000);
}

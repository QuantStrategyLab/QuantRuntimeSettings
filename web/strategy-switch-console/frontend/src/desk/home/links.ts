/** Where a to-do item leads, and which addresses from the server may become links. */
import type { NeedsYouItem } from "../contract/types";
import { parseRoute } from "../router.ts";

/** Only an https: URL becomes an external button; anything else (javascript:, data:, http:) renders none. */
export function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** Only a relative same-origin path (leading `/`, never `//` or backslashes) becomes an internal route link. */
export function safeInternalRoute(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\/(?![/\\])[^\s"'<>\\]*$/.test(trimmed)) return null;
  try {
    return new URL(trimmed, "https://same-origin.invalid").origin === "https://same-origin.invalid" ? trimmed : null;
  } catch {
    return null;
  }
}

/** The decision an item's own link names. The item id is an alert id and never stands in for it. */
export function decisionIdOf(item: Pick<NeedsYouItem, "kind" | "action">): string | null {
  if (item.kind !== "decision_pending") return null;
  const route = item.action.route;
  const { focus, decision } = parseRoute("", route.includes("?") ? route.slice(route.indexOf("?")) : "");
  return focus === "todo" ? decision : null;
}

/** The place in this console where an item is handled, or null when there is none. */
export type TodoPlace = { kind: "credentials" } | { kind: "account"; target: string } | null;

export function todoPlace(item: Pick<NeedsYouItem, "target_id" | "action">, book: readonly { target_id: string }[]): TodoPlace {
  if (item.action.route.includes("credential")) return { kind: "credentials" };
  return item.target_id && book.some(row => row.target_id === item.target_id) ? { kind: "account", target: item.target_id } : null;
}

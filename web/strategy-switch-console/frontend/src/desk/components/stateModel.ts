/**
 * Pure state helpers shared by the desk's loading / empty / error / freshness blocks.
 * Kept out of the React file so the timeout and freshness rules are testable without a DOM.
 */
import { formatAge } from "../format.ts";
import type { DeskKey } from "../i18n/index.ts";
import type { N1Ribbon } from "../contract/n1";

export type FreshnessChipState =
  | { kind: "loading" }
  | { kind: "failed"; source?: "pilot" }
  | { kind: "read"; data_status: "ready" | "stale" | "unavailable"; age_seconds: number | null };

export interface FreshnessView {
  key: DeskKey;
  tone: "ok" | "muted" | "unknown";
  age: string | null;
}

/**
 * The top-bar freshness chip never prints a number when the age is unknown, and a
 * stale or unavailable read never borrows the "fresh" wording.
 */
export function freshnessView(state: FreshnessChipState): FreshnessView {
  if (state.kind === "loading") return { key: "states.freshness.loading", tone: "muted", age: null };
  if (state.kind === "failed") return { key: "states.freshness.failed", tone: "unknown", age: null };
  const age = formatAge(state.age_seconds);
  if (state.data_status === "unavailable") return { key: "states.freshness.unavailable", tone: "unknown", age: null };
  if (state.data_status === "stale") {
    return { key: age ? "states.freshness.stale" : "states.freshness.stale_no_age", tone: "unknown", age };
  }
  return { key: "states.freshness.ready", tone: "ok", age };
}

/** Skeleton loading becomes "read failed" after this long without an answer. */
export const READ_TIMEOUT_MS = 10_000;

export function readTimedOut(startedAtMs: number, nowMs: number, timeoutMs = READ_TIMEOUT_MS): boolean {
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(nowMs) || !Number.isFinite(timeoutMs)) return true;
  if (timeoutMs <= 0) return true;
  return nowMs - startedAtMs >= timeoutMs;
}

/**
 * Identity of one read attempt. A retry passes a fresh `startedAt`, so its
 * generation differs and an expired flag from the previous attempt cannot
 * suppress the new loading state.
 */
export function readGeneration(startedAtMs: number, timeoutMs = READ_TIMEOUT_MS): string {
  return `${startedAtMs}:${timeoutMs}`;
}

/** True only when the expired marker belongs to the read currently awaited. */
export function isReadExpired(expiredGeneration: string | null, generation: string): boolean {
  return expiredGeneration !== null && expiredGeneration === generation;
}

const FRESHNESS_RANK = { ready: 0, stale: 2, unavailable: 3 } as const;

/**
 * The status dot and its label follow the worst of every freshness read on the page (ribbon,
 * overview, accounts). A read still loading or failed is unknown (rank 1), never fresh, so the
 * dot is never green next to a block that says its data is not current. Among equally bad
 * stale reads the oldest wins, so the label names the longest gap. Staleness itself is decided
 * by the server (session-aware); the browser does not apply an age threshold of its own.
 */
export function worstFreshness(states: readonly FreshnessChipState[]): FreshnessChipState {
  const rank = (state: FreshnessChipState) => (state.kind === "read" ? FRESHNESS_RANK[state.data_status] : 1);
  const age = (state: FreshnessChipState) => (state.kind === "read" ? state.age_seconds ?? -1 : -1);
  let worst: FreshnessChipState = { kind: "read", data_status: "ready", age_seconds: null };
  let first = true;
  for (const state of states) {
    if (first || rank(state) > rank(worst) || (rank(state) === rank(worst) && age(state) > age(worst))) worst = state;
    first = false;
  }
  return worst;
}

/** Old console routes in mock items are mapped onto the desk hash routes. */
export function deskRoute(route: string): string {
  if (route.startsWith("#/desk")) return route;
  const [rawPath, query = ""] = route.replace(/^#?\/?/, "").split("?", 2);
  const page = ["overview", "accounts", "switch", "performance", "alerts", "logs"].includes(rawPath) ? rawPath : "overview";
  return `#/desk/${page}${query ? `?${query}` : ""}`;
}

/**
 * The upcoming run of a next-run read: null when the read is unknown or its `due_at` is not after `nowIso`.
 * A past or missing time is unknown, never "no run"; the top bar and the run drawer share this rule.
 */
export function upcomingRun(read: N1Ribbon["next_run"], nowIso: string) {
  const value = read.status === "unknown" ? null : read.value;
  return value && Date.parse(value.due_at) > Date.parse(nowIso) ? value : null;
}

/**
 * Freshness of the page's own reads (overview, accounts), as chip states, plus the refresh policy.
 * Pure, so the rules are testable without a DOM; the server decides what is stale (session-aware).
 */
import type { N1Accounts, N1Overview, N1Ribbon } from "../contract/n1";
import type { Freshness } from "../contract/types";
import type { FreshnessChipState } from "../components/stateModel.ts";
import { worstFreshness } from "../components/stateModel.ts";
import type { DeskResult } from "../api/endpoints.ts";
import type { Loadable } from "../components/useDeskLoad.ts";
import { isPlatformRetired } from "../../../../platform_adapters.js";

const read = (freshness: Freshness): FreshnessChipState => ({ kind: "read", ...freshness });

function loadState<T>(load: Loadable<DeskResult<T>>, pick: (data: T) => FreshnessChipState): FreshnessChipState {
  if (load.state === "loading") return { kind: "loading" };
  if (load.state === "failed") return { kind: "failed" };
  return pick(load.result.data);
}

export function overviewFreshness(load: Loadable<DeskResult<N1Overview>>): FreshnessChipState {
  return loadState(load, data => read(data.freshness));
}

/**
 * Ribbon freshness for the page-level dot and refresh banner. When every account is paused
 * (`tape.coverage.total === 0`) and no read error occurred, an empty run tape carries no
 * observation instant (`time_basis_unavailable`) by design and must not degrade a healthy
 * overview/accounts read into a false "Some data on this page is not current" banner.
 */
export function effectiveRibbonFreshness(
  load: { state: "loading" } | { state: "failed" } | { state: "ready"; result: DeskResult<N1Ribbon> },
): FreshnessChipState {
  if (load.state === "loading") return { kind: "loading" };
  if (load.state === "failed") return { kind: "failed" };
  const data = load.result.data;
  const tape = data.tape;
  const idleNoScheduled = data.freshness.data_status === "unavailable"
    && tape.coverage.total === 0
    && (tape.status === "known" || (tape.status === "unknown" && tape.reason === "time_basis_unavailable"));
  if (idleNoScheduled) return { kind: "read", data_status: "ready", age_seconds: null };
  return read(data.freshness);
}

/** The worst active broker: one stale or unavailable active broker makes the accounts block not current. */
export function brokersFreshness(data: N1Accounts): FreshnessChipState {
  if (data.brokers.status === "unknown") return { kind: "failed" };
  const activeBrokers = data.brokers.value.filter(broker => !isPlatformRetired(broker.platform));
  return worstFreshness(activeBrokers.map(broker => read(broker.data_freshness)));
}

export function accountsFreshness(load: Loadable<DeskResult<N1Accounts>>, overview?: Loadable<DeskResult<N1Overview>>): FreshnessChipState {
  const data = overview?.state === "ready" ? overview.result.data : null;
  if (!data || data.book.status === "unknown") return loadState(load, brokersFreshness);
  const rows = data.book.value.filter(row => !isPlatformRetired(row.platform));
  const pausedByPlatform = new Map<string, { total: number; paused: number }>();
  for (const row of rows) {
    const entry = pausedByPlatform.get(row.platform) ?? { total: 0, paused: 0 };
    entry.total += 1;
    if (row.observation_role === "paused" || row.observation_role === "archived") entry.paused += 1;
    pausedByPlatform.set(row.platform, entry);
  }
  const quietPlatforms = new Set<string>((data.dormant ?? []).map(group => group.platform));
  for (const [platform, counts] of pausedByPlatform) {
    if (counts.total > 0 && counts.paused === counts.total) quietPlatforms.add(platform);
  }
  if (!quietPlatforms.size) return loadState(load, brokersFreshness);
  // The inventory endpoint includes dormant or paused siblings in its per-broker clock.
  const monitoredRows = rows.filter(row => row.observation_role !== "paused" && row.observation_role !== "archived");
  const missing = monitoredRows.some(row => row.nav.status === "unknown");
  return loadState(load, accounts => {
    if (accounts.brokers.status === "unknown") return { kind: "failed" };
    if (missing) return read({ data_status: "unavailable", age_seconds: null });
    const unaffected = accounts.brokers.value.filter(
      broker => !isPlatformRetired(broker.platform) && !quietPlatforms.has(broker.platform),
    );
    return worstFreshness([read(data.freshness), ...unaffected.map(broker => read(broker.data_freshness))]);
  });
}

/** The freshness a block shows as "data as of": null while loading, failed, or unknown-by-source. */
export function readFreshness(state: FreshnessChipState): Freshness | null {
  return state.kind === "read" ? { data_status: state.data_status, age_seconds: state.age_seconds } : null;
}

/** The tab became visible again: reload unless the data was loaded moments ago. */
export const VISIBLE_REFRESH_MIN_GAP_MS = 30_000;
export function shouldRefreshOnVisible(lastLoadedMs: number, nowMs: number, minGapMs = VISIBLE_REFRESH_MIN_GAP_MS): boolean {
  if (!Number.isFinite(lastLoadedMs) || !Number.isFinite(nowMs)) return true;
  return nowMs - lastLoadedMs >= minGapMs;
}

/** Prompt to refresh while any freshness read says the data is not current. Unknown reads are not a prompt. */
export function needsRefreshPrompt(state: FreshnessChipState): boolean {
  return state.kind === "read" && state.data_status !== "ready";
}

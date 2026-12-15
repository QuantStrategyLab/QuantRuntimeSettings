import { useEffect, useRef } from "react";
import type { FreshnessChipState } from "../components/stateModel.ts";

/**
 * Keeps the page's reads in step with the shell: reports their freshness upward (for the status
 * dot) and reloads all of them whenever the shell bumps `refreshToken` (tab visible again, or the
 * owner pressed Refresh). The first token value is the initial load, so it reloads nothing.
 */
export function useHomeSync({ reloads, refreshToken, reads, onFreshness }: {
  reloads: readonly (() => void)[];
  refreshToken: number;
  reads: readonly FreshnessChipState[];
  onFreshness?: (reads: readonly FreshnessChipState[]) => void;
}): void {
  const seenToken = useRef(refreshToken);
  const reloadsRef = useRef(reloads);
  reloadsRef.current = reloads;
  useEffect(() => {
    if (seenToken.current === refreshToken) return;
    seenToken.current = refreshToken;
    for (const reload of reloadsRef.current) reload();
  }, [refreshToken]);

  const key = JSON.stringify(reads);
  useEffect(() => { onFreshness?.(reads); }, [key, onFreshness]);
}

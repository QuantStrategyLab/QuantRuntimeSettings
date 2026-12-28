import { useCallback, useEffect, useRef, useState } from "react";
import { HttpError } from "../../api/client.ts";
import { DeskContractError } from "../api/endpoints.ts";

export type Loadable<T> =
  | { state: "loading"; startedAt: number }
  | { state: "failed"; kind: "contract" | "other" | "kv_daily_limit" }
  /** `reloading`: this answer stays on screen while a newer one is on its way. */
  | { state: "ready"; result: T; reloading?: boolean };

/**
 * One desk read with a retry epoch. Only the latest request commits, so a slow
 * earlier response can never replace a newer one. A reload keeps the answer on screen,
 * so open details and half-typed forms survive it; a failed reload replaces it with the
 * failure. `startedAt` lets the skeleton become "read failed" after its timeout.
 */
export function useDeskLoad<T>(loader: () => Promise<T>, deps: readonly unknown[]): { load: Loadable<T>; reload: () => void } {
  const [load, setLoad] = useState<Loadable<T>>(() => ({ state: "loading", startedAt: Date.now() }));
  const [epoch, setEpoch] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const seenEpoch = useRef(epoch);

  useEffect(() => {
    let alive = true;
    const reload = seenEpoch.current !== epoch;
    seenEpoch.current = epoch;
    setLoad(previous => reload && previous.state === "ready" ? { ...previous, reloading: true } : { state: "loading", startedAt: Date.now() });
    loaderRef.current().then(
      result => { if (alive) setLoad({ state: "ready", result }); },
      error => {
        const kind = error instanceof HttpError && error.message === "kv_daily_limit"
          ? "kv_daily_limit" : error instanceof DeskContractError ? "contract" : "other";
        if (alive) setLoad({ state: "failed", kind });
      },
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, epoch]);

  const reload = useCallback(() => setEpoch(value => value + 1), []);
  return { load, reload };
}

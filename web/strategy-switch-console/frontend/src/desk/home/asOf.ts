import type { Freshness } from "../contract/types";
import { formatAge, formatZonedTime, zoneLabel } from "../format.ts";

/** One block's data time: the instant its data was observed, how old that is, and whether it is current. */
export interface AsOf {
  at: string | null;
  ageSeconds: number | null;
  status: Freshness["data_status"];
}

/** The observation instant, from an explicit stamp or from `now - age`; null when neither is known. */
export function asOfFrom(freshness: Freshness, nowIso: string | undefined, observedAt: string | null = null): AsOf {
  const stamp = observedAt ?? (freshness.age_seconds !== null && nowIso && Number.isFinite(Date.parse(nowIso))
    ? new Date(Date.parse(nowIso) - freshness.age_seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z")
    : null);
  return { at: stamp, ageSeconds: freshness.age_seconds, status: freshness.data_status };
}

/** "Data as of Nov 2, 14:26 ET · 6 min ago"; an unknown time is said, never guessed. */
export function asOfText(asOf: AsOf, timeZone?: string): string {
  const when = asOf.at ? formatZonedTime(asOf.at, timeZone) : null;
  if (!when) return "Data time unknown";
  const age = formatAge(asOf.ageSeconds);
  return `Data as of ${when} ${zoneLabel(timeZone)}${age ? ` · ${age} ago` : ""}`;
}

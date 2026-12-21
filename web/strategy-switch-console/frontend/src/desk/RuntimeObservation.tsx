import type { N1BookRow } from "./contract/n1";

/** Nothing to report: the account is paused and no trading runtime is expected to be observed. */
export function isPausedWithoutRuntime(row: N1BookRow): boolean {
  return (row.observation_role === "paused" || row.observation_role === "archived")
    && row.desired_state !== "dormant" && row.observed_state === "unknown";
}

export function RuntimeObservation({ row }: { row: N1BookRow }) {
  const { desired_state, observed_state, observed_reason } = row;
  if (!observed_state) return null;
  if (observed_state === "no_runtime") return <small>Dormant · No runtime · Observation not applicable</small>;
  if (isPausedWithoutRuntime(row)) {
    return <small>Paused · No active trading runtime</small>;
  }
  const issue = observed_state === "drift" || observed_state === "unknown";
  return (
    <small>
      Desired {desired_state ?? "unset"} · Observed{" "}
      <span className={issue ? "mrd-v5warn" : undefined}>
        {issue ? observed_state.toUpperCase() : observed_state.replaceAll("_", " ")}
        {observed_reason ? " · " + observed_reason.replaceAll("_", " ") : ""}
      </span>
      {desired_state === "dormant" && issue ? " · Stop unconfirmed" : ""}
    </small>
  );
}

import type { N1BookRow } from "./contract/n1";

export function RuntimeObservation({ row }: { row: N1BookRow }) {
  const { desired_state, observed_state, observed_reason, observation_role } = row;
  if (!observed_state) return null;
  if (observed_state === "no_runtime") return <small>Dormant · No runtime · Observation not applicable</small>;
  if (
    (observation_role === "paused" || observation_role === "archived")
    && desired_state !== "dormant"
    && observed_state === "unknown"
  ) {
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

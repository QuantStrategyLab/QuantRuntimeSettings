import { asOfText, type AsOf } from "./asOf.ts";

/** The single "data as of" line of a block. A stale block also gets a banner in front of it. */
export function AsOfLine({ asOf, timeZone, className = "mrd-v5asof" }: { asOf: AsOf; timeZone?: string; className?: string }) {
  const stale = asOf.status !== "ready";
  return (
    <>
      {stale ? (
        <p className="mrd-v5stale" role="status" data-stale-banner="true">
          {asOf.status === "unavailable" ? "Data is unavailable" : "Data is not current"}
        </p>
      ) : null}
      <p className={className} data-asof={asOf.status}>{asOfText(asOf, timeZone)}</p>
    </>
  );
}

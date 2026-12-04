import type { DeskTranslate } from "../i18n/index.ts";

/**
 * Hero coverage badge: the number of accounts a total actually includes, over the
 * number the read says are eligible. An unknown denominator stays "?", never 0.
 */
export function CoverageBadge({ included, total, t }: {
  included: number;
  total: number | string;
  t: DeskTranslate;
}) {
  return (
    <span className="mrd-ov-coverage-badge" data-coverage={String(total)} role="status">
      {t("overview.coverage.badge", { included, total: String(total) })}
    </span>
  );
}

/**
 * Return-period tiles that a read cannot support are not rendered as four empty
 * "—" tiles. They are folded into this one compact, labelled capability note.
 */
export function CapabilityStrip({ periods, t }: { periods: readonly string[]; t: DeskTranslate }) {
  if (periods.length === 0) return null;
  return (
    <p className="mrd-ov-capability" data-capability="unsupported" role="status">
      {t("overview.capability.folded", { periods: periods.join(t("overview.capability.separator")) })}
    </p>
  );
}

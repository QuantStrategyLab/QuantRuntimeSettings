import type { DeskTranslate } from "../i18n/index.ts";
import { deskHash } from "../router.ts";
import { AsOfLine } from "./AsOf.tsx";
import type { AsOf } from "./asOf.ts";
import { sampleLabel } from "./model.ts";
import { accountsTotal, moneyText, wholeDigits, type AccountLine } from "./portfolioModel.ts";

/** The value of every real account, traded or not. What is missing is said next to the number. */
export function Total({ t, lines, base, unread, sample, hidden, asOf, timeZone }: {
  t: DeskTranslate;
  lines: readonly AccountLine[];
  base: string;
  /** The account list itself could not be read. */
  unread: boolean;
  sample: boolean;
  hidden: boolean;
  asOf: AsOf;
  timeZone?: string;
}) {
  const { total, count, missing } = accountsTotal(lines);
  return (
    <section className="mrd-total" aria-labelledby="desk-total" data-stale={asOf.status !== "ready" ? "true" : undefined}>
      <h2 id="desk-total">{t("total.title")}</h2>
      {sample ? <p className="mrd-v5sample" data-sample="true">{sampleLabel()}</p> : null}
      {total === null ? (
        <p className="mrd-total-none" data-unknown={unread || count > 0 ? "true" : undefined}>{t(unread ? "total.unread" : count ? "total.empty" : "total.none")}</p>
      ) : <p className="mrd-total-value">{moneyText(total, base, { hidden, digits: wholeDigits(total) })}</p>}
      {count > 0 ? (
        <p className="mrd-total-sub">
          <span>{count === 1 ? t("total.count_one") : t("total.count", { count })}</span>
          <a href={deskHash("accounts")}>{t("total.open")}</a>
        </p>
      ) : null}
      {missing > 0 && total !== null ? <p className="mrd-v5warn" role="status">{missing === 1 ? t("total.missing_one") : t("total.missing", { count: missing })}</p> : null}
      {total === null ? null : <AsOfLine asOf={asOf} timeZone={timeZone} />}
    </section>
  );
}

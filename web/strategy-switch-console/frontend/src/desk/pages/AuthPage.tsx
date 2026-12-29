import type { DeskTranslate } from "../i18n/index.ts";

export type AuthKind = "unauthorized" | "forbidden" | "contract" | "error";

/**
 * Signed out, not allowed, contract mismatch or read failure. The text about access is about the current sign-in,
 * never a broker account: the two are different things here.
 */
export function AuthPage({ kind, t, onRetry, onSignOut }: {
  kind: AuthKind;
  t: DeskTranslate;
  onRetry?: () => void;
  onSignOut?: () => void;
}) {
  const title = { unauthorized: t("access.title"), forbidden: t("access.denied_title"), contract: t("access.contract_title"), error: t("access.error_title") }[kind];
  const body = { unauthorized: t("access.body"), forbidden: t("access.denied"), contract: t("access.contract"), error: t("access.error") }[kind];
  const bullets = ({ unauthorized: t("access.login.list"), forbidden: t("access.forbidden.list"), contract: t("access.contract.list"), error: "" }[kind]).split("|").filter(Boolean);
  return (
    <section className="mrd-access" role="alert" data-auth={kind}>
      <h1>{title}</h1>
      <p>{body}</p>
      {bullets.length ? <ul>{bullets.map(bullet => <li key={bullet}>{bullet}</li>)}</ul> : null}
      {kind === "unauthorized" ? <a className="mrd-v5pill mrd-v5solid" href="/login">{t("access.login")}</a> : null}
      {kind === "forbidden" && onSignOut ? <button type="button" className="mrd-v5pill" data-action="sign-out" onClick={onSignOut}>{t("access.signout")}</button> : null}
      {(kind === "error" || kind === "contract") && onRetry ? <button type="button" className="mrd-v5pill mrd-v5solid" onClick={onRetry}>{t("access.retry")}</button> : null}
    </section>
  );
}

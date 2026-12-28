import { useState } from "react";
import type { CredentialItem } from "../contract/types";
import type { DeskTranslate } from "../i18n/index.ts";
import { formatZonedTime, resolveTimeZone } from "../format.ts";
import { platformLabel } from "../../../../platform_adapters.js";
import { signedDaysLeft, sortCredentials } from "../credentials/table.ts";
import { calendarState, renewalLine } from "./calendar.ts";
import { safeHttpsUrl, safeInternalRoute } from "./links.ts";
import { sampleLabel } from "./model.ts";
import { NativeCredentialRotation } from "./NativeCredentialRotation";

function describe(item: CredentialItem, readAt: string, t: DeskTranslate, format: (iso: string) => string) {
  const left = item.expiry.status === "known" ? signedDaysLeft(item.expiry.at, readAt) : null;
  const expired = item.phase === "expired" || (left !== null && left <= 0);
  const state = calendarState(item, t);
  const renewal = renewalLine(item, t, format);
  // An expired credential is never shown as OK, even if it is set to renew automatically.
  const autoOk = renewal?.tone === "ok" && !expired;
  const badge = state ? state.label : autoOk ? t("tokens.ok") : item.expiry.status === "none" ? t("tokens.never")
    : expired ? t("tokens.expired") : left === null ? t("tokens.unread") : left === 1 ? t("tokens.days_one") : t("tokens.days", { days: left });
  const tone = state ? (state.tone === "unknown" ? "unknown" : "ok") : autoOk || item.expiry.status === "none" ? "ok"
    : expired ? "block" : left === null ? "unknown" : left <= 30 ? "attn" : "ok";
  return { state, renewal, badge, tone, act: !renewal || renewal.manual || renewal.tone !== "ok" };
}

function Token({ item, readAt, format, onRotated, t }: { item: CredentialItem; readAt: string; format: (iso: string) => string; onRotated?: () => void; t: DeskTranslate }) {
  const [rotating, setRotating] = useState(false);
  const { state, renewal, badge, tone, act } = describe(item, readAt, t, format);
  const brokerUrl = act ? safeHttpsUrl(item.links?.broker_portal) : null;
  const secretUrl = act ? safeHttpsUrl(item.links?.secret_version) : null;
  const platform = platformLabel(item.platform);
  const kind = t(`tokens.kind.${item.kind}`);
  const rotate = act && item.rotation.supported && safeInternalRoute(item.rotation.route) !== null;
  return (
    <li data-credential-id={item.id}>
      <div className="mrd-row">
        <span className="mrd-row-main">
          <b>{item.label.toLowerCase().startsWith(platform.toLowerCase()) ? item.label : `${platform}: ${item.label}`}</b>
          <small>{item.expiry.status === "known" ? t("tokens.expires", { kind, date: format(item.expiry.at) }) : kind}</small>
          {state?.note ? <small>{state.note}</small> : null}
          {renewal ? <small className={renewal.tone === "error" ? "mrd-v5dn" : undefined}>{renewal.text}</small> : null}
        </span>
        <span className="mrd-tag" data-tone={tone}>{badge}</span>
      </div>
      {rotate || brokerUrl || secretUrl ? (
        <p className="mrd-acts">
          {rotate ? <button type="button" className="mrd-v5pill" aria-expanded={rotating} onClick={() => setRotating(!rotating)}>{t(rotating ? "tokens.close" : "tokens.update")}</button> : null}
          {brokerUrl ? <a className="mrd-v5pill" href={brokerUrl} target="_blank" rel="noopener noreferrer">{t("tokens.broker")}</a> : null}
          {secretUrl ? <a className="mrd-v5pill" href={secretUrl} target="_blank" rel="noopener noreferrer">{t("tokens.secret")}</a> : null}
        </p>
      ) : null}
      {rotating && rotate ? <NativeCredentialRotation onRotated={onRotated} /> : null}
    </li>
  );
}

/** Broker logins: what needs renewal is open, the rest folds. An unread list is never shown as "none". */
export function LoginTokens({ t, items, readAt, timeZone, unknown, sample, expanded, onRotated }: {
  t: DeskTranslate;
  items: readonly CredentialItem[];
  readAt: string;
  timeZone?: string;
  /** The credentials read failed or is not back. */
  unknown: boolean;
  sample: boolean;
  /** A link leads here, so the quiet tokens are open too. */
  expanded: boolean;
  onRotated?: () => void;
}) {
  const zone = resolveTimeZone(timeZone);
  const format = (iso: string) => formatZonedTime(iso, zone) ?? "—";
  const sorted = unknown ? [] : sortCredentials(items);
  const quiet = sorted.filter(item => describe(item, readAt, t, format).tone === "ok");
  const open = sorted.filter(item => !quiet.includes(item));
  const list = (rows: readonly CredentialItem[]) => <ul className="mrd-rows">{rows.map(item => <Token key={item.id} item={item} readAt={readAt} format={format} onRotated={onRotated} t={t} />)}</ul>;
  return (
    <section className="mrd-panel" id="desk-tokens" tabIndex={-1} aria-labelledby="desk-tokens-title">
      <div className="mrd-panel-head"><h2 id="desk-tokens-title">{t("tokens.title")}</h2></div>
      <p className="mrd-v5note">{t("tokens.note")}</p>
      {sample ? <p className="mrd-v5sample" data-sample="true">{sampleLabel()}</p> : null}
      {unknown ? <p className="mrd-v5unk" role="status" data-unknown="true">{t("tokens.unknown")}</p>
        : !items.length ? <p className="mrd-v5note">{t("tokens.none")}</p> : null}
      {open.length ? list(open) : null}
      {quiet.length ? (
        <details className="mrd-fold" open={expanded || undefined}>
          <summary>{quiet.length === 1 ? t("tokens.healthy_one") : t("tokens.healthy", { count: quiet.length })}</summary>
          {list(quiet)}
        </details>
      ) : null}
    </section>
  );
}

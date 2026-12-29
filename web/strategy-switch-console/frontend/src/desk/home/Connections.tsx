import { useState, type ReactNode } from "react";
import type { AlertDelivery, CredentialItem } from "../contract/types";
import type { DeskTranslate } from "../i18n/index.ts";
import { formatZonedTime, resolveTimeZone } from "../format.ts";
import { platformLabel } from "../../../../platform_adapters.js";
import { signedDaysLeft, sortCredentials } from "../credentials/table.ts";
import { calendarState, renewalLine } from "./calendar.ts";
import { safeHttpsUrl, safeInternalRoute } from "./links.ts";
import { Sample } from "./Loading";
import { NativeCredentialRotation } from "./NativeCredentialRotation";

type Shown = { badge: string | null; tone: "ok" | "attn" | "block" | "unknown" };

/** The expiry alone, in words. */
function expiryBadge(item: CredentialItem, left: number | null, expired: boolean, t: DeskTranslate): Shown {
  if (item.expiry.status === "none") return { badge: t("tokens.never"), tone: "ok" };
  if (expired) return { badge: t("tokens.expired"), tone: "block" };
  if (left === null) return { badge: t("tokens.unread"), tone: "unknown" };
  return { badge: left === 1 ? t("tokens.days_one") : t("tokens.days", { days: left }), tone: left <= 30 ? "attn" : "ok" };
}

function describe(item: CredentialItem, readAt: string, t: DeskTranslate, format: (iso: string) => string) {
  const left = item.expiry.status === "known" ? signedDaysLeft(item.expiry.at, readAt) : null;
  const expired = item.phase === "expired" || (left !== null && left <= 0);
  const state = calendarState(item, t);
  const renewal = renewalLine(item, t, format);
  // An expired credential is never shown as OK, even if it is set to renew automatically.
  const autoOk = renewal?.tone === "ok" && !expired;
  const shown: Shown = state ? { badge: state.label, tone: state.tone === "unknown" ? "unknown" : "ok" }
    : autoOk ? { badge: t("tokens.ok"), tone: "ok" } : expiryBadge(item, left, expired, t);
  return { state, renewal, ...shown, act: !renewal || renewal.manual || renewal.tone !== "ok" };
}

const loginName = (label: string, platform: string) => label.toLowerCase().startsWith(platform.toLowerCase()) ? label : `${platform}: ${label}`;

function LinkOut({ href, text }: { href: string | null; text: string }) {
  return href ? <a className="mrd-v5pill" href={href} target="_blank" rel="noopener noreferrer">{text}</a> : null;
}

function Token({ item, readAt, format, onRotated, t }: { item: CredentialItem; readAt: string; format: (iso: string) => string; onRotated?: () => void; t: DeskTranslate }) {
  const [rotating, setRotating] = useState(false);
  const { state, renewal, badge, tone, act } = describe(item, readAt, t, format);
  const links = act ? item.links : undefined;
  const brokerUrl = safeHttpsUrl(links?.broker_portal), secretUrl = safeHttpsUrl(links?.secret_version);
  const kind = t(`tokens.kind.${item.kind}`);
  const rotate = act && item.rotation.supported && safeInternalRoute(item.rotation.route) !== null;
  return (
    <li data-credential-id={item.id}>
      <div className="mrd-row">
        <b>{loginName(item.label, platformLabel(item.platform))}</b>
        <span data-tone={tone}>{badge}</span>
        <small>{item.expiry.status === "known" ? t("tokens.expires", { kind, date: format(item.expiry.at) }) : kind}{state?.note ? `. ${state.note}` : ""}</small>
        {renewal ? <small className={renewal.tone === "error" ? "mrd-warn" : undefined}>{renewal.text}</small> : null}
      </div>
      {rotate || brokerUrl || secretUrl ? (
        <div className="mrd-acts">
          {rotate ? <button type="button" className="mrd-v5pill" aria-expanded={rotating} onClick={() => setRotating(!rotating)}>{t(rotating ? "tokens.close" : "tokens.update")}</button> : null}
          <LinkOut href={brokerUrl} text={t("tokens.broker")} />
          <LinkOut href={secretUrl} text={t("tokens.secret")} />
        </div>
      ) : null}
      {rotating && rotate ? <NativeCredentialRotation onRotated={onRotated} /> : null}
    </li>
  );
}

/** The channel in one word: the last part of "Bot · Telegram". */
export const channelName = (delivery: AlertDelivery | null) => delivery?.channel?.name.split(" · ").at(-1) || null;

/** Whether messages reach the owner, from the record of the last one. */
function Messages({ delivery, format, t }: { delivery: AlertDelivery | null; format: (iso: string) => string; t: DeskTranslate }) {
  const last = delivery?.last_delivery;
  const tracked = delivery?.source?.read_status !== "not_connected";
  const failing = delivery?.channel.status.status === "known" && delivery.channel.status.value === "failing";
  const failed = failing || last?.outcome === "failed";
  const state = !delivery ? "unknown" : failed ? "failed" : !tracked ? "untracked" : last?.at ? "on" : "unknown";
  return (
    <li className="mrd-row" data-messages={state}>
      <b>{channelName(delivery) ?? t("messages.title")}</b>
      <span data-tone={state === "failed" ? "block" : undefined}>{t(`messages.${state}`)}</span>
      <small>{t("messages.note")}{last?.at ? ` ${t(last.outcome === "ok" ? "messages.last" : "messages.last_failed", { time: format(last.at) })}` : ""}</small>
    </li>
  );
}

/** Broker logins and messages: what needs renewal is open, the rest folds. An unread list is never shown as "none". */
export function Connections({ t, items, readAt, timeZone, unknown, sample, expanded, delivery, onRotated }: {
  t: DeskTranslate;
  items: readonly CredentialItem[];
  readAt: string;
  timeZone?: string;
  /** The credentials read failed or is not back. */
  unknown: boolean;
  sample: boolean;
  /** A link leads here, so the quiet logins are open too. */
  expanded: boolean;
  delivery: AlertDelivery | null;
  onRotated?: () => void;
}) {
  const zone = resolveTimeZone(timeZone);
  const format = (iso: string) => formatZonedTime(iso, zone) ?? "—";
  const sorted = unknown ? [] : sortCredentials(items);
  const quiet = sorted.filter(item => describe(item, readAt, t, format).tone === "ok");
  const open = sorted.filter(item => !quiet.includes(item));
  const rows = (list: readonly CredentialItem[]): ReactNode => list.map(item => <Token key={item.id} item={item} readAt={readAt} format={format} onRotated={onRotated} t={t} />);
  return (
    <section className="mrd-set" id="desk-tokens" tabIndex={-1} aria-labelledby="desk-tokens-title">
      <h2 id="desk-tokens-title">{t("tokens.title")}</h2>
      <div>
        {sample ? <Sample /> : null}
        <ul className="mrd-rows">
          {rows(open)}
          {open.length && !unknown ? null : (
            <li className="mrd-row"><b>{t("tokens.logins")}</b>
              {unknown ? <><span>{t("tokens.unread")}</span><small role="status" data-unknown="true">{t("tokens.unknown")}</small></>
                : items.length ? <><span>{t("tokens.ok")}</span><small>{t("tokens.note")}</small></> : <><span>{t("tokens.count_none")}</span><small>{t("tokens.none")}</small></>}
            </li>
          )}
          <Messages delivery={delivery} format={format} t={t} />
        </ul>
        {quiet.length ? (
          <details className="mrd-fold" open={expanded || undefined}>
            <summary>{quiet.length === 1 ? t("tokens.healthy_one") : t("tokens.healthy", { count: quiet.length })}</summary>
            <ul className="mrd-rows">{rows(quiet)}</ul>
          </details>
        ) : null}
      </div>
    </section>
  );
}

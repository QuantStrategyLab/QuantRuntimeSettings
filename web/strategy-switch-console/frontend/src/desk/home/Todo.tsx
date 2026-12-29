import { useState } from "react";
import type { N1Read } from "../contract/n1";
import type { NeedsYouItem } from "../contract/types";
import { readValue } from "../api/n1.ts";
import type { DeskTranslate } from "../i18n/index.ts";
import { deskHash } from "../router.ts";
import { decisionIdOf, todoPlace } from "./links.ts";
import { todoCopy } from "./todoCopy.ts";

/** A dormant account whose stored role still says "active": the one item that is settled right here. */
export const canSavePaused = (item: NeedsYouItem) => item.id.startsWith("dormant:") && item.target_id !== null
  && item.detail.toLowerCase().includes("stored role active");

export interface TodoProps {
  t: DeskTranslate;
  needs: N1Read<NeedsYouItem[]>;
  hidden: ReadonlySet<string>;
  onHide: (id: string) => void;
  book: readonly { target_id: string }[];
  /** Broker logins that need renewal and have no item of their own in `needs`. */
  dueTokens: number;
  /** The logins could not be read, so an empty list proves nothing about them. */
  tokensUnread?: boolean;
  /** The headline says already that not everything could be checked. */
  said?: boolean;
  /** The decision a link asks for. */
  decision: string | null;
  /** Clears a dormant account's stored active role; absent when nothing may be written. */
  onSavePaused?: (targetId: string) => Promise<void>;
}

/** How many entries the list shows; null when the read failed. */
export function todoCount({ needs, hidden, dueTokens }: Pick<TodoProps, "needs" | "hidden" | "dueTokens">): number | null {
  const items = readValue(needs);
  const extra = dueTokens ? 1 : 0;
  return items === null ? extra || null : items.filter(item => !hidden.has(item.id)).length + extra;
}

/** A failed or partial read is never "nothing to do". "not_supported" is permanent: decisions are asked for in Telegram. */
export const todoUnchecked = (needs: TodoProps["needs"], tokensUnread: boolean) => readValue(needs) === null || tokensUnread
  || (needs.status !== "known" && needs.coverage.reasons.some(reason => reason !== "not_supported"));

const SHOWN = 3;

function Item({ item, book, linked, onHide, onSavePaused, t }: Pick<TodoProps, "book" | "onHide" | "onSavePaused" | "t"> & { item: NeedsYouItem; linked: boolean }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const place = todoPlace(item, book);
  const copy = todoCopy(item, t);
  const settle = Boolean(onSavePaused) && canSavePaused(item);
  const savePaused = async () => {
    if (!onSavePaused || !item.target_id) return;
    setSaving(true);
    setError(null);
    try {
      await onSavePaused(item.target_id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };
  return (
    <li data-kind={item.kind} data-selected-decision={linked ? "true" : undefined}>
      <div>
        <h3>{copy.title}{item.severity === "critical" ? <span className="mrd-warn"> {t("todo.critical")}</span> : null}</h3>
        <p>{copy.detail}{settle ? ` ${t("todo.role_note")}` : place ? "" : ` ${t("todo.no_place")}`}</p>
        {error ? <p className="mrd-warn" role="alert">{t("todo.role_failed", { reason: error })}</p> : null}
        {copy.raw ? <details className="mrd-todo-raw"><summary>{t("todo.details")}</summary>{copy.raw.map(text => <p key={text}>{text}</p>)}</details> : null}
      </div>
      <div className="mrd-acts">
        {settle ? (
          <button type="button" className="mrd-v5pill mrd-v5solid" disabled={saving} onClick={() => void savePaused()}>{t(saving ? "todo.saving" : "todo.role_action")}</button>
        ) : place ? (
          <a className="mrd-v5pill mrd-v5solid" href={place.kind === "credentials" ? deskHash("settings", { focus: "tokens" }) : deskHash("accounts", { account: place.target })}>{t(place.kind === "credentials" ? "todo.renew" : "todo.review")}</a>
        ) : null}
        <button type="button" className="mrd-link" title={t("todo.hide_title")} onClick={() => onHide(item.id)}>{t("todo.hide")}</button>
      </div>
    </li>
  );
}

/** What waits for the owner, right below the headline. Nothing is drawn when nothing waits. */
export function Todo({ t, needs, hidden, onHide, book, dueTokens, tokensUnread = false, said = false, decision, onSavePaused }: TodoProps) {
  const read = readValue(needs);
  const linked = (item: NeedsYouItem) => decision !== null && (decisionIdOf(item) === decision || item.id === decision);
  // The linked item leads, then what is urgent, so neither is ever behind the fold.
  const rank = (item: NeedsYouItem) => Number(linked(item)) * 2 + Number(item.severity === "critical");
  const items = (read ?? []).filter(item => !hidden.has(item.id)).sort((a, b) => rank(b) - rank(a));
  const count = todoCount({ needs, hidden, dueTokens });
  const gone = decision !== null && read !== null && !items.some(linked);
  const incomplete = said || !todoUnchecked(needs, tokensUnread) ? null : t(read === null ? "todo.unknown" : count ? "todo.partial_more" : "todo.partial");
  const rows = [
    ...items.map(item => <Item key={item.id} item={item} linked={linked(item)} book={book} onHide={onHide} onSavePaused={onSavePaused} t={t} />),
    ...(dueTokens ? [(
      <li key="tokens" data-kind="tokens">
        <div><h3>{dueTokens === 1 ? t("todo.tokens_one") : t("todo.tokens", { count: dueTokens })}</h3><p>{t("todo.tokens_detail")}</p></div>
        <div className="mrd-acts"><a className="mrd-v5pill mrd-v5solid" href={deskHash("settings", { focus: "tokens" })}>{t("todo.renew")}</a></div>
      </li>
    )] : []),
  ];
  return (
    <section className="mrd-todo" id="desk-todo" tabIndex={-1} aria-label={t("todo.label")} data-count={count ?? "unknown"}>
      {gone ? <p className="mrd-small" role="status" data-decision-missing="true">{t("todo.missing", { id: decision })}</p> : null}
      {rows.length ? <ul>{rows.slice(0, SHOWN)}</ul> : null}
      {rows.length > SHOWN ? (
        <details className="mrd-fold"><summary>{t("todo.more", { count: rows.length - SHOWN })}</summary><ul>{rows.slice(SHOWN)}</ul></details>
      ) : null}
      {incomplete ? <p className="mrd-small" data-unknown="true">{incomplete}</p> : null}
    </section>
  );
}

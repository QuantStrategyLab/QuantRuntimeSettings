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
  /** Login tokens that need renewal and have no item of their own in `needs`. */
  dueTokens: number;
  /** The login tokens could not be read, so an empty list proves nothing about them. */
  tokensUnread?: boolean;
  /** A stop on file is not finished; it leads the list. */
  stopOpen: boolean;
  decision: string | null;
  /** The list starts open on a wide screen, or when a link leads here. */
  expanded: boolean;
  /** Clears a dormant account's stored active role; absent when nothing may be written. */
  onSavePaused?: (targetId: string) => Promise<void>;
}

/** How many entries the list shows; null when the read failed. */
export function todoCount({ needs, hidden, dueTokens, stopOpen }: Pick<TodoProps, "needs" | "hidden" | "dueTokens" | "stopOpen">): number | null {
  const items = readValue(needs);
  const extra = (dueTokens ? 1 : 0) + (stopOpen ? 1 : 0);
  return items === null ? extra || null : items.filter(item => !hidden.has(item.id)).length + extra;
}

export function Todo(props: TodoProps) {
  const { t, needs, hidden, onHide, book, dueTokens, tokensUnread = false, stopOpen, decision, expanded, onSavePaused } = props;
  const [toggled, setToggled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState<{ id: string | null; error: { id: string; reason: string } | null }>({ id: null, error: null });
  const read = readValue(needs);
  const linked = (item: NeedsYouItem) => decision !== null && (decisionIdOf(item) === decision || item.id === decision);
  const items = (read ?? []).filter(item => !hidden.has(item.id)).sort((a, b) => Number(linked(b)) - Number(linked(a)));
  const count = todoCount(props);
  const gone = decision !== null && read !== null && !items.some(linked);
  // A failed or partial read is never "nothing to do".
  // "not_supported" is permanent: decisions are asked for in Telegram and never listed here. It is no failed check.
  const missed = tokensUnread || (needs.status !== "known" && needs.coverage.reasons.some(reason => reason !== "not_supported"));
  const incomplete = read === null ? t("todo.unknown") : missed ? t(count ? "todo.partial_more" : "todo.partial") : null;
  const critical = items.some(item => item.severity === "critical");
  const open = toggled ?? (expanded || stopOpen || items.some(linked));

  const savePaused = async (item: NeedsYouItem) => {
    if (!onSavePaused || !item.target_id) return;
    setSaving({ id: item.id, error: null });
    try {
      await onSavePaused(item.target_id);
      setSaving({ id: null, error: null });
    } catch (error) {
      setSaving({ id: null, error: { id: item.id, reason: error instanceof Error ? error.message : String(error) } });
    }
  };

  return (
    <section className="mrd-todo" id="desk-todo" tabIndex={-1} data-count={count ?? "unknown"}>
      {gone ? <p className="mrd-v5note" role="status" data-decision-missing="true">{t("todo.missing", { id: decision })}</p> : null}
      {!count ? (
        <h2 className="mrd-todo-line" data-unknown={incomplete ? "true" : undefined}>{incomplete ?? t("todo.clear")}</h2>
      ) : (
        <details open={open} onToggle={event => { if (event.currentTarget.open !== open) setToggled(event.currentTarget.open); }}>
          <summary><h2>{count === 1 ? t("todo.one") : t("todo.many", { count })}</h2>{critical ? <span className="mrd-tag" data-tone="block">{t("todo.critical")}</span> : null}</summary>
          {incomplete ? <p className="mrd-v5note" data-unknown="true">{incomplete}</p> : null}
          <ul>
            {stopOpen ? (
              <li data-kind="stop">
                <div><b>{t("todo.stop_title")}</b><p>{t("todo.stop_detail")}</p></div>
                <p className="mrd-acts"><a className="mrd-v5pill mrd-v5solid" href={deskHash("overview", { focus: "controls" })}>{t("todo.stop_open")}</a></p>
              </li>
            ) : null}
            {items.map(item => {
              const place = todoPlace(item, book);
              const copy = todoCopy(item, t);
              const settle = Boolean(onSavePaused) && canSavePaused(item);
              const error = saving.error?.id === item.id ? saving.error.reason : null;
              return (
                <li key={item.id} data-kind={item.kind} data-selected-decision={linked(item) ? "true" : undefined}>
                  <div>
                    <b>{copy.title}</b>{item.severity === "critical" ? <span className="mrd-tag" data-tone="block">{t("todo.critical")}</span> : null}
                    <p>{copy.detail}</p>
                    {settle ? <p className="mrd-v5note">{t("todo.role_note")}</p> : !place ? <p className="mrd-v5note">{t("todo.no_place")}</p> : null}
                    {error ? <p className="mrd-v5dn" role="alert">{t("todo.role_failed", { reason: error })}</p> : null}
                    {copy.raw ? <details className="mrd-todo-raw"><summary>{t("todo.details")}</summary>{copy.raw.map(text => <p key={text}>{text}</p>)}</details> : null}
                  </div>
                  <p className="mrd-acts">
                    {settle ? (
                      <button type="button" className="mrd-v5pill mrd-v5solid" disabled={saving.id === item.id} onClick={() => void savePaused(item)}>{t(saving.id === item.id ? "todo.saving" : "todo.role_action")}</button>
                    ) : place ? (
                      <a className="mrd-v5pill mrd-v5solid" href={place.kind === "credentials" ? deskHash("accounts", { focus: "tokens" }) : deskHash("accounts", { account: place.target })}>{t("todo.review")}</a>
                    ) : null}
                    <button type="button" className="mrd-v5pill mrd-quiet" title={t("todo.hide_title")} onClick={() => onHide(item.id)}>{t("todo.hide")}</button>
                  </p>
                </li>
              );
            })}
            {dueTokens ? (
              <li data-kind="tokens">
                <div><b>{dueTokens === 1 ? t("todo.tokens_one") : t("todo.tokens", { count: dueTokens })}</b><p>{t("todo.tokens_detail")}</p></div>
                <p className="mrd-acts"><a className="mrd-v5pill mrd-v5solid" href={deskHash("accounts", { focus: "tokens" })}>{t("todo.review")}</a></p>
              </li>
            ) : null}
          </ul>
        </details>
      )}
    </section>
  );
}

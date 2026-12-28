/** Says in plain words what is wrong and what to do; the text as it was sent goes into the details. */
import type { NeedsYouItem } from "../contract/types";
import { deskText, type DeskTranslate } from "../i18n/index.ts";

const ON = ["runtime enabled", "dry run disabled", "execution job enabled", "scheduler enabled"];

export function todoCopy({ id, kind, title, detail }: NeedsYouItem, t: DeskTranslate): { title: string; detail: string; raw: string[] | null } {
  // A text key of the console is written for the reader already.
  if (deskText(title) !== title) return { title: deskText(title), detail: deskText(detail), raw: deskText(detail) === detail ? [detail] : null };
  const raw = [title, deskText(detail)];
  if (id.startsWith("dormant:")) {
    const text = detail.toLowerCase();
    const state = text.includes("stored role active") ? "role" : ON.some(reason => text.includes(reason)) ? "on" : "unclear";
    const label = title.includes(" · ") ? title.split(" · ")[0] : t("todo.dormant.label");
    return { title: t(`todo.dormant.${state}_title`, { label }), detail: t(`todo.dormant.${state}_detail`), raw };
  }
  return { title: t(`todo.need.${kind}.title`), detail: t(`todo.need.${kind}.detail`), raw };
}

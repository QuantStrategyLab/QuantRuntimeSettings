/**
 * Progressive-enhancement InfoTip ("i" toggletip) following Modern Web Guidance:
 * - Native `popover="hint"` + `interestfor` (hover/focus/long-press) + `popovertarget`
 *   with `popovertargetaction="toggle"` (click/tap/Enter open & dismiss).
 * - Explicit `role="tooltip"`, `aria-controls`, `aria-describedby`, and `aria-expanded` synced via `toggle`.
 * - Safari fallback: switches unsupported `popover="hint"` to `popover="auto"` scoped to this popover on `beforetoggle`.
 */
import { useEffect, useId, useRef, useState } from "react";

function supportsHintPopover(): boolean {
  if (typeof document === "undefined") return true;
  const probe = document.createElement("div");
  if (!("popover" in probe)) return false;
  try {
    (probe as HTMLElement & { popover: string }).popover = "hint";
  } catch {
    return false;
  }
  return (probe as HTMLElement & { popover: string }).popover === "hint";
}

export function InfoTip({ label, text }: { label: string; text: string }) {
  const rawId = useId();
  const id = `mrd-tip-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const popRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = popRef.current as (HTMLDivElement & { popover?: string }) | null;
    if (!el) return;
    const onToggle = (event: Event) => {
      const state = (event as Event & { newState?: string }).newState;
      setOpen(state === "open");
    };
    const needsFallback = "popover" in el && !supportsHintPopover();
    const onBeforeToggle = (event: Event) => {
      const newState = (event as Event & { newState?: string }).newState;
      if (newState === "open" && el.getAttribute("popover") === "hint") {
        el.popover = "auto";
      }
    };
    el.addEventListener("toggle", onToggle);
    if (needsFallback) el.addEventListener("beforetoggle", onBeforeToggle);
    return () => {
      el.removeEventListener("toggle", onToggle);
      if (needsFallback) el.removeEventListener("beforetoggle", onBeforeToggle);
    };
  }, []);

  const triggerAttrs = {
    interestfor: id,
    popoverTarget: id,
    popoverTargetAction: "toggle",
  } as Record<string, string>;

  const popAttrs = {
    popover: "hint",
  } as Record<string, string>;

  return (
    <span className="mrd-info-tip">
      <button
        type="button"
        className="mrd-info-btn"
        aria-label={label}
        aria-controls={id}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        {...triggerAttrs}
      >
        i
      </button>
      <div ref={popRef} id={id} role="tooltip" className="mrd-info-pop" {...popAttrs}>
        {text}
      </div>
    </span>
  );
}

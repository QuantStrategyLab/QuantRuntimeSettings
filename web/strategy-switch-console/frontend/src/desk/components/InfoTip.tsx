/**
 * Progressive-enhancement InfoTip ("i" toggletip) following Modern Web Guidance:
 * - Native `popover="hint"` + `interestfor` (hover/focus/long-press) + `popovertarget`
 *   with `popovertargetaction="show"` (click/tap/Enter).
 * - Explicit `role="tooltip"` and `aria-expanded` synced via the popover `toggle` event.
 * - Safari fallback: switches unsupported `popover="hint"` to `popover="auto"` in `beforetoggle`.
 */
import { useEffect, useId, useRef, useState } from "react";

let hintFallbackInstalled = false;

function ensureHintFallback(): void {
  if (hintFallbackInstalled || typeof document === "undefined") return;
  hintFallbackInstalled = true;
  const probe = document.createElement("div");
  if (!("popover" in probe)) return;
  try {
    (probe as HTMLElement & { popover: string }).popover = "hint";
  } catch {
    return;
  }
  if ((probe as HTMLElement & { popover: string }).popover !== "hint") {
    document.addEventListener("beforetoggle", (event: Event) => {
      const target = event.target as (HTMLElement & { popover?: string }) | null;
      const newState = (event as Event & { newState?: string }).newState;
      if (newState === "open" && target?.getAttribute("popover") === "hint" && target.id) {
        target.popover = "auto";
      }
    }, true);
  }
}

export function InfoTip({ label, text }: { label: string; text: string }) {
  const rawId = useId();
  const id = `mrd-tip-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const popRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    ensureHintFallback();
    const el = popRef.current;
    if (!el) return;
    const onToggle = (event: Event) => {
      const state = (event as Event & { newState?: string }).newState;
      setOpen(state === "open");
    };
    el.addEventListener("toggle", onToggle);
    return () => el.removeEventListener("toggle", onToggle);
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

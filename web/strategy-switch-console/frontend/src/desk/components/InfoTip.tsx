/**
 * Progressive-enhancement InfoTip ("i" toggletip) following Modern Web Guidance:
 * - Native `popover="hint"` + `interestfor` (hover/focus/long-press) + `popovertarget`
 *   with `popovertargetaction="toggle"` (click/tap/Enter open & dismiss).
 * - Explicit `role="tooltip"`, `aria-controls`, `aria-describedby`, and `aria-expanded` synced via `toggle`.
 * - Safari fallback: detects unsupported `popover="hint"` on mount and downgrades to `popover="auto"` immediately.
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
  // Per HTML spec, `popover` is an enumerated IDL attribute: engines without `"hint"`
  // reflect `"manual"` (the invalid-value default) instead of `"hint"`.
  return (probe as HTMLElement & { popover: string }).popover === "hint";
}

export function InfoTip({ label, text }: { label: string; text: string }) {
  const rawId = useId();
  const id = `mrd-tip-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const popRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [popoverMode, setPopoverMode] = useState<"hint" | "auto">("hint");

  useEffect(() => {
    const el = popRef.current as (HTMLDivElement & { popover?: string }) | null;
    if (!el) return;
    if ("popover" in el && !supportsHintPopover()) {
      setPopoverMode("auto");
    }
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
    popover: popoverMode,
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

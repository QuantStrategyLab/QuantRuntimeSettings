import type { Language } from "../../lib/prefs";
import { useEffect, useId, useRef, type ReactNode } from "react";

export function Drawer({ open, title, subtitle, onClose, children, footer, language }: {
  open: boolean;
  language: Language;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const titleId = useId();
  const closeLabel = language === "zh" ? "关闭" : "Close";
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open && typeof dialog.showModal === "function") dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // Ignore programmatic dialog.close() fired when switching from one drawer to another.
    const close = () => { if (openRef.current) onClose(); };
    dialog.addEventListener("close", close);
    return () => dialog.removeEventListener("close", close);
  }, [onClose]);
  return (
    <dialog ref={ref} className="mrd-v5drawer" aria-labelledby={titleId} aria-modal="true"
      onClick={event => {
        const dialog = ref.current;
        if (!dialog || event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
          dialog.close();
        }
      }}>
      <header className="mrd-v5drawer-head">
        <div>
          <h2 id={titleId}>{title}</h2>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
        <button type="button" className="mrd-v5x" onClick={() => ref.current?.close()} aria-label={closeLabel}>×</button>
      </header>
      <div className="mrd-v5drawer-body">{children}</div>
      {footer ? <footer className="mrd-v5drawer-foot">{footer}</footer> : null}
    </dialog>
  );
}

export function ConfirmDialog({ open, title, body, confirmLabel, cancelLabel, onConfirm, onCancel, confirmDisabled = false }: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  confirmDisabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open && typeof dialog.showModal === "function") dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    // Escape closes the native dialog; report it so the open state stays in sync.
    <dialog ref={ref} className="mrd-v5final" aria-modal="true" onClose={() => { if (open) onCancel(); }}>
      <h3>{title}</h3>
      <p>{body}</p>
      <div className="mrd-v5final-actions">
        <button type="button" className="mrd-v5pill" onClick={onCancel}>{cancelLabel}</button>
        <button type="button" className="mrd-v5pill mrd-v5solid" disabled={confirmDisabled} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </dialog>
  );
}

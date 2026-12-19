import { useEffect, useId, useRef, type ReactNode } from "react";

export function Drawer({ open, title, subtitle, onClose, children, footer }: {
  open: boolean;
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
  const closeLabel = "Close";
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

export function ConfirmDialog({ open, title, body, children, confirmLabel, cancelLabel, onConfirm, onCancel, confirmDisabled = false, confirmClass = "mrd-v5solid" }: {
  open: boolean;
  title: string;
  body: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  confirmDisabled?: boolean;
  /** Colour class of the confirm button: stop, resume and tier changes each have their own. */
  confirmClass?: "mrd-v5solid" | "mrd-v5act-stop" | "mrd-v5act-resume" | "mrd-v5act-tier";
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
    <dialog ref={ref} className="mrd-v5final" aria-label={title} aria-modal="true" onClose={() => { if (open) onCancel(); }}>
      <h3>{title}</h3>
      <p>{body}</p>
      {children}
      <div className="mrd-v5final-actions">
        <button type="button" className="mrd-v5pill" onClick={onCancel}>{cancelLabel}</button>
        <button type="button" className={`mrd-v5pill ${confirmClass}`} disabled={confirmDisabled} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </dialog>
  );
}

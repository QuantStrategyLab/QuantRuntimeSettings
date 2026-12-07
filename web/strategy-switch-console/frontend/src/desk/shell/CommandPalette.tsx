import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { DeskTranslate } from "../i18n/index.ts";

export interface CommandItem {
  id: string;
  label: string;
  keywords: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  t: DeskTranslate;
  items: readonly CommandItem[];
  onClose: () => void;
}

export function CommandPalette({ open, t, items, onClose }: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(item =>
      item.label.toLowerCase().includes(q) || item.keywords.toLowerCase().includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setQuery("");
      setActiveIndex(0);
      if (!dialog.open && typeof dialog.showModal === "function") {
        dialog.showModal();
      }
      inputRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const execute = (item: CommandItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filtered.length > 0) setActiveIndex(index => (index + 1) % filtered.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filtered.length > 0) setActiveIndex(index => (index - 1 + filtered.length) % filtered.length);
    } else if (event.key === "Enter" && filtered.length > 0) {
      event.preventDefault();
      execute(filtered[Math.min(activeIndex, filtered.length - 1)]);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="mrd-cmd"
      aria-label={t("cmd.title")}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onClick={event => {
        if (event.target === dialogRef.current) onClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="mrd-cmd-head">
        <input
          ref={inputRef}
          type="search"
          className="mrd-cmd-input"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={t("cmd.placeholder")}
          aria-label={t("cmd.placeholder")}
          autoComplete="off"
        />
        <kbd className="mrd-cmd-kbd">Esc</kbd>
      </div>
      <ul className="mrd-cmd-list" aria-label={t("cmd.title")}>
        {filtered.length === 0 ? (
          <li className="mrd-cmd-empty">{t("cmd.empty")}</li>
        ) : (
          filtered.map((item, index) => (
            <li key={item.id}>
              <button
                type="button"
                className="mrd-cmd-item"
                data-active={index === activeIndex ? "true" : undefined}
                aria-current={index === activeIndex ? "true" : undefined}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => execute(item)}
              >
                <span>{item.label}</span>
              </button>
            </li>
          ))
        )}
      </ul>
      <div className="mrd-cmd-foot">
        <span>{t("cmd.hint")}</span>
        <kbd className="mrd-cmd-kbd">⌘K / Ctrl+K</kbd>
      </div>
    </dialog>
  );
}

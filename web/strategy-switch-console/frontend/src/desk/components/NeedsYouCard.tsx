import type { CSSProperties } from "react";
import type { NeedsYouItem } from "../contract/types";
import type { DeskKey, DeskTranslate } from "../i18n/index.ts";
import { P } from "./deskStyles.ts";
import { deskRoute } from "./stateModel.ts";

const list: CSSProperties = { listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10 };
const item: CSSProperties = { display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto", alignItems: "center", gap: "4px 10px", padding: "8px 10px", borderRadius: 10, border: "1px solid var(--mrd-line)" };

export function NeedsYouCard({ items, t }: { items: readonly NeedsYouItem[]; t: DeskTranslate }) {
  return (
    <section className="mrd-card" style={P.column} aria-labelledby="mrd-needs-title" data-needs-count={items.length}>
      <span className="mrd-label" id="mrd-needs-title">{t("overview.needs.title")}</span>
      {items.length === 0 ? (
        <p style={P.muted}>{t("overview.needs.empty")}</p>
      ) : (
        <ul style={list}>
          {items.map(entry => (
            <li key={entry.id} className="mrd-need" style={item} data-need-kind={entry.kind} data-severity={entry.severity}>
              <span style={P.badge(entry.severity === "critical" ? "risk" : entry.severity === "warning" ? "warn" : "unknown")}>
                {t(`severity.${entry.severity}` as DeskKey)}
              </span>
              <b style={{ fontSize: 13, minWidth: 0, overflowWrap: "anywhere" }}>{t(entry.title as DeskKey)}</b>
              <a className="mrd-need-link" style={P.link} href={deskRoute(entry.action.route)}>{t(entry.action.label as DeskKey)}</a>
              <p className="mrd-need-detail" style={{ gridColumn: "2 / -1", margin: 0, color: "var(--mrd-ink-2)", fontSize: 12, overflowWrap: "anywhere" }}>{t(entry.detail as DeskKey)}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

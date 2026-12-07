import type { ReactNode } from "react";
import type { Language } from "../../lib/prefs";
import type { MockScenario } from "../api/mock.ts";
import type { FreshnessChipState } from "../components/stateModel.ts";
import type { Mode } from "../contract/types";
import type { N1Read } from "../contract/n1";
import type { DeskTranslate } from "../i18n/index.ts";
import { AuthPage } from "../pages/AuthPage";
import { TopBar, type GatewayChip, type NextRunRead, type ShellLock } from "./TopBar";

export interface DeskShellProps {
  t: DeskTranslate;
  language: Language;
  gateway: GatewayChip;
  alertCount?: number | null;
  alertUnknown?: boolean;
  mode?: N1Read<Mode> | null;
  nextRun?: NextRunRead | null;
  nowIso: string;
  timeZone?: string;
  mock: MockScenario | null;
  mockPartial?: boolean;
  freshness?: FreshnessChipState | null;
  lock?: ShellLock | null;
  userLogin?: string | null;
  masked?: boolean;
  approvals?: number | null;
  onToggleMask?: () => void;
  onSignOut?: () => void;
  onOpenApprovals?: () => void;
  onOpenRun?: () => void;
  onOpenSettings?: () => void;
  children: ReactNode;
}

/** One-page desk frame: only the v5 bar above the page; no dock, no page navigation. */
export function DeskShell(props: DeskShellProps) {
  const { lock, nextRun = null, children, ...bar } = props;
  return (
    <div className="mrd" data-page="home" data-access={lock ? "locked" : "open"}>
      <a className="mrd-skip-link" href="#mrd-main">{props.t("shell.skip_to_main")}</a>
      <div className="mrd-shell-bar mrd-v5shell">
        <div className="mrd-shell-bar-inner mrd-v5shell-inner">
          <TopBar {...bar} lock={lock} nextRun={lock ? null : nextRun} />
        </div>
      </div>
      <main className="mrd-main mrd-v5main" id="mrd-main" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}

/** Shown in the page area when the live session is not allowed or cannot be read. */
export function AccessCard({ t, kind, onRetry, onSignOut }: {
  t: DeskTranslate;
  kind: "login" | "denied" | "error";
  onRetry: () => void;
  onSignOut: () => void;
}) {
  return (
    <AuthPage
      kind={kind === "login" ? "unauthorized" : kind === "denied" ? "forbidden" : "error"}
      t={t}
      onRetry={onRetry}
      onSignOut={onSignOut}
    />
  );
}

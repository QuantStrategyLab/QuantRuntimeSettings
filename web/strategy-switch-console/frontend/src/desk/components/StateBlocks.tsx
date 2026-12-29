import { useEffect, useState } from "react";
import type { DeskTranslate } from "../i18n/index.ts";
import { isReadExpired, readGeneration, readTimedOut, READ_TIMEOUT_MS } from "./stateModel.ts";

export interface LoadingStateProps {
  t: DeskTranslate;
  /** Accessible label for the busy region. */
  label?: string;
  /** When the read started; after the timeout it becomes a read failure. */
  startedAt?: number;
  timeoutMs?: number;
  onRetry?: () => void;
}

/** A read under way never shows 0 or an old number. After the timeout it becomes an honest failure with a retry. */
export function LoadingState({ t, label, startedAt = Date.now(), timeoutMs = READ_TIMEOUT_MS, onRetry }: LoadingStateProps) {
  const generation = readGeneration(startedAt, timeoutMs);
  const [expiredGeneration, setExpiredGeneration] = useState<string | null>(() =>
    readTimedOut(startedAt, Date.now(), timeoutMs) ? generation : null,
  );
  const timedOut = isReadExpired(expiredGeneration, generation);

  useEffect(() => {
    if (timedOut) return;
    const remaining = Math.max(0, startedAt + timeoutMs - Date.now());
    const timer = window.setTimeout(() => setExpiredGeneration(generation), remaining);
    return () => window.clearTimeout(timer);
  }, [startedAt, timeoutMs, generation, timedOut]);

  if (timedOut) return <RecoverableErrorState t={t} message={t("states.read_failed_after")} onRetry={onRetry} />;
  return <section className="mrd-state" aria-busy="true" aria-label={label ?? t("states.loading")} data-state="loading"><p>{t("states.loading")}</p></section>;
}

export function RecoverableErrorState({ t, title, message, onRetry }: { t: DeskTranslate; title?: string; message?: string; onRetry?: () => void }) {
  return (
    <section className="mrd-state" data-state="error" role="alert">
      <p>{title ? <b>{title}. </b> : null}{message ?? t("states.error")}</p>
      {onRetry ? <p><button type="button" className="mrd-v5pill" onClick={onRetry}>{t("states.retry")}</button></p> : null}
    </section>
  );
}

import type { DeskTranslate } from "../i18n/index.ts";
import { LoadingState, RecoverableErrorState } from "../components/StateBlocks.tsx";
import { sampleLabel } from "./model.ts";

export function CaseLoading({ t, label, failed = false, contract = false, message, startedAt, onRetry }: {
  t: DeskTranslate;
  label: string;
  failed?: boolean;
  /** The server answered, but not in a shape this console accepts. */
  contract?: boolean;
  /** What this failure means for the reader; the general text without it. */
  message?: string;
  /** When this read started; without it every re-render would start the timeout again. */
  startedAt?: number;
  onRetry: () => void;
}) {
  if (contract) return <RecoverableErrorState t={t} title={t("states.contract_title")} message={t("states.contract")} onRetry={onRetry} />;
  if (failed) return <RecoverableErrorState t={t} message={message} onRetry={onRetry} />;
  return <LoadingState t={t} label={label} startedAt={startedAt} onRetry={onRetry} />;
}

/** Marks a block whose figures are samples. */
export const Sample = () => <p className="mrd-sample" data-sample="true">{sampleLabel()}</p>;

import type { DeskTranslate } from "../i18n/index.ts";
import { LoadingState, RecoverableErrorState } from "../components/StateBlocks.tsx";

export function CaseLoading({ t, label, failed = false, contract = false, onRetry }: {
  t: DeskTranslate;
  label: string;
  failed?: boolean;
  /** The server answered, but not in a shape this console accepts. */
  contract?: boolean;
  onRetry: () => void;
}) {
  if (contract) return <RecoverableErrorState t={t} title={t("states.contract_title")} message={t("states.contract")} onRetry={onRetry} />;
  if (failed) return <RecoverableErrorState t={t} onRetry={onRetry} />;
  return <LoadingState t={t} label={label} onRetry={onRetry} />;
}

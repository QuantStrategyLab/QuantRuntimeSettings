import type { DeskTranslate } from "../i18n/index.ts";
import { LoadingState, RecoverableErrorState } from "../components/StateBlocks.tsx";

export function CaseLoading({ t, label, failed = false, onRetry }: {
  t: DeskTranslate;
  label: string;
  failed?: boolean;
  onRetry: () => void;
}) {
  if (failed) return <RecoverableErrorState t={t} onRetry={onRetry} />;
  return <LoadingState t={t} label={label} onRetry={onRetry} />;
}

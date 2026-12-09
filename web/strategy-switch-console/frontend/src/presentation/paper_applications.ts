// LongBridge paper application readiness helpers.
import { applicationRetryAllowed } from "../operations.ts";

export function paperApplicationAccounts(application: { application_preparation?: { account_options?: Array<Record<string, unknown>> } } | null | undefined): Array<{ id: string; label: string }> {
  return (application?.application_preparation?.account_options || [])
    .filter(account => account?.platform === "longbridge" && account?.broker_environment === "paper" && typeof account.key === "string" && account.key.trim())
    .map(account => ({
      id: `${account.platform}:${account.key}`,
      label: typeof account.label === "string" && account.label.trim() ? account.label : String(account.key),
    }));
}

type PaperApplicationItem = {
  application?: Record<string, any> | null;
  application_preparation?: {
    preflight_status?: unknown;
    preview_request?: unknown;
    blocker_codes?: unknown;
    account_options?: Array<Record<string, unknown>>;
  };
} | null | undefined;

function paperApplicationBlocked(application: PaperApplicationItem): boolean {
  const blockers = application?.application_preparation?.blocker_codes;
  return Array.isArray(blockers) && blockers.length > 0;
}

export function paperApplicationReady(application: PaperApplicationItem, selectedAccountId: string): boolean {
  if (!application || !applicationRetryAllowed(application.application)) return false;
  const prep = application.application_preparation || {};
  if (paperApplicationBlocked(application) || prep.preflight_status !== "ready" || !prep.preview_request) return false;
  return paperApplicationAccounts(application).some(account => account.id === selectedAccountId);
}

export function paperApplicationActionable(application: PaperApplicationItem): boolean {
  return paperApplicationAccounts(application).some(account => paperApplicationReady(application, account.id));
}

export function paperApplicationUnresolved(application: PaperApplicationItem): boolean {
  const record = application?.application;
  if (!record || typeof record !== "object" || paperApplicationActionable(application)) return false;
  const status = typeof record.status === "string" ? record.status : "";
  return status !== "applied_paused" && status !== "rejected";
}

/** Desk copy for data-status banners and server-contract errors (English only). */
export const enStatus = {
  "status.pilot_unknown": "Trading unconfirmed",
  "read.reason.kv_daily_limit": "The daily limit for reading data is used up. Some data is missing until tomorrow.",
  "mock.banner": "These figures are made-up sample data ({scenario} scenario), not your accounts. Do not act on them.",
  "mock.banner_partial": "Parts of this page are sample data, not your accounts. Marked blocks are not real.",
  "mock.banner_exit": "Show live data",
  "refresh.stale": "Some data on this page is not current.",
  "refresh.action": "Refresh now",
  "access.contract_title": "Unexpected server response",
  "access.contract": "The server answered in a format this console does not understand. This is a version mismatch, not a sign-in problem.",
  "access.contract.list": "Retry once|If it persists, ask the owner to check that the console and its API are the same release",
  "access.chip.contract": "Server version mismatch · no data shown",
  "states.contract_title": "Unexpected server response",
  "states.contract": "The server answered in a format this console does not understand (a version mismatch, not a sign-in problem). If a retry does not fix it, tell the owner.",
} as const;

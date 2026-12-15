import { HttpError } from "./http_error.js";

export const KV_DAILY_LIMIT = "kv_daily_limit";

export function kvReadReason(error, fallback = "read_failed") {
  const message = typeof error === "string" ? error : error?.message;
  return message === KV_DAILY_LIMIT || message === "kv_list_daily_limit_exceeded"
    || /\bKV (?:get|list)\(\) limit exceeded\b/i.test(message || "") ? KV_DAILY_LIMIT : fallback;
}

export function throwIfKvLimit(error) {
  if (kvReadReason(error) === KV_DAILY_LIMIT) throw new HttpError(KV_DAILY_LIMIT, 503);
}

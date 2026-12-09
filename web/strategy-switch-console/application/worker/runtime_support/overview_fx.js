// Overview FX response helper extracted from runtime_support.js.
import { overviewFxResponse as overviewFxResponseImpl } from "../../../infrastructure/fx/overview_fx.js";
import { json, responseHeaders } from "./http_utils.js";
import { fetchWithTimeout } from "./net_utils.js";

export async function overviewFxResponse(request, fetchImpl = fetch) {
  return overviewFxResponseImpl(request, {
    fetchImpl,
    fetchWithTimeout,
    json,
    responseHeaders,
  });
}

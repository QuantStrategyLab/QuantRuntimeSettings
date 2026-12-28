export const PILOT_RELAY_WORKFLOW = "pilot-ops-relay.yml";
export const PILOT_REQUEST_MAX_BYTES = 1024;
export const PILOT_SERVICES = Object.freeze(["paper", "live"]);
// The intraday sleeve accepts a pause and a resume request. Its status arrives with PAPER.
export const PILOT_STOP_SERVICES = Object.freeze([...PILOT_SERVICES, "intraday"]);
export const PILOT_STOP_KINDS = Object.freeze(["pause", "emergency"]);

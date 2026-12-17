// Session-aware data freshness: current until the next expected XNYS close plus the grace period.
import assert from "node:assert/strict";
import { freshness } from "../web/strategy-switch-console/application/desk/n1.js";
import { SESSION_DATA_GRACE_SECONDS, sessionDataDeadlineMs } from "../web/strategy-switch-console/application/market_sessions/data_freshness.js";

const TTL = 36 * 3600;
const read = (observed, now, extra = {}) => freshness([observed], { now: Date.parse(now), ttlSeconds: TTL, sessionAware: true, ...extra });

// A Friday-evening snapshot is still current all weekend (the flat 36 h rule called it stale).
const friday = "2026-12-11T21:30:00Z";
assert.deepEqual(read(friday, "2026-12-13T12:00:00Z"), { data_status: "ready", age_seconds: 138_600 });
assert.equal(freshness([friday], { now: Date.parse("2026-12-13T12:00:00Z"), ttlSeconds: TTL }).data_status, "stale", "the flat rule is unchanged without sessionAware");

// It goes stale once Monday's close plus the grace period has passed.
const monday = Date.parse("2026-12-14T21:00:00Z");
assert.equal(sessionDataDeadlineMs(Date.parse(friday)), monday + SESSION_DATA_GRACE_SECONDS * 1000);
assert.equal(read(friday, new Date(monday + SESSION_DATA_GRACE_SECONDS * 1000).toISOString()).data_status, "ready", "the deadline itself is still current");
assert.equal(read(friday, new Date(monday + SESSION_DATA_GRACE_SECONDS * 1000 + 1000).toISOString()).data_status, "stale");

// An intraday observation expects the same day's close; a holiday is skipped.
assert.equal(sessionDataDeadlineMs(Date.parse("2026-12-14T15:00:00Z")), monday + SESSION_DATA_GRACE_SECONDS * 1000);
assert.equal(sessionDataDeadlineMs(Date.parse("2026-12-24T22:00:00Z")), Date.parse("2026-12-28T21:00:00Z") + SESSION_DATA_GRACE_SECONDS * 1000, "Christmas Day is not a session");

// 2027 holiday rollover (New Year's Day 2027-01-01 is closed, next session is Monday 2027-01-04).
assert.equal(sessionDataDeadlineMs(Date.parse("2026-12-31T21:30:00Z")), Date.parse("2027-01-04T21:00:00Z") + SESSION_DATA_GRACE_SECONDS * 1000, "2027 New Year's Day is skipped via csa22-v3");

// Outside the verified calendar (2028+) the flat limit applies; known-stale and bad clocks still win.
assert.equal(sessionDataDeadlineMs(Date.parse("2028-03-03T21:30:00Z")), null);
assert.equal(read("2028-03-03T21:30:00Z", "2028-03-04T12:00:00Z").data_status, "ready");
assert.equal(read("2028-03-03T21:30:00Z", "2028-03-06T12:00:00Z").data_status, "stale");
assert.equal(read(friday, "2026-12-13T12:00:00Z", { staleKnown: true }).data_status, "stale");
assert.deepEqual(read("2026-12-20T12:00:00Z", "2026-12-13T12:00:00Z"), { data_status: "unavailable", age_seconds: null });
assert.deepEqual(freshness([], { now: 0, ttlSeconds: TTL, sessionAware: true }), { data_status: "unavailable", age_seconds: null });
console.log("market_data_freshness_validation: PASS");

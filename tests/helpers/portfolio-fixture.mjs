// The synthetic portfolio report of the console, as a fresh copy each time.
import { degraded, ok } from "../../web/strategy-switch-console/frontend/src/desk/api/fixtures/portfolio.ts";

export const portfolioFixture = (scenario = "ok") => structuredClone(scenario === "ok" ? ok : degraded);

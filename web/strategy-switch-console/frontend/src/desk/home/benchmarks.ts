/** Home-chart benchmark helpers: reuse the validated performance benchmark parser. */
import type { DeskApi } from "../api/endpoints.ts";
import type { MockScenario } from "../api/mock.ts";
import { parseBenchmarks } from "../performance/benchmarks.ts";

export { parseBenchmarks };

/** F5: only the synthetic fixture path reads benchmarks; a live N1 read never requests the non-approved source. */
export function benchmarkReadAllowed(source: "live" | "mock" | null | undefined): source is "mock" {
  return source === "mock";
}
export const PORTFOLIO_COLOR = "--mrd-p";

export type BenchmarkLoad =
  | { phase: "not_requested" }
  | { phase: "ready"; model: ReturnType<typeof parseBenchmarks> }
  | { phase: "failed" };

/**
 * The home chart's benchmark read. Nothing is requested unless the curve has a window and the source is the
 * synthetic fixture path (F5); a live read resolves to `not_requested` without touching the API.
 */
export async function loadHomeBenchmarks(
  api: Pick<DeskApi, "benchmarks">,
  equity: { dates: readonly string[] } | null,
  source: "live" | "mock" | null,
  scenario: MockScenario | null,
): Promise<BenchmarkLoad> {
  if (!equity || equity.dates.length < 2 || !benchmarkReadAllowed(source)) return { phase: "not_requested" };
  const window = { start: equity.dates[0], end: equity.dates[equity.dates.length - 1] };
  try {
    return { phase: "ready", model: parseBenchmarks(await api.benchmarks(window, source, scenario), window) };
  } catch {
    return { phase: "failed" };
  }
}

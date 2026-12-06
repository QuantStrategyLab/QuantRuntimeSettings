/** Home-chart benchmark helpers: reuse the validated performance benchmark parser. */
import type { DeskApi } from "../api/endpoints.ts";
import type { MockScenario } from "../api/mock.ts";
import { parseBenchmarks } from "../performance/benchmarks.ts";

export { parseBenchmarks };

/** Allow benchmark reads whenever a real live or synthetic curve window is present. */
export function benchmarkReadAllowed(source: "live" | "mock" | null | undefined): source is "live" | "mock" {
  return source === "live" || source === "mock";
}
export const PORTFOLIO_COLOR = "--mrd-p";

export type BenchmarkLoad =
  | { phase: "not_requested" }
  | { phase: "ready"; model: ReturnType<typeof parseBenchmarks> }
  | { phase: "failed" };

/**
 * The home chart's benchmark read. Nothing is requested unless the active curve has
 * at least two dates; live reads align to available US trading closes inside the window
 * and fail closed without touching account values if benchmark data is unavailable.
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
    const model = parseBenchmarks(
      await api.benchmarks(window, source, scenario, source === "live" ? { align: "nearest" } : undefined),
      window,
      { allowInteriorWindow: source === "live" },
    );
    return { phase: "ready", model };
  } catch {
    return { phase: "failed" };
  }
}

/** Home-chart benchmark helpers: reuse the validated performance benchmark parser. */
export { parseBenchmarks } from "../performance/benchmarks.ts";

/** F5: only the synthetic fixture path reads benchmarks; a live N1 read never requests the non-approved source. */
export function benchmarkReadAllowed(source: "live" | "mock" | null | undefined): source is "mock" {
  return source === "mock";
}
export const PORTFOLIO_COLOR = "--mrd-p";

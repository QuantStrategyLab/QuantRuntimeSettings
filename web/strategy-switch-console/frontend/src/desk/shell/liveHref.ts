/** The current address without `mock`, so the banner can lead back to live data (a forced preview only). */
export function liveHref(search: string, pathname: string, hash: string): string {
  const params = new URLSearchParams(search);
  params.delete("mock");
  const rest = params.toString();
  return `${pathname}${rest ? `?${rest}` : ""}${hash}`;
}

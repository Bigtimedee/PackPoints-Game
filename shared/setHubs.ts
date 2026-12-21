/** Inclusive junk wax window used by set pages, FAQ copy, and later era hubs. */
export const JUNK_WAX_YEARS = [1986, 1994] as const;

export function isJunkWaxYear(year: number | null | undefined): boolean {
  return typeof year === "number" && year >= JUNK_WAX_YEARS[0] && year <= JUNK_WAX_YEARS[1];
}

export function isHubPath(href: string): boolean {
  return /^\/sets\/(sport|year|brand|era)\/[^/]+$/.test((href || "").split("?")[0]);
}

/**
 * Live hub URLs. PR-C fills this from the public set list.
 * Until those routes exist, every hub path stays off the site.
 */
export function liveHubPaths(_sets: { year?: number | null; brand?: string | null; sport?: string | null }[] = []): string[] {
  return [];
}

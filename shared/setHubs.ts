/** Inclusive junk wax window used by set pages, FAQ copy, and later era hubs. */
export const JUNK_WAX_YEARS = [1986, 1994] as const;

export function isJunkWaxYear(year: number | null | undefined): boolean {
  return typeof year === "number" && year >= JUNK_WAX_YEARS[0] && year <= JUNK_WAX_YEARS[1];
}

/** Inclusive junk wax window used by set pages, FAQ copy, and the era hub. */
export const JUNK_WAX_YEARS = [1986, 1994] as const;
export const MIN_HUB_SETS = 2;
export type HubKind = "sport" | "year" | "brand" | "era";

export interface HubSet {
  id: string;
  setName: string;
  slug: string;
  year?: number | null;
  brand?: string | null;
  sport?: string | null;
  cardCount?: number;
  createdAt?: string | null;
  isUserCreated?: boolean | null;
}

export interface HubStats {
  setCount: number;
  cardCount: string;
  yearMin: string;
  yearMax: string;
  brandList: string;
  sportList: string;
  yearList: string;
  brandMetaSports: string;
  largestSet: string;
  largestSetCards: string;
  smallestSet: string;
  smallestSetCards: string;
  lastmod: string | null;
}

export interface QualifiedHub {
  kind: HubKind;
  slug: string;
  path: string;
  label: string;
  members: HubSet[];
  stats: HubStats;
}

export function isJunkWaxYear(year: number | null | undefined): boolean {
  return typeof year === "number" && year >= JUNK_WAX_YEARS[0] && year <= JUNK_WAX_YEARS[1];
}

export function isHubPath(href: string): boolean {
  return /^\/sets\/(sport|year|brand|era)\/[^/]+$/.test((href || "").split("?")[0]);
}

export function kebab(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function titleCase(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

export function joinList(items: string[]): string {
  const clean = items.filter(Boolean);
  if (clean.length <= 1) return clean[0] ?? "";
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
  return `${clean.slice(0, -1).join(", ")} and ${clean[clean.length - 1]}`;
}

function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

function datePart(value: string | null | undefined): string | null {
  if (!value) return null;
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export function publicHubSets(sets: HubSet[]): HubSet[] {
  return sets.filter((s) => s.isUserCreated !== true);
}

function sortMembers(members: HubSet[]): HubSet[] {
  return [...members].sort((a, b) => (b.cardCount ?? 0) - (a.cardCount ?? 0) || a.setName.localeCompare(b.setName));
}

function hubStats(members: HubSet[]): HubStats {
  const years = [...new Set(members.map((s) => s.year).filter((y): y is number => typeof y === "number"))].sort((a, b) => a - b);
  const brands = [...new Set(members.map((s) => s.brand).filter((b): b is string => !!b))].sort((a, b) => a.localeCompare(b));
  const sports = [...new Set(members.map((s) => String(s.sport || "").toLowerCase()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const byCards = sortMembers(members);
  const largestCards = byCards[0]?.cardCount ?? 0;
  const smallestCards = byCards[byCards.length - 1]?.cardCount ?? 0;
  const largest = [...members].filter((s) => (s.cardCount ?? 0) === largestCards).sort((a, b) => a.setName.localeCompare(b.setName))[0];
  const smallest = [...members].filter((s) => (s.cardCount ?? 0) === smallestCards).sort((a, b) => a.setName.localeCompare(b.setName))[0];
  const lastmod = members.map((s) => datePart(s.createdAt)).filter((d): d is string => !!d).sort().at(-1) ?? null;
  return {
    setCount: members.length,
    cardCount: formatCount(members.reduce((n, s) => n + (s.cardCount ?? 0), 0)),
    yearMin: years.length ? String(years[0]) : "",
    yearMax: years.length ? String(years[years.length - 1]) : "",
    brandList: joinList(brands),
    sportList: joinList(sports),
    yearList: joinList(years.map(String)),
    brandMetaSports: sports.length === 1 ? `all ${sports[0]}` : joinList(sports),
    largestSet: largest?.setName ?? "",
    largestSetCards: formatCount(largest?.cardCount ?? 0),
    smallestSet: smallest?.setName ?? "",
    smallestSetCards: formatCount(smallest?.cardCount ?? 0),
    lastmod,
  };
}

function membersFor(kind: HubKind, slug: string, sets: HubSet[]): HubSet[] {
  const live = publicHubSets(sets);
  if (kind === "sport") return sortMembers(live.filter((s) => String(s.sport || "").toLowerCase() === slug));
  if (kind === "year") return sortMembers(live.filter((s) => String(s.year ?? "") === slug));
  if (kind === "brand") return sortMembers(live.filter((s) => kebab(String(s.brand || "")) === slug));
  if (kind === "era" && slug === "junk-wax-era") return sortMembers(live.filter((s) => isJunkWaxYear(s.year)));
  return [];
}

function labelFor(kind: HubKind, slug: string, members: HubSet[]): string {
  if (kind === "sport") return `${titleCase(slug)} sets`;
  if (kind === "year") return `${slug} sets`;
  if (kind === "brand") return `${members[0]?.brand || titleCase(slug)} sets`;
  return "Junk wax era sets";
}

export function qualifyHubs(sets: HubSet[]): QualifiedHub[] {
  const live = publicHubSets(sets);
  const hubs: QualifiedHub[] = [];
  const add = (kind: HubKind, slug: string) => {
    const members = membersFor(kind, slug, live);
    if (members.length < MIN_HUB_SETS) return;
    hubs.push({
      kind,
      slug,
      path: `/sets/${kind}/${slug}`,
      label: labelFor(kind, slug, members),
      members,
      stats: hubStats(members),
    });
  };
  for (const sport of [...new Set(live.map((s) => String(s.sport || "").toLowerCase()).filter(Boolean))].sort()) add("sport", sport);
  for (const year of [...new Set(live.map((s) => s.year).filter((y): y is number => typeof y === "number"))].sort((a, b) => a - b)) add("year", String(year));
  for (const brand of [...new Set(live.map((s) => kebab(String(s.brand || ""))).filter(Boolean))].sort()) add("brand", brand);
  add("era", "junk-wax-era");
  return hubs;
}

export function liveHubPaths(sets: HubSet[] = []): string[] {
  return qualifyHubs(sets).map((h) => h.path);
}

export function hubPaths(sets: HubSet[] = []): string[] {
  return liveHubPaths(sets);
}

export type HubResolution =
  | { status: "ok"; hub: QualifiedHub }
  | { status: "redirect"; location: "/sets" }
  | { status: "missing" };

export function resolveHubPath(path: string, sets: HubSet[]): HubResolution {
  const match = /^\/sets\/(sport|year|brand|era)\/([^/]+)$/.exec(path);
  if (!match) return { status: "missing" };
  const kind = match[1] as HubKind;
  const slug = match[2];
  if (kind === "era" && slug !== "junk-wax-era") return { status: "missing" };
  if (kind === "year" && !/^\d{4}$/.test(slug)) return { status: "missing" };
  const members = membersFor(kind, slug, sets);
  if (members.length >= MIN_HUB_SETS) {
    const hub = qualifyHubs(sets).find((h) => h.path === path);
    return hub ? { status: "ok", hub } : { status: "missing" };
  }
  if (members.length > 0) return { status: "redirect", location: "/sets" };
  return { status: "missing" };
}

export function hubLinksForSet(set: HubSet, sets: HubSet[]): { href: string; label: string }[] {
  const hubs = qualifyHubs(sets);
  const links: { href: string; label: string }[] = [];
  const sport = String(set.sport || "").toLowerCase();
  const sportHub = hubs.find((h) => h.kind === "sport" && h.slug === sport);
  if (sportHub) links.push({ href: sportHub.path, label: sportHub.label });
  if (set.year != null) {
    const yearHub = hubs.find((h) => h.kind === "year" && h.slug === String(set.year));
    if (yearHub) links.push({ href: yearHub.path, label: yearHub.label });
  }
  if (set.brand) {
    const brandHub = hubs.find((h) => h.kind === "brand" && h.slug === kebab(set.brand || ""));
    if (brandHub) links.push({ href: brandHub.path, label: brandHub.label });
  }
  if (isJunkWaxYear(set.year)) {
    const era = hubs.find((h) => h.kind === "era");
    if (era) links.push({ href: era.path, label: era.label });
  }
  return links;
}

export function browseMoreLinks(hub: QualifiedHub, sets: HubSet[]): { href: string; label: string }[] {
  const hubs = qualifyHubs(sets);
  const memberYears = new Set(hub.members.map((s) => String(s.year ?? "")));
  const memberBrands = new Set(hub.members.map((s) => kebab(String(s.brand || ""))));
  const memberSports = new Set(hub.members.map((s) => String(s.sport || "").toLowerCase()));
  const yearHubs = hubs.filter((h) => h.kind === "year" && memberYears.has(h.slug));
  const brandHubs = hubs.filter((h) => h.kind === "brand" && memberBrands.has(h.slug));
  const sportHubs = hubs.filter((h) => h.kind === "sport" && memberSports.has(h.slug));
  const links: { href: string; label: string }[] = [];
  const push = (rows: QualifiedHub[], cap: number) => {
    for (const row of rows) {
      if (links.length >= cap) break;
      if (row.path === hub.path) continue;
      links.push({ href: row.path, label: row.label });
    }
  };
  if (hub.kind === "sport") push([...yearHubs, ...brandHubs], 8);
  else if (hub.kind === "year") push([...sportHubs, ...brandHubs], 8);
  else if (hub.kind === "brand") push([...yearHubs, ...sportHubs], 10);
  else {
    for (const row of hubs.filter((h) => h.kind === "year" && Number(h.slug) >= 1986 && Number(h.slug) <= 1991)) {
      links.push({ href: row.path, label: row.label });
    }
    for (const row of hubs.filter((h) => h.kind === "sport")) links.push({ href: row.path, label: row.label });
    links.push({ href: "/guides/junk-wax-era", label: "What is the junk wax era?" });
    links.push({ href: "/guides/1980s-baseball-card-brands", label: "1980s baseball card brands" });
  }
  return links;
}

export function fillHubTokens(template: string, hub: QualifiedHub): string {
  const sport = hub.kind === "sport" ? hub.slug : "";
  const brand = hub.kind === "brand" ? (hub.members[0]?.brand || hub.slug) : "";
  const tokens: Record<string, string> = {
    Sport: titleCase(sport),
    sport,
    Brand: brand,
    year: hub.kind === "year" ? hub.slug : "",
    setCount: String(hub.stats.setCount),
    cardCount: hub.stats.cardCount,
    yearMin: hub.stats.yearMin,
    yearMax: hub.stats.yearMax,
    brandList: hub.stats.brandList,
    sportList: hub.stats.sportList,
    yearList: hub.stats.yearList,
    brandMetaSports: hub.stats.brandMetaSports,
    largestSet: hub.stats.largestSet,
    largestSetCards: hub.stats.largestSetCards,
    smallestSet: hub.stats.smallestSet,
    smallestSetCards: hub.stats.smallestSetCards,
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => tokens[key] ?? "");
}

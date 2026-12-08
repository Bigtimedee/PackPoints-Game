/**
 * Question-guide copy and the internal-link resolver.
 * Set names and slugs come from the live public catalog. Ids that are not in
 * that list are dropped. Guide labels are the supplied copy.
 */
import guideCopy from "../docs/seo/content/question-guides.json";

export interface GuideLink { label: string; href: string }
export interface CatalogSet {
  id: string;
  setName: string;
  slug: string;
  year?: number | null;
  sport?: string | null;
  brand?: string | null;
}

export interface AnswerBlock {
  id: string;
  question: string;
  answer: string;
  related?: GuideLink[];
  answerLinks?: GuideLink[];
}

export interface GuideSection {
  id: string;
  h2: string;
  answer: string;
  related?: GuideLink[];
}

export interface GuidePageCopy {
  path: string;
  title: string;
  metaDescription: string;
  crumb: string;
  eyebrow: string;
  h1: string;
  dek: string;
  module: string;
  tldr: AnswerBlock;
  sections: GuideSection[];
  faqs: AnswerBlock[];
  tieIn: { text: string; link: GuideLink };
  sources: GuideLink[];
}

interface ModuleCopy {
  page: string;
  heading: string;
  setIds: string[] | "junkWaxGuideSets";
  setId?: string;
  guides: GuideLink[];
  daily?: GuideLink | null;
}

const data = guideCopy as {
  updated: string;
  junkWaxGuideSets: { setId: string }[];
  internalLinkModules: Record<string, ModuleCopy>;
  og: Record<string, { file: string; alt: string }>;
  hub: {
    path: string;
    title: string;
    metaDescription: string;
    h1: string;
    intro: string;
    guideCards: { href: string; eyebrow: string; title: string; description: string }[];
    module: string;
  };
  guides: GuidePageCopy[];
  setFaqs: Record<string, AnswerBlock[]>;
};

export const GUIDE_UPDATED = data.updated;
export const GUIDE_HUB = data.hub;
export const GUIDE_PAGES = data.guides;
export const GUIDE_OG = data.og;
export const GUIDE_PATHS = [data.hub.path, ...data.guides.map((g) => g.path)];

export function guideByPath(path: string): GuidePageCopy | undefined {
  return data.guides.find((g) => g.path === path);
}

export function collectorFaqsForSet(setId: string): AnswerBlock[] {
  return data.setFaqs[setId] ?? [];
}

export function collectorModuleKey(setId: string): string | null {
  const found = Object.entries(data.internalLinkModules).find(([, mod]) => mod.setId === setId);
  return found ? found[0] : null;
}

export function answerWordCount(text: string): number {
  return text.trim().split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

export function updatedLabel(iso = GUIDE_UPDATED): string {
  const [y, m, d] = iso.split("-").map(Number);
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${months[(m || 1) - 1]} ${d}, ${y}`;
}

function idPrefix(id: string): string {
  return id.replace(/-/g, "").slice(0, 8).toLowerCase();
}

/** Live href for a copy link. Set hrefs follow the catalog slug. Missing sets are dropped. */
export function liveHref(href: string, catalog: CatalogSet[]): string | null {
  const setMatch = /^\/sets\/.+-([a-f0-9]{8})$/i.exec(href.split("?")[0]);
  if (setMatch) {
    const set = catalog.find((s) => idPrefix(s.id) === setMatch[1].toLowerCase());
    return set ? `/sets/${set.slug}` : null;
  }
  if (href.startsWith("/")) return href.split("?")[0];
  return href;
}

export interface ResolvedModule {
  heading: string;
  sets: GuideLink[];
  guides: GuideLink[];
  daily: GuideLink | null;
}

const SET_CAP = 6;
const GUIDE_CAP = 3;
const TOTAL_CAP = 10;

export function resolveInternalModule(moduleKey: string, catalog: CatalogSet[], currentPath: string): ResolvedModule {
  const mod = data.internalLinkModules[moduleKey];
  if (!mod) return { heading: "", sets: [], guides: [], daily: null };
  const ids = mod.setIds === "junkWaxGuideSets" ? data.junkWaxGuideSets.map((s) => s.setId) : mod.setIds;
  const sets: GuideLink[] = [];
  for (const id of ids) {
    const row = catalog.find((s) => s.id === id);
    if (!row) continue;
    const href = `/sets/${row.slug}`;
    if (href === currentPath || sets.some((s) => s.href === href)) continue;
    sets.push({ label: row.setName, href });
    if (sets.length >= SET_CAP) break;
  }
  const guides: GuideLink[] = [];
  for (const link of mod.guides) {
    const href = liveHref(link.href, catalog);
    if (!href || href === currentPath || guides.some((g) => g.href === href) || sets.some((s) => s.href === href)) continue;
    guides.push({ label: link.label, href });
    if (guides.length >= GUIDE_CAP) break;
  }
  let daily: GuideLink | null = null;
  if (mod.daily) {
    const href = liveHref(mod.daily.href, catalog);
    if (href && href !== currentPath && !sets.some((s) => s.href === href) && !guides.some((g) => g.href === href)) {
      daily = { label: mod.daily.label, href };
    }
  }
  const room = TOTAL_CAP - (daily ? 1 : 0);
  const setCount = Math.min(sets.length, room);
  const guideCount = Math.min(guides.length, Math.max(0, room - setCount));
  return { heading: mod.heading, sets: sets.slice(0, setCount), guides: guides.slice(0, guideCount), daily };
}

export function moduleLinkCount(mod: ResolvedModule): number {
  return mod.sets.length + mod.guides.length + (mod.daily ? 1 : 0);
}

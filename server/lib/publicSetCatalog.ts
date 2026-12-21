/**
 * The public set shelf. GET /api/sets?limit=50, the sitemap, llms.txt, and the
 * /daily set count all start from listPublicSetCatalog() in publicSets.ts,
 * which calls listIntegratedPublicSets with PUBLIC_SET_CATALOG_LIMIT.
 * This file only maps those rows. It does not query the database.
 */
import { setShareSlug } from "../contentFactory/makerShareSlug";
import { applySetDisplayTitle } from "@shared/setDisplayOverride";
import type { SeoSet } from "./seoPages";

/** Max page size of GET /api/sets. The catalog uses this whole page. */
export const PUBLIC_SET_CATALOG_LIMIT = 50;

export interface PublicCatalogRow {
  id: string;
  setName: string;
  sport?: string | null;
  brand?: string | null;
  year?: number | null;
  cardCount?: number | null;
  createdAt?: string | null;
  coverCardUrls?: string[];
  coverVersions?: string[];
}

/** Same slug and display title the sitemap and llms.txt publish for an /api/sets row. */
export function seoSetsFromCatalog(rows: PublicCatalogRow[]): SeoSet[] {
  return rows.map((r) => {
    const setName = applySetDisplayTitle(r.id, r.setName);
    return {
      id: r.id,
      setName,
      year: r.year ?? null,
      brand: r.brand ?? null,
      sport: r.sport ?? null,
      cardCount: Number(r.cardCount) || 0,
      slug: setShareSlug(setName, r.id),
      createdAt: r.createdAt ?? null,
      coverUrls: r.coverCardUrls ?? [],
      coverVersions: r.coverVersions,
    };
  });
}

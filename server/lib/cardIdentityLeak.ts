/**
 * A public page must not show a dealt card's image or mask URL next to that
 * card's player name. Checked on set pages, /daily, the sitemap, llms.txt,
 * and the head (OG/meta and JSON-LD).
 */
export interface DealtCardIdentity {
  playerName: string;
  imageUrl?: string | null;
  maskUrl?: string | null;
}

function regionsOf(document: string): string[] {
  if (!/<(?:html|head|img|script)\b/i.test(document)) return [document];
  const regions: string[] = [];
  const head = /<head\b[^>]*>[\s\S]*?<\/head>/i.exec(document);
  if (head) regions.push(head[0]);
  for (const block of document.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi)) {
    regions.push(block[0]);
  }
  for (const img of document.matchAll(/<img\b[^>]*>/gi)) {
    const at = img.index ?? 0;
    regions.push(document.slice(Math.max(0, at - 400), Math.min(document.length, at + img[0].length + 400)));
  }
  return regions;
}

/** URLs that are a dealt scan, a mask, a public set cover, or an OG card image. */
export function publicCardImageUrls(document: string): string[] {
  const urls = new Set<string>();
  for (const m of document.matchAll(/(?:src|href|content)="([^"]+)"/gi)) {
    const url = m[1];
    if (
      /\/api\/cards\/[^"'\s]*masked-image/i.test(url)
      || /\/api\/play\/[mr]\//i.test(url)
      || /\/api\/images\/card\//i.test(url)
      || /\/api\/sets\/[0-9a-f-]{36}\/covers\/\d+/i.test(url)
      || /\/og(?:-image|\/)[^"'\s]*\.(?:png|jpe?g|webp)/i.test(url)
    ) urls.add(url);
  }
  return [...urls];
}

/**
 * Hits when a region contains this card's player name and this card's image
 * or mask URL. Pass page image URLs as extra cards (same name, that URL) to
 * catch a cover or OG image labeled with the player.
 */
export function cardIdentityLeaks(document: string, cards: DealtCardIdentity[]): string[] {
  const hits: string[] = [];
  const regions = regionsOf(document);
  for (const card of cards) {
    const name = card.playerName.trim();
    if (name.length < 3) continue;
    const urls = [card.imageUrl, card.maskUrl].filter((u): u is string => typeof u === "string" && u.length >= 8);
    const unique = [...new Set(urls.map((u) => u.trim()).filter(Boolean))];
    for (const region of regions) {
      const low = region.toLowerCase();
      if (!low.includes(name.toLowerCase())) continue;
      for (const url of unique) {
        if (low.includes(url.toLowerCase())) hits.push(`${name} beside ${url}`);
      }
    }
  }
  return hits;
}

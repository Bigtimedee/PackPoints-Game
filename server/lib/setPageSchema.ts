/**
 * Unified set-page FAQ copy and JSON-LD. Built only from public set fields
 * (name, year, brand, card count, createdAt). No card-level data.
 */
import { isJunkWaxYear } from "@shared/setHubs";
import { qualifyHubs } from "@shared/setHubs";
import type { SeoSet } from "./seoPages";

const ORIGIN = "https://packpts.com";

export type SetFaq = [string, string];

export function setPageFaqs(set: Pick<SeoSet, "setName" | "year" | "brand" | "cardCount">): SetFaq[] {
  const name = set.setName;
  const faqs: SetFaq[] = [
    [
      `What is the ${name} game?`,
      `It is a free PackPTS game that deals real ${name} cards with the player's name masked. You pick the player from four choices.`,
    ],
    [
      `How many ${name} cards can I play?`,
      `The PackPTS pool for ${name} has ${set.cardCount} playable cards, each scanned and checked by our team.`,
    ],
  ];
  if (set.year) {
    const era = isJunkWaxYear(set.year) ? ", inside the junk wax era window" : "";
    faqs.push([`What year is ${name}?`, `The set is listed as ${set.year}${era}.`]);
  }
  if (set.brand) {
    faqs.push([`Who made ${name}?`, `${set.brand} produced this set.`]);
  }
  return faqs;
}

export function setPageFaqHtml(faqs: SetFaq[]): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return `<h2>Questions</h2>${faqs.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join("")}`;
}

export function buildSetPageJsonLd(
  set: SeoSet,
  title: string,
  canonical: string,
  sets: SeoSet[] = [],
): Record<string, unknown> {
  const faqs = setPageFaqs(set);
  const webpage: Record<string, unknown> = {
    "@type": "WebPage",
    "@id": `${canonical}#webpage`,
    url: canonical,
    name: title,
    isPartOf: { "@id": `${ORIGIN}/#website` },
    breadcrumb: { "@id": `${canonical}#breadcrumb` },
    about: {
      "@type": "CreativeWork",
      name: set.setName,
      ...(set.year ? { dateCreated: String(set.year) } : {}),
      ...(set.brand ? { publisher: { "@type": "Organization", name: set.brand } } : {}),
    },
    mainEntity: { "@id": `${canonical}#game` },
  };
  if (set.createdAt) webpage.datePublished = set.createdAt;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        "@id": `${canonical}#breadcrumb`,
        itemListElement: (() => {
          const sport = String(set.sport || "").toLowerCase();
          const hub = qualifyHubs(sets).find((h) => h.kind === "sport" && h.slug === sport);
          const items = [
            { "@type": "ListItem", position: 1, name: "Home", item: `${ORIGIN}/` },
            { "@type": "ListItem", position: 2, name: "Sets", item: `${ORIGIN}/sets` },
          ];
          if (hub) items.push({ "@type": "ListItem", position: 3, name: hub.label, item: `${ORIGIN}${hub.path}` });
          items.push({ "@type": "ListItem", position: items.length + 1, name: set.setName, item: canonical });
          return items;
        })(),
      },
      webpage,
      {
        "@type": "VideoGame",
        "@id": `${canonical}#game`,
        name: `${set.setName} on PackPTS`,
        url: canonical,
        description: `A free name the player game built from real ${set.setName} cards with the player's name masked.`,
        genre: "Trivia",
        applicationCategory: "GameApplication",
        operatingSystem: "Web",
        gamePlatform: "Web browser",
        inLanguage: "en",
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        publisher: { "@id": `${ORIGIN}/#org` },
      },
      {
        "@type": "FAQPage",
        mainEntity: faqs.map(([name, text]) => ({
          "@type": "Question",
          name,
          acceptedAnswer: { "@type": "Answer", text },
        })),
      },
    ],
  };
}

export function withSetsIndexSchema(jsonld: Record<string, unknown> | undefined, sets: SeoSet[], name: string): Record<string, unknown> {
  const graph = Array.isArray(jsonld?.["@graph"]) ? [...(jsonld!["@graph"] as Record<string, unknown>[])] : [];
  const withoutCollection = graph.filter((n) => n["@type"] !== "CollectionPage" && n["@type"] !== "ItemList");
  const collection = {
    "@type": "CollectionPage",
    "@id": `${ORIGIN}/sets#collection`,
    name,
    url: `${ORIGIN}/sets`,
    isPartOf: { "@id": `${ORIGIN}/#website` },
    mainEntity: { "@id": `${ORIGIN}/sets#list` },
  };
  const list = {
    "@type": "ItemList",
    "@id": `${ORIGIN}/sets#list`,
    name: "Card sets on PackPTS",
    numberOfItems: sets.length,
    itemListElement: sets.map((s, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: s.setName,
      url: `${ORIGIN}/sets/${s.slug}`,
    })),
  };
  const faqAt = withoutCollection.findIndex((n) => n["@type"] === "FAQPage");
  if (faqAt >= 0) withoutCollection.splice(faqAt, 0, collection, list);
  else withoutCollection.push(collection, list);
  return { "@context": "https://schema.org", "@graph": withoutCollection };
}

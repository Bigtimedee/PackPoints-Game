/**
 * Server HTML and JSON-LD for set hub pages. Counts come from the live set list.
 */
import hubKit from "../../docs/seo/content/set-hubs.json";
import {
  browseMoreLinks,
  fillHubTokens,
  resolveHubPath,
  type HubSet,
  type QualifiedHub,
} from "@shared/setHubs";
import type { SeoPage } from "./seoPages";

const ORIGIN = "https://packpts.com";
const esc = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const A = "color:inherit;text-decoration:underline";

interface HubCopy {
  title: string;
  meta: string;
  h1: string;
  answer: string;
  faqs: { question: string; answer: string }[];
}

const KIT = hubKit as {
  facts: string;
  sport: HubCopy;
  year: HubCopy;
  brand: HubCopy;
  era: HubCopy;
};

function copyFor(hub: QualifiedHub): { title: string; meta: string; h1: string; answer: string; facts: string; faqs: { question: string; answer: string }[] } {
  const src = KIT[hub.kind];
  return {
    title: fillHubTokens(src.title, hub),
    meta: fillHubTokens(src.meta, hub),
    h1: fillHubTokens(src.h1, hub),
    answer: fillHubTokens(src.answer, hub),
    facts: fillHubTokens(KIT.facts, hub),
    faqs: src.faqs.map((faq) => ({ question: fillHubTokens(faq.question, hub), answer: fillHubTokens(faq.answer, hub) })),
  };
}

function hubMain(hub: QualifiedHub, sets: HubSet[]): string {
  const copy = copyFor(hub);
  const rows = hub.members.map((s) => `<li><a href="/sets/${esc(s.slug)}" style="${A}">${esc(s.setName)}</a> · ${esc(String(s.year ?? ""))} · ${esc(s.brand || "")} · ${esc(String(s.sport || ""))} · ${s.cardCount} cards in play</li>`).join("");
  const more = browseMoreLinks(hub, sets).map((l) => `<li><a href="${esc(l.href)}" style="${A}">${esc(l.label)}</a></li>`).join("");
  const faqs = copy.faqs.map((f, i) => `<section class="answer-block" id="hub-faq-${i + 1}"><h3 id="hub-faq-${i + 1}-q">${esc(f.question)}</h3><p class="answer-block__answer">${esc(f.answer)}</p></section>`).join("");
  return [
    `<nav aria-label="Breadcrumb"><ol style="display:flex;gap:8px;list-style:none;padding:0;flex-wrap:wrap"><li><a href="/" style="${A}">Home</a> /</li><li><a href="/sets" style="${A}">Sets</a> /</li><li>${esc(hub.label)}</li></ol></nav>`,
    `<h1>${esc(copy.h1)}</h1>`,
    `<p>${esc(copy.answer)}</p>`,
    `<p>${esc(copy.facts)}</p>`,
    `<h2>Sets in this hub</h2><ul>${rows}</ul>`,
    more ? `<h2>Browse more</h2><ul>${more}</ul>` : "",
    `<h2>Questions</h2>${faqs}`,
    `<p><a href="/daily" style="${A}">Play the Daily 5</a></p><p><a href="/sets" style="${A}">Browse sets</a></p>`,
  ].join("");
}

function hubJsonLd(hub: QualifiedHub, copy: ReturnType<typeof copyFor>): Record<string, unknown> {
  const canonical = `${ORIGIN}${hub.path}`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${ORIGIN}/` },
          { "@type": "ListItem", position: 2, name: "Sets", item: `${ORIGIN}/sets` },
          { "@type": "ListItem", position: 3, name: hub.label, item: canonical },
        ],
      },
      {
        "@type": "CollectionPage",
        "@id": `${canonical}#collection`,
        name: copy.h1,
        description: copy.meta,
        url: canonical,
        isPartOf: { "@id": `${ORIGIN}/#website` },
        mainEntity: { "@id": `${canonical}#list` },
      },
      {
        "@type": "ItemList",
        "@id": `${canonical}#list`,
        name: `${copy.h1} on PackPTS`,
        numberOfItems: hub.members.length,
        itemListElement: hub.members.map((s, i) => ({
          "@type": "ListItem",
          position: i + 1,
          name: s.setName,
          url: `${ORIGIN}/sets/${s.slug}`,
        })),
      },
      {
        "@type": "FAQPage",
        mainEntity: copy.faqs.map((f) => ({
          "@type": "Question",
          name: f.question,
          acceptedAnswer: { "@type": "Answer", text: f.answer },
        })),
      },
    ],
  };
}

export function hubSeoPage(path: string, sets: HubSet[]): SeoPage | null {
  const resolved = resolveHubPath(path, sets);
  if (resolved.status === "missing") return null;
  if (resolved.status === "redirect") {
    return {
      status: 301,
      location: "/sets",
      redirectTo: "/sets",
      title: "Page not found | PackPTS",
      description: "This page does not exist on PackPTS.",
      canonical: null,
      noindex: true,
    };
  }
  const copy = copyFor(resolved.hub);
  return {
    status: 200,
    title: copy.title,
    description: copy.meta,
    canonical: `${ORIGIN}${resolved.hub.path}`,
    noindex: false,
    h1: copy.h1,
    main: hubMain(resolved.hub, sets),
    hideLoader: true,
    jsonld: hubJsonLd(resolved.hub, copy),
  };
}

export function hubAnswerCounts(path: string, sets: HubSet[]): number[] {
  const resolved = resolveHubPath(path, sets);
  if (resolved.status !== "ok") return [];
  const copy = copyFor(resolved.hub);
  const words = (text: string) => text.trim().split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
  return [copy.answer, ...copy.faqs.map((f) => f.answer)].map(words);
}

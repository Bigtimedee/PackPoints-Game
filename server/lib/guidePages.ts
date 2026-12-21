/**
 * Server HTML for /guides and the collector FAQs on the 1986 and 1987 Topps pages.
 * Copy and link rules live in shared/questionGuides.ts.
 */
import type { SeoPage, SeoSet } from "./seoPages";
import { ORIGIN } from "./seoPages";
import {
  GUIDE_HUB,
  GUIDE_OG,
  GUIDE_PAGES,
  answerWordCount,
  collectorFaqsForSet,
  collectorModuleKey,
  guideByPath,
  guidePublished,
  guideUpdated,
  liveHref,
  moduleLinkCount,
  resolveInternalModule,
  resolveTieInHref,
  updatedLabel,
  type AnswerBlock,
  type CatalogSet,
  type GuideLink,
  type GuidePageCopy,
  type GuideSection,
  type ResolvedModule,
} from "@shared/questionGuides";

const esc = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const A = "color:inherit;text-decoration:underline";

function catalogOf(sets: SeoSet[]): CatalogSet[] {
  return sets.map((s) => ({ id: s.id, setName: s.setName, slug: s.slug, year: s.year, sport: s.sport, brand: s.brand }));
}

function hrefOf(link: GuideLink, catalog: CatalogSet[], currentPath: string): string | null {
  const href = liveHref(link.href, catalog);
  if (!href || href === currentPath) return null;
  return href;
}

/** Visible answer HTML. Link labels stay inside the answer text so the plain text matches JSON-LD. */
export function renderAnswerHtml(answer: string, links: GuideLink[] | undefined, catalog: CatalogSet[], currentPath: string): string {
  const pending = (links ?? []).flatMap((link) => {
    const href = hrefOf(link, catalog, currentPath);
    return href ? [{ label: link.label, href }] : [];
  });
  let i = 0;
  const out: string[] = [];
  while (i < answer.length) {
    let bestAt = -1;
    let bestN = -1;
    for (let n = 0; n < pending.length; n++) {
      const at = answer.indexOf(pending[n].label, i);
      if (at >= 0 && (bestAt < 0 || at < bestAt)) {
        bestAt = at;
        bestN = n;
      }
    }
    if (bestN < 0) {
      out.push(esc(answer.slice(i)));
      break;
    }
    const link = pending[bestN];
    out.push(esc(answer.slice(i, bestAt)));
    out.push(`<a href="${esc(link.href)}" style="${A}">${esc(link.label)}</a>`);
    pending.splice(bestN, 1);
    i = bestAt + link.label.length;
  }
  return out.join("");
}

function relatedHtml(links: GuideLink[] | undefined, catalog: CatalogSet[], currentPath: string): string {
  const items = (links ?? []).map((link) => {
    const href = hrefOf(link, catalog, currentPath);
    return href ? `<a href="${esc(href)}" style="${A}">${esc(link.label)}</a>` : "";
  }).filter(Boolean);
  if (!items.length) return "";
  return `<p class="answer-block__related"><span>Related:</span> ${items.join(" · ")}</p>`;
}

function moduleHtml(mod: ResolvedModule): string {
  if (!mod.heading || moduleLinkCount(mod) === 0) return "";
  const sets = mod.sets.map((l) => `<li><a href="${esc(l.href)}" style="${A}">${esc(l.label)}</a></li>`).join("");
  const guides = mod.guides.map((l) => `<li><a href="${esc(l.href)}" style="${A}">${esc(l.label)}</a></li>`).join("");
  const hubs = mod.hubs.map((l) => `<li><a href="${esc(l.href)}" style="${A}">${esc(l.label)}</a></li>`).join("");
  const daily = mod.daily ? `<p class="internal-links__daily"><a href="${esc(mod.daily.href)}" style="${A}">${esc(mod.daily.label)}</a></p>` : "";
  return `<nav class="internal-links" aria-labelledby="internal-links-h" style="border:1px solid hsl(220 15% 16%);border-radius:9px;padding:16px"><h2 id="internal-links-h">${esc(mod.heading)}</h2>${sets ? `<ul class="internal-links__sets">${sets}</ul>` : ""}${guides ? `<ul class="internal-links__guides">${guides}</ul>` : ""}${hubs ? `<ul class="internal-links__hubs">${hubs}</ul>` : ""}${daily}</nav>`;
}

function crumbHtml(items: [string, string | null][]): string {
  return `<nav aria-label="Breadcrumb"><ol style="display:flex;gap:8px;list-style:none;padding:0;flex-wrap:wrap">${items.map(([t, href], i) => `<li>${href && i < items.length - 1 ? `<a href="${esc(href)}" style="${A}">${esc(t)}</a> /` : esc(t)}</li>`).join("")}</ol></nav>`;
}

function ctaHtml(): string {
  return `<p><a href="/daily" style="${A}">Play the Daily 5</a></p><p><a href="/sets" style="${A}">Browse sets</a></p>`;
}

function faqNodes(blocks: { question: string; answer: string }[]) {
  return {
    "@type": "FAQPage",
    mainEntity: blocks.map((b) => ({
      "@type": "Question",
      name: b.question,
      acceptedAnswer: { "@type": "Answer", text: b.answer },
    })),
  };
}

function breadcrumb(items: [string, string][]) {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map(([name, path], i) => ({
      "@type": "ListItem",
      position: i + 1,
      name,
      item: `${ORIGIN}${path === "/" ? "/" : path}`,
    })),
  };
}

function ogFor(path: string): SeoPage["ogImage"] {
  const og = GUIDE_OG[path];
  if (!og) return undefined;
  return { url: `${ORIGIN}${og.file}?v=1`, alt: og.alt, type: path === "/guides" ? "website" : "article" };
}

function leadBlock(block: AnswerBlock, tieIn: GuidePageCopy["tieIn"] | undefined, catalog: CatalogSet[], currentPath: string): string {
  const tieHref = tieIn ? resolveTieInHref(tieIn.link.href, catalog) : "";
  const tie = tieIn
    ? `<p class="answer-block__tiein">${esc(tieIn.text)} <a href="${esc(tieHref)}" style="${A}">${esc(tieIn.link.label)}</a></p>`
    : "";
  return `<section class="answer-block" id="${esc(block.id)}" aria-labelledby="${esc(block.id)}-q" style="border:1px solid hsl(220 15% 16%);border-radius:9px;padding:16px;border-left:4px solid #F5C518"><h2 id="${esc(block.id)}-q">${esc(block.question)}</h2><p class="answer-block__answer">${renderAnswerHtml(block.answer, block.answerLinks, catalog, currentPath)}</p>${tie}${relatedHtml(block.related, catalog, currentPath)}</section>`;
}

function plainBlock(block: AnswerBlock, catalog: CatalogSet[], currentPath: string): string {
  return `<section class="answer-block" id="${esc(block.id)}" aria-labelledby="${esc(block.id)}-q"><h3 id="${esc(block.id)}-q">${esc(block.question)}</h3><p class="answer-block__answer">${renderAnswerHtml(block.answer, block.answerLinks, catalog, currentPath)}</p>${relatedHtml(block.related, catalog, currentPath)}</section>`;
}

function sectionHtml(section: GuideSection, catalog: CatalogSet[], currentPath: string): string {
  return `<section id="${esc(section.id)}" aria-labelledby="${esc(section.id)}-h"><h2 id="${esc(section.id)}-h">${esc(section.h2)}</h2><p class="guide-section__answer">${esc(section.answer)}</p>${relatedHtml(section.related, catalog, currentPath)}</section>`;
}

function guideMain(page: GuidePageCopy, catalog: CatalogSet[]): string {
  const mod = resolveInternalModule(page.module, catalog, page.path);
  const toc = page.sections.length >= 3
    ? `<nav aria-label="On this page"><p>On this page</p><ol>${page.sections.map((s) => `<li><a href="#${esc(s.id)}" style="${A}">${esc(s.h2)}</a></li>`).join("")}<li><a href="#questions" style="${A}">Questions</a></li></ol></nav>`
    : "";
  const sources = `<h2>Sources</h2><ul>${page.sources.map((s) => {
    const internal = s.href.startsWith("/");
    const rel = internal ? "" : ` rel="nofollow noopener"`;
    return `<li><a href="${esc(s.href)}"${rel} style="${A}">${esc(s.label)}</a></li>`;
  }).join("")}</ul>`;
  const updated = guideUpdated(page);
  return [
    crumbHtml([["Home", "/"], ["Guides", "/guides"], [page.crumb, null]]),
    `<p class="guide-eyebrow">GUIDE</p>`,
    `<h1>${esc(page.h1)}</h1>`,
    `<p class="guide-dek">${esc(page.dek)}</p>`,
    `<p class="guide-byline">By PackPTS · Founder: <a href="/about#dave-maloney" style="${A}">Dave Maloney</a> · Updated <time datetime="${esc(updated)}">${esc(updatedLabel(updated))}</time></p>`,
    leadBlock(page.tldr, page.tieIn, catalog, page.path),
    toc,
    ...page.sections.map((s) => sectionHtml(s, catalog, page.path)),
    `<h2 id="questions">Questions</h2>`,
    ...page.faqs.map((f) => plainBlock(f, catalog, page.path)),
    sources,
    moduleHtml(mod),
    ctaHtml(),
  ].join("");
}

function hubMain(catalog: CatalogSet[]): string {
  const mod = resolveInternalModule(GUIDE_HUB.module, catalog, GUIDE_HUB.path);
  const cards = GUIDE_HUB.guideCards.map((c) => `<article><p>${esc(c.eyebrow)}</p><h2><a href="${esc(c.href)}" style="${A}">${esc(c.title)}</a></h2><p>${esc(c.description)}</p></article>`).join("");
  return [
    crumbHtml([["Home", "/"], ["Guides", null]]),
    `<h1>${esc(GUIDE_HUB.h1)}</h1>`,
    `<p class="guide-dek">${esc(GUIDE_HUB.intro)}</p>`,
    cards,
    moduleHtml(mod),
    ctaHtml(),
  ].join("");
}

export function guideSeoPage(path: string, sets: SeoSet[]): SeoPage | null {
  const catalog = catalogOf(sets);
  if (path === GUIDE_HUB.path) {
    return {
      status: 200,
      title: GUIDE_HUB.title,
      description: GUIDE_HUB.metaDescription,
      canonical: `${ORIGIN}${path}`,
      noindex: false,
      h1: GUIDE_HUB.h1,
      main: hubMain(catalog),
      hideLoader: true,
      ogImage: ogFor(path),
      jsonld: {
        "@context": "https://schema.org",
        "@graph": [
          breadcrumb([["Home", "/"], ["Guides", "/guides"]]),
          {
            "@type": "CollectionPage",
            "@id": `${ORIGIN}/guides#collection`,
            name: GUIDE_HUB.h1,
            description: GUIDE_HUB.intro,
            url: `${ORIGIN}/guides`,
            hasPart: GUIDE_PAGES.map((g) => ({
              "@type": "Article",
              "@id": `${ORIGIN}${g.path}#article`,
              name: g.h1,
              url: `${ORIGIN}${g.path}`,
            })),
          },
        ],
      },
    };
  }
  const page = guideByPath(path);
  if (!page) return null;
  const og = GUIDE_OG[path];
  return {
    status: 200,
    title: page.title,
    description: page.metaDescription,
    canonical: `${ORIGIN}${path}`,
    noindex: false,
    h1: page.h1,
    main: guideMain(page, catalog),
    hideLoader: true,
    ogImage: ogFor(path),
    jsonld: {
      "@context": "https://schema.org",
      "@graph": [
        breadcrumb([["Home", "/"], ["Guides", "/guides"], [page.crumb, page.path]]),
        {
          "@type": "Article",
          "@id": `${ORIGIN}${page.path}#article`,
          headline: page.h1,
          description: page.dek,
          image: og ? `${ORIGIN}${og.file}?v=1` : undefined,
          author: { "@type": "Person", "@id": `${ORIGIN}/about#dave-maloney`, name: "Dave Maloney", url: `${ORIGIN}/about` },
          publisher: { "@id": `${ORIGIN}/#org` },
          datePublished: guidePublished(page),
          dateModified: guideUpdated(page),
          mainEntityOfPage: { "@type": "WebPage", "@id": `${ORIGIN}${page.path}` },
          inLanguage: "en",
        },
        faqNodes([page.tldr, ...page.faqs]),
      ],
    },
  };
}

/** Collector FAQs and the guide module for the two Topps set pages. */
export function withCollectorGuides(page: SeoPage, set: SeoSet, sets: SeoSet[]): SeoPage {
  const faqs = collectorFaqsForSet(set.id);
  const moduleKey = collectorModuleKey(set.id);
  if (!faqs.length || !moduleKey || !page.main) return page;
  const catalog = catalogOf(sets);
  const currentPath = `/sets/${set.slug}`;
  const faqHtml = faqs.map((f) => plainBlock(f, catalog, currentPath)).join("");
  const mod = moduleHtml(resolveInternalModule(moduleKey, catalog, currentPath));
  const reference = `<h2>About the full set</h2>`;
  const nav = `<nav aria-label="PackPTS">`;
  let main = page.main;
  if (main.includes(reference)) main = main.replace(reference, `${faqHtml}${reference}`);
  else if (main.includes(nav)) main = main.replace(nav, `${faqHtml}${nav}`);
  else main += faqHtml;
  main = main.includes(nav) ? main.replace(nav, `${mod}${nav}`) : `${main}${mod}`;
  const jsonld = page.jsonld ? JSON.parse(JSON.stringify(page.jsonld)) as Record<string, unknown> : null;
  const graph = jsonld && Array.isArray((jsonld as { "@graph"?: unknown[] })["@graph"])
    ? (jsonld as { "@graph": Record<string, unknown>[] })["@graph"]
    : null;
  const faq = graph?.find((n) => n["@type"] === "FAQPage");
  if (faq && Array.isArray(faq.mainEntity)) {
    faq.mainEntity.push(...(faqNodes(faqs).mainEntity));
  }
  return { ...page, main, ...(jsonld ? { jsonld } : {}) };
}

export function guideAnswerCounts(page: GuidePageCopy): number[] {
  return [page.tldr.answer, ...page.sections.map((s) => s.answer), ...page.faqs.map((f) => f.answer)].map(answerWordCount);
}

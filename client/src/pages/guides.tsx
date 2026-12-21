import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { SETS_POLISH, setShareSlug } from "@/lib/setsPolish";
import {
  GUIDE_HUB,
  guideByPath,
  guideUpdated,
  liveHref,
  resolveInternalModule,
  resolveTieInHref,
  updatedLabel,
  type CatalogSet,
  type GuideLink,
  type ResolvedModule,
} from "@shared/questionGuides";

const linkClass = "underline text-foreground focus-visible:ring-1 focus-visible:ring-ring";

function readInlineSets(): CatalogSet[] | null {
  if (typeof document === "undefined") return null;
  const el = document.getElementById("pp-guide-sets");
  if (!el?.textContent) return null;
  try {
    const rows = JSON.parse(el.textContent) as CatalogSet[];
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

function useGuideCatalog(): CatalogSet[] {
  const inline = readInlineSets();
  const query = useQuery({
    queryKey: ["/api/sets", "guides"],
    enabled: !inline,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await fetch("/api/sets?limit=50");
      if (!res.ok) return [] as CatalogSet[];
      const body = await res.json() as { sets?: { id: string; setName: string; year?: number | null; sport?: string | null; brand?: string | null }[] };
      return (body.sets ?? []).map((row) => ({
        id: row.id,
        setName: row.setName,
        slug: setShareSlug(row.setName, row.id),
        year: row.year ?? null,
        sport: row.sport ?? null,
        brand: row.brand ?? null,
      }));
    },
  });
  return inline ?? query.data ?? [];
}

function TextLink({ href, children }: { href: string; children: string }) {
  const className = `${linkClass} inline-block py-2 sm:py-0`;
  if (href.startsWith("http")) {
    return <a href={href} className={className} rel="nofollow noopener">{children}</a>;
  }
  return <Link href={href} className={className}>{children}</Link>;
}

function AnswerText({ answer, links, catalog, currentPath }: { answer: string; links?: GuideLink[]; catalog: CatalogSet[]; currentPath: string }) {
  const pending = (links ?? []).flatMap((link) => {
    const href = liveHref(link.href, catalog);
    return href && href !== currentPath ? [{ label: link.label, href }] : [];
  });
  const nodes: ReactNode[] = [];
  let i = 0;
  let key = 0;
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
      nodes.push(answer.slice(i));
      break;
    }
    nodes.push(answer.slice(i, bestAt));
    const link = pending[bestN];
    nodes.push(<TextLink key={key++} href={link.href}>{link.label}</TextLink>);
    pending.splice(bestN, 1);
    i = bestAt + link.label.length;
  }
  return <>{nodes}</>;
}

function Related({ links, catalog, currentPath }: { links?: GuideLink[]; catalog: CatalogSet[]; currentPath: string }) {
  const items = (links ?? []).flatMap((l) => {
    const href = liveHref(l.href, catalog);
    return href && href !== currentPath ? [{ label: l.label, href }] : [];
  });
  if (!items.length) return null;
  return (
    <p className="mt-4 text-sm text-muted-foreground">
      <span>Related:</span>{" "}
      {items.map((l, i) => (
        <span key={l.href}>{i > 0 ? " · " : ""}<TextLink href={l.href}>{l.label}</TextLink></span>
      ))}
    </p>
  );
}

function LinkModule({ mod }: { mod: ResolvedModule }) {
  if (!mod.heading || mod.sets.length + mod.guides.length + mod.hubs.length + (mod.daily ? 1 : 0) === 0) return null;
  return (
    <nav aria-labelledby="internal-links-h" className="bg-card border border-card-border rounded-lg p-4 sm:p-6">
      <h2 id="internal-links-h" className="text-xl font-semibold">{mod.heading}</h2>
      {mod.sets.length ? (
        <ul className="mt-4 space-y-2 sm:grid sm:grid-cols-2 sm:gap-x-6">
          {mod.sets.map((l) => <li key={l.href}><TextLink href={l.href}>{l.label}</TextLink></li>)}
        </ul>
      ) : null}
      {mod.guides.length || mod.hubs.length || mod.daily ? (
        <div className="border-t border-border pt-4 mt-4">
          {mod.guides.length ? (
            <ul className="space-y-2">
              {mod.guides.map((l) => <li key={l.href}><TextLink href={l.href}>{l.label}</TextLink></li>)}
            </ul>
          ) : null}
          {mod.hubs.length ? (
            <ul className="mt-2 space-y-2">
              {mod.hubs.map((l) => <li key={l.href}><TextLink href={l.href}>{l.label}</TextLink></li>)}
            </ul>
          ) : null}
          {mod.daily ? <p className="mt-2"><TextLink href={mod.daily.href}>{mod.daily.label}</TextLink></p> : null}
        </div>
      ) : null}
    </nav>
  );
}

function PlayCtas() {
  return (
    <div className="flex flex-col sm:flex-row gap-3">
      <Link href="/daily"><Button size="lg" className="w-full min-h-11">Play the Daily 5</Button></Link>
      <Link href="/sets"><Button size="lg" variant="outline" className="w-full min-h-11">Browse sets</Button></Link>
    </div>
  );
}

function Crumbs({ items }: { items: { label: string; href?: string }[] }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap gap-2 text-sm text-muted-foreground list-none p-0">
        {items.map((item, i) => (
          <li key={item.label}>
            {item.href && i < items.length - 1 ? <Link href={item.href} className={linkClass}>{item.label}</Link> : item.label}
            {i < items.length - 1 ? " /" : ""}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export default function GuidesPage() {
  const [location] = useLocation();
  const path = location.split("?")[0].replace(/\/+$/, "") || "/";
  const catalog = useGuideCatalog();
  const shell = "mx-auto max-w-2xl px-4 sm:px-6 pt-6 pb-[calc(6rem+env(safe-area-inset-bottom))] space-y-6 md:space-y-8";

  if (path === "/guides") {
    const mod = resolveInternalModule(GUIDE_HUB.module, catalog, path);
    return (
      <div className={shell} data-testid="page-guides">
        <Crumbs items={[{ label: "Home", href: "/" }, { label: "Guides" }]} />
        <h1 className="text-3xl font-bold leading-tight sm:text-4xl">{GUIDE_HUB.h1}</h1>
        <p className="text-lg text-muted-foreground">{GUIDE_HUB.intro}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
          {GUIDE_HUB.guideCards.map((card) => (
            <article key={card.href} className="relative bg-card border border-card-border rounded-xl p-4 focus-within:ring-1 focus-within:ring-ring">
              <p className="text-[11px] font-medium tracking-[0.18em]" style={{ color: SETS_POLISH.gold }}>{card.eyebrow}</p>
              <h2 className="text-xl font-semibold mt-2"><Link href={card.href} className={`${linkClass} after:absolute after:inset-0`}>{card.title}</Link></h2>
              <p className="text-sm text-muted-foreground mt-2">{card.description}</p>
            </article>
          ))}
        </div>
        <LinkModule mod={mod} />
        <PlayCtas />
      </div>
    );
  }

  const page = guideByPath(path);
  if (!page) return null;
  const mod = resolveInternalModule(page.module, catalog, path);
  const updated = guideUpdated(page);
  const tieHref = resolveTieInHref(page.tieIn.link.href, catalog);
  return (
    <div className={shell} data-testid="page-guide">
      <Crumbs items={[{ label: "Home", href: "/" }, { label: "Guides", href: "/guides" }, { label: page.crumb }]} />
      <p className="text-[11px] font-medium tracking-[0.18em]" style={{ color: SETS_POLISH.gold }}>{page.eyebrow}</p>
      <h1 className="text-3xl font-bold leading-tight sm:text-4xl">{page.h1}</h1>
      <p className="text-lg text-muted-foreground">{page.dek}</p>
      <p className="text-sm text-muted-foreground">
        By PackPTS · Founder: <Link href="/about#dave-maloney" className={linkClass}>Dave Maloney</Link>
        {" · Updated "}
        <time dateTime={updated}>{updatedLabel(updated)}</time>
      </p>
      <section id={page.tldr.id} aria-labelledby={`${page.tldr.id}-q`} className="bg-card border border-card-border rounded-lg p-4 sm:p-6 border-l-4 scroll-mt-20" style={{ borderLeftColor: SETS_POLISH.gold }}>
        <h2 id={`${page.tldr.id}-q`} className="text-xl sm:text-2xl font-semibold leading-snug">{page.tldr.question}</h2>
        <p className="mt-3 sm:mt-4 text-base sm:text-lg leading-relaxed text-foreground">{page.tldr.answer}</p>
        <p className="mt-4 text-base">{page.tieIn.text} <TextLink href={tieHref}>{page.tieIn.link.label}</TextLink></p>
        <Related links={page.tldr.related} catalog={catalog} currentPath={path} />
      </section>
      {page.sections.length >= 3 ? (
        <nav aria-label="On this page">
          <p className="text-sm font-semibold">On this page</p>
          <ol className="mt-2 space-y-1 list-decimal pl-5">
            {page.sections.map((s) => <li key={s.id}><a href={`#${s.id}`} className={linkClass}>{s.h2}</a></li>)}
            <li><a href="#questions" className={linkClass}>Questions</a></li>
          </ol>
        </nav>
      ) : null}
      {page.sections.map((section) => (
        <section key={section.id} id={section.id} aria-labelledby={`${section.id}-h`} className="space-y-3 scroll-mt-20">
          <h2 id={`${section.id}-h`} className="text-xl font-semibold">{section.h2}</h2>
          <p className="text-base leading-relaxed text-foreground">{section.answer}</p>
          <Related links={section.related} catalog={catalog} currentPath={path} />
        </section>
      ))}
      <h2 id="questions" className="text-xl font-semibold">Questions</h2>
      {page.faqs.map((faq) => (
        <section key={faq.id} id={faq.id} className="border-t border-border pt-4 scroll-mt-20">
          <h3 className="text-lg font-semibold">{faq.question}</h3>
          <p className="mt-2 text-base leading-relaxed text-foreground">
            <AnswerText answer={faq.answer} links={faq.answerLinks} catalog={catalog} currentPath={path} />
          </p>
        </section>
      ))}
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Sources</h2>
        <ul className="space-y-2">
          {page.sources.map((s) => <li key={s.href}><TextLink href={s.href}>{s.label}</TextLink></li>)}
        </ul>
      </section>
      <LinkModule mod={mod} />
      <PlayCtas />
    </div>
  );
}

import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { setShareSlug } from "@/lib/setsPolish";
import {
  browseMoreLinks,
  fillHubTokens,
  resolveHubPath,
  type HubSet,
} from "@shared/setHubs";
import hubKit from "../../../docs/seo/content/set-hubs.json";

const linkClass = "underline text-foreground focus-visible:ring-1 focus-visible:ring-ring";

function readInlineSets(): HubSet[] | null {
  if (typeof document === "undefined") return null;
  const el = document.getElementById("pp-guide-sets");
  if (!el?.textContent) return null;
  try {
    const rows = JSON.parse(el.textContent) as HubSet[];
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

function useHubSets(): HubSet[] {
  const inline = readInlineSets();
  const query = useQuery({
    queryKey: ["/api/sets", "hubs"],
    enabled: !inline,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await fetch("/api/sets?limit=50");
      if (!res.ok) return [] as HubSet[];
      const body = await res.json() as { sets?: { id: string; setName: string; year?: number | null; sport?: string | null; brand?: string | null; cardCount?: number; createdAt?: string | null }[] };
      return (body.sets ?? []).map((row) => ({
        id: row.id,
        setName: row.setName,
        slug: setShareSlug(row.setName, row.id),
        year: row.year ?? null,
        sport: row.sport ?? null,
        brand: row.brand ?? null,
        cardCount: Number(row.cardCount) || 0,
        createdAt: row.createdAt ?? null,
      }));
    },
  });
  return inline ?? query.data ?? [];
}

export default function SetHubPage() {
  const [location] = useLocation();
  const path = location.split("?")[0].replace(/\/+$/, "") || "/";
  const sets = useHubSets();
  const resolved = resolveHubPath(path, sets);
  const shell = "mx-auto max-w-2xl px-4 sm:px-6 pt-6 pb-[calc(6rem+env(safe-area-inset-bottom))] space-y-6 md:space-y-8";

  if (resolved.status !== "ok") {
    return (
      <div className={shell} data-testid="page-set-hub">
        <h1 className="text-3xl font-bold">Sets</h1>
        <p><Link href="/sets" className={linkClass}>Browse sets</Link></p>
      </div>
    );
  }

  const hub = resolved.hub;
  const src = hubKit[hub.kind];
  const title = fillHubTokens(src.h1, hub);
  const answer = fillHubTokens(src.answer, hub);
  const facts = fillHubTokens(hubKit.facts, hub);
  const faqs = src.faqs.map((faq) => ({ question: fillHubTokens(faq.question, hub), answer: fillHubTokens(faq.answer, hub) }));
  const more = browseMoreLinks(hub, sets);

  return (
    <div className={shell} data-testid="page-set-hub">
      <nav aria-label="Breadcrumb">
        <ol className="flex flex-wrap gap-2 text-sm text-muted-foreground list-none p-0">
          <li><Link href="/" className={linkClass}>Home</Link> /</li>
          <li><Link href="/sets" className={linkClass}>Sets</Link> /</li>
          <li>{hub.label}</li>
        </ol>
      </nav>
      <h1 className="text-3xl font-bold leading-tight sm:text-4xl">{title}</h1>
      <p className="text-lg text-muted-foreground">{answer}</p>
      <p>{facts}</p>
      <h2 className="text-xl font-semibold">Sets in this hub</h2>
      <ul className="space-y-2">
        {hub.members.map((set) => (
          <li key={set.id}>
            <Link href={`/sets/${set.slug}`} className={linkClass}>{set.setName}</Link>
            {` · ${set.year ?? ""} · ${set.brand ?? ""} · ${set.sport ?? ""} · ${set.cardCount} cards in play`}
          </li>
        ))}
      </ul>
      {more.length ? (
        <>
          <h2 className="text-xl font-semibold">Browse more</h2>
          <ul className="space-y-2">
            {more.map((link) => <li key={link.href}><Link href={link.href} className={linkClass}>{link.label}</Link></li>)}
          </ul>
        </>
      ) : null}
      <h2 className="text-xl font-semibold">Questions</h2>
      {faqs.map((faq) => (
        <section key={faq.question} className="border-t border-border pt-4">
          <h3 className="text-lg font-semibold">{faq.question}</h3>
          <p className="mt-2">{faq.answer}</p>
        </section>
      ))}
      <p><Link href="/daily" className={linkClass}>Play the Daily 5</Link></p>
      <p><Link href="/sets" className={linkClass}>Browse sets</Link></p>
    </div>
  );
}

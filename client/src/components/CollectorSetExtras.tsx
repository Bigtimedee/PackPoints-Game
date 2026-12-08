import { Link } from "wouter";
import { collectorFaqsForSet, collectorModuleKey, resolveInternalModule } from "@shared/questionGuides";

const linkClass = "underline text-foreground inline-block py-2";

/** Collector questions and guide links for the 1986 and 1987 Topps set pages. */
export function CollectorSetExtras({ setId, slug }: { setId: string; slug: string }) {
  const key = collectorModuleKey(setId);
  const faqs = collectorFaqsForSet(setId);
  if (!key || !faqs.length) return null;
  const mod = resolveInternalModule(key, [], `/sets/${slug}`);
  return (
    <section className="space-y-4" data-testid="set-collector-guides">
      <h2 className="text-xl font-semibold">Questions</h2>
      {faqs.map((faq) => (
        <section key={faq.id} id={faq.id} className="border-t border-border pt-4">
          <h3 className="text-lg font-semibold">{faq.question}</h3>
          <p className="mt-2 text-base leading-relaxed">{faq.answer}</p>
        </section>
      ))}
      <nav aria-labelledby="internal-links-h" className="bg-card border border-card-border rounded-lg p-4">
        <h2 id="internal-links-h" className="text-xl font-semibold">{mod.heading}</h2>
        <ul className="mt-4 space-y-2">
          {mod.guides.map((link) => (
            <li key={link.href}><Link href={link.href} className={linkClass}>{link.label}</Link></li>
          ))}
        </ul>
        {mod.daily ? <p className="mt-2"><Link href={mod.daily.href} className={linkClass}>{mod.daily.label}</Link></p> : null}
      </nav>
    </section>
  );
}

/**
 * A family member's Now after the trip: they're home as the page's own title, the Keepsake, then `children` (the whole
 * route's map) and the latest posts to react to. No schedule.
 */
import type { ReactNode } from "react";
import { Link } from "react-router";
import { JournalPostCard } from "@/components/family/JournalPostCard";
import { SectionTitle } from "@/components/PageHeader";
import { t } from "@/i18n";
import { sharedPosts } from "@/lib/recap";
import type { JournalPost } from "@/shared/api";

const LATEST = 3;

export function FamilyAfter({ posts, children }: { posts: readonly JournalPost[]; children?: ReactNode }) {
  const f = t.aftertrip.family;
  const latest = sharedPosts([...posts].sort((a, b) => b.created_at.localeCompare(a.created_at))).slice(0, LATEST);
  return (
    <div className="space-y-8">
      <section className="max-w-xl">
        <h1 className="font-display text-display leading-tight font-medium text-balance sm:text-hero">{f.home}</h1>
        <p className="mt-2 text-copy text-ink-2">{f.homeBody}</p>
        <Link to="/keepsake" className="btn btn-primary mt-5">
          {f.open}
        </Link>
      </section>
      {children}
      {latest.length > 0 && (
        <section className="max-w-xl space-y-3">
          <SectionTitle aside={<Link to="/journal" className="hit text-sm text-ink-2 underline">{t.family.now.allPosts}</Link>}>{f.latest}</SectionTitle>
          <p className="text-sm text-ink-2">{f.react}</p>
          {latest.map((p) => (
            <JournalPostCard key={p.id} post={p} showDay />
          ))}
        </section>
      )}
    </div>
  );
}

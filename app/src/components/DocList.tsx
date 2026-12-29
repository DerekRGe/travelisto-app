import clsx from "clsx";
import { ChevronRight, FileText } from "lucide-react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { groupPages, useContent } from "@/lib/content";
import { fmtDate } from "@/lib/dates";
import { EmptyState } from "./EmptyState";
import { LoadError } from "./LoadError";
import { SectionTitle } from "./PageHeader";
import { SkeletonList } from "./Skeleton";

/**
 * Lists the markdown docs for a route group (PageMeta.group), e.g. every file in
 * research/food/. FeatureScaffold shows it only when a page opts in (showDocs).
 *   <GroupDocs group="food" />                  // with a "Guides & notes" heading
 *   <GroupDocs group="prepare" title="How-to guides" exclude={["prepare/checklist"]} />
 * `zh` is accepted for older callers but no longer rendered.
 */
export function GroupDocs({
  group,
  title = t.explore.docs.guidesNotes,
  exclude = [],
  emptyHint,
  className,
}: {
  group: string;
  title?: string;
  /** @deprecated ignored */
  zh?: string;
  exclude?: string[];
  emptyHint?: string;
  className?: string;
}) {
  const { data, status, reload } = useContent();
  const pages = groupPages(data?.pages, group).filter((p) => !exclude.includes(p.slug));
  return (
    <section className={className}>
      <SectionTitle>{title}</SectionTitle>
      {!data && status === "error" ? (
        <LoadError compact onRetry={reload} />
      ) : !data ? (
        <SkeletonList rows={2} />
      ) : pages.length ? (
        <DocLinks pages={pages} />
      ) : (
        <EmptyState compact title={t.explore.docs.nothingWritten} body={emptyHint ?? t.explore.docs.notesHint} />
      )}
    </section>
  );
}

export function DocLinks({ pages, className }: { pages: { slug: string; title: string; summary?: string; updated?: string }[]; className?: string }) {
  return (
    <ul className={clsx("stagger grid gap-2 sm:grid-cols-2", className)}>
      {pages.map((p, i) => (
        <li key={p.slug} style={{ ["--i" as string]: i }}>
          <Link
            to={`/${p.slug}`}
            className="press card group flex h-full items-start gap-3 p-3.5 transition-[border-color] duration-(--motion-fast) hover:border-line-strong"
          >
            <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-sunken text-ink-3">
              <FileText size={16} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium leading-snug text-ink">{p.title}</span>
              {p.summary && <span className="mt-0.5 line-clamp-2 block text-meta leading-snug text-ink-3">{p.summary}</span>}
              {p.updated && <span className="mt-1 block text-xs text-ink-3">{t.explore.docs.updated(fmtDate(p.updated))}</span>}
            </span>
            <ChevronRight size={16} className="mt-2 shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

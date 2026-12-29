import clsx from "clsx";
import { TravelersOnly } from "@/components/TravelersOnly";
import { useOptionalPeople } from "@/lib/people";
import { isPrivateGroup } from "@/shared/plan-split";
import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router";
import type { Page } from "@/shared/schema";
import { t } from "@/i18n";
import { Avatar } from "@/components/Avatar";
import { DocContent } from "@/components/DocContent";
import { isNestedTask } from "@/components/prepare/usePrep";
import { TopicPage } from "@/components/prepare/TopicPage";
import { LoadError } from "@/components/LoadError";
import { PageHeader } from "@/components/PageHeader";
import { EditPlanLink } from "@/components/planedit/EditPlanLink";
import { editHref } from "@/lib/plan-links";
import { PrivatePlanNotice } from "@/components/PrivatePlanNotice";
import { usePages } from "@/lib/content";
import { fmtDate } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import NotFoundPage from "./NotFoundPage";
import { safeDecode } from "@/shared/safe-decode";
import { scrollBehavior } from "@/lib/motion";
import { tripSettings } from "@/shared/trip-settings";

/** Catch-all route: renders the markdown page whose slug matches the URL, else 404. */
export function DocRoute() {
  const { pathname } = useLocation();
  // A malformed escape names no page.
  const slug = (safeDecode(pathname) ?? "\u0000").replace(/^\/+|\/+$/g, "");
  const { bySlug, status, reload, private: priv } = usePages();
  const page = bySlug.get(slug);
  const people = useOptionalPeople();
  const privatePage = isPrivateGroup(slug.split("/")[0]);
  if (page)
    return (
      <>
        {privatePage && <PrivatePlanNotice priv={priv} className="mb-4" />}
        <DocPage page={page} />
      </>
    );
  if (status === "error") return <LoadError onRetry={reload} className="mt-6" />;
  // Bookings and budget pages come with the travelers' part of the plan, a moment later (src/lib/content.ts).
  if (privatePage) {
    if (people?.isFamily) return <TravelersOnly>{null}</TravelersOnly>;
    if (priv.status === "loading") return <DocSkeleton />;
    if (priv.status === "error") return <LoadError onRetry={priv.reload} message={t.shell.privateFailed} className="mt-6" />;
  }
  if (status === "ready") return <NotFoundPage />;
  return <DocSkeleton />;
}

export function DocSkeleton() {
  return (
    <div className="space-y-4 pt-2" aria-busy>
      <div className="skeleton h-4 w-28" />
      <div className="skeleton h-10 w-2/3" />
      <div className="skeleton mt-8 h-4 w-full" />
      <div className="skeleton h-4 w-11/12" />
      <div className="skeleton h-4 w-4/5" />
    </div>
  );
}

/** A markdown page from the repo, with TOC (desktop) and per-person task checkboxes. Prepare guides render as topic pages. */
export function DocPage({ page }: { page: Page }) {
  if (page.group === "prepare" && page.topic) return <TopicPage page={page} />;
  return <MarkdownPage page={page} />;
}

function MarkdownPage({ page }: { page: Page }) {
  const toc = page.headings.filter((h) => h.depth === 2 || h.depth === 3);
  useEffect(() => {
    document.title = `${page.title} · ${tripSettings().shortName}`;
    return () => {
      document.title = tripSettings().shortName;
    };
  }, [page.title]);

  return (
    <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_200px] xl:gap-10">
      <article className="min-w-0">
        <PageHeader
          title={page.title}
          meta={
            <>
              {page.updated && <span>{t.explore.docs.updated(fmtDate(page.updated, true))}</span>}
              <EditPlanLink to={editHref("pages", page.path)} name={page.title} />
            </>
          }
        />
        {page.tasks.length > 0 && <TaskProgress page={page} />}
        <DocContent html={page.html} />
      </article>
      {toc.length > 2 && <Toc headings={toc} />}
    </div>
  );
}

function TaskProgress({ page }: { page: Page }) {
  const people = usePeople();
  // Count top-level tasks only; nested "- [ ]" lists are reference items (same rule as the Prepare hub)
  const tasks = useMemo(() => {
    const doc = new DOMParser().parseFromString(page.html, "text/html");
    const nested = new Set(Array.from(doc.querySelectorAll<HTMLElement>("li[data-task-id]")).filter(isNestedTask).map((li) => li.dataset.taskId));
    return page.tasks.filter((task) => !nested.has(task.id));
  }, [page]);
  const total = tasks.length;
  const doneFor = (user: string) => tasks.filter((task) => people.isTicked(task.id, user) ?? task.done).length;
  return (
    <div className="card mb-8 flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3">
      <span className="subhead">{t.explore.docs.progress}</span>
      {people.travelers.map((name) => {
        const n = doneFor(name);
        return (
          <span key={name} className="flex min-w-[8rem] flex-1 items-center gap-2">
            <Avatar name={name} size={24} />
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-sunken">
              <span className="block h-full rounded-full bg-positive transition-[width] duration-(--motion-slow)" style={{ width: `${(n / total) * 100}%` }} />
            </span>
            <span className="text-xs tabular-nums text-ink-3">
              {n}/{total}
            </span>
          </span>
        );
      })}
    </div>
  );
}

function Toc({ headings }: { headings: Page["headings"] }) {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    const els = headings.map((h) => document.getElementById(h.id)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-80px 0px -65% 0px" },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [headings]);
  return (
    <nav aria-label={t.explore.docs.onThisPage} className="hidden xl:block">
      <div className="sticky top-[calc(2.5rem+var(--dev-bar-h,0px))] max-h-[calc(100dvh-5rem-var(--dev-bar-h,0px))] overflow-y-auto">
        <div className="subhead mb-3">{t.explore.docs.onThisPage}</div>
        <ul className="space-y-1 border-l border-line text-meta">
          {headings.map((h) => (
            <li key={h.id}>
              <a
                href={`#${h.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  document.getElementById(h.id)?.scrollIntoView({ behavior: scrollBehavior() });
                  history.replaceState(history.state, "", `#${h.id}`);
                }}
                className={clsx(
                  "-ml-px block border-l py-1 leading-snug transition-colors duration-(--motion-fast)",
                  h.depth === 3 ? "pl-6" : "pl-3",
                  active === h.id ? "border-accent text-ink" : "border-transparent text-ink-3 hover:text-ink-2",
                )}
              >
                {h.text}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

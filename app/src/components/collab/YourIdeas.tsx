import { ArrowRight } from "lucide-react";
import { Link } from "react-router";
import { t } from "@/i18n";
import type { BacklogItem, BacklogStatus } from "@/shared/api";
import { timeAgo } from "@/lib/dates";
import { usePlanLinks } from "@/lib/items";
import { usePeople } from "@/lib/people";

export type IdeaOutcome = "open" | "plan" | "no";

/** Where an idea ended up, in three plain states: still open, in the plan, or not this time. */
export function ideaOutcome(status: BacklogStatus): IdeaOutcome {
  return status === "accepted" || status === "done" ? "plan" : status === "declined" ? "no" : "open";
}

/** The outcome in words (the plan and no wording is the Ideas status wording; "Open" is this area's). */
export function outcomeLabel(o: IdeaOutcome): string {
  return o === "plan" ? t.collab.statuses.done : o === "no" ? t.collab.statuses.declined : t.capture.yours.open;
}

/** "In the plan · Became: Siji Minfu" with a link to what the idea became. */
export function OutcomeLine({ item, className }: { item: BacklogItem; className?: string }) {
  const links = usePlanLinks().get(item.id) ?? [];
  const o = ideaOutcome(item.status);
  const first = links[0];
  return (
    <p className={className ?? "flex min-w-0 flex-wrap items-center gap-x-1.5 text-meta text-ink-3"}>
      <span className={o === "plan" ? "font-medium text-positive" : o === "no" ? "font-medium text-ink-2" : "font-medium text-ink-2"}>{outcomeLabel(o)}</span>
      {first && (
        <>
          <span aria-hidden>·</span>
          <span>{t.capture.yours.became}</span>
          <Link to={first.href} className="hit inline-flex min-h-6 min-w-0 items-center gap-1 font-medium text-ink underline decoration-line-strong underline-offset-2">
            <span className="truncate">{first.name}</span>
            {links.length > 1 && <span className="text-ink-3">+{links.length - 1}</span>}
          </Link>
        </>
      )}
    </p>
  );
}

/**
 * My latest three ideas with where each ended up, and "See all". For Home. Nothing for family or when I have none
 * and `hideWhenEmpty`.
 *
 *   <YourIdeas />   <YourIdeas hideWhenEmpty />
 */
export function YourIdeas({ hideWhenEmpty, limit = 3 }: { hideWhenEmpty?: boolean; limit?: number }) {
  const people = usePeople();
  const me = people.me?.name;
  const mine = (people.state?.backlog ?? []).filter((b) => people.isMe(b.created_by_id, b.created_by) && b.status !== "question").sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
  if (people.isFamily || !me) return null;
  if (!mine.length && hideWhenEmpty) return null;
  const y = t.capture.yours;
  return (
    <section aria-labelledby="your-ideas">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 id="your-ideas" className="font-display text-lg font-medium text-ink">
          {y.title}
        </h2>
        <Link to="/backlog" className="hit inline-flex min-h-11 items-center gap-1 text-sm text-ink-2 hover:text-ink">
          {y.seeAll} <ArrowRight size={14} aria-hidden />
        </Link>
      </div>
      {mine.length === 0 ? (
        <p className="text-sm text-ink-3">{y.none}</p>
      ) : (
        <ul className="card divide-y divide-line overflow-hidden">
          {mine.map((b) => (
            <li key={b.id} className="px-3.5 py-3">
              <Link to={`/backlog#${b.id}`} className="flex items-baseline justify-between gap-3">
                <span className="line-clamp-1 min-w-0 text-copy font-semibold text-ink [overflow-wrap:anywhere]">{b.title}</span>
                <time dateTime={b.created_at} className="shrink-0 text-xs whitespace-nowrap text-ink-3">
                  {timeAgo(b.created_at)}
                </time>
              </Link>
              <OutcomeLine item={b} className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-meta text-ink-3" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

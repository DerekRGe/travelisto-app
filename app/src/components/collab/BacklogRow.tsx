import { questionAudience } from "@/shared/idea-questions";
import clsx from "clsx";
import { Link2, MessageCircle, MessageCircleQuestionMark } from "lucide-react";
import { t } from "@/i18n";
import type { BacklogItem } from "@/shared/api";
import { IconTile } from "@/components/IconTile";
import { DotList } from "@/components/itemView";
import { timeAgo } from "@/lib/dates";
import { ASSISTANT_DISPLAY_NAME, noAssistant } from "@/lib/assistant";
import { useOptionalPeople } from "@/lib/people";
import { useNow } from "@/lib/clock";
import { cityName, useCities } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { WAIT_DAYS, waitedOver } from "@/shared/waits";
import { statusMeta, typeMeta } from "./meta";

/** A new idea the routine has not read after a day (roadmap O.10g): the trip's own clock, moved by the preview's day switch. */
export function useIdeaWaiting(item: Pick<BacklogItem, "status" | "created_at">): boolean {
  const now = useNow(60_000);
  return item.status === "new" && waitedOver(item.created_at, WAIT_DAYS.idea, now);
}

/** The coloured status word on line 2: a dot plus the label, so it never relies on colour alone. */
export function BacklogStatus({ item, className }: { item: BacklogItem; className?: string }) {
  const sm = statusMeta(item.status);
  const waiting = useIdeaWaiting(item);
  const byHand = noAssistant(useOptionalPeople()?.state?.triage);
  return (
    <span className={clsx("inline-flex items-center gap-1 font-medium whitespace-nowrap", className)} style={{ color: sm.tone }}>
      <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
      {sm.label}
      {waiting && (
        <span data-idea-waiting={item.id} className="font-normal text-highlight">
          · {byHand ? t.byHand.waits.idea : t.collab.waits.idea(ASSISTANT_DISPLAY_NAME)}
        </span>
      )}
    </span>
  );
}

/**
 * One idea as a two-line list row. Tapping it opens the idea's sheet (BacklogSheet); nothing
 * expands inline, so a list of hundreds stays scannable.
 *
 *   Line 1: [type tile] title ………………………… 3d ago
 *   Line 2:             ● Status · Westfield · Blair    🔗 2  💬 2   (🔗 = things it added to the plan)
 *
 *   <ul className="card divide-y divide-line"><li><BacklogRow item={b} onOpen={() => open(b.id)} selected={openId === b.id} /></li></ul>
 */
export function BacklogRow({ item, onOpen, selected, linked = 0 }: { item: BacklogItem; onOpen: () => void; selected?: boolean; /** How many plan items it became (usePlanLinks). */ linked?: number }) {
  const people = usePeople();
  const cities = useCities();
  const tm = typeMeta(item.type);
  const comments = people.commentsFor(item.id).length;
  const city = item.city ? cityName(cities, item.city).en : null;
  const pending = item.id.startsWith("tmp-");
  const declined = item.status === "declined";

  return (
    <button
      type="button"
      id={item.id}
      aria-haspopup="dialog"
      onClick={onOpen}
      disabled={pending}
      className={clsx(
        "flex w-full scroll-mt-[calc(10.5rem+env(safe-area-inset-top))] items-center gap-3 px-3.5 py-3 text-left transition-colors duration-(--motion-fast) hover:bg-sunken lg:scroll-mt-6",
        selected && "bg-accent-soft",
        pending && "is-dimmed",
      )}
    >
      <IconTile icon={tm.icon} tone={tm.tone} className={clsx(declined && "opacity-60 grayscale")} />
      <span className="block min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className={clsx("line-clamp-2 min-w-0 text-copy leading-snug font-semibold [overflow-wrap:anywhere] sm:line-clamp-1", declined ? "text-ink-2" : "text-ink")}>{item.title}</span>
          <time dateTime={item.created_at} className="shrink-0 text-xs whitespace-nowrap tabular-nums text-ink-3">
            {timeAgo(item.created_at)}
          </time>
        </span>
        <span className="mt-0.5 flex min-w-0 items-center gap-2 text-meta leading-snug text-ink-3">
          <span className="min-w-0 truncate">
            <DotList parts={[<BacklogStatus key="s" item={item} />, tm.label, city, item.created_by].filter(Boolean)} />
          </span>
          {linked > 0 && (
            <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-xs text-positive tabular-nums" role="img" aria-label={t.collab.backlogPage.linkedCount(linked)} title={t.collab.backlogPage.linkedCount(linked)}>
              <Link2 size={14} aria-hidden />
              {linked}
            </span>
          )}
          {comments > 0 && (
            <span className={clsx("inline-flex shrink-0 items-center gap-0.5 text-xs tabular-nums", !linked && "ml-auto")} role="img" aria-label={t.explore.card.comments(comments)}>
              <MessageCircle size={14} aria-hidden />
              {comments}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

/**
 * A question triage asked, pinned above the list: the question itself is the headline, the idea
 * it's about underneath, and whether anyone has answered since it was asked.
 */
export function QuestionRow({ item, onOpen, selected }: { item: BacklogItem; onOpen: () => void; selected?: boolean }) {
  const people = usePeople();
  const tx = t.collab.backlogPage;
  const answered = people.commentsFor(item.id).some((c) => c.created_at > item.updated_at);
  return (
    <button
      type="button"
      id={item.id}
      aria-haspopup="dialog"
      onClick={onOpen}
      className={clsx(
        "flex w-full scroll-mt-[calc(10.5rem+env(safe-area-inset-top))] items-start gap-3 px-3.5 py-3 text-left transition-colors duration-(--motion-fast) hover:bg-accent-soft/60 lg:scroll-mt-6",
        selected && "bg-accent-soft/60",
      )}
    >
      <MessageCircleQuestionMark size={20} className="mt-0.5 shrink-0 text-accent" aria-hidden />
      <span className="block min-w-0 flex-1">
        <span className="line-clamp-3 text-copy leading-snug font-medium text-ink [overflow-wrap:anywhere]">{item.resolution_note || t.collab.card.tellMore}</span>
        <span className="mt-1 flex min-w-0 items-center gap-2 text-meta leading-snug text-ink-3">
          <span className="min-w-0 truncate" title={item.title}>
            {t.collab.card.about} <span className="text-ink-2">{item.title}</span>
          </span>
          <span className={clsx("ml-auto shrink-0 font-medium", answered ? "text-positive" : "text-accent")}>{answered ? tx.answered : tx.waitingAnswer}</span>
        </span>
        {questionAudience(item) === "sharer" && <span className="mt-0.5 block text-meta leading-snug text-ink-3">{people.isMe(item.created_by_id, item.created_by) ? tx.askedOfYou : tx.askedOf(item.created_by)}</span>}
      </span>
      <span className="btn btn-secondary btn-sm pointer-events-none mt-0.5 hidden shrink-0 sm:inline-flex">{t.collab.card.answer}</span>
    </button>
  );
}

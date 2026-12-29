/** Journal posts where the plan is: on an item's sheet, and on a traveler's day. */
import { PenLine } from "lucide-react";
import { Link } from "react-router";
import { SectionTitle } from "@/components/PageHeader";
import { t } from "@/i18n";
import { tripToday } from "@/lib/dates";
import { tripSettings } from "@/shared/trip-settings";
import { useJournal } from "@/lib/journal";
import { usePeople } from "@/lib/people";
import { journalItemsOf } from "@/shared/api";
import { JournalPostCard, useMoveToComment } from "./JournalPostCard";

/**
 * The journal is for what happened, so posting opens on the item's day abroad (an undated item: once the trip
 * starts). Plans and questions before then go in its comments, which only the travelers see.
 */
export const canPostAbout = (date: string | undefined, today = tripToday()) => (date ?? tripSettings().dates.start) <= today;

/** Where "Journal about this" goes: the journal with its entry form open, this item linked and its day chosen. */
export const journalAboutHref = (itemId: string, date?: string) => `/journal?${new URLSearchParams({ item: itemId, ...(date ? { date } : {}) })}`;

/** This item's history across all dates, including posts that are also about other items; date only prefills a new post. */
export function ItemPosts({ itemId, date }: { itemId: string; date?: string }) {
  const { readOnly, viewer, accountGeneration } = usePeople();
  const journal = useJournal({ owner: viewer?.email, role: viewer?.role, generation: accountGeneration });
  const moveFor = useMoveToComment();
  const j = t.family.journal;
  const posts = journal.posts?.filter((p) => journalItemsOf(p).some((x) => x.id === itemId)) ?? [];
  // readOnly covers family, "View as family" and previews. Offline is fine: posts wait in the journal's own queue.
  const canWrite = !readOnly && canPostAbout(date);
  if (!canWrite && posts.length === 0) return null;
  return (
    <section aria-label={j.fromJournal} className="space-y-2 border-t border-line pt-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="subhead">{j.fromJournal}</h3>
        {canWrite && (
          <Link to={journalAboutHref(itemId, date)} className="btn btn-secondary btn-sm hit">
            <PenLine size={14} aria-hidden /> {j.writeAbout}
          </Link>
        )}
      </div>
      {posts.map((p) => (
        <JournalPostCard key={p.id} post={p} onItem={itemId} onMoveToComment={moveFor(p)} />
      ))}
    </section>
  );
}

/** A traveler's day: only posts filed under this date, including unlinked posts. */
export function DayPosts({ date }: { date: string }) {
  const journal = useJournal();
  const moveFor = useMoveToComment();
  const posts = journal.posts?.filter((p) => p.trip_date === date) ?? [];
  if (posts.length === 0) return null;
  return (
    <section className="mt-10 space-y-3">
      <SectionTitle>{t.family.journal.fromJournal}</SectionTitle>
      {posts.map((p) => (
        <JournalPostCard key={p.id} post={p} onMoveToComment={moveFor(p)} />
      ))}
    </section>
  );
}

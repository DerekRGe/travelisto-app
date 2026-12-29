/**
 * "3 posts · 12 photos" for a trip day (post-trip F4), from the shared journal feed. Renders nothing for a day
 * without posts. Loading the count loads the feed (the same copy every journal screen shares).
 *
 *   <DayPostCount date="2026-11-10" />
 *   const counts = useDayPostCounts(); counts.get("2026-11-10") // { posts, photos }
 */
import { useMemo } from "react";
import { t } from "@/i18n";
import { useJournalFeed } from "@/lib/journal";
import { countsByDay } from "@/lib/journal-social";

export function useDayPostCounts() {
  const feed = useJournalFeed();
  return useMemo(() => countsByDay(feed.posts), [feed.posts]);
}

export function DayPostCount({ date, className }: { date: string; className?: string }) {
  const c = useDayPostCounts().get(date);
  if (!c?.posts) return null;
  return <span className={className ?? "text-sm text-ink-3"}>{t.journal.dayCount(c.posts, c.photos)}</span>;
}

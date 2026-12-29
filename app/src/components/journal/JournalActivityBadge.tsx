/**
 * The quiet "3 new" on the Journal tab (post-trip F1/F4): new posts by others, and new reactions and replies, since
 * the person last opened the journal. Nothing when there's nothing new.
 */
import clsx from "clsx";
import { t } from "@/i18n";
import { useJournalActivity } from "@/lib/journal-social";
import { usePeople } from "@/lib/people";

export function JournalActivityBadge({ className }: { className?: string }) {
  const { viewer } = usePeople();
  const a = useJournalActivity({ enabled: !!viewer && !viewer.preview });
  if (!a.total) return null;
  return (
    <span className={clsx("rounded-full bg-sunken px-1.5 text-xs font-semibold tabular-nums text-ink-2", className)} aria-label={t.journal.activityLabel(a.newPosts, a.reactions + a.replies)} title={t.journal.activityLabel(a.newPosts, a.reactions + a.replies)}>
      {a.total > 99 ? "99+" : a.total}
    </span>
  );
}

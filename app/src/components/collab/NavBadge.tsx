import { t } from "@/i18n";
import { useContent } from "@/lib/content";
import { usePeople } from "@/lib/people";
import { changesetState } from "@/lib/trip";

/** Number of change sets waiting for my answer (0 when signed out or nothing pending). */
export function usePendingApprovals(): number {
  const { data } = useContent();
  const people = usePeople();
  if (!people.me) return 0;
  return (data?.changesets ?? []).filter((c) => !c.accepted_on && changesetState(c, people).awaitingMe).length;
}

/** Small accent count bubble for nav entries. Renders nothing at 0. */
export function CountBadge({ n, className }: { n: number; className?: string }) {
  if (!n) return null;
  return (
    <span
      className={"grid min-w-5 place-items-center rounded-full bg-accent px-1 text-xs leading-5 font-bold text-on-accent tabular-nums " + (className ?? "")}
      aria-label={t.collab.waitingForVote(n)}
    >
      {n}
    </span>
  );
}

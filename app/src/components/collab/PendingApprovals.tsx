import clsx from "clsx";
import { ChevronRight, Clock } from "lucide-react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { noAssistant } from "@/lib/assistant";
import { useNow } from "@/lib/clock";
import { useContent } from "@/lib/content";
import { usePeople, type PeopleApi } from "@/lib/people";
import { changesetState } from "@/lib/trip";
import type { ContentBundle } from "@/shared/schema";
import { closeWhen } from "./closeWhen";

/** Proposals still open that need my answer, the one closing first first. Empty for family and when signed out. */
export function pendingForMe(data: ContentBundle | undefined, people: PeopleApi, now: number) {
  if (!data || !people.me || !people.isTraveler) return [];
  return data.changesets
    .map((cs) => ({ cs, st: changesetState(cs, people, now) }))
    .filter(({ st }) => st.awaitingMe)
    .sort((a, b) => (a.st.rule.closesAt ?? "9999").localeCompare(b.st.rule.closesAt ?? "9999"));
}

/**
 * The strip at the very top of Home (post-trip review D4): "2 proposals need your answer · Next one passes in 5 h"
 * and one tap to the proposal that closes first. Renders nothing when nothing waits for me. Self-contained:
 *   <PendingApprovals />
 */
export function PendingApprovals({ className }: { className?: string }) {
  const { data } = useContent();
  const people = usePeople();
  const now = useNow(60_000);
  const list = pendingForMe(data, people, now);
  if (!list.length) return null;
  const first = list[0];
  const p = t.collab.pending;
  const when = pendingWhen(first.cs.options ? "decision" : "proposal", first.st.rule, now, noAssistant(people.state?.triage));
  return (
    <Link
      to={`/approvals#${first.cs.id}`}
      aria-label={[p.title(list.length), when, p.open].filter(Boolean).join(". ")}
      className={clsx(
        "card press group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors duration-(--motion-fast) hover:border-line-strong",
        className,
      )}
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-sm font-bold tabular-nums text-on-accent" aria-hidden>
        {list.length}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-copy font-semibold text-ink">{p.title(list.length)}</span>
        {/* The deadline wraps on a narrow phone rather than being cut off; the proposal's title may be. */}
        {when && (
          <span className="flex min-w-0 items-start gap-1 text-meta text-ink-2">
            <Clock size={13} className="mt-0.5 shrink-0" aria-hidden />
            <span data-deadline>{when}</span>
          </span>
        )}
        <span className="block truncate text-meta text-ink-3">{first.cs.title}</span>
      </span>
      <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}

/**
 * The first proposal's deadline, in the same words as its card (closeWhen): "Next one goes into the plan by Fri 20 Nov",
 * "Next one closes at 6 pm today", "On hold: changes asked for". Undefined when there's no deadline.
 */
export function pendingWhen(kind: "proposal" | "decision", rule: ReturnType<typeof changesetState>["rule"], now: number, byHand = false): string | undefined {
  const p = byHand ? { ...t.collab.pending, ...t.byHand.pending } : t.collab.pending;
  if (rule.ownerDecides) return p.ownerDecides;
  if (rule.state === "blocked") return p.onHold;
  if (rule.deferred) return t.collab.approval.waitsForAnswersBadge; // "majority" rule: nobody has answered yet
  const w = closeWhen(rule.closesAt, now);
  if (!w) return undefined;
  if (kind === "proposal" && rule.needsAll) return p.closes(w.at); // everyone must approve: silence is not a yes, so never "goes into the plan"
  if (kind === "decision") return p.closes(w.at);
  return rule.rule === "majority" ? p.goesInMajority(w.by) : p.goesIn(w.by);
}

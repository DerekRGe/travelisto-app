/**
 * The trip as it happened, for whoever is looking (Home after the trip, the Keepsake, the family Day page).
 * Reads only what that role may read: the plan they are served, the journal posts they may see, and
 * /api/presence (check-ins and Went/Skipped marks, which family may read). A traveler's own marks are laid over it
 * so a mark made a second ago, still queued on the phone, counts.
 *
 *   const r = useRecap();
 *   r.days                // RecapDayInput[]: the stops as each day now shows them
 *   r.presence            // who went where
 *   r.posts / r.shared    // everything I may see / without travelers-only posts
 */
import { useMemo } from "react";
import { type RecapDayInput } from "@/lib/recap";
import { useContent } from "@/lib/content";
import { useDayOverlay } from "@/lib/day-plan";
import { usePresence } from "@/lib/family-presence";
import { useJournal } from "@/lib/journal";
import { usePeople } from "@/lib/people";
import { sharedPosts } from "@/lib/recap";
import { planDay } from "@/shared/stop-edits";
import type { FamilyPresence } from "@/shared/api";
import type { Day } from "@/shared/schema";

export function useRecap() {
  const { data, status, reload } = useContent();
  const people = usePeople();
  const { viewer, accountGeneration } = people;
  const journal = useJournal({ owner: viewer?.email, role: viewer?.role, generation: accountGeneration });
  const served = usePresence();
  const overlay = useDayOverlay();
  const outcomes = people.stopOutcomes;

  const days = useMemo<RecapDayInput[]>(() => {
    const byDate = new Map((data?.days ?? []).map((d) => [d.date, d.stops]));
    return (data?.days ?? []).map((d: Day) => ({
      date: d.date,
      city: d.city,
      title: d.title,
      stops: planDay<Day["stops"][number]>(d.date, (x) => byDate.get(x), overlay).stops.map((r) => ({ key: r.key, title: r.stop.title, time: r.stop.time, ref: r.stop.ref, kind: r.stop.kind })),
    }));
  }, [data, overlay]);

  const presence = useMemo<FamilyPresence>(() => {
    // Travelers: their own marks (fresher than the served list) win; family have none of their own.
    const own = [...(outcomes?.values() ?? [])].map((o) => ({ stop_key: o.stop_key, outcome: o.outcome, at: o.set_at }));
    const mine = new Set(own.map((o) => o.stop_key));
    return { checkins: served.checkins, outcomes: [...own, ...served.outcomes.filter((o) => !mine.has(o.stop_key))] };
  }, [served, outcomes]);

  const posts = journal.posts;
  const shared = useMemo(() => sharedPosts(posts), [posts]);
  return { data, status, reload, days, presence, posts, shared, loaded: !!data && !!posts, people };
}

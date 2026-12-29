/** "Last heard from them: 2 hours ago", with where it came from in words. Plain when it has been quiet; never alarming. */
import { splitStopTitle } from "@/components/itinerary/Timeline";
import { t } from "@/i18n";
import { timeAgo } from "@/lib/dates";
import type { PlanEvent } from "@/lib/family-time";
import { lastHeard, QUIET_MS } from "@/lib/family-presence";
import type { FamilyPresence, JournalPost } from "@/shared/api";

export function LastHeard({ presence, posts, events, now }: { presence: FamilyPresence; posts: readonly JournalPost[]; events: readonly PlanEvent[]; now: number }) {
  const p = t.family.presence;
  const title = (key: string | null) => {
    const e = key ? events.find((x) => x.key === key) : undefined;
    return e ? splitStopTitle(e.title).name : null;
  };
  // A mark on a stop family can't see (a skipped detour) says nothing they could read, so it doesn't count. A skip
  // never headlines "last heard" either: it says where they aren't. It shows only in the day's list ("Didn't go").
  const seen: FamilyPresence = { ...presence, outcomes: presence.outcomes.filter((o) => o.outcome === "done" && title(o.stop_key)) };
  const last = lastHeard(seen, posts);
  if (!last) return <p className="text-sm text-ink-3">{p.none}</p>;
  const ago = timeAgo(new Date(last.at).toISOString());
  const s = last.source;
  const place = s.kind === "post" ? null : title(s.stopKey);
  const how =
    s.kind === "post" ? p.viaPost : s.kind === "checkin" ? (place ? p.viaCheckinAt(place) : p.viaCheckin) : p.viaWent(place ?? "");
  if (now - last.at >= QUIET_MS)
    return (
      <p className="text-sm text-ink-2">
        {p.quiet(ago)} <span className="text-ink-3">{how}.</span>
      </p>
    );
  return (
    <p className="text-ink-2">
      <span className="font-semibold text-ink">{p.lastHeard(ago)}</span>
      <br />
      <span className="text-sm">{s.kind === "checkin" && s.note ? `${how}: “${s.note}”` : how}</span>
    </p>
  );
}

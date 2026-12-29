/**
 * Planned versus confirmed (F2). The plan's times say what was meant to happen; only a traveler's Went/Skipped
 * mark or a check-in says what did. Family pages show three states per stop and never present the clock as fact.
 *
 *   const presence = usePresence();                         // GET /api/presence, refreshed every minute
 *   stopStatus(stop, presence)                              // planned | went | skipped | checkin
 *   lastHeard(presence, posts, (key) => titleOf(key), now)  // the newest sign of life, or null
 */
import { useEffect, useState } from "react";
import type { FamilyCheckIn, FamilyPresence, JournalPost } from "@/shared/api";
import { onClock } from "./clock";
import type { PlanEvent } from "./family-time";

export const NO_PRESENCE: FamilyPresence = { checkins: [], outcomes: [] };

export type StopStatus = { kind: "planned" } | { kind: "went"; at: number } | { kind: "skipped"; at: number } | { kind: "checkin"; at: number; note: string | null; travelers: string[] };

const ms = (iso: string) => Date.parse(iso);

/** A check-in beats a bare Went mark (it has the time); a Skipped mark beats both (the traveler changed their mind). */
export function stopStatus(stop: Pick<PlanEvent, "key">, p: FamilyPresence): StopStatus {
  if (!stop.key) return { kind: "planned" };
  const out = p.outcomes.find((o) => o.stop_key === stop.key);
  if (out?.outcome === "skipped") return { kind: "skipped", at: ms(out.at) };
  const ci = p.checkins.filter((c) => c.stop_key === stop.key).sort((a, b) => ms(b.at) - ms(a.at))[0];
  if (ci) return { kind: "checkin", at: ms(ci.at), note: ci.note, travelers: ci.travelers };
  if (out) return { kind: "went", at: ms(out.at) };
  return { kind: "planned" };
}

export interface LastHeard {
  at: number;
  /** Where it came from, so the page can say it in words. */
  source: { kind: "checkin"; stopKey: string | null; note: string | null } | { kind: "outcome"; stopKey: string; outcome: "done" | "skipped" } | { kind: "post" };
}

/** The newest of a check-in, a Went/Skipped mark and a journal post (posts that family can read). Null when there is none. */
export function lastHeard(p: FamilyPresence, posts: readonly Pick<JournalPost, "created_at" | "travelers_only">[] = []): LastHeard | null {
  const all: LastHeard[] = [
    ...p.checkins.map((c: FamilyCheckIn): LastHeard => ({ at: ms(c.at), source: { kind: "checkin", stopKey: c.stop_key, note: c.note } })),
    ...p.outcomes.map((o): LastHeard => ({ at: ms(o.at), source: { kind: "outcome", stopKey: o.stop_key, outcome: o.outcome } })),
    ...posts.filter((x) => !x.travelers_only).map((x): LastHeard => ({ at: ms(x.created_at), source: { kind: "post" } })),
  ].filter((x) => Number.isFinite(x.at));
  return all.sort((a, b) => b.at - a.at)[0] ?? null;
}

/** After this long without a sign, the page says so plainly (and without alarm). */
export const QUIET_MS = 24 * 3_600_000;

/** Check-ins and Went/Skipped marks, refreshed every minute and when the page comes back. Fails soft: no signal just means no news. */
export function usePresence(enabled = true): FamilyPresence {
  const [p, setP] = useState<FamilyPresence>(NO_PRESENCE);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = async () => {
      try {
        const res = await fetch("/api/presence", { credentials: "same-origin", signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return;
        const json = (await res.json()) as FamilyPresence;
        if (live && Array.isArray(json.checkins) && Array.isArray(json.outcomes)) setP(json);
      } catch {
        // Offline or slow: keep what we had.
      }
    };
    void load();
    const stop = onClock(60_000, () => void load());
    return () => {
      live = false;
      stop();
    };
  }, [enabled]);
  return p;
}

/**
 * Who a day's stop is for when it names no group: a stop of a journey only some take (a flight booked for one traveler) is
 * those travelers', from the leg's `travelers` (names) and `traveler_ids` (lib/plan-people.ts). Everyone's otherwise.
 *
 *   const partyOf = useJourneyParty();
 *   nowNext(stops, { minutes, me, partyOf });   // another traveler's flight is not my "Next"
 *   othersToday(stops, me, partyOf);            // it is shown apart, under their names
 */
import { useCallback } from "react";
import { useItemIndex } from "@/lib/items";
import type { StopParty } from "@/lib/now-next";
import type { TransportLeg } from "@/shared/schema";

/** A leg's travelers as a party; none when it is everyone's ("all", or not said). */
export function legParty(leg: Pick<TransportLeg, "travelers" | "traveler_ids"> | undefined): StopParty | undefined {
  const text = leg?.travelers?.trim();
  if (!text || text === "all") return undefined;
  const names = text.split(/\s*(?:,|\+|\band\b|&)\s*/).filter(Boolean);
  return names.length || leg?.traveler_ids?.length ? { ids: leg?.traveler_ids, names } : undefined;
}

export function useJourneyParty() {
  const index = useItemIndex();
  return useCallback(
    (p: { stop: { ref?: string } }): StopParty | undefined => {
      const ref = p.stop.ref ? index.get(p.stop.ref) : undefined;
      return ref?.kind === "transport" ? legParty(ref.item as TransportLeg) : undefined;
    },
    [index],
  );
}

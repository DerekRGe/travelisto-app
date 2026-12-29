/**
 * A night only some spend in the air (one traveler flying in while the others are already there), for the pages that say
 * where we sleep: the family view's "Tonight" and the travelers' Home. lib/family-time.ts `nightSplit` says who flies; this
 * adds where the others are, and each traveler's own night.
 *
 *   const split = useNightSplit(data, date);   // { flying: ["Alex"], staying: ["Blair"], place: "faraway" } | undefined
 *   const mine = useMyNight(date);             // nightOf(), as it is for me
 */
import { useMemo } from "react";
import { useFamilyAirports } from "@/lib/family-airports";
import { isPublicLeg } from "@/shared/family-plan";
import { nightSplit } from "@/lib/family-time";
import { nightOf, stayingPlace } from "@/lib/nights";
import { useContent } from "@/lib/content";
import { usePeople } from "@/lib/people";
import { nameOfId, useRoster } from "@/lib/roster";
import type { ContentBundle } from "@/shared/schema";

export interface NightSplit {
  flying: string[];
  staying: string[];
  /** Where those staying are (a city slug), when the plan says. */
  place?: string;
}

export function useNightSplit(data: ContentBundle | undefined, date: string): NightSplit | undefined {
  const airports = useFamilyAirports(data);
  // The names come from the roster: worked out again once it has loaded.
  const roster = useRoster();
  // Decided journeys only: a shortlisted or rejected flight in the travelers' plan never puts anyone on a plane.
  const decided = useMemo(() => data && { ...data, transport: data.transport.filter(isPublicLeg) }, [data]);
  return useMemo(() => {
    if (!decided || !roster.length) return undefined;
    const split = nightSplit(decided, date, airports);
    return split && { ...split, place: stayingPlace(decided, date) };
  }, [decided, date, airports, roster]);
}

/**
 * Tonight as it is for me: on a night only some fly, a traveler staying behind is not "on the plane" (their bed, else where
 * they are), and one flying has no bed. Anyone else (not on the roster) gets the day's night as the plan has it.
 */
/** My name as the roster has it (what nightSplit lists). */
export const myName = (me: { id?: string | null; name?: string | null } | string | null | undefined): string | undefined =>
  typeof me === "string" ? me : (nameOfId(me?.id) ?? me?.name ?? undefined);

export function useMyNight(date: string): ReturnType<typeof nightOf> & { staying?: boolean } {
  const { data } = useContent();
  const { me } = usePeople();
  const split = useNightSplit(data, date);
  const night = nightOf(data, date);
  const name = myName(me);
  if (!split || !name) return night;
  if (split.flying.includes(name)) return { ...night, hotel: undefined, inFlight: true };
  if (split.staying.includes(name)) return { ...night, inFlight: false, staying: true, place: split.place ?? night.place };
  return night;
}

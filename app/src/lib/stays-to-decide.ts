/**
 * How much of "where do we sleep" is still undecided, for the one-line summary on Explore's Hotels row (pages/HubPage.tsx).
 * Read from the nights (src/shared/nights.ts, the one answer to where each night is spent), never from the list of places
 * on the route: a town visited for the day needs no hotel, and a night already covered by a chosen or booked stay
 * (a hotel, or a home the group is staying in, recorded as its stay) is decided wherever that day is spent.
 *
 *   staysToDecide(content, cities, "2027-02-14")
 *   // { nights: 2 }   two nights on the trip have no bed yet
 *   // { cities: 1 }   no day files yet: one city on the route has nights planned and no stay chosen
 *   // {}              nothing to decide
 *
 * `end` is the day the trip ends (lib/phase.ts tripEndFor): the day the last traveler is home. The nights to decide are
 * those before the day we leave: the day the decided leg home that lands on `end` sets off (a flight home that lands the
 * next calendar day leaves the day before `end`), else `end` itself. Not the plan's last day row: day rows that stop
 * short of the trip would hide nights that still need a bed. A night in the air is one the plan marks so (the day's
 * `overnight: in-flight`, which owns its night): a later-arriving leg alone says nothing about where the night is spent
 * (a late drive, a flight that lands just after midnight).
 */
import type { ContentBundle, TransportLeg } from "@/shared/schema";
import { citySlug, isDecided, routeCities, type City } from "./items";
import { nightsOf } from "./nights";

/** The day we leave: the earliest departure of a decided leg that gets in on `end`, else `end`. */
function leaveDay(transport: readonly Pick<TransportLeg, "date" | "arrive_date" | "status">[], end: string): string {
  let leave = end;
  for (const l of transport) {
    if (!isDecided(l.status) || !l.date) continue;
    const arrives = l.arrive_date && l.arrive_date > l.date ? l.arrive_date : l.date;
    if (arrives === end && l.date < leave) leave = l.date;
  }
  return leave;
}

export function staysToDecide(content: ContentBundle, cities: City[], end: string): { nights?: number; cities?: number } {
  const nights = nightsOf(content).list;
  if (nights.length) {
    const leave = leaveDay(content.transport ?? [], end);
    const open = nights.filter((n) => !n.bed && !n.inFlight && n.date < leave).length;
    return open ? { nights: open } : {};
  }
  // Before there are day files the destination rows say where the nights are: a row with no nights is a visit for the day.
  const open = routeCities(cities).filter((c) => c.nights !== 0 && !content.hotels.some((h) => citySlug(h.city) === c.slug && isDecided(h.status))).length;
  return open ? { cities: open } : {};
}

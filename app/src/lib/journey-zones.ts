/**
 * How the app finds the time zone of each end of a journey, and the journey's times with them (shared/journey-times.ts):
 * the one source for the day and transport details (issue 77) and the calendar (issue 98).
 *
 *   const timesOf = useJourneyTimes();
 *   timesOf(leg);                         // { flights: [{ from: { time, date, zone, at }, to: {…}, minutes }], timed }
 *   zoneAtFor("flight", onRoute, table);  // the lookup alone, for a test or a pure caller
 *
 * An end's zone, in order (the same order the whole-trip map times its flights by, lib/journey-flights.ts): the zone the
 * trip's settings give its city (`cityZones`, set by hand); the trip's zone, for a city on the trip's route (the settings
 * say every place of the trip is in the trip's zone unless `cityZones` says otherwise); for a flight, its airport's zone
 * by its code, from the world's airport table (lib/airports.ts, loaded the first time a plan with a decided flight needs
 * it): the travelers' home airport, a connection on the way. Anything else has no zone: an airport far from the trip is
 * never given the trip's zone by default, since a wrong zone is worse than none. Trains, buses and boats write station
 * codes, which are not airports': only their cities are asked.
 */
import { useMemo } from "react";
import { type AirportLookup, useAirportsState } from "@/lib/airports";
import { useContent } from "@/lib/content";
import { routeCities, useCities } from "@/lib/items";
import { journeyTimes, type JourneyLeg, type JourneyTimes, type ZoneAt } from "@/shared/journey-times";
import type { TransportLeg } from "@/shared/schema";
import { tripSettings } from "@/shared/trip-settings";

/** The lookup for one kind of leg. `onRoute`: the city is one of the trip's own places. `table`: the airports, once loaded. */
export function zoneAtFor(kind: string, onRoute: (city: string) => boolean, table?: AirportLookup): ZoneAt {
  const settings = tripSettings();
  return ({ code, city }) => {
    const set = city ? settings.cityZones?.[city] : undefined;
    if (set) return set;
    if (city && onRoute(city)) return settings.timeZone;
    return kind === "flight" && code ? table?.(code)?.zone : undefined;
  };
}

const DECIDED = new Set(["chosen", "booked", "confirmed"]);

/** The places that are in the trip's zone unless the settings say otherwise: the route only. A rejected place, or a city the plan merely has a restaurant in, is not. */
export const routeSlugs = (cities: Parameters<typeof routeCities>[0]): Set<string> => new Set(routeCities(cities).map((c) => c.slug));

/**
 * A flight not timed because the airport table has not answered yet: it may still say where the flight's ends are. Not once
 * the table has loaded, or its load has failed (then the length really is not known, until a retry brings the table).
 */
export const stillLoading = (times: JourneyTimes, kind: string, table: { wanted: boolean; loaded: boolean; failed: boolean }): boolean =>
  !times.timed && kind === "flight" && table.wanted && !table.loaded && !table.failed;

/**
 * A journey's times for any leg of the plan, with the zones this trip knows. Until the airport table has loaded, a flight
 * end the settings do not place has no zone, so its flights are not `timed` yet: a screen shows the local times as the plan
 * has them and adds the zones when they arrive.
 */
export function useJourneyTimes(): (leg: JourneyLeg & Pick<TransportLeg, "kind">) => JourneyTimes | undefined {
  const { data } = useContent();
  const cities = useCities();
  const wanted = useMemo(() => (data?.transport ?? []).some((l) => l.kind === "flight" && DECIDED.has(l.status)), [data]);
  const { table, failed } = useAirportsState(wanted);
  return useMemo(() => {
    const slugs = routeSlugs(cities);
    const onRoute = (city: string) => slugs.has(city);
    return (leg) => {
      const times = journeyTimes(leg, zoneAtFor(leg.kind, onRoute, table));
      return times && stillLoading(times, leg.kind, { wanted, loaded: !!table, failed }) ? { ...times, pending: true } : times;
    };
  }, [cities, table, wanted, failed]);
}

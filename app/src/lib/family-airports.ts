/**
 * The airport table for the family pages, loaded only when the plan needs it: a decided flight with an end that neither the
 * trip's settings nor its route place (the travelers' home airport). Without it that end has no zone, so the journey is not
 * timed (src/lib/family-time.ts).
 *
 *   const airports = useFamilyAirports(data);   // undefined until loaded, and always when the plan does not need it
 *   whereNow(data, now, airports);
 */
import { useMemo } from "react";
import { type AirportLookup, useAirports } from "@/lib/airports";
import { needsFamilyAirports } from "@/lib/family-time";
import type { ContentBundle } from "@/shared/schema";

export function useFamilyAirports(data: ContentBundle | undefined): AirportLookup | undefined {
  return useAirports(useMemo(() => !!data && needsFamilyAirports(data), [data]));
}

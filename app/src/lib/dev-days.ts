/** A day in each of the trip's four phases, for the local preview's panel buttons (src/components/DevBar.tsx). Pure: the dates come from the trip's own settings. */
import { addDays } from "@/shared/deadline";
import type { PhaseMode } from "./phase";

export function devPhaseDays(dates: { start: string; end: string }): Record<PhaseMode, string> {
  return {
    planning: addDays(dates.start, -30), // more than 7 days before the first trip day
    "final-week": addDays(dates.start, -3),
    trip: dates.start, // the first trip day
    after: addDays(dates.end, 3), // the day after the last traveler is home is `end + 1`; three is safely past any flight home
  };
}

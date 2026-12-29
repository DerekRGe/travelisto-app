import { describe, expect, it } from "vitest";
import type { ItemStatus, TransportLeg } from "@/shared/schema";
import { tripSettings } from "@/shared/trip-settings";
import { addDays, daysBetween } from "./dates";
import { phaseFor, tripEndFor } from "./phase";
import { countdown } from "./trip";

const N = daysBetween(tripSettings().dates.start, tripSettings().dates.end) + 1;
const leg = (date: string, arrive_date?: string, status: ItemStatus = "chosen"): Pick<TransportLeg, "date" | "arrive_date" | "status"> => ({ date, arrive_date, status });

describe("phaseFor: the boundaries", () => {
  it("planning until 8 days before, then the final week", () => {
    expect(phaseFor(addDays(tripSettings().dates.start, -30))).toMatchObject({ mode: "planning", daysUntil: 30 });
    expect(phaseFor(addDays(tripSettings().dates.start, -8))).toMatchObject({ mode: "planning", daysUntil: 8 });
    expect(phaseFor(addDays(tripSettings().dates.start, -7))).toMatchObject({ mode: "final-week", daysUntil: 7 });
    expect(phaseFor(addDays(tripSettings().dates.start, -1))).toMatchObject({ mode: "final-week", daysUntil: 1 });
  });

  it("the trip runs from the first trip day to the last, counted 1 to N", () => {
    expect(phaseFor(tripSettings().dates.start)).toMatchObject({ mode: "trip", day: 1, of: N });
    expect(phaseFor(tripSettings().dates.end)).toMatchObject({ mode: "trip", day: N, of: N, end: tripSettings().dates.end });
  });

  it("after starts the day after the trip ends", () => {
    expect(phaseFor(addDays(tripSettings().dates.end, 1))).toMatchObject({ mode: "after", daysSince: 1 });
    expect(phaseFor(addDays(tripSettings().dates.end, 27))).toMatchObject({ mode: "after", daysSince: 27 });
  });

  it("a later flight home keeps the trip going until the last traveler lands", () => {
    const late = addDays(tripSettings().dates.end, 2);
    const legs = [leg(addDays(tripSettings().dates.end, -1), tripSettings().dates.end), leg(tripSettings().dates.end, late)];
    expect(tripEndFor(legs)).toBe(late);
    expect(phaseFor(addDays(tripSettings().dates.end, 1), legs)).toMatchObject({ mode: "trip", day: N + 1, of: N + 2 });
    expect(phaseFor(late, legs).mode).toBe("trip");
    expect(phaseFor(addDays(late, 1), legs)).toMatchObject({ mode: "after", daysSince: 1 });
  });

  it("rejected options, legs before the trip and arrivals before TRIP_END never move the end", () => {
    expect(tripEndFor([leg(tripSettings().dates.end, addDays(tripSettings().dates.end, 2), "rejected"), leg(addDays(tripSettings().dates.end, -1), tripSettings().dates.end), leg(addDays(tripSettings().dates.start, -3), addDays(tripSettings().dates.start, -2))])).toBe(tripSettings().dates.end);
    expect(tripEndFor(undefined)).toBe(tripSettings().dates.end);
  });
});

describe("countdown still answers in its older shape", () => {
  it("before, during and after", () => {
    expect(countdown(addDays(tripSettings().dates.start, -3))).toEqual({ phase: "before", days: 3 });
    expect(countdown(addDays(tripSettings().dates.start, 2))).toEqual({ phase: "during", day: 3, of: N });
    expect(countdown(addDays(tripSettings().dates.end, 4))).toEqual({ phase: "after", days: -4 });
  });
});

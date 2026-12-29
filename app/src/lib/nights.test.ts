/** Where those staying behind are on a night only some fly: never "transit". */
import { expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { stayingPlace } from "./nights";

const content = (days: { date: string; city: string; overnight?: string }[]) => ({ days: days.map((d) => ({ ...d, stops: [] })), hotels: [] }) as unknown as ContentBundle;

it("is the day's own place, else the trip's first place, never transit", () => {
  const trip = content([
    { date: "2027-02-08", city: "transit", overnight: "in-flight" },
    { date: "2027-02-09", city: "lagos" },
    { date: "2027-02-10", city: "faraway" },
  ]);
  expect(stayingPlace(trip, "2027-02-10")).toBe("faraway");
  expect(stayingPlace(trip, "2027-02-08")).toBe("lagos");
  expect(stayingPlace(content([]), "2027-02-08")).toBeUndefined();
});

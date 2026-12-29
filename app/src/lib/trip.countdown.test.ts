import { describe, expect, it } from "vitest";
import { DEPARTURE } from "@/components/prepare/usePrep";
import { tripSettings } from "@/shared/trip-settings";
import { daysBetween } from "./dates";
import { countdown } from "./trip";

describe("countdown consistency (Home and Prepare)", () => {
  it("both count to the one canonical first trip day", () => {
    expect(DEPARTURE).toBe(tripSettings().dates.start);
  });
  it("Home's days-to-go equals Prepare's daysBetween(today, DEPARTURE) before the trip", () => {
    for (const today of ["2026-10-12", "2026-11-01", "2026-11-07"]) {
      expect(countdown(today)).toEqual({ phase: "before", days: daysBetween(today, DEPARTURE) });
    }
    expect(countdown(tripSettings().dates.start).phase).toBe("during");
    expect(daysBetween(tripSettings().dates.start, DEPARTURE)).toBe(0);
  });
});

// @vitest-environment jsdom
/** The local preview's chosen day (roadmap O.2): `usePhase` follows it, and `useNow` keeps the time of day. */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./content", () => ({ useContent: () => ({ data: { transport: [] } }) }));

import { addDays, tripToday } from "./dates";
import { useNow } from "./clock";
import { devPhaseDays } from "./dev-days";
import { usePhase } from "./phase";
import { deadlineParts, shiftNow, tripToday as tripTodayAt } from "@/shared/deadline";
import { setDevToday } from "@/shared/dev-clock";
import { tripSettings } from "@/shared/trip-settings";

const dates = () => tripSettings().dates;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(`${addDays(dates().start, -60)}T10:00:00Z`)); // two months out: planning
});
afterEach(() => {
  setDevToday(null);
  vi.useRealTimers();
});

describe("usePhase and the chosen day", () => {
  it("is the real day's phase until a day is chosen, then follows each chosen day, then the real day again", () => {
    const { result } = renderHook(() => usePhase());
    expect(result.current.mode).toBe("planning");
    const days = devPhaseDays(dates());
    for (const mode of ["final-week", "trip", "after", "planning"] as const) {
      act(() => setDevToday(days[mode]));
      expect(result.current.mode, days[mode]).toBe(mode);
    }
    act(() => setDevToday(null));
    expect(result.current.mode).toBe("planning");
  });

  it("a chosen trip day numbers the trip's days from it", () => {
    const { result } = renderHook(() => usePhase());
    act(() => setDevToday(addDays(dates().start, 2)));
    expect(result.current).toMatchObject({ mode: "trip", day: 3 });
  });
});

describe("the day the app thinks it is", () => {
  it("moves `tripToday()` and `useNow` to the chosen day, and leaves an explicit instant alone", () => {
    const real = Date.now();
    const chosen = dates().start;
    setDevToday(chosen);
    expect(tripToday()).toBe(chosen);
    expect(tripTodayAt()).toBe(chosen);
    // A stored time (a post, a stamp) is always its own day.
    expect(tripTodayAt(real)).toBe(addDays(dates().start, -60));
    // The same time of day on the trip's clock.
    expect(deadlineParts(new Date(shiftNow(real)).toISOString(), tripSettings().timeZone).time).toBe(deadlineParts(new Date(real).toISOString(), tripSettings().timeZone).time);
    const { result } = renderHook(() => useNow());
    expect(tripTodayAt(result.current)).toBe(chosen);
  });

  it("keeps the trip's wall-clock time across a daylight-saving change", () => {
    // The fixture trip is in Lisbon: on 2 July the clocks are an hour ahead of 9 February's. 00:30 local must stay 00:30 local.
    vi.setSystemTime(new Date("2027-07-01T23:30:00Z")); // 00:30 on 2 July in Lisbon
    expect(deadlineParts(new Date().toISOString(), tripSettings().timeZone)).toEqual({ date: "2027-07-02", time: "00:30" });
    setDevToday("2027-02-09");
    expect(deadlineParts(new Date(shiftNow()).toISOString(), tripSettings().timeZone)).toEqual({ date: "2027-02-09", time: "00:30" });
    expect(tripToday()).toBe("2027-02-09");
    // And the other way: 00:30 in winter, chosen day in summer.
    vi.setSystemTime(new Date("2027-02-09T00:30:00Z"));
    setDevToday("2027-07-02");
    expect(deadlineParts(new Date(shiftNow()).toISOString(), tripSettings().timeZone)).toEqual({ date: "2027-07-02", time: "00:30" });
  });

  it("ignores anything that is not a calendar date", () => {
    for (const bad of ["2027-02-30", "2027-13-01", "2027-00-10", "tomorrow", "", null, undefined]) {
      setDevToday(bad as string | null);
      expect(tripToday(), String(bad)).toBe(addDays(dates().start, -60));
    }
  });
});

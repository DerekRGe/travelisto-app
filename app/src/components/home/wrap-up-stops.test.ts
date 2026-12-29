/** The wrap-up asks only about stops whose time has come (post-trip U9). */
import { describe, expect, it } from "vitest";
import { dayIsOver, passedStops, startMinutes, wrapUpName } from "./wrap-up-stops";

const s = (key: string, time?: string, outcome?: string) => ({ key, stop: { time }, outcome });
const day = [s("a", "09:30"), s("b"), s("c", "16:30"), s("d"), s("e", "20:30")];
const keys = (l: { key: string }[]) => l.map((x) => x.key);

describe("passedStops", () => {
  it("lists timed stops that have started, and untimed ones only before the last of those", () => {
    expect(keys(passedStops(day, { date: "2026-11-13", today: "2026-11-13", minutes: 17 * 60 }))).toEqual(["a", "b", "c"]);
    expect(keys(passedStops(day, { date: "2026-11-13", today: "2026-11-13", minutes: 9 * 60 }))).toEqual([]);
  });
  it("keeps a stop already marked, so its Undo stays reachable", () => {
    const marked = [s("a", "09:30"), s("late", "22:00", "done")];
    expect(keys(passedStops(marked, { date: "2026-11-13", today: "2026-11-13", minutes: 10 * 60 }))).toEqual(["a", "late"]);
  });
  it("an earlier day lists every stop", () => {
    expect(keys(passedStops(day, { date: "2026-11-12", today: "2026-11-13", minutes: 0 }))).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("dayIsOver / startMinutes / wrapUpName", () => {
  it("is over once the last timed stop has started", () => {
    expect(dayIsOver(day, 20 * 60 + 29)).toBe(false);
    expect(dayIsOver(day, 20 * 60 + 30)).toBe(true);
    expect(dayIsOver([s("x")], 23 * 60)).toBe(false);
    expect(startMinutes("09:31-10:30")).toBe(571);
  });
  it("puts the name alone on the first line and the raw note on a second", () => {
    expect(wrapUpName("Terracotta Warriors \u5175\u9a6c\u4fd1 (booked: entry 09:31-10:30)")).toEqual({ name: "Terracotta Warriors", note: "entry 09:31-10:30" });
  });
});

describe("a journey stop written in another place's clock", () => {
  // The flight's written 07:15 has passed on the trip's clock, but its moment (minutesOf, lib/stop-clock.ts) is tomorrow.
  const stops = [{ stop: { time: "07:15", ref: "leg" } }, { stop: { time: "09:00" } }];
  const minutesOf = (s: { time?: string | null; ref?: string }) => (s.ref ? 1455 : startMinutes(s.time));
  it("is not asked about, and does not end the day, before its moment", () => {
    expect(passedStops(stops, { date: "2027-02-09", today: "2027-02-09", minutes: 600, minutesOf })).toEqual([stops[1]]);
    expect(dayIsOver(stops, 600, minutesOf)).toBe(false);
    // By the written clocks both would count.
    expect(passedStops(stops, { date: "2027-02-09", today: "2027-02-09", minutes: 600 })).toEqual(stops);
  });
});

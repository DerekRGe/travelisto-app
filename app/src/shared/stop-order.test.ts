import { describe, expect, it } from "vitest";
import { applyStopOrder, orderApplies, sameLegAsFile, type StopOrder } from "./stop-order";
import { stopKeys } from "./stops";

const DAY = "2026-11-18";
const stops = [
  { time: "16:45", title: "Avengers HQ", ref: "sh-avengers", travel: "Taxi ~10 min" },
  { time: "18:00", title: "Christmas market (optional)", ref: "sh-market", travel: "Taxi ~30 min" },
  { time: "evening", title: "Drinks: Pony Up", ref: "sh-pony-up", travel: "From the market: Taxi ~25 min" },
];
const keys = stopKeys(DAY, stops);
const swapped = [keys[0], keys[2], keys[1]];
const order = (stop_keys: string[], applied_at: string | null = null): StopOrder => ({ date: DAY, stop_keys, set_by: "Blair", set_at: "2026-11-18T08:00:00Z", applied_at });

describe("applyStopOrder", () => {
  it("puts the stops in the saved order and re-deals the day's times", () => {
    const r = applyStopOrder(stops, keys, swapped)!;
    expect(r.from).toEqual([0, 2, 1]);
    expect(r.stops.map((s) => [s.time, s.ref])).toEqual([["16:45", "sh-avengers"], ["18:00", "sh-pony-up"], ["evening", "sh-market"]]);
  });

  it("changes nothing for the file's own order, a stop it doesn't know, or no order", () => {
    expect(applyStopOrder(stops, keys, keys)).toBeNull();
    expect(applyStopOrder(stops, keys, [keys[2], keys[1]])).toBeNull();
    expect(applyStopOrder(stops, keys, undefined)).toBeNull();
  });

  it("ignores keys for stops that aren't there (removed since, or kept from family)", () => {
    expect(applyStopOrder(stops, keys, [`${DAY}~gone`, ...swapped])?.from).toEqual([0, 2, 1]);
  });

  it("leaves a flight's or train's time alone", () => {
    const day: { time: string; title: string; kind?: string; ref?: string }[] = [{ time: "09:00", title: "Museum" }, { time: "13:45", title: "Fly home", kind: "transport" }, { time: "11:00", title: "Lunch" }];
    const k = stopKeys(DAY, day);
    expect(applyStopOrder(day, k, [k[2], k[0], k[1]])!.stops.map((s) => `${s.time} ${s.title}`)).toEqual(["09:00 Lunch", "11:00 Museum", "13:45 Fly home"]);
  });
});

describe("saved orders across the app", () => {
  it("keeps researched directions only where a stop still follows the same stop", () => {
    expect([1, 2].map((i) => sameLegAsFile([0, 2, 1], i))).toEqual([false, false]);
    expect(sameLegAsFile([1, 0, 2], 2)).toBe(false);
    expect(sameLegAsFile([0, 1, 3, 2], 1)).toBe(true);
  });

  it("stops applying once triage wrote it into a day file and a later build has it", () => {
    expect(orderApplies(order(swapped), "2026-11-18T09:00:00Z")).toBe(true);
    expect(orderApplies(order(swapped, "2026-11-18T10:00:00Z"), "2026-11-18T09:00:00Z")).toBe(true);
    expect(orderApplies(order(swapped, "2026-11-18T10:00:00Z"), "2026-11-18T11:00:00Z")).toBe(false);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import type { IndexedItem } from "./items";
import { dayScopeMap, fmtDistance, herePin, toNext, watchLocation } from "./map-today";
import { planDay, type StopEdit } from "@/shared/stop-edits";

const item = (id: string, lat: number, lng: number, name_local?: string): IndexedItem => ({ id, kind: "experience", name_en: id, name_local, lat, lng, href: `/experiences#${id}`, item: { id } as never });
const index = new Map([item("temple", 39.882, 116.406, "\u5929\u575b"), item("duck", 39.9, 116.41), item("museum", 39.905, 116.39)].map((x) => [x.id, x]));
const D = "2026-11-13";
const stops = [
  { time: "09:00", title: "Temple of Heaven \u5929\u575b", ref: "temple" },
  { time: "11:00", title: "Coffee somewhere" },
  { time: "12:30", title: "Duck lunch", ref: "duck" },
  { time: "15:00", title: "Museum", ref: "museum" },
];

describe("dayScopeMap", () => {
  it("numbers the stops as the Day page does, with the hotel beside them", () => {
    const { pins } = dayScopeMap(stops, index, { id: "h-1", name_en: "Hotel", lat: 39.91, lng: 116.42 }, "/hotels#h-1");
    // The coffee stop has no place: no pin, but it keeps its number, so Duck is 3.
    expect(pins.map((p) => [p.id, p.number ?? null, p.label])).toEqual([
      ["stop-0", 1, "Temple of Heaven"],
      ["stop-2", 3, "Duck lunch"],
      ["stop-3", 4, "Museum"],
      ["h-1", null, "Hotel"],
    ]);
    expect(pins[0].labelLocal).toBe("\u5929\u575b");
  });

  it("follows today's edits: a dropped stop leaves and the numbers close up", () => {
    const drop: StopEdit = { id: "se-drop000001", date: D, action: "drop", stop_key: `${D}~duck`, set_by: "Blair", set_at: "2026-11-13T01:00:00Z" };
    const shown = planDay(D, () => stops, { edits: [drop] }).stops.map((p) => p.stop);
    const { pins } = dayScopeMap(shown, index);
    expect(pins.map((p) => [p.label, p.number])).toEqual([
      ["Temple of Heaven", 1],
      ["Museum", 3],
    ]);
  });
});

describe("where am I", () => {
  const here = { lat: 39.9, lng: 116.4 };
  it("draws a line from me to the next stop with its length and a walking time", () => {
    const n = toNext(here, { lat: 39.909, lng: 116.4 });
    expect(n.km).toBeCloseTo(1.0, 1);
    expect(n.minutesOnFoot).toBe(13);
    expect(n.line.coordinates).toEqual([
      [116.4, 39.9],
      [116.4, 39.909],
    ]);
    expect(n.line.dashed).toBe(true);
  });
  it("puts a labelled dot where I am, with no datum shift (WGS-84 in, WGS-84 on the map)", () => {
    expect(herePin(here)).toMatchObject({ id: "me", lat: 39.9, lng: 116.4, label: "You", look: "me" });
  });
  it("says distances plainly", () => {
    expect(fmtDistance(0.004)).toBe("10 m");
    expect(fmtDistance(0.347)).toBe("350 m");
    expect(fmtDistance(1.24)).toBe("1.2 km");
    expect(fmtDistance(14.4)).toBe("14 km");
  });
});

describe("following my location", () => {
  type Ok = (p: { coords: { latitude: number; longitude: number; accuracy: number } }) => void;
  type Err = (e: { code: number; PERMISSION_DENIED: number }) => void;
  const fake = () => {
    const calls = { ok: undefined as Ok | undefined, err: undefined as Err | undefined, cleared: [] as number[] };
    const geolocation = {
      watchPosition: (ok: Ok, err: Err) => {
        calls.ok = ok;
        calls.err = err;
        return 7;
      },
      clearWatch: (id: number) => calls.cleared.push(id),
    };
    vi.stubGlobal("navigator", { geolocation });
    return calls;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports each fix and stops when asked", () => {
    const calls = fake();
    const fixes: unknown[] = [];
    const stop = watchLocation((h) => fixes.push(h), () => {});
    calls.ok?.({ coords: { latitude: 31.23, longitude: 121.47, accuracy: 12 } });
    calls.ok?.({ coords: { latitude: 31.24, longitude: 121.48, accuracy: 8 } });
    expect(fixes).toEqual([
      { lat: 31.23, lng: 121.47, accuracy: 12 },
      { lat: 31.24, lng: 121.48, accuracy: 8 },
    ]);
    stop();
    stop();
    expect(calls.cleared).toEqual([7]);
  });

  it("stops by itself when permission is refused, and keeps going while there's no fix yet", () => {
    const calls = fake();
    const errors: string[] = [];
    watchLocation(
      () => {},
      (e) => errors.push(e),
    );
    calls.err?.({ code: 3, PERMISSION_DENIED: 1 });
    expect(calls.cleared).toEqual([]);
    calls.err?.({ code: 1, PERMISSION_DENIED: 1 });
    expect(errors).toEqual(["unavailable", "denied"]);
    expect(calls.cleared).toEqual([7]);
  });

  it("says so when the browser has no location", () => {
    vi.stubGlobal("navigator", {});
    const errors: string[] = [];
    watchLocation(
      () => {},
      (e) => errors.push(e),
    );
    expect(errors).toEqual(["unsupported"]);
  });
});

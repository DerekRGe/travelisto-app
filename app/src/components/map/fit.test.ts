import { describe, expect, it } from "vitest";
import type { LngLat } from "@/lib/geo";
import { edgeArrow, edgeSpot, nearPoints, splitFar } from "./fit";

const MEL: LngLat = [144.84, -37.67];
const CHC_AIRPORT: LngLat = [172.53, -43.49];
const CHC: LngLat[] = [CHC_AIRPORT, [172.62, -43.54], [172.63, -43.53], [172.62, -43.52]];

describe("splitFar", () => {
  it("a flight day: Faraway is the far end, the day in Lisbon is framed", () => {
    const { far } = splitFar([MEL, ...CHC]);
    expect([...far]).toEqual([0]);
    expect(nearPoints([MEL, ...CHC])).toEqual(CHC);
  });

  it("line vertices across the sea are dropped from the frame too", () => {
    const mid: LngLat = [158, -41];
    expect(nearPoints([MEL, ...CHC], [mid, CHC_AIRPORT])).toEqual([...CHC, CHC_AIRPORT]);
  });

  it("a domestic flight keeps both ends (Lisbon → Midhaven, Hillfield)", () => {
    const north: LngLat[] = [[175.33, -37.87], [175.68, -37.87], [175.28, -37.8], [174.77, -36.85]];
    expect(splitFar([CHC_AIRPORT, ...north]).far.size).toBe(0);
  });

  it("no heart (just two airports): nothing is far", () => {
    expect(splitFar([MEL, CHC_AIRPORT]).far.size).toBe(0);
  });
});

describe("edge indicators", () => {
  it("points the way", () => {
    expect(edgeArrow(-100, 0)).toBe("←");
    expect(edgeArrow(-100, -100)).toBe("↖");
    expect(edgeArrow(0, 100)).toBe("↓");
    expect(edgeArrow(100, -5)).toBe("→");
  });

  it("sits on the edge towards the point, inside the map", () => {
    const s = edgeSpot(-500, 150, 400, 300, 100, 24);
    expect(s.x).toBe(8);
    expect(s.y).toBeGreaterThan(100);
    expect(s.y).toBeLessThan(200);
    const corner = edgeSpot(-5000, -5000, 400, 300, 100, 24);
    expect(corner.y).toBe(8);
    expect(corner.x).toBeGreaterThanOrEqual(8);
    expect(corner.x).toBeLessThan(200);
  });
});

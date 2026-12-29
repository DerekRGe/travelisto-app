import { describe, expect, it } from "vitest";
import type { LngLat } from "@/lib/geo";
import { fitCamera, fitCameraBelow } from "./RouteHeroMap";

const STOPS: LngLat[] = [
  [-9.14, 38.72],
  [-8.61, 41.15],
];
const PAD = { top: 600, right: 36, bottom: 90, left: 36 };

describe("the hero's map when it starts below the top of the hero (roadmap D.19)", () => {
  it("draws its centre in the middle of the map's own frame, where the tiles put it", () => {
    const cam = fitCameraBelow(STOPS, 320, 960, PAD, 430);
    const [x, y] = cam.project(cam.center);
    expect(x).toBeCloseTo(160, 6);
    expect(y).toBeCloseTo(430 + (960 - 430) / 2, 6);
  });

  it("keeps each stop where it was in the hero: only the tiles' frame moves", () => {
    const below = fitCameraBelow(STOPS, 320, 960, PAD, 430);
    const whole = fitCamera(STOPS, 320, 960, PAD);
    expect(below.zoom).toBeCloseTo(whole.zoom, 9);
    for (const p of STOPS) {
      const [a, b] = [below.project(p), whole.project(p)];
      expect(a[0]).toBeCloseTo(b[0], 6);
      expect(a[1]).toBeCloseTo(b[1], 6);
    }
  });
});

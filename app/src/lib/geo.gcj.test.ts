import { describe, expect, it } from "vitest";
import { gcjToWgs } from "@/shared/map-link";
import { wgs2gcj } from "./geo";

describe("a map link's GCJ-02 point is stored as WGS-84", () => {
  it("is the exact inverse of the app's WGS-84 to GCJ-02 shift (the one Amap links are built with)", () => {
    for (const [lat, lng] of [
      [31.2304, 121.4737],
      [39.90923, 116.397428],
      [22.5431, 114.0579],
    ]) {
      const [wLat, wLng] = gcjToWgs(lat, lng);
      const [gLat, gLng] = wgs2gcj(wLat, wLng);
      expect(Math.abs(gLat - lat)).toBeLessThan(2e-5);
      expect(Math.abs(gLng - lng)).toBeLessThan(2e-5);
    }
  });
});

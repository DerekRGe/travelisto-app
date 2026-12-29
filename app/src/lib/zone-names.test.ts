import { describe, expect, it } from "vitest";
import { zoneLong, zoneOffset, zonePlace, zoneShort } from "./zone-names";

const JAN = Date.UTC(2027, 0, 8, 12);
const JUL = Date.UTC(2027, 6, 15, 12);

describe("zone names", () => {
  it("names a zone as it is called at that moment", () => {
    expect(zoneShort("America/Los_Angeles", JAN, "en-US")).toBe("PST");
    expect(zoneShort("America/Los_Angeles", JUL, "en-US")).toBe("PDT");
    expect(zoneLong("America/Los_Angeles", JAN, "en-US")).toBe("Pacific Standard Time");
  });
  it("gives the hours from UTC, half hours included", () => {
    expect(zoneOffset("America/Los_Angeles", JAN)).toBe("UTC-8");
    expect(zoneOffset("America/Los_Angeles", JUL)).toBe("UTC-7");
    expect(zoneOffset("Asia/Kolkata", JAN)).toBe("UTC+5:30");
    expect(zoneOffset("UTC", JAN)).toBe("UTC");
  });
  it("reads the place from the zone's id", () => {
    expect(zonePlace("America/Los_Angeles")).toBe("Los Angeles");
    expect(zonePlace("UTC")).toBe("UTC");
  });
  it("does not throw on a zone the browser does not know", () => {
    expect(zoneShort("Nowhere/Nothing", JAN, "en-US")).toBe("Nowhere/Nothing");
    expect(zoneOffset("Nowhere/Nothing", JAN)).toBe("");
  });
});

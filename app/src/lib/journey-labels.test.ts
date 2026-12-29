// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { journeyTimes, type JourneyLeg, type ZoneAt } from "@/shared/journey-times";
import { legFacts } from "@/components/bookings/BookingRows";
import type { TransportLeg } from "@/shared/schema";
import { dayMarkText, endZone, journeyLine } from "./journey-labels";

const ZONES: Record<string, string> = { ORD: "America/Chicago", LAX: "America/Los_Angeles", SYD: "Australia/Sydney", TBU: "Pacific/Tongatapu", HNL: "Pacific/Honolulu", AAA: "Europe/Lisbon", BBB: "Europe/Lisbon" };
const zoneAt: ZoneAt = ({ code }) => (code ? ZONES[code] : undefined);
const leg = (over: Partial<TransportLeg>): TransportLeg => ({ id: "tr-x", status: "chosen", kind: "flight", travelers: "all", date: "2027-01-08", from_city: "faraway", to_city: "lisbon", ...over }) as TransportLeg;
const line = (l: TransportLeg) => journeyLine(l, journeyTimes(l as JourneyLeg, zoneAt));

describe("journeyLine", () => {
  it("names each end's own zone on a flight, keeping the local times", () => {
    expect(line(leg({ segments: "TT101 ORD 07:15 → LAX 10:45" }))).toEqual({ times: "07:15 CST → 10:45 PST", mark: "" });
  });

  it("follows the last landing's real day, later or earlier", () => {
    expect(line(leg({ segments: "TT1 LAX 22:00 → SYD 08:30" })).mark).toBe(" (+2d)");
    expect(line(leg({ segments: "TT3 TBU 00:30 → HNL 10:45" })).mark).toBe(" (−1d)");
    expect(line(leg({ segments: "TT3 TBU 00:30 → HNL 10:45" })).times).toMatch(/^00:30 \S+ → 10:45 HST$/);
  });

  it("names a flight's zones even when they are the same; a train's only when they differ", () => {
    expect(line(leg({ segments: "TT9 AAA 07:00 → BBB 08:00" })).times).toMatch(/^07:00 (WET|GMT\+?0?) → 08:00 (WET|GMT\+?0?)$/);
    expect(line(leg({ kind: "train", segments: "TT9 AAA 07:00 → BBB 08:00" })).times).toBe("07:00 → 08:00");
  });

  it("names nothing when a zone is missing, and falls back on the row's own times with no journey", () => {
    expect(line(leg({ segments: "TT12 ORD 22:00 → XXX 06:10" })).times).toBe("22:00 → 06:10");
    expect(journeyLine(leg({ depart_time: "08:00", arrive_time: "09:30", arrive_date: "2027-01-09" }))).toEqual({ times: "08:00 → 09:30", mark: " (+1d)" });
  });

  it("writes the day marks and a zone's words", () => {
    expect(dayMarkText(0)).toBe("");
    expect(dayMarkText(1)).toBe(" (+1d)");
    expect(endZone({ days: 0, zone: "America/Chicago", date: "2027-01-08" })?.title).toBe("Central Standard Time, UTC-6");
    expect(endZone({ days: 0 })).toBeUndefined();
  });
});

describe("legFacts", () => {
  it("carries the zone-labelled times and the flight numbers for a booking row", () => {
    const l = leg({ segments: "TT101 ORD 07:15 → LAX 10:45; TT102 LAX 12:00 → SYD 21:00 +1" });
    expect(legFacts(l, journeyTimes(l as JourneyLeg, zoneAt))).toEqual([expect.stringMatching(/^07:15 CST → 21:00 (AEDT|GMT\+11) \(\+1d\)$/), "TT101 · TT102"]);
  });

  it("works without the journey's times, as before", () => {
    expect(legFacts(leg({ depart_time: "08:40", arrive_time: "20:30", arrive_date: "2027-01-09", number: "CX134" }))).toEqual(["08:40 → 20:30 (+1d)", "CX134"]);
  });
});

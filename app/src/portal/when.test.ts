import { describe, expect, it } from "vitest";
import type { PortalTripCard } from "@/shared/portal";
import { localToday, nextTrip, tripWhen } from "./when";

const card = (id: string, dates: PortalTripCard["dates"], status: PortalTripCard["status"] = "live"): PortalTripCard => ({
  id,
  hostname: `${id}.example.test`,
  name: id,
  shortName: id,
  role: "owner",
  status,
  url: `https://${id}.example.test/`,
  dates,
  look: { hero: "none", light: { tile: "#000000", glyph: "#ffffff", paper: "#ffffff", ink: "#000000", accent: "#000000" }, dark: { tile: "#000000", glyph: "#ffffff", paper: "#000000", ink: "#ffffff", accent: "#ffffff" } },
});

describe("tripWhen", () => {
  it("counts whole days to the start, across a month and a year", () => {
    expect(tripWhen({ start: "2027-02-09", end: "2027-02-14" }, "2026-11-27")).toEqual({ kind: "upcoming", days: 74 });
    expect(tripWhen({ start: "2026-11-28", end: "2026-12-02" }, "2026-11-27")).toEqual({ kind: "upcoming", days: 1 });
  });
  it("is under way from the first day to the last, and ended after", () => {
    expect(tripWhen({ start: "2026-11-27", end: "2026-12-02" }, "2026-11-27")).toEqual({ kind: "underway" });
    expect(tripWhen({ start: "2026-11-24", end: "2026-11-27" }, "2026-11-27")).toEqual({ kind: "underway" });
    expect(tripWhen({ start: "2026-11-01", end: "2026-11-02" }, "2026-11-27")).toEqual({ kind: "ended" });
  });
  it("has nothing to say without dates", () => {
    expect(tripWhen(null, "2026-11-27")).toBeNull();
    expect(tripWhen({ start: "soon", end: "later" }, "2026-11-27")).toBeNull();
  });
});

describe("nextTrip", () => {
  const today = "2026-11-27";
  it("prefers a trip under way, then the soonest start", () => {
    const later = card("later", { start: "2027-06-01", end: "2027-06-09" });
    const sooner = card("sooner", { start: "2027-02-09", end: "2027-02-14" });
    const now = card("now", { start: "2026-11-24", end: "2026-12-03" });
    expect(nextTrip([later, sooner], today)?.id).toBe("sooner");
    expect(nextTrip([later, sooner, now], today)?.id).toBe("now");
  });
  it("skips ended trips, trips without dates and trips that cannot be opened yet", () => {
    const ended = card("ended", { start: "2026-01-01", end: "2026-01-09" });
    const undated = card("undated", null);
    const pending = card("pending", { start: "2026-12-25", end: "2027-01-02" }, "pending_address");
    expect(nextTrip([ended, undated, pending], today)).toBeNull();
  });
  it("keeps the first of two that start the same day", () => {
    const a = card("a", { start: "2027-02-09", end: "2027-02-14" });
    const b = card("b", { start: "2027-02-09", end: "2027-02-14" });
    expect(nextTrip([a, b], today)?.id).toBe("a");
  });
});

describe("localToday", () => {
  it("writes the local calendar date", () => {
    expect(localToday(new Date(2027, 0, 27, 23, 30))).toBe("2027-01-27");
  });
});

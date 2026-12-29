/**
 * The navigation review's F21 (docs/reports/navigation-review-2026-11-30.md), reproduced with a made-up trip: one base for
 * the whole stay (a family home, recorded as its stay), and two towns visited for the day. Explore's Hotels row used to
 * count every place on the route without a chosen hotel, so it said "2 cities to decide" on a trip with nothing to decide.
 */
import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { buildCities, citySlug, isDecided, routeCities } from "./items";
import type { BookingReport } from "@/shared/api";
import { withBookings } from "./booked";
import { staysToDecide } from "./stays-to-decide";

const END = "2027-02-13";
const days = (overnight: (date: string) => string | undefined) =>
  [
    { date: "2027-02-09", city: "lisbon" },
    { date: "2027-02-10", city: "sintra" }, // a day trip
    { date: "2027-02-11", city: "porto" }, // another
    { date: "2027-02-12", city: "lisbon" },
    { date: "2027-02-13", city: "lisbon" }, // the day home: no night
  ].map((d) => ({ ...d, stops: [], ...(overnight(d.date) ? { overnight: overnight(d.date) } : {}) }));

const trip = (hotels: unknown[], dayRows: unknown[]) =>
  ({
    destinations: [
      { id: "dest-lisbon", status: "chosen", name_en: "Lisbon", lat: -43.5, lng: 172.6, order: 1, nights: 4 },
      { id: "dest-sintra", status: "chosen", name_en: "Sintra", lat: -44.0, lng: 170.5, order: 2, nights: 0 },
      { id: "dest-porto", status: "chosen", name_en: "Porto", lat: -44.2, lng: 170.1, order: 3, nights: 0 },
    ],
    hotels,
    restaurants: [],
    experiences: [],
    shopping: [],
    places: [],
    transport: [],
    days: dayRows,
  }) as unknown as ContentBundle;

/** The count as it was made before (pages/HubPage.tsx at 60cf937): every route city with no chosen hotel. */
const oldCount = (c: ContentBundle) => routeCities(buildCities(c)).filter((city) => !c.hotels.some((h) => citySlug(h.city) === city.slug && isDecided(h.status))).length;

const home = { id: "family-home", city: "Lisbon", name_en: "Family home", status: "confirmed", check_in: "2027-02-09", check_out: "2027-02-13" };

describe("where we sleep still to decide (navigation review F21)", () => {
  it("reproduces the defect: the old count called each day-trip town a hotel decision", () => {
    const c = trip([home], days(() => undefined));
    expect(oldCount(c)).toBe(2);
  });

  it("one base with day trips, the stay recorded: nothing to decide, whether the days name the bed or its dates cover them", () => {
    const byDates = trip([home], days(() => undefined));
    expect(staysToDecide(byDates, buildCities(byDates), END)).toEqual({});
    const named = trip([home], days((d) => (d < END ? "family-home" : undefined)));
    expect(staysToDecide(named, buildCities(named), END)).toEqual({});
  });

  it("counts the nights that really have no bed, and never the night of the day home", () => {
    const none = trip([], days(() => undefined));
    expect(staysToDecide(none, buildCities(none), END)).toEqual({ nights: 4 });
    // A stay chosen for the first two nights only: two nights are still open, on days spent in other towns too.
    const part = trip([{ ...home, status: "chosen", check_out: "2027-02-11" }], days(() => undefined));
    expect(staysToDecide(part, buildCities(part), END)).toEqual({ nights: 2 });
    // A shortlisted option decides nothing.
    const maybe = trip([{ ...home, status: "shortlisted" }], days(() => undefined));
    expect(staysToDecide(maybe, buildCities(maybe), END)).toEqual({ nights: 4 });
  });

  it("a night in flight needs no bed", () => {
    const c = trip([{ ...home, check_out: "2027-02-12" }], days((d) => (d === "2027-02-12" ? "in-flight" : undefined)));
    expect(staysToDecide(c, buildCities(c), END)).toEqual({});
  });

  it("before there are day files: only a city with nights planned and no stay chosen counts", () => {
    const empty = trip([], []);
    expect(staysToDecide(empty, buildCities(empty), END)).toEqual({ cities: 1 });
    const chosen = trip([home], []);
    expect(staysToDecide(chosen, buildCities(chosen), END)).toEqual({});
  });

  it("a stay booked in the app before its dates reached the plan decides its night (a one-night trip)", () => {
    const short = trip(
      [{ id: "family-home", city: "Lisbon", name_en: "Family home", status: "shortlisted" }],
      [
        { date: "2027-02-09", city: "lisbon", stops: [] },
        { date: "2027-02-10", city: "lisbon", stops: [] },
      ],
    );
    expect(staysToDecide(short, buildCities(short), "2027-02-10")).toEqual({ nights: 1 });
    const report = { id: "bk-1", target_id: "family-home", user: "u-1", provider: "Family", created_at: "2026-11-24T00:00:00Z" } as BookingReport;
    const booked = withBookings(short, [report]);
    expect(booked?.hotels[0].status).toBe("booked");
    expect(staysToDecide(booked!, buildCities(booked!), "2027-02-10")).toEqual({});
  });

  describe("a flight home that lands the next calendar day", () => {
    const flightDays = [
      { date: "2027-02-09", city: "lisbon", overnight: "in-flight", stops: [] },
      { date: "2027-02-10", city: "lisbon", overnight: "in-flight", stops: [] },
      { date: "2027-02-11", city: "lisbon", stops: [] },
      { date: "2027-02-12", city: "lisbon", stops: [] },
      { date: "2027-02-13", city: "lisbon", stops: [] }, // the day we leave: no overnight
    ];
    const stay = { ...home, check_in: "2027-02-11", check_out: "2027-02-13" };
    const home2 = { id: "flight-home", status: "booked", date: "2027-02-13", arrive_date: "2027-02-14" };
    const build = (hotels: unknown[], transport: unknown[]) => ({ ...trip(hotels, flightDays), transport }) as unknown as ContentBundle;

    it("never counts the day we leave, though the trip end is the day after", () => {
      const c = build([stay], [home2]);
      expect(staysToDecide(c, buildCities(c), "2027-02-14")).toEqual({});
    });

    it("still counts a real night with no bed", () => {
      const c = build([{ ...stay, check_out: "2027-02-12" }], [home2]);
      expect(staysToDecide(c, buildCities(c), "2027-02-14")).toEqual({ nights: 1 });
    });

    it("goes by the day we leave, not the plan's last day row: day rows that stop short still leave the last night open", () => {
      // The trip runs to the 21st with nothing booked home yet; the day rows stop on the 20th, whose night has no bed.
      const noFlight = build([stay], []);
      expect(staysToDecide(noFlight, buildCities(noFlight), "2027-02-14")).toEqual({ nights: 1 });
      // A flight home only decided, not chosen: it does not say when we leave.
      const idea = build([stay], [{ ...home2, status: "shortlisted" }]);
      expect(staysToDecide(idea, buildCities(idea), "2027-02-14")).toEqual({ nights: 1 });
    });

    it("a night is in the air only when the plan says so, never because a decided leg lands on a later day", () => {
      // A drive that gets in after midnight, and a flight that lands at 00:30: the travelers still need a bed that night.
      const lateDrive = { id: "d", kind: "car", status: "chosen", date: "2027-02-12", arrive_date: "2027-02-13", depart_time: "20:00", arrive_time: "00:20" };
      const lateFlight = { id: "f", kind: "flight", status: "booked", date: "2027-02-12", arrive_date: "2027-02-13", depart_time: "23:00", arrive_time: "00:30" };
      for (const leg of [lateDrive, lateFlight]) {
        const c = build([{ ...stay, check_out: "2027-02-12" }], [leg, home2]);
        expect(staysToDecide(c, buildCities(c), "2027-02-14")).toEqual({ nights: 1 });
      }
      // The plan marks the night in flight: nothing to decide.
      const marked = { ...build([{ ...stay, check_out: "2027-02-12" }], [lateFlight, home2]) };
      marked.days = marked.days.map((d) => (d.date === "2027-02-12" ? { ...d, overnight: "in-flight" } : d));
      expect(staysToDecide(marked, buildCities(marked), "2027-02-14")).toEqual({});
    });
  });
});


import { describe, expect, it } from "vitest";
import { nightRuns, nightWarnings, sleepOrder, tripNights, withNights, type NightDay, type NightHotel } from "./nights";
import { sleepStops, tripRoute } from "./stays";

// A made-up plan: Northgate two nights, then Westfield; the 3rd's day says Westfield, a hotel's dates say Northgate.
const hotels: NightHotel[] = [
  { id: "ng-inn", city: "Northgate", status: "chosen", check_in: "2030-05-01", check_out: "2030-05-03" },
  { id: "ng-annex", city: "Northgate", status: "booked", check_in: "2030-05-03", check_out: "2030-05-04" },
  { id: "wf-lodge", city: "Westfield", status: "chosen", check_in: "2030-05-04", check_out: "2030-05-05" },
  { id: "wf-motel", city: "Westfield", status: "shortlisted", check_in: "2030-05-03", check_out: "2030-05-05" },
];
const days: NightDay[] = [
  { date: "2030-05-01", city: "northgate", overnight: "ng-inn", stops: [{ ref: "ng-inn" }] },
  { date: "2030-05-02", city: "northgate", overnight: "ng-inn" },
  // The day and the hotel disagree: the day names Westfield's lodge (booked from the 4th), a stop checks in there too,
  // and Northgate's annex is booked for this night.
  { date: "2030-05-03", city: "westfield", overnight: "wf-lodge", stops: [{ ref: "wf-lodge" }] },
  // No overnight: the hotel whose dates cover the night fills in.
  { date: "2030-05-04", city: "westfield" },
  { date: "2030-05-05", city: "westfield", overnight: "in-flight" },
];

describe("tripNights: one answer to where we sleep", () => {
  const nights = tripNights(days, hotels);
  const at = (date: string) => nights.find((n) => n.date === date)!;

  it("takes the day's overnight, else a chosen or booked hotel whose stay covers the night", () => {
    expect(nights.map((n) => [n.date, n.bed ?? (n.inFlight ? "in-flight" : "-"), n.place ?? "-", n.from ?? "-"])).toEqual([
      ["2030-05-01", "ng-inn", "northgate", "day"],
      ["2030-05-02", "ng-inn", "northgate", "day"],
      ["2030-05-03", "wf-lodge", "westfield", "day"],
      ["2030-05-04", "wf-lodge", "westfield", "dates"],
      ["2030-05-05", "in-flight", "-", "-"],
    ]);
  });

  it("keeps the day's answer when a hotel disagrees, and records how", () => {
    expect(at("2030-05-03").conflicts).toEqual([
      { kind: "outside", hotel: "wf-lodge" },
      { kind: "dates", hotel: "ng-annex" },
    ]);
    // A shortlisted hotel's dates are not a booking; checking in at the night's own bed is not a conflict.
    expect(at("2030-05-01").conflicts).toEqual([]);
    expect(at("2030-05-04").conflicts).toEqual([]);
  });

  it("flags a stop that checks in somewhere other than tonight's or last night's bed", () => {
    const n = tripNights([{ date: "2030-05-01", city: "northgate", overnight: "ng-inn", stops: [{ ref: "wf-lodge" }] }], hotels);
    expect(n[0].conflicts).toEqual([{ kind: "stop", hotel: "wf-lodge" }]);
  });

  it("gives the plan check one advisory line per conflict, on the day's file", () => {
    const lines = nightWarnings(nights, (id) => hotels.find((h) => h.id === id)!.id.toUpperCase());
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.startsWith("itinerary/days/2030-05-03.md: the night is at WF-LODGE (wf-lodge)"))).toBe(true);
    expect(lines[1]).toContain("NG-ANNEX (ng-annex) is booked for this night too");
  });

  it("groups the days into runs by where we sleep, numbered as the map numbers them", () => {
    const runs = nightRuns(nights);
    expect(runs.map((r) => [r.place, r.number, r.dates.length, r.nights, r.beds])).toEqual([
      ["northgate", 1, 2, 2, ["ng-inn"]],
      // The flight home stays with the last place.
      ["westfield", 2, 3, 2, ["wf-lodge"]],
    ]);
    expect(sleepOrder(runs)).toEqual(["northgate", "westfield"]);
    // The route counts the same nights: the night the hotel's dates fill in is a night in Westfield.
    const cityOf = (id: string) => hotels.find((h) => h.id === id)?.city;
    const route = tripRoute(withNights(days, nights), cityOf);
    expect(sleepStops(route).map((s) => [s.city, s.number, s.nights])).toEqual([
      ["northgate", 1, 2],
      ["westfield", 2, 2],
    ]);
  });

  it("keeps a place slept in twice, apart, as two runs with one number", () => {
    const back = tripNights(
      [
        { date: "2030-05-01", overnight: "ng-inn" },
        { date: "2030-05-02", overnight: "wf-lodge" },
        { date: "2030-05-03", overnight: "ng-annex" },
      ],
      hotels,
    );
    expect(nightRuns(back).map((r) => [r.place, r.number])).toEqual([
      ["northgate", 1],
      ["westfield", 2],
      ["northgate", 1],
    ]);
  });

  it("starts with the day's own city before the first night", () => {
    const runs = nightRuns(tripNights([{ date: "2030-04-30", city: "transit", overnight: "in-flight" }, { date: "2030-05-01", overnight: "ng-inn" }], hotels));
    expect(runs.map((r) => [r.place, r.dates.length, r.nights])).toEqual([["northgate", 2, 1]]);
    expect(nightRuns(tripNights([{ date: "2030-04-30", city: "transit" }], hotels)).map((r) => r.place)).toEqual(["transit"]);
  });
});

describe("tripNights: a decided hotel without a stay of its own", () => {
  // Booked in the app before its dates reached the plan (lib/booked.ts puts `booked` on the row at once).
  const lake: NightHotel = { id: "nr-lake-house", city: "Northgate", status: "booked" };
  const northgate = (dates: string[]): NightDay[] => dates.map((date) => ({ date, city: "northgate" }));
  const beds = (n: ReturnType<typeof tripNights>) => n.map((x) => [x.date, x.bed ?? "-", x.from ?? "-"]);

  it("fills the nights of its city, never the last day, when it is the only decided hotel there", () => {
    // A one-night trip: the night was "to decide" and the first day had no hotel.
    expect(beds(tripNights(northgate(["2030-05-01", "2030-05-02"]), [lake]))).toEqual([
      ["2030-05-01", "nr-lake-house", "city"],
      ["2030-05-02", "-", "-"],
    ]);
    // A shortlisted hotel decides nothing.
    expect(tripNights(northgate(["2030-05-01", "2030-05-02"]), [{ ...lake, status: "shortlisted" }])[0].bed).toBeUndefined();
  });

  it("never puts it on another city's nights, nor over a day's overnight or another hotel's dates", () => {
    const days: NightDay[] = [
      { date: "2030-05-01", city: "northgate" },
      { date: "2030-05-02", city: "northgate", overnight: "in-flight" },
      { date: "2030-05-03", city: "westfield" },
      { date: "2030-05-04", city: "northgate" },
      { date: "2030-05-05", city: "northgate" },
      { date: "2030-05-06", city: "northgate" },
    ];
    const wf: NightHotel = { id: "wf-lodge", city: "Westfield", status: "chosen", check_in: "2030-05-03", check_out: "2030-05-04" };
    const annex: NightHotel = { id: "ng-annex", city: "Northgate", status: "chosen", check_in: "2030-05-05", check_out: "2030-05-06" };
    expect(beds(tripNights(days, [lake, wf, annex]))).toEqual([
      ["2030-05-01", "nr-lake-house", "city"],
      ["2030-05-02", "-", "-"],
      ["2030-05-03", "wf-lodge", "dates"],
      // A city slept in twice, apart: its one undated hotel serves the nights no dated one covers.
      ["2030-05-04", "nr-lake-house", "city"],
      ["2030-05-05", "ng-annex", "dates"],
      ["2030-05-06", "-", "-"],
    ]);
    // Westfield has no hotel of its own here: the night there stays open.
    expect(tripNights(days, [lake])[2].bed).toBeUndefined();
  });

  it("keeps to the one date it has, and fills nothing when two such hotels share the city", () => {
    const from3: NightHotel = { ...lake, check_in: "2030-05-03" };
    expect(tripNights(northgate(["2030-05-01", "2030-05-02", "2030-05-03", "2030-05-04"]), [from3]).map((n) => n.bed ?? "-")).toEqual(["-", "-", "nr-lake-house", "-"]);
    const two: NightHotel[] = [lake, { id: "nr-pier-inn", city: "Northgate", status: "chosen" }];
    expect(tripNights(northgate(["2030-05-01", "2030-05-02"]), two)[0].bed).toBeUndefined();
  });
});

describe("tripNights: a night a hotel's dates just miss", () => {
  it("leaves the night open and tells the owner when the city's hotel starts the next day", () => {
    // The stay was entered from the second day: the first night has no bed, and the plan check says why.
    const inn: NightHotel = { id: "ng-inn", city: "Northgate", status: "chosen", check_in: "2030-05-02", check_out: "2030-05-03" };
    const days: NightDay[] = [
      { date: "2030-05-01", city: "northgate" },
      { date: "2030-05-02", city: "northgate" },
      { date: "2030-05-03", city: "northgate" },
    ];
    const nights = tripNights(days, [inn]);
    expect(nights.map((n) => n.bed ?? "-")).toEqual(["-", "ng-inn", "-"]);
    expect(nights[0].conflicts).toEqual([{ kind: "gap", hotel: "ng-inn" }]);
    // Not on the day we leave, nor for a hotel in another city.
    expect(nights[2].conflicts).toEqual([]);
    expect(tripNights([{ date: "2030-05-01", city: "westfield" }, ...days.slice(1)], [inn])[0].conflicts).toEqual([]);
    const lines = nightWarnings(nights, (id) => id.toUpperCase());
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^itinerary\/days\/2030-05-01\.md: no hotel is set for this night, but NG-INN \(ng-inn\), in the same city/);
  });

  it("says nothing when the night is in flight or a hotel covers it", () => {
    const inn: NightHotel = { id: "ng-inn", city: "Northgate", status: "chosen", check_in: "2030-05-02", check_out: "2030-05-03" };
    const nights = tripNights(
      [
        { date: "2030-05-01", city: "northgate", overnight: "in-flight" },
        { date: "2030-05-02", city: "northgate" },
        { date: "2030-05-03", city: "northgate" },
      ],
      [inn],
    );
    expect(nights.flatMap((n) => n.conflicts)).toEqual([]);
  });
});


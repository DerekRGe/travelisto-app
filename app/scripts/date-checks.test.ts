import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Anchor, cityPageDates, findDates, itemDateFindings, itemDateMismatches, type Line, retiredHits, weekdayMismatches } from "../src/shared/plan/date-checks";
import { installFixtureSettings } from "../src/test/trip-settings";
import { retiredFacts, structureErrors } from "./date-checks";
import { contentRoot } from "./content-root";

// A made-up February 2027 plan (the trip's year and months come from the trip settings (src/shared/trip-settings.ts)).
const anchors: Anchor[] = [
  { id: "qt-marble-sound", names: ["Marble Sound Cruise", "Marble Sound"], start: "2027-02-16", end: "2027-02-16" },
  { id: "qt-skyline", names: ["Skyline Gondola"], start: "2027-02-15", end: "2027-02-15" },
  { id: "ro-te-puia", names: ["Te Puia"], start: "2027-02-11", end: "2027-02-11" },
  { id: "ro-redwoods", names: ["Redwoods Treewalk"], start: "2027-02-12", end: "2027-02-12" },
  { id: "ak-sky-tower", names: ["Sky Tower"], start: "2027-02-11", end: "2027-02-11" },
  { id: "dest-lakeside", names: ["Lakeside"], start: "2027-02-11", end: "2027-02-13", city: { nights: 2 } },
  { id: "dest-lagos", names: ["Lagos"], start: "2027-02-15", end: "2027-02-19", city: { nights: 4 } },
  { id: "dest-glenview", names: ["Glenview"], start: "2027-02-17", end: "2027-02-17" },
];
const check = (text: string) => itemDateMismatches(text, anchors);

describe("findDates", () => {
  it("reads every way the plan writes a date", () => {
    expect(findDates("2027-02-16, 02-17, Feb 18, 19 Feb").map((d) => d.iso)).toEqual(["2027-02-16", "2027-02-17", "2027-02-18", "2027-02-19"]);
  });
  it("skips quantities and times", () => {
    expect(findDates("10-20 min, 02-22 km, 13:45, 3-5 days ahead")).toEqual([]);
  });
});

describe("weekdayMismatches", () => {
  it("flags a weekday that doesn't match", () => {
    expect(weekdayMismatches("Marble Sound on Thu 02-16")).toHaveLength(1);
    expect(weekdayMismatches("Marble Sound on Tue 02-16, Saturday 2027-02-13, Tue 16 Feb")).toEqual([]);
  });
});

describe("itemDateMismatches", () => {
  it("flags an item next to a date that isn't its date", () => {
    expect(check("| **Marble Sound Cruise, Thu 02-18** |")).toHaveLength(1);
    expect(check("## Marble Sound day (Feb 18)")).toHaveLength(1);
    expect(check("| **Skyline Gondola, evening of 02-17** |")).toHaveLength(1);
    expect(check("| **02-18 Marble Sound (back)** | coach |")).toHaveLength(1);
  });
  it("accepts the right date in each style", () => {
    expect(check("Marble Sound (Tue 02-16), Glenview day trip (02-17)")).toEqual([]);
    expect(check("02-11 Lakeside Te Puia · 02-12 Lakeside Redwoods Treewalk")).toEqual([]);
    expect(check("02-15 arrival and the Skyline Gondola, 02-16 Marble Sound, 02-17 Glenview day trip")).toEqual([]);
  });
  it("leaves dates about another time alone", () => {
    expect(check("if it rains, swap Marble Sound with the 02-18 town day")).toEqual([]);
    expect(check("The Lagos town day (moved from 02-20 on 2026-10-07)")).toEqual([]);
    expect(check("It could replace the harbour walk on 02-08 or the Sky Tower on 02-11.")).toEqual([]);
    expect(check("we had picked Sat 02-20 with an extra Lagos day, but the Sat 02-20 flights weren't good")).toEqual([]);
    expect(check("Lakes north of the city. Blair and Casey's walk on 02-08")).toEqual([]);
  });
  it("checks a city's range and nights against its stay", () => {
    expect(check("## Lakeside (02-10 → 02-12)")).toHaveLength(1);
    expect(check("## Lakeside (02-11 → 02-13)")).toEqual([]);
    expect(check("### Lakeside (2 nights, 02-11 → 13)")).toEqual([]);
    expect(check("| Lagos 5n |")).toHaveLength(1);
    expect(check("Lagos / Glenview (02-15 to 02-19)")).toEqual([]);
    expect(check("Lakeside sightseeing days (02-12 to 02-13)")).toEqual([]);
  });
});

describe("cityPageDates", () => {
  const line = (file: string, text: string): Line => ({ file, text, where: file, history: false });
  it("checks the Dates row of a city's research page", () => {
    expect(cityPageDates(line("research/destinations/glenview.md", "| **Dates** | **Day trip on Fri 2027-02-19** |"), anchors)).toHaveLength(1);
    expect(cityPageDates(line("research/destinations/glenview.md", "| **Dates** | **Day trip on Wed 2027-02-17** |"), anchors)).toEqual([]);
    expect(cityPageDates(line("research/destinations/lakeside.md", "- **Dates:** Thu 2027-02-11 to Sat 2027-02-13."), anchors)).toEqual([]);
  });
});

describe("retiredHits", () => {
  const facts = [{ pattern: /NZ124/i, unless: /not chosen/i, source: "NZ124", reason: "old flight", allow: ["logistics/flights.md"] }];
  const line = (text: string, file = "trip/overview.md"): Line => ({ file, text, where: file, history: false });
  it("flags a retired fact, except where allowed or explained", () => {
    expect(retiredHits(line("We fly home on NZ124"), facts)).toHaveLength(1);
    expect(retiredHits(line("NZ124: not chosen"), facts)).toEqual([]);
    expect(retiredHits(line("We fly home on NZ124", "logistics/flights.md"), facts)).toEqual([]);
  });
});

describe("the real retired facts", () => {
  const repo = contentRoot();
  const errors: string[] = [];
  const facts = retiredFacts(repo, errors);
  const line = (text: string): Line => ({ where: "x", text, history: false, file: "logistics/x.md" });

  it("parse", () => expect(errors).toEqual([]));

  it.each(["Flight TT202 leaves Test Airport at 18:00", "Tue 9 – Sun 14 Feb 2027", "TT999 was the old flight home"])("leaves %s alone", (text) => {
    expect(retiredHits(line(text), facts)).toEqual([]);
  });

  it.each(["We fly home on TT999", "Mon 8 – Sat 13 Feb 2027"])("still catches %s", (text) => {
    expect(retiredHits(line(text), facts)).not.toEqual([]);
  });
});

describe("a stop whose item is also on another day (Edit day write-back)", () => {
  /** A repo with one restaurant row dated `rowDate` and day files that carry it on `days`. */
  const repoWith = (rowDate: string, days: string[]) => {
    const repo = mkdtempSync(join(tmpdir(), "date-checks-"));
    mkdirSync(join(repo, "data"));
    mkdirSync(join(repo, "itinerary", "days"), { recursive: true });
    writeFileSync(join(repo, "data", "restaurants.csv"), `id,date,status,city\nqt-dinner,${rowDate},chosen,lagos\n`);
    for (const d of days) writeFileSync(join(repo, "itinerary", "days", `${d}.md`), `---\ndate: "${d}"\nstops:\n  - time: "19:00"\n    title: Dinner\n    ref: qt-dinner\n---\n`);
    return repo;
  };
  const dateErrors = (repo: string) => structureErrors(repo).filter((e) => e.includes("has date"));

  it("still fails when the row is dated for a day the stop isnt on", () => {
    expect(dateErrors(repoWith("2026-11-24", ["2026-11-26"]))).toHaveLength(1);
  });
  it("passes once the rows date is the day the stop moved to", () => {
    expect(dateErrors(repoWith("2026-11-26", ["2026-11-26"]))).toEqual([]);
  });
  it("passes when the item is on two days and the rows date is one of them", () => {
    expect(dateErrors(repoWith("2026-11-24", ["2026-11-24", "2026-11-26"]))).toEqual([]);
  });
});

describe("destinations against the day files (nights, order, arrive, depart)", () => {
  /** Lisbon slept in on the first and last night, Porto twice in between, Sintra passed through on the way. */
  const repoWith = (destinations: string) => {
    const repo = mkdtempSync(join(tmpdir(), "stay-checks-"));
    mkdirSync(join(repo, "data"));
    mkdirSync(join(repo, "research", "hotels"), { recursive: true });
    mkdirSync(join(repo, "itinerary", "days"), { recursive: true });
    writeFileSync(join(repo, "data", "destinations.csv"), `id,status,name_en,order,arrive,depart,nights\n${destinations}`);
    writeFileSync(join(repo, "research", "hotels", "options.csv"), "id,status,city\nch-motel,chosen,Lisbon\ntw-house,chosen,Porto\n");
    writeFileSync(join(repo, "data", "experiences.csv"), "id,status,city\ntk-church,chosen,sintra\n");
    const day = (date: string, city: string, overnight: string, refs: string[]) =>
      writeFileSync(
        join(repo, "itinerary", "days", `${date}.md`),
        `---\ndate: "${date}"\ncity: ${city}\novernight: ${overnight}\nstops:\n${refs.map((r) => `  - title: Stop\n    ref: ${r}\n`).join("")}---\n`,
      );
    day("2027-02-16", "lisbon", "ch-motel", ["ch-motel"]);
    day("2027-02-17", "porto", "tw-house", ["tk-church", "tw-house"]);
    day("2027-02-18", "porto", "tw-house", ["tw-house"]);
    day("2027-02-19", "lisbon", "ch-motel", ["tk-church", "ch-motel"]);
    return repo;
  };
  const stayErrs = (repo: string) => structureErrors(repo).filter((e) => e.startsWith("data/destinations.csv ("));
  const GOOD = [
    "dest-lisbon,chosen,Lisbon,1,2027-02-16,2027-02-20,2",
    "dest-sintra,chosen,Lake Sintra,2,2027-02-17,2027-02-19,",
    "dest-porto,chosen,Porto,3,2027-02-17,2027-02-19,2",
  ];

  it("passes when every row says what the day files say", () => {
    expect(stayErrs(repoWith(`${GOOD.join("\n")}\n`))).toEqual([]);
  });

  it("fails on a city visited twice whose nights were counted from first arrival to last departure, naming the row and the value", () => {
    const errs = stayErrs(repoWith(`${[GOOD[0].replace(/,2$/, ",4"), GOOD[1], GOOD[2]].join("\n")}\n`));
    expect(errs).toEqual([expect.stringMatching(/^data\/destinations\.csv \(dest-lisbon\): nights is 4, the day files sleep there 2 nights .*set nights=2/)]);
  });

  it("fails when the order, the dates or the nights of a place passed through drift", () => {
    const errs = stayErrs(repoWith(`${[GOOD[0], "dest-sintra,chosen,Lake Sintra,3,2027-02-18,2027-02-19,2", GOOD[2].replace(",3,", ",2,")].join("\n")}\n`));
    expect(errs.filter((e) => e.includes("dest-sintra")).map((e) => e.match(/set \w+=\S*/)?.[0])).toEqual(["set order=2", "set arrive=2027-02-17", "set nights="]);
    expect(errs.filter((e) => e.includes("dest-porto"))).toEqual([expect.stringContaining("set order=3")]);
  });

  it("fails on a chosen city with dates that no day visits", () => {
    expect(stayErrs(repoWith(`${GOOD.join("\n")}\ndest-stonebridge,chosen,Stonebridge,4,2027-02-20,,\n`))).toEqual([expect.stringContaining("(dest-stonebridge): no day file visits Stonebridge")]);
  });
});

describe("a date without a year, in a window that crosses a year boundary", () => {
  const winter = (windowEnd = "2027-01-31") => installFixtureSettings({ dates: { start: "2026-12-20", end: "2027-01-10", windowStart: "2026-12-01", windowEnd } });
  const harbor: Anchor[] = [
    { id: "dest-harbor", names: ["Harbor"], start: "2026-12-30", end: "2027-01-02", city: { nights: 3 } },
    { id: "ex-market", names: ["Winter Market"], start: "2027-01-02", end: "2027-01-02" },
  ];
  const checkHarbor = (text: string) => itemDateFindings(text, harbor);

  it("reads the weekday of January in the window's year", () => {
    winter();
    expect(weekdayMismatches("Sunday 3 January")).toEqual([]);
    expect(weekdayMismatches("Saturday 3 January")).toHaveLength(1);
    expect(weekdayMismatches("Sun Jan 3")).toEqual([]);
    expect(weekdayMismatches("Sat Jan 3")).toHaveLength(1);
    expect(weekdayMismatches("Sun 01-03")).toEqual([]);
    expect(weekdayMismatches("Sat 01-03")).toHaveLength(1);
    expect(weekdayMismatches("Wed 12-30")).toEqual([]);
  });
  it("keeps an explicit year, and reads the ones the window touches", () => {
    winter();
    expect(findDates("2026-12-30, 2027-01-03").map((d) => d.iso)).toEqual(["2026-12-30", "2027-01-03"]);
    expect(findDates("12-30, 01-03, Jan 3, 3 Jan").map((d) => d.iso)).toEqual(["2026-12-30", "2027-01-03", "2027-01-03", "2027-01-03"]);
    expect(findDates("decided on 2025-10-07 and 2028-01-03")).toEqual([]);
  });
  it("reads every month in the window, those in between included", () => {
    winter("2027-02-28");
    expect(findDates("01-15").map((d) => d.iso)).toEqual(["2027-01-15"]);
    expect(findDates("12-15, 02-10").map((d) => d.iso)).toEqual(["2026-12-15", "2027-02-10"]);
    expect(findDates("03-15, 10-20 min")).toEqual([]);
  });
  it("takes the year nearest the window for a date outside it", () => {
    winter();
    expect(findDates("Nov 24").map((d) => d.iso)).toEqual(["2026-11-24"]);
    expect(findDates("Mar 24").map((d) => d.iso)).toEqual(["2027-03-24"]);
  });
  it("reads a range's end after its start, whether abbreviated or full", () => {
    winter();
    for (const text of ["Winter Market 12-30 to 01-02", "Winter Market 12-30 → 01-02", "Winter Market Dec 30 – 2", "Winter Market 12-30 to 02", "Winter Market 2026-12-30 to 2027-01-02"])
      expect(checkHarbor(text), text).toEqual([]);
    expect(checkHarbor("Winter Market 12-30 to 12-31")).toHaveLength(1);
  });
  it("checks a mandatory city stay across the year boundary", () => {
    winter();
    expect(checkHarbor("## Harbor (12-30 → 01-02)")).toEqual([]);
    expect(checkHarbor("## Harbor (12-30 to 02)")).toEqual([]);
    expect(checkHarbor("## Harbor (2026-12-30 → 2027-01-02)")).toEqual([]);
    expect(checkHarbor("## Harbor (12-30 → 01-03)")).toEqual([expect.objectContaining({ mandatory: true })]);
    expect(checkHarbor("## Harbor (12-29 → 01-02)")).toEqual([expect.objectContaining({ mandatory: true })]);
  });
});

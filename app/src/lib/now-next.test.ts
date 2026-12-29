import { describe, expect, it } from "vitest";
import { planDay, type StopEdit } from "@/shared/stop-edits";
import type { StopOutcomeState } from "@/shared/stops";
import { othersToday, tripMinutes, nowNext, stopsForMe, type StopParty } from "./now-next";
import { legParty } from "./stop-party";

type Stop = { title: string; time?: string; group?: string; group_ids?: string[]; kind?: string; ref?: string };
const D = "2027-02-09";
const day: Stop[] = [
  { time: "09:00", title: "Temple" },
  { title: "Tea near the temple" },
  { time: "12:00", title: "Lunch" },
  { time: "15:00", title: "Museum" },
];
const plan = (stops: Stop[] = day, outcomes: Record<number, StopOutcomeState> = {}, edits: StopEdit[] = []) =>
  planDay<Stop>(D, (d) => (d === D ? stops : undefined), { edits, outcomes: new Map(Object.entries(outcomes).map(([i, o]) => [`${D}~n${i}`, o])) }, { ghosts: true }).stops;
const at = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
const titles = (nn: ReturnType<typeof nowNext<ReturnType<typeof plan>[number]>>) => ({ now: nn.now?.stop.title, next: nn.next?.stop.title, then: nn.then?.stop.title, tonight: nn.tonight });

describe("nowNext", () => {
  it("before the day starts: the first stop is next", () => {
    expect(titles(nowNext(plan(), { minutes: at("07:30") }))).toEqual({ now: undefined, next: "Temple", then: "Tea near the temple", tonight: false });
  });

  it("keeps an untimed stop in sequence after the timed stop before it", () => {
    expect(titles(nowNext(plan(), { minutes: at("09:30") }))).toEqual({ now: "Temple", next: "Tea near the temple", then: "Lunch", tonight: false });
  });

  it("never offers a stop marked Went or Skipped", () => {
    // Temple went, tea skipped: lunch is next even though it's still the morning.
    const nn = nowNext(plan(day, { 0: "done", 1: "skipped" }), { minutes: at("10:00") });
    expect(titles(nn)).toEqual({ now: undefined, next: "Lunch", then: "Museum", tonight: false });
    expect(nn.rows.map((r) => r.state)).toEqual(["done", "skipped", "next", "later"]);
  });

  it("a later stop marked Went puts the group past everything before it", () => {
    expect(titles(nowNext(plan(day, { 2: "done" }), { minutes: at("09:10") }))).toMatchObject({ now: undefined, next: "Museum" });
  });

  it("a started stop nobody marked stops being now after a while", () => {
    expect(titles(nowNext(plan(), { minutes: at("13:00") }))).toMatchObject({ now: "Lunch", next: "Museum" });
    expect(titles(nowNext(plan(), { minutes: at("15:00") }))).toMatchObject({ now: "Museum", next: undefined, tonight: false });
    expect(titles(nowNext(plan(), { minutes: at("19:00") }))).toEqual({ now: undefined, next: undefined, then: undefined, tonight: true });
  });

  it("after the last stop is marked: tonight", () => {
    expect(nowNext(plan(day, { 3: "done" }), { minutes: at("16:00") }).tonight).toBe(true);
  });

  it("follows the group's edits: a dropped stop is gone, a retimed one moves", () => {
    const drop: StopEdit = { id: "se-drop000001", date: D, action: "drop", stop_key: `${D}~n2`, set_by: "Casey", set_at: "2026-11-13T01:00:00Z" };
    const retime: StopEdit = { id: "se-time000001", date: D, action: "retime", stop_key: `${D}~n0`, time: "16:00", set_by: "Blair", set_at: "2026-11-13T01:00:00Z" };
    const nn = nowNext(plan(day, {}, [drop, retime]), { minutes: at("10:00") });
    // Order now: tea (untimed, first), museum 15:00, temple 16:00; lunch dropped.
    expect(nn.rows.map((r) => r.p.stop.title)).toEqual(["Tea near the temple", "Museum", "Temple"]);
    expect(titles(nn)).toMatchObject({ now: undefined, next: "Tea near the temple", then: "Museum" });
  });

  it("on a split day, only my group's stops", () => {
    const split: Stop[] = [
      { time: "08:00", title: "Flight to Lagos", group: "Alex and Blair" },
      { time: "09:00", title: "Train to Faraway", group: "Casey" },
      { time: "14:00", title: "Terracotta Army", group: "Alex and Blair" },
    ];
    expect(titles(nowNext(plan(split), { minutes: at("08:30"), me: "Casey" }))).toMatchObject({ next: "Train to Faraway", then: undefined });
    expect(titles(nowNext(plan(split), { minutes: at("08:30"), me: "Blair" }))).toMatchObject({ now: "Flight to Lagos", next: "Terracotta Army" });
    // A traveler in no group: none of them is theirs; every group is shown apart.
    expect(stopsForMe(plan(split), "Somebody")).toHaveLength(0);
    expect(othersToday(plan(split), "Somebody")).toHaveLength(2);
    // Nobody known: the whole day.
    expect(stopsForMe(plan(split), null)).toHaveLength(3);
  });

  it("two members called Sam: a split day's stops are told apart by id", () => {
    const split: Stop[] = [
      { time: "08:00", title: "Morning boat", group: "Sam", group_ids: ["acct-sam-1"] },
      { time: "09:00", title: "Morning hike", group: "Sam", group_ids: ["acct-sam-2"] },
    ];
    const one = { id: "acct-sam-1", name: "Sam" };
    const two = { id: "acct-sam-2", name: "Sam" };
    expect(stopsForMe(plan(split), one).map((p) => p.stop.title)).toEqual(["Morning boat"]);
    expect(stopsForMe(plan(split), two).map((p) => p.stop.title)).toEqual(["Morning hike"]);
    // A third member called Sam is on neither; a name alone (no id yet, an old offline start) matches by name.
    expect(stopsForMe(plan(split), { id: "acct-other", name: "Sam" })).toHaveLength(0);
    expect(stopsForMe(plan(split), "Sam")).toHaveLength(2);
  });

  it("another traveler's own journey is not my now and next: it is theirs, apart (decided 2026-12-14)", () => {
    // Casey flies in alone; the others have a day out, and one stop is everyone's.
    const day: Stop[] = [
      { time: "07:15", title: "Faraway airport: the flight in", ref: "leg-casey" },
      { time: "10:00", title: "Belém riverside walk" },
      { time: "18:00", title: "Lagos airport: land", ref: "leg-casey" },
    ];
    const legs: Record<string, StopParty | undefined> = { "leg-casey": legParty({ travelers: "Casey", traveler_ids: ["acct-casey"] }) };
    const partyOf = (p: { stop: Stop }) => (p.stop.ref ? legs[p.stop.ref] : undefined);
    const alex = { id: "acct-alex", name: "Alex" };
    const casey = { id: "acct-casey", name: "Casey" };
    expect(titles(nowNext(plan(day), { minutes: at("07:00"), me: alex, partyOf }))).toMatchObject({ next: "Belém riverside walk", then: undefined });
    expect(titles(nowNext(plan(day), { minutes: at("07:00"), me: casey, partyOf }))).toMatchObject({ next: "Faraway airport: the flight in", then: "Belém riverside walk" });
    // For Alex, Casey's two stops in the day's order, under Casey's name; nothing for Casey, who is on every stop.
    const others = othersToday(plan(day), alex, partyOf);
    expect(others.map((g) => [g.party.names, g.stops.map((p) => p.stop.title)])).toEqual([[["Casey"], ["Faraway airport: the flight in", "Lagos airport: land"]]]);
    expect(othersToday(plan(day), casey, partyOf)).toEqual([]);
    // Without knowing who is looking, every stop is theirs and nothing is apart.
    expect(stopsForMe(plan(day), null, partyOf)).toHaveLength(3);
    expect(othersToday(plan(day), null, partyOf)).toEqual([]);
  });

  it("a split day's other group is shown apart too, by group", () => {
    const split: Stop[] = [
      { time: "08:00", title: "Flight to Lagos", group: "Alex and Blair" },
      { time: "09:00", title: "Train to Faraway", group: "Casey" },
      { time: "14:00", title: "Old pier lookout", group: "Alex and Blair" },
    ];
    expect(othersToday(plan(split), "Casey").map((g) => [g.party.names, g.stops.length])).toEqual([[["Alex", "Blair"], 2]]);
    // Shared stops stay mine: a traveler with only shared stops still gets the other group apart, never in their own list.
    const shared: Stop[] = [{ time: "07:00", title: "Breakfast" }, { time: "09:00", title: "Train to Faraway", group: "Casey" }];
    expect(stopsForMe(plan(shared), "Alex").map((p) => p.stop.title)).toEqual(["Breakfast"]);
    expect(othersToday(plan(shared), "Alex").map((g) => g.party.names)).toEqual([["Casey"]]);
  });

  it("a journey everyone takes is everyone's", () => {
    expect(legParty({ travelers: "all" })).toBeUndefined();
    expect(legParty({ travelers: "" })).toBeUndefined();
    expect(legParty({ travelers: "Blair, Casey", traveler_ids: ["b", "c"] })).toEqual({ ids: ["b", "c"], names: ["Blair", "Casey"] });
  });

  it("a day with no stops is tonight", () => {
    expect(nowNext(plan([]), { minutes: at("10:00") }).tonight).toBe(true);
  });
});

describe("tripMinutes", () => {
  it("is the clock in Portugal, with daylight saving", () => {
    expect(tripMinutes(Date.parse("2027-02-09T03:15:00Z"))).toBe(3 * 60 + 15); // winter time, UTC+0
    expect(tripMinutes(Date.parse("2027-07-16T12:00:00Z"))).toBe(13 * 60); // summer time, UTC+1
  });
});

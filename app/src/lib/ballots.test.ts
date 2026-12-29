import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import type { PeopleApi } from "./people";
import { ballotAwaitsMe, deriveBallots } from "./ballots";
import { votesNeeded } from "./trip";

type Row = Record<string, unknown>;
const dest = (id: string, name: string, arrive: string, status = "chosen") => ({ id, name_en: name, name_local: "", status, lat: 0, lng: 0, arrive, depart: arrive });
const hotel = (id: string, status: string, extra: Row = {}) => ({ id, city: "Sintra", name_en: id, status, ...extra });
const food = (id: string, city: string, status: string, extra: Row = {}) => ({ id, city, name_en: id, status, ...extra });
const bundle = (over: Partial<Record<keyof ContentBundle, unknown>> = {}) =>
  ({
    destinations: [dest("dest-lisbon", "Lisbon", "2027-02-08"), dest("dest-sintra", "Sintra", "2027-02-12"), dest("dest-millbrook", "Millbrook", "2027-02-13")],
    hotels: [hotel("tk-a", "shortlisted"), hotel("tk-b", "shortlisted"), hotel("tk-c", "suggested")],
    restaurants: [],
    experiences: [],
    shopping: [],
    transport: [{ id: "tr-1", status: "suggested", from_city: "lisbon", to_city: "sintra", date: "2027-02-12", travelers: "all", kind: "bus" }],
    places: [],
    changesets: [],
    days: [],
    ...over,
  }) as unknown as ContentBundle;

const votes = (map: Record<string, number[]>) => (id: string) => (map[id] ?? []).map((value) => ({ value: value as 2 | 1 | -1 }));
const none = votes({});

describe("deriveBallots", () => {
  it("makes one ballot of the shortlisted hotels in a city, closing the day before arrival", () => {
    const [b, ...rest] = deriveBallots(bundle(), none, "2027-01-25");
    expect(rest).toEqual([]);
    expect(b).toMatchObject({ id: "hotel:sintra", kind: "hotel", title: "Hotel in Sintra", closes: "2027-02-11", open: true, explicit: false });
    expect(b.options.map((o) => o.item.id)).toEqual(["tk-a", "tk-b"]);
  });

  it("is decided once a hotel in the city is chosen, with its reason", () => {
    const c = bundle({ hotels: [hotel("tk-a", "chosen", { reason: "closest to the station" }), hotel("tk-b", "shortlisted")] });
    const [b] = deriveBallots(c, none, "2027-01-25");
    expect(b.decided?.id).toBe("tk-a");
    expect(b.open).toBe(false);
  });

  it("closes after its date and names the leader by top picks, or a tie", () => {
    const c = bundle();
    const lead = deriveBallots(c, votes({ "tk-a": [2, 1], "tk-b": [1] }), "2027-01-25")[0];
    expect(lead.leader?.item.id).toBe("tk-a");
    expect(lead.leader?.firstChoices).toBe(1);
    const tie = deriveBallots(c, votes({ "tk-a": [2], "tk-b": [2] }), "2027-01-25")[0];
    expect(tie.leader).toBeUndefined();
    expect(tie.tie?.map((o) => o.item.id)).toEqual(["tk-a", "tk-b"]);
    expect(deriveBallots(c, none, "2027-01-25")[0].tie).toBeUndefined();
    expect(deriveBallots(c, none, "2027-02-12")[0].open).toBe(false);
  });

  it("asks nothing for fewer than 2 or more than 5 options, for transport, or for options in a group decision", () => {
    const many = Array.from({ length: 6 }, (_, i) => food(`bj-${i}`, "lisbon", "shortlisted"));
    expect(deriveBallots(bundle({ hotels: [hotel("tk-a", "shortlisted")], restaurants: many }), none, "2027-01-25")).toEqual([]);
    const decision = { id: "cs", options: [{ id: "a", affects: ["tk-a"] }, { id: "b", affects: ["tk-b"] }] };
    expect(deriveBallots(bundle({ changesets: [decision] }), none, "2027-01-25")).toEqual([]);
  });

  it("groups explicit `ballot` rows (any status but rejected) and uses `ballot_closes`", () => {
    const c = bundle({
      hotels: [],
      restaurants: [
        food("gd-a", "millbrook", "suggested", { ballot: "gd-hotpot", ballot_closes: "2027-02-14" }),
        food("gd-b", "millbrook", "shortlisted", { ballot: "gd-hotpot" }),
        food("gd-c", "millbrook", "rejected", { ballot: "gd-hotpot", reason: "far" }),
        food("gd-d", "millbrook", "shortlisted", { date: "2027-02-15" }),
      ],
    });
    const [b] = deriveBallots(c, none, "2027-01-25");
    expect(b).toMatchObject({ id: "gd-hotpot", explicit: true, closes: "2027-02-14", title: "Food in Millbrook" });
    expect(b.options.map((o) => o.item.id)).toEqual(["gd-a", "gd-b"]);
  });

  it("asks for a hotel per stay in a city slept in twice, apart (Lisbon night 1 and night 2)", () => {
    const ch = (id: string, status: string, check_in?: string) => ({ id, city: "Lisbon", name_en: id, status, ...(check_in ? { check_in, check_out: `2027-02-${Number(check_in.slice(8)) + 1}` } : {}) });
    const c = bundle({
      destinations: [dest("dest-lisbon", "Lisbon", "2027-02-09"), dest("dest-porto", "Porto", "2027-02-10")],
      hotels: [
        ch("ch-a", "shortlisted", "2027-02-09"),
        ch("ch-b", "shortlisted", "2027-02-09"),
        ch("ch-c", "shortlisted", "2027-02-12"),
        ch("ch-d", "shortlisted", "2027-02-12"),
        { id: "tw-a", city: "Porto", name_en: "tw-a", status: "chosen" },
      ],
      days: [
        { date: "2027-02-09", city: "lisbon", overnight: "ch-a" },
        { date: "2027-02-10", city: "porto", overnight: "tw-a" },
        { date: "2027-02-11", city: "porto", overnight: "tw-a" },
        { date: "2027-02-12", city: "lisbon", overnight: "ch-c" },
      ],
    });
    const bs = deriveBallots(c, none, "2027-01-25");
    expect(bs.map((b) => [b.id, b.title, b.closes, b.options.map((o) => o.item.id)])).toEqual([
      ["hotel:lisbon@2027-02-09", "Hotel in Lisbon · night 1 · Tue 9 Feb", "2027-02-08", ["ch-a", "ch-b"]],
      ["hotel:lisbon@2027-02-12", "Hotel in Lisbon · night 2 · Fri 12 Feb", "2027-02-11", ["ch-c", "ch-d"]],
    ]);
    expect(bs.some((b) => /16.20|16–20/.test(b.title))).toBe(false);
  });

  it("names the leader by more ★ first, then 👍 − 👎", () => {
    // tk-a: one ★ but two 👎; tk-b: three 👍. Stars win.
    const lead = deriveBallots(bundle(), votes({ "tk-a": [2, -1, -1], "tk-b": [1, 1, 1] }), "2027-01-25")[0];
    expect(lead.leader?.item.id).toBe("tk-a");
    const net = deriveBallots(bundle(), votes({ "tk-a": [1, 1, -1], "tk-b": [1] }), "2027-01-25")[0];
    expect(net.tie?.map((o) => o.item.id)).toEqual(["tk-a", "tk-b"]);
  });

  it("awaits me until I react to any option", () => {
    const [b] = deriveBallots(bundle(), none, "2027-01-25");
    expect(ballotAwaitsMe(b, () => 0)).toBe(true);
    expect(ballotAwaitsMe(b, (id) => (id === "tk-b" ? -1 : 0))).toBe(false);
  });
});

describe("votesNeeded counts ballots, not catalogue items", () => {
  const people = (myVotes: Record<string, number> = {}) =>
    ({
      me: { name: "Blair" },
      travelers: ["Alex", "Blair", "Casey"],
      state: null,
      approvalsFor: () => [],
      votesFor: () => [],
      myVote: (id: string) => myVotes[id] ?? 0,
    }) as unknown as PeopleApi;

  it("one ballot is one thing to answer, however many items exist; transport is never counted", () => {
    const extra = Array.from({ length: 30 }, (_, i) => food(`ak-${i}`, "seacliff", "suggested"));
    const groups = votesNeeded(bundle({ restaurants: extra }), people(), "2027-01-25");
    expect(groups).toEqual([expect.objectContaining({ key: "hotel", count: 1, options: 2, names: ["Hotel in Sintra"], cities: ["Sintra"] })]);
  });

  it("drops a ballot once I've reacted, and once it has closed", () => {
    expect(votesNeeded(bundle(), people({ "tk-a": 2 }), "2027-01-25")).toEqual([]);
    expect(votesNeeded(bundle(), people(), "2027-02-13")).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import type { BookingReport, Expense, SpendDismissal } from "@/shared/api";
import type { ContentBundle } from "@/shared/schema";
import { buildIndex } from "@/lib/items";
import { bookingPayments, type SpendRow } from "@/lib/spend";
import { roster, setRoster } from "@/lib/roster";
import { shareOf, spendPrompts, whoIsOn } from "./spend-prompts";

const everyone = ["Alex", "Blair", "Casey"];
// The sample accounts (src/test/seed-people.ts): the plan, the bookings and the costs name people by id; the names are only for showing.
const ID: Record<string, string> = { Alex: "seed-alex", Blair: "seed-blair", Casey: "seed-casey" };
const idsOf = (names: string[]) => names.map((n) => ID[n]);
const nameList = (s: string | undefined) => (s && s.toLowerCase() !== "all" ? s.split(/\s*,\s*/).filter(Boolean) : []);
const content = {
  trip: { start: "2027-02-07", end: "2027-02-19", travelers: everyone, overviewHtml: "" },
  destinations: [],
  hotels: [{ id: "wk-motel", name_en: "Stonebridge Motor Lodge", city: "Stonebridge", status: "chosen", check_in: "2027-02-15" }],
  restaurants: [],
  shopping: [],
  places: [],
  experiences: [
    { id: "wk-hillfield", name_en: "Hillfield Movie Set", city: "maplefield", status: "chosen", date: "2027-02-16", needs_booking: "yes" },
    { id: "mc-scenic-flight", name_en: "Mount Test scenic flight", city: "mount-test", status: "chosen", date: "2027-02-14" },
    { id: "ch-alex-walk", name_en: "Alex's arrival walk", city: "lisbon", status: "chosen", date: "2027-02-08" },
    { id: "cq-idea", name_en: "Just an idea", city: "mount-test", status: "suggested", date: "2027-02-14" },
  ],
  transport: [
    { id: "tr-out", kind: "flight", travelers: "Blair, Casey", traveler_ids: ["seed-blair", "seed-casey"], status: "chosen", date: "2027-02-07", from_city: "faraway", to_city: "lisbon" },
    { id: "tr-home", kind: "flight", travelers: "all", status: "chosen", date: "2027-02-19", from_city: "maplefield", to_city: "faraway" },
  ],
  days: [
    { date: "2027-02-14", stops: [{ title: "Optional: Mount Test scenic flight (Alex only; heights)", ref: "mc-scenic-flight" }] },
    { date: "2027-02-16", stops: [{ title: "Hillfield Movie Set", ref: "wk-hillfield" }] },
    { date: "2027-02-08", stops: [{ title: "Walk", ref: "ch-alex-walk", group: "Alex", group_ids: ["seed-alex"] }] },
  ],
  changesets: [],
} as unknown as ContentBundle;
const index = buildIndex(content);

/** The ids beside the names, as the server sends a booking: who reported it, who paid, who it covers. */
const withIds = (r: BookingReport): BookingReport => ({
  ...r,
  user_id: r.user_id ?? ID[r.user],
  ...(r.paid_by ? { paid_by_id: ID[r.paid_by] } : {}),
  ...(r.traveler_ids === undefined && nameList(r.travelers ?? undefined).length ? { traveler_ids: idsOf(nameList(r.travelers ?? undefined)) } : {}),
});
const report = (b: Partial<BookingReport>): BookingReport => withIds({ id: `bk-${Math.random().toString(36).slice(2, 8)}`, target_id: "wk-hillfield", user: "Alex", provider: "Hillfield App", created_at: "2027-02-01T09:00:00Z", ...b });
const spend = (e: Partial<Expense>): Expense => spendWithIds({
  id: `ex-${Math.random().toString(36).slice(2, 8)}`, kind: "expense", paid_by: "Blair", amount: 1574, currency: "EUR", description: "Hillfield", category: "tickets",
  date: "2027-02-06", split: ["Blair"], created_by: "Blair", created_at: "2027-02-06T01:00:00Z", ...e,
});
/** An expense as the server sends it: names with their ids beside them. */
const spendWithIds = (e: Expense): Expense => ({ ...e, paid_by_id: ID[e.paid_by], created_by_id: ID[e.created_by], split_ids: idsOf(e.split) });
// Alex's own Hillfield ticket (travelers = just him), as in production.
const alexHillfield = report({ travelers: "Alex", cost: 1574, currency: "EUR", cost_local: 1574, paid_on: "2027-01-26" });

const run = (me: string, reports: BookingReport[], expenses: Expense[] = [], dismissals: SpendDismissal[] = []) => {
  const spends: SpendRow[] = [...expenses, ...bookingPayments(reports, index, roster())];
  return spendPrompts({ me: { id: ID[me], name: me }, content, spends, reports, dismissals, today: "2027-02-06", index });
};
const ids = (r: ReturnType<typeof run>) => r.open.map((p) => p.item.id);

describe("Did you pay for …? prompts", () => {
  it("Alex booked his own Hillfield ticket: Blair and Casey are asked, naming Alex and what he paid", () => {
    for (const me of ["Blair", "Casey"]) {
      const r = run(me, [alexHillfield]);
      expect(ids(r)).toEqual(["wk-hillfield"]);
      const [p] = r.open;
      expect(p.paidBy.map((x) => x.name)).toEqual(["Alex"]);
      expect(p.paidBy[0].row).toMatchObject({ amount: 1574, currency: "EUR", split: ["Alex"] });
      expect(shareOf(p.paidBy[0].row)).toBe(1574);
    }
    expect(ids(run("Alex", [alexHillfield]))).toEqual([]);
  });

  it("a shared booking that covers everyone asks nobody; one that covers two asks the third", () => {
    const all = report({ cost: 4422, currency: "EUR", cost_local: 4422 }); // names nobody: everyone the item is for
    for (const me of everyone) expect(ids(run(me, [all]))).toEqual([]);
    const two = report({ travelers: "Alex, Blair", cost: 3148, currency: "EUR", cost_local: 3148 });
    expect(ids(run("Blair", [two]))).toEqual([]);
    const [p] = run("Casey", [two]).open;
    expect(p.paidBy.map((x) => x.name)).toEqual(["Alex", "Blair"]);
    expect(shareOf(p.paidBy[0].row)).toBe(1574);
  });

  it("never asks about an item the person isn't on: a group stop, an optional stop, an undecided idea", () => {
    const walk = spend({ paid_by: "Alex", created_by: "Alex", split: ["Alex"], item_id: "ch-alex-walk", amount: 30 });
    const cable = spend({ paid_by: "Alex", created_by: "Alex", split: ["Alex"], item_id: "mc-scenic-flight", amount: 20 });
    const idea = spend({ paid_by: "Alex", created_by: "Alex", split: ["Alex"], item_id: "cq-idea", amount: 20 });
    for (const me of ["Blair", "Casey"]) expect(ids(run(me, [], [walk, cable, idea]))).toEqual([]);
    expect(whoIsOn(index.get("ch-alex-walk")!, content)).toEqual(idsOf(["Alex"]));
    expect(whoIsOn(index.get("mc-scenic-flight")!, content)).toEqual([]);
    expect(whoIsOn(index.get("wk-hillfield")!, content)).toEqual(idsOf(everyone));
    // A leg is for its travelers.
    expect(whoIsOn(index.get("tr-out")!, content)).toEqual(idsOf(["Blair", "Casey"]));
  });

  it("goes away once I add a spend linked to the item, or someone pays for me", () => {
    expect(ids(run("Blair", [alexHillfield], [spend({ item_id: "wk-hillfield" })]))).toEqual([]);
    // Casey still hasn't.
    expect(ids(run("Casey", [alexHillfield], [spend({ item_id: "wk-hillfield" })]))).toEqual(["wk-hillfield"]);
    // Alex pays for Casey's too, in a spend split between them.
    expect(ids(run("Casey", [alexHillfield], [spend({ paid_by: "Alex", created_by: "Alex", split: ["Casey"], item_id: "wk-hillfield" })]))).toEqual([]);
    // An unlinked spend doesn't count: the app can't tell what it was for.
    expect(ids(run("Blair", [alexHillfield], [spend({})]))).toEqual(["wk-hillfield"]);
  });

  it("a dismissal hides it for that person only, and keeps it recoverable", () => {
    const d: SpendDismissal = { item_id: "wk-hillfield", user: "Blair", user_id: "seed-blair", reason: "covered", created_at: "2027-02-06T02:00:00Z" };
    const blair = run("Blair", [alexHillfield], [], [d]);
    expect(ids(blair)).toEqual([]);
    expect(blair.hidden.map((p) => [p.item.id, p.dismissed])).toEqual([["wk-hillfield", "covered"]]);
    expect(ids(run("Casey", [alexHillfield], [], [d]))).toEqual(["wk-hillfield"]);
  });

  it("a booking that covers me without a cost counts (a return ticket paid on the outbound leg)", () => {
    const alex = report({ target_id: "tr-home", travelers: "Alex", provider: "Cathay", cost: 3054, currency: "EUR", cost_local: 3054 });
    const blairReturn = report({ target_id: "tr-home", user: "Blair", travelers: "Blair", provider: "Amex", confirmation_ref: "EV7" });
    const caseyReturn = report({ target_id: "tr-home", user: "Casey", travelers: "Casey", provider: "Amex", confirmation_ref: "EV3" });
    for (const me of ["Blair", "Casey"]) expect(ids(run(me, [alex, blairReturn, caseyReturn]))).toEqual([]);
  });

  it("doesn't repeat what Bookings → To book already asks (a leg someone still has to book)", () => {
    const casey = report({ target_id: "tr-out", user: "Casey", travelers: "Casey", provider: "Amex", cost: 1254.9, currency: "AUD", cost_local: 5862.64 });
    // Blair still has to book tr-out: it's on his To book list, so Spend doesn't ask too.
    expect(ids(run("Blair", [casey]))).toEqual([]);
    // And Alex isn't on that leg at all.
    expect(ids(run("Alex", [casey]))).toEqual([]);
  });

  it("each person's own room: nobody is asked once every room is booked", () => {
    const caseyRoom = report({ target_id: "wk-motel", user: "Casey", travelers: "Casey", provider: "Trip.com", cost: 757.04, currency: "AUD", cost_local: 3543.02 });
    const otherRoom = report({ target_id: "wk-motel", user: "Casey", travelers: "Alex, Blair", provider: "Trip.com", cost: 737.04, currency: "AUD", cost_local: 3449.42 });
    for (const me of everyone) expect(ids(run(me, [caseyRoom, otherRoom]))).toEqual([]);
    // With only Casey's room booked, Alex and Blair are asked.
    expect(ids(run("Alex", [caseyRoom]))).toEqual(["wk-motel"]);
  });

  it("two members with the same display name are two people: a booking, a cost or a dismissal for one does not touch the other", () => {
    const SAM1 = "acct-sam-1";
    const SAM2 = "acct-sam-2";
    const sams = [{ id: SAM1, name: "Sam" }, { id: SAM2, name: "Sam" }];
    setRoster(sams); // the test setup puts the sample roster back before each test
    const two = {
      ...content,
      transport: [{ id: "tr-sam", kind: "flight", travelers: "Sam, Sam", traveler_ids: [SAM1, SAM2], status: "chosen", date: "2027-02-07", from_city: "faraway", to_city: "lisbon" }],
      experiences: [{ id: "x-sam", name_en: "Boat", city: "lisbon", status: "chosen", date: "2027-02-09" }],
      days: [],
    } as unknown as ContentBundle;
    const idx = buildIndex(two);
    // Sam One paid for the boat for both of them; each has her own account.
    const boat: Expense = { ...spend({ item_id: "x-sam", paid_by: "Sam", created_by: "Sam", split: ["Sam", "Sam"], amount: 80 }), paid_by_id: SAM1, created_by_id: SAM1, split_ids: [SAM1, SAM2] };
    const ask = (me: { id: string; name: string }, dismissals: SpendDismissal[] = []) => spendPrompts({ me, content: two, spends: [boat], reports: [], dismissals, today: "2027-02-06", index: idx });
    // Only the one a cost lists is covered; a second row naming just Sam One leaves Sam Two to be asked.
    const onlyOne: Expense = { ...boat, split: ["Sam"], split_ids: [SAM1] };
    const askOne = (me: { id: string; name: string }, dismissals: SpendDismissal[] = []) => spendPrompts({ me, content: two, spends: [onlyOne], reports: [], dismissals, today: "2027-02-06", index: idx });
    expect(ask(sams[0]).open).toEqual([]);
    expect(ask(sams[1]).open).toEqual([]);
    expect(askOne(sams[0]).open).toEqual([]);
    expect(askOne(sams[1]).open.map((p) => p.item.id)).toEqual(["x-sam"]);
    // Sam One hides it: Sam Two still sees it.
    const hide: SpendDismissal = { item_id: "x-sam", user: "Sam", user_id: SAM1, reason: "covered", created_at: "2027-02-06T02:00:00Z" };
    expect(askOne(sams[1], [hide]).open.map((p) => p.item.id)).toEqual(["x-sam"]);
    // Who is on a leg is read by id: two travelers of one name are both there.
    expect(whoIsOn(idx.get("tr-sam")!, two)).toEqual([SAM1, SAM2]);
  });
});

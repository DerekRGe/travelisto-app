/**
 * Issue #76: the one resolver of who a booking is expected to cover (expectedParty), and how a party saved before booking changes what
 * counts as booked. Ids stand for accounts; nothing here is a name.
 */
import { describe, expect, it } from "vitest";
import type { BookingReport } from "@/shared/api";
import { expectedParty, fullyBookedIds, isBookedTask, partiesOf, partlyBooked, stillToBook } from "@/shared/booked";
import type { ContentBundle } from "@/shared/schema";
import { bookedRows } from "@/components/collab/bookings";
import { toBook } from "./before-trip";
import { rosterTokens } from "./roster";

const A = "id-a";
const B = "id-b";
const C = "id-c";
const everyone = [A, B, C];
const report = (over: Partial<BookingReport>): BookingReport => ({ id: `bk-${Math.random()}`, target_id: "h-1", user: "x", created_at: "2026-10-05T00:00:00Z", provider: "Test Stays", ...over });
const plan = {
  transport: [
    { id: "tr-all", travelers: "all" },
    { id: "tr-ab", traveler_ids: [A, B] },
  ],
};

describe("expectedParty", () => {
  it("defaults to everyone the item is for when nothing is saved (an item from before the party existed)", () => {
    expect(expectedParty(undefined, everyone)).toEqual(everyone);
    expect(expectedParty({ travelers: "all" }, everyone)).toEqual(everyone);
    // A leg that names its own people keeps that narrower party.
    expect(expectedParty({ traveler_ids: [A, B] }, everyone)).toEqual([A, B]);
    expect(expectedParty({ traveler_ids: [A, B] }, everyone, null)).toEqual([A, B]);
    expect(expectedParty(undefined, everyone, [])).toEqual(everyone);
  });

  it("is the saved party when there is one, in roster order", () => {
    expect(expectedParty(undefined, everyone, [C, B])).toEqual([B, C]);
    expect(expectedParty({ travelers: "all" }, everyone, [A])).toEqual([A]);
  });

  it("drops a saved id that is no longer on the trip, and falls back to the default when nobody is left", () => {
    expect(expectedParty(undefined, everyone, [B, "someone-who-left"])).toEqual([B]);
    expect(expectedParty({ traveler_ids: [A, B] }, everyone, ["someone-who-left"])).toEqual([A, B]);
  });
});

describe("what counts as booked, with a saved party", () => {
  it("with nothing saved, a hotel is booked by its first real booking and a leg by everyone on it (unchanged)", () => {
    expect(fullyBookedIds(plan, [report({ traveler_ids: [A] })], everyone).has("h-1")).toBe(true);
    expect(partlyBooked(plan, [report({ target_id: "tr-ab", traveler_ids: [A] })], everyone).get("tr-ab")).toEqual([B]);
  });

  it("a confirmation for exactly the saved subset marks the item covered", () => {
    const parties = partiesOf([{ item_id: "h-1", traveler_ids: [B, C] }]);
    const reports = [report({ traveler_ids: [B, C] })];
    expect(partlyBooked(plan, reports, everyone, parties).has("h-1")).toBe(false);
    expect(fullyBookedIds(plan, reports, everyone, parties).has("h-1")).toBe(true);
    // A leg everyone takes, narrowed to one person: their own ticket books it.
    const leg = partiesOf([{ item_id: "tr-all", traveler_ids: [A] }]);
    expect(fullyBookedIds(plan, [report({ target_id: "tr-all", traveler_ids: [A] })], everyone, leg).has("tr-all")).toBe(true);
  });

  it("a true shortfall stays visible: who of the saved party has no ticket is still to book", () => {
    const parties = partiesOf([{ item_id: "h-1", traveler_ids: [A, B, C] }]);
    const reports = [report({ traveler_ids: [A] })];
    expect(partlyBooked(plan, reports, everyone, parties).get("h-1")).toEqual([B, C]);
    expect(fullyBookedIds(plan, reports, everyone, parties).has("h-1")).toBe(false);
    expect(stillToBook(expectedParty(undefined, everyone, [A, B, C]), reports)).toEqual([B, C]);
  });

  it("a booking that names nobody covers the saved party, not everyone", () => {
    const parties = partiesOf([{ item_id: "h-1", traveler_ids: [A, B] }]);
    expect(partlyBooked(plan, [report({})], everyone, parties).has("h-1")).toBe(false);
    expect(stillToBook(expectedParty(undefined, everyone, [A, B]), [report({ traveler_ids: ["all"] })])).toEqual([]);
  });

  it("separate personal-flight reports still book a leg one person at a time", () => {
    const one = [report({ target_id: "tr-ab", traveler_ids: [A], confirmation_ref: "R1" })];
    const both = [...one, report({ target_id: "tr-ab", traveler_ids: [B], confirmation_ref: "R2" })];
    expect(fullyBookedIds(plan, one, everyone, new Map()).has("tr-ab")).toBe(false);
    expect(fullyBookedIds(plan, both, everyone, new Map()).has("tr-ab")).toBe(true);
    // Narrowed to A: A's own ticket is enough, and B is not asked for one.
    const narrowed = partiesOf([{ item_id: "tr-ab", traveler_ids: [A] }]);
    expect(fullyBookedIds(plan, one, everyone, narrowed).has("tr-ab")).toBe(true);
  });

  it("cancelled bookings still don't count toward the saved party", () => {
    const parties = partiesOf([{ item_id: "h-1", traveler_ids: [A] }]);
    expect(fullyBookedIds(plan, [report({ traveler_ids: [A], status: "cancelled" })], everyone, parties).has("h-1")).toBe(false);
  });
});

/** Issue #77: a journey booked one person at a time. A one-person ticket says who is booked; it never narrows who the journey is for. */
describe("a journey booked one person at a time", () => {
  const task = { items: ["tr-all"] };
  const ticket = (over: Partial<BookingReport> = {}) => report({ target_id: "tr-all", traveler_ids: [A], confirmation_ref: "R1", ...over });

  it("a solo journey the traveler saved is booked by that person's ticket, and its Prepare task is done", () => {
    const parties = partiesOf([{ item_id: "tr-all", traveler_ids: [A] }]);
    const booked = fullyBookedIds(plan, [ticket()], everyone, parties);
    expect(booked.has("tr-all")).toBe(true);
    expect(partlyBooked(plan, [ticket()], everyone, parties).has("tr-all")).toBe(false);
    expect(isBookedTask(task, booked)).toBe(true);
  });

  it("a solo journey the plan names (the row's travelers) needs no saved party", () => {
    const solo = { transport: [{ id: "tr-all", traveler_ids: [A] }] };
    const booked = fullyBookedIds(solo, [ticket()], everyone);
    expect(booked.has("tr-all")).toBe(true);
    expect(isBookedTask(task, booked)).toBe(true);
    // The same row written as text, the way an old row holds it.
    expect(fullyBookedIds({ transport: [{ id: "tr-all", travelers: A }] }, [ticket()], everyone).has("tr-all")).toBe(true);
  });

  it("a group journey with one person's ticket stays pending for the others", () => {
    const reports = [ticket()];
    expect(partlyBooked(plan, reports, everyone).get("tr-all")).toEqual([B, C]);
    const booked = fullyBookedIds(plan, reports, everyone);
    expect(booked.has("tr-all")).toBe(false);
    expect(isBookedTask(task, booked)).toBe(false);
    // The other travelers' tickets complete it.
    const all = [...reports, ticket({ traveler_ids: [B], confirmation_ref: "R2" }), ticket({ traveler_ids: [C], confirmation_ref: "R3" })];
    expect(isBookedTask(task, fullyBookedIds(plan, all, everyone))).toBe(true);
  });

  it("a one-person ticket does not change the intended party", () => {
    const leg = { travelers: "all" };
    expect(expectedParty(leg, everyone)).toEqual(everyone);
    expect(partlyBooked(plan, [ticket()], everyone).get("tr-all")).toEqual([B, C]);
    expect(stillToBook(expectedParty(leg, everyone), [ticket()])).toEqual([B, C]);
  });

  it("a leg that rides on a hire is booked with the hire, for the hire's party", () => {
    const hire = { transport: [{ id: "tr-hire", travelers: "all" }, { id: "tr-drive", part_of: "tr-hire" }] };
    const mine = [report({ target_id: "tr-hire", traveler_ids: [A] })];
    expect(fullyBookedIds(hire, mine, everyone).has("tr-drive")).toBe(false);
    expect(fullyBookedIds(hire, mine, everyone, partiesOf([{ item_id: "tr-hire", traveler_ids: [A] }])).has("tr-drive")).toBe(true);
  });
});

describe("the Bookings page's lists read the same resolver", () => {
  const content = { destinations: [], hotels: [{ id: "h-1", name_en: "Test Stays", status: "chosen", check_in: "2027-02-09" }], restaurants: [], experiences: [], transport: [], places: [], shopping: [], days: [] } as unknown as ContentBundle;

  it("To book keeps an item booked for only some of its saved party, with who is still to book", () => {
    // The test setup puts the sample travelers on the roster; their ids are what a party holds.
    const [first, second, third] = rosterTokens();
    const parties = partiesOf([{ item_id: "h-1", traveler_ids: [first, second] }]);
    const reports = [report({ traveler_ids: [first] })];
    expect(toBook(content, reports, "2026-12-25", parties).find((x) => x.entry.id === "h-1")?.stillToBook).toEqual([second]);
    // Booked for exactly that party: off the list, and its ticket shows just them.
    const done = [report({ traveler_ids: [first, second] })];
    expect(toBook(content, done, "2026-12-25", parties).some((x) => x.entry.id === "h-1")).toBe(false);
    expect(bookedRows(content, [report({})], parties)[0].tickets[0].travelers).toEqual([first, second]);
    expect(third).toBeDefined();
  });
});

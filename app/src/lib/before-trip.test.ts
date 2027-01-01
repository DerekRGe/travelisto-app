import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BookingReport } from "@/shared/api";
import type { ContentBundle, PrepTask } from "@/shared/schema";
import { beforeTrip, onTheRoad, ownDay, toBookCounts, type BeforeTripInput } from "./before-trip";
import { partiesOf, withBookings } from "./booked";
import { isMe as isMeReal } from "./identity";
import { bookedIds } from "./prep";
import { rosterTokens, setRoster } from "./roster";
import { roadWords, rowWords } from "./left-words";

const TODAY = "2027-01-03";

const plan = (over: Partial<Record<keyof ContentBundle, unknown>> = {}) =>
  ({
    trip: {},
    destinations: [],
    hotels: [{ id: "h1", status: "chosen", name_en: "Harbour Hotel", city: "lisbon", check_in: "2027-02-09" }],
    restaurants: [],
    shopping: [],
    experiences: [
      { id: "x1", status: "chosen", name_en: "Glow-worm cave", city: "lisbon", needs_booking: "yes", book_by: "2027-01-13", date: "2027-02-10" },
      { id: "x2", status: "chosen", name_en: "Night market tour", city: "lisbon", needs_booking: "yes", book_by: "2026-12-29", date: "2027-02-11" },
    ],
    transport: [{ id: "tr1", status: "chosen", kind: "train", travelers: "all", date: "2027-02-12", from_city: "lisbon", to_city: "porto", on_sale: "2027-01-18" }],
    places: [],
    days: [],
    changesets: [],
    ...over,
  }) as unknown as ContentBundle;

const task = (over: Partial<PrepTask>): PrepTask => ({ id: "t", topic: "entry", status: "active", title: "A task", who: "all", steps: [], aliases: [], items: [], ...over }) as PrepTask;

const me = { id: "u-alex", name: "Alex" };
const isMe = (id?: string | null, name?: string | null) => id === me.id || name === me.name;

const input = (over: Partial<BeforeTripInput> = {}): BeforeTripInput => ({
  plan: plan(),
  reports: [],
  today: TODAY,
  me: me.id,
  isMe,
  owners: new Map(),
  tasks: [],
  isDone: () => false,
  ...over,
});

const rep = (over: Partial<BookingReport>): BookingReport => ({ id: "bk-1", target_id: "h1", user: "Alex", provider: "Hotel site", created_at: "2026-11-24T00:00:00Z", ...over }) as BookingReport;

describe("beforeTrip: what is left for me, in one list (roadmap D.8)", () => {
  it("gives an open task, a booking nobody took, one I took and a payment due one row each, each with a date and its one action", () => {
    const { rows } = beforeTrip(
      input({
        tasks: [task({ id: "visa", title: "Check your visa", due: "2027-01-08" })],
        owners: new Map([["x1", { owner: "Alex", owner_id: "u-alex" }]]),
        reports: [rep({ id: "bk-pay", target_id: "x9", is_deposit: 1, cost: 0, total_cost: 790, currency: "EUR", paid_by: "Alex", due_on: "2027-01-25" } as never)],
      }),
    );
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get("visa")).toMatchObject({ kind: "task", act: "due", date: "2027-01-08", action: "done", late: 0 });
    expect(by.get("h1")).toMatchObject({ kind: "booking", act: "bookBefore", date: "2027-02-09", who: { kind: "nobody" }, action: "booked" });
    expect(by.get("x1")).toMatchObject({ kind: "booking", act: "bookBy", date: "2027-01-13", forDate: { what: "day", date: "2027-02-10" }, who: { kind: "me" } });
    expect(by.get("tr1")).toMatchObject({ kind: "booking", act: "opens", date: "2027-01-18", forDate: { what: "travel", date: "2027-02-12" } });
    expect(by.get("bk-pay")).toMatchObject({ kind: "payment", act: "payBy", date: "2027-01-25", amount: { value: 790, currency: "EUR" }, action: "paid" });
    expect(rows).not.toHaveLength(0);
    for (const r of rows) expect(r.date ?? r.act, r.key).toBeTruthy();
  });

  it("puts what is late first, then by the date to act on", () => {
    const { rows } = beforeTrip(input({ tasks: [task({ id: "late", due: "2026-12-31" }), task({ id: "soon", due: "2027-01-05" })] }));
    expect(rows.map((r) => r.id)).toEqual(["x2", "late", "soon", "x1", "tr1", "h1"]);
    expect(rows[0]).toMatchObject({ late: 5 });
    expect(rowWords(rows[0])).toMatchObject({ state: "late", words: "5 days late", when: "Book by Tue 29 Dec" });
  });

  it("leaves out a booking someone else took, unless one of my tasks names it", () => {
    const owners = new Map([["h1", { owner: "Blair", owner_id: "u-blair" }]]);
    expect(beforeTrip(input({ owners })).rows.some((r) => r.id === "h1")).toBe(false);
    const named = beforeTrip(input({ owners, tasks: [task({ id: "book-hotel", title: "Book the hotel", items: ["h1"] })] })).rows;
    expect(named.filter((r) => r.id === "h1")).toHaveLength(1);
    expect(named.find((r) => r.id === "h1")?.who).toEqual({ kind: "other", token: "u-blair" });
  });

  it("shows a task that names a hotel as the hotel's own row, once, not a tick box beside it (W-F4)", () => {
    const { rows } = beforeTrip(input({ tasks: [task({ id: "book-hotel", title: "Book the hotel", items: ["h1"] })] }));
    expect(rows.filter((r) => r.id === "h1")).toHaveLength(1);
    expect(rows.some((r) => r.id === "book-hotel")).toBe(false);
  });

  it("recording the booking removes the row and ticks the task", () => {
    const tasks = [task({ id: "book-hotel", title: "Book the hotel", items: ["h1"] })];
    // The plan from useContent carries a booking as the item's status; the report is what Bookings and toBook read.
    const booked = plan({ hotels: [{ id: "h1", status: "booked", name_en: "Harbour Hotel", city: "lisbon", check_in: "2027-02-09" }] });
    const { rows } = beforeTrip(input({ plan: booked, tasks, reports: [rep({})] }));
    expect(rows.some((r) => r.id === "h1" || r.id === "book-hotel")).toBe(false);
  });

  it("an open sale reads 'Open now' and sorts as today", () => {
    const { rows } = beforeTrip(input({ today: "2027-01-19" }));
    const leg = rows.find((r) => r.id === "tr1")!;
    expect(leg.act).toBe("openNow");
    expect(rowWords(leg).when).toBe("Open now");
  });

  it("a flight each of us books: mine while I still have to book it", () => {
    const flight = plan({ hotels: [], experiences: [], transport: [{ id: "f1", status: "chosen", kind: "flight", travelers: "all", date: "2027-02-08", from_city: "faraway", to_city: "lisbon" }] });
    const { rows } = beforeTrip(input({ plan: flight }));
    expect(rows.map((r) => [r.id, r.who])).toEqual([["f1", { kind: "each" }]]);
  });

  it("leaves out a payment someone else is down to make", () => {
    const reports = [rep({ id: "bk-pay", target_id: "x9", is_deposit: 1, cost: 0, total_cost: 790, currency: "EUR", paid_by: "Blair" } as never)];
    expect(beforeTrip(input({ reports })).rows.some((r) => r.kind === "payment")).toBe(false);
  });

  describe("who a payment is down to (Q.9, N10)", () => {
    // The real rule of lib/identity.ts: ids when the row has one, the name only for a row with none.
    const realIsMe = (who: { id: string; name: string }) => (id?: string | null, name?: string | null) => isMeReal(who, id, name);
    const view = (who: { id: string; name: string }, reports: BookingReport[]) =>
      beforeTrip(input({ reports, me: who.id, isMe: realIsMe(who) })).rows.filter((r) => r.kind === "payment").map((r) => r.id);
    const owed = (over: Record<string, unknown>) => rep({ id: "bk-pay", target_id: "x9", is_deposit: 1, cost: 0, total_cost: 790, currency: "EUR", ...over } as never);
    const sam1 = { id: "acct-A", name: "Sam" };
    const sam2 = { id: "acct-B", name: "Sam" };

    it("two accounts with one display name each see only their own", () => {
      const reports = [owed({ id: "pay-a", user: "Sam", user_id: "acct-A", provider: "A" }), owed({ id: "pay-b", user: "Sam", user_id: "acct-B", provider: "B", confirmation_ref: "R2" })];
      expect(view(sam1, reports)).toEqual(["pay-a"]);
      expect(view(sam2, reports)).toEqual(["pay-b"]);
    });

    it("an explicit payer other than the reporter owns it, by id", () => {
      const reports = [owed({ user: "Sam", user_id: "acct-A", paid_by: "Sam", paid_by_id: "acct-B" })];
      expect(view(sam1, reports)).toEqual([]);
      expect(view(sam2, reports)).toEqual(["bk-pay"]);
    });

    it("a member renamed after the payment was recorded still sees theirs, and the name's new holder does not", () => {
      const reports = [owed({ user: "Alexander", user_id: "acct-A", paid_by: "Alexander", paid_by_id: "acct-A" })];
      expect(view({ id: "acct-A", name: "Alex" }, reports)).toEqual(["bk-pay"]);
      expect(view({ id: "acct-C", name: "Alexander" }, reports)).toEqual([]);
    });

    it("a legacy row with a name and no id still matches by name", () => {
      const reports = [owed({ user: "Sam", paid_by: "Sam" })];
      expect(view(sam1, reports)).toEqual(["bk-pay"]);
      expect(view({ id: "acct-Z", name: "Blair" }, reports)).toEqual([]);
    });
  });

  it("is empty when signed out, but still knows what the group has to book", () => {
    const out = beforeTrip(input({ me: undefined }));
    expect(out.rows).toEqual([]);
    expect(out.toBook.length).toBe(4);
  });

  // Issue #77: a journey for the group booked one person at a time, through the path Prepare reads (withBookings, then bookedIds).
  describe("a journey booked one person at a time", () => {
    const first = "u-alex";
    beforeEach(() => setRoster([{ id: first, name: "Alex" }, { id: "u-blair", name: "Blair" }, { id: "u-casey", name: "Casey" }]));
    afterEach(() => setRoster([]));
    const tasks = [task({ id: "book-train", title: "Book the train", items: ["tr1"] })];
    const run = (reports: BookingReport[], saved: { item_id: string; traveler_ids: string[] }[] = []) => {
      const parties = partiesOf(saved);
      const withStatus = withBookings(plan(), reports, parties)!;
      return { withStatus, out: beforeTrip(input({ plan: withStatus, reports, tasks, parties })) };
    };

    it("a confirmed solo journey clears its Prepare item and drops the booking row", () => {
      const { withStatus, out } = run([rep({ target_id: "tr1", traveler_ids: [first] })], [{ item_id: "tr1", traveler_ids: [first] }]);
      expect(bookedIds(withStatus).has("tr1")).toBe(true);
      expect(out.rows.some((r) => r.id === "tr1" || r.id === "book-train")).toBe(false);
      expect(out.toBook.some((b) => b.entry.id === "tr1")).toBe(false);
    });

    it("a solo journey the plan names clears it with no saved party", () => {
      const solo = plan({ transport: [{ id: "tr1", status: "chosen", kind: "train", travelers: first, date: "2027-02-12", from_city: "lisbon", to_city: "porto" }] });
      const reports = [rep({ target_id: "tr1", traveler_ids: [first] })];
      const withStatus = withBookings(solo, reports)!;
      const out = beforeTrip(input({ plan: withStatus, reports, tasks }));
      expect(bookedIds(withStatus).has("tr1")).toBe(true);
      expect(out.rows.some((r) => r.id === "tr1" || r.id === "book-train")).toBe(false);
    });

    it("a group journey with one person's ticket stays pending, with the others still to book", () => {
      const { withStatus, out } = run([rep({ target_id: "tr1", traveler_ids: [first] })]);
      expect(bookedIds(withStatus).has("tr1")).toBe(false);
      expect(out.toBook.find((b) => b.entry.id === "tr1")?.stillToBook).toEqual(rosterTokens().filter((id) => id !== first));
      expect(out.rows.some((r) => r.id === "tr1")).toBe(true);
    });
  });

  it("the hubs' counts, Bookings' To book count for me and the list agree for the same plan", () => {
    const owners = new Map([["x1", { owner: "Blair", owner_id: "u-blair" }]]);
    const { rows, toBook } = beforeTrip(input({ owners }));
    const n = toBookCounts(toBook);
    // Everyone's: the hub's "Bookings · 4 to book", "Hotels · 1 to book", "Transport · 1 to book".
    expect(n).toMatchObject({ all: 4, hotel: 1, transport: 1, experience: 2 });
    // Mine: the list's booking rows are Bookings' "Mine" (Blair took x1).
    expect(rows.filter((r) => r.kind === "booking").map((r) => r.id).sort()).toEqual(["h1", "tr1", "x2"]);
  });

  it("a booking whose book-by date is its own day is over once that day has gone, and says the day until then", () => {
    const day = "2027-02-10";
    const p = plan({ hotels: [], transport: [], experiences: [{ id: "x1", status: "chosen", name_en: "Glow-worm cave", city: "lisbon", needs_booking: "yes", book_by: day, date: day }] });
    const at = (today: string) => {
      const { rows } = beforeTrip(input({ plan: p, today }));
      const { ahead, before } = onTheRoad(rows, "2027-02-09", today);
      return { rows, ahead: ahead.map((r) => r.id), before: before.map((r) => r.id) };
    };
    expect(at(day)).toMatchObject({ ahead: ["x1"], before: [] });
    expect(ownDay(at(day).rows[0])).toEqual({ what: "day", date: day });
    expect(at("2027-02-12")).toMatchObject({ ahead: [], before: ["x1"] });
    // A deadline with no day of its own says nothing about when it is over.
    expect(ownDay({ act: "bookBy", date: day })).toBeUndefined();
  });

  it("a booking with an opening day and a book-by date keeps its opening day until it opens", () => {
    const p = plan({ hotels: [], transport: [], experiences: [{ id: "x1", status: "chosen", name_en: "Boat trip", city: "lisbon", needs_booking: "yes", booking_opens: "2027-02-14", book_by: "2027-02-16", date: "2027-02-18" }] });
    const row = (today: string) => beforeTrip(input({ plan: p, today })).rows[0];
    expect(row("2027-02-12")).toMatchObject({ act: "bookBy", date: "2027-02-16", opensOn: "2027-02-14" });
    expect(roadWords(row("2027-02-12"))).toMatchObject({ when: "Opens Sun 14 Feb", forWhat: "On Thu 18 Feb" });
    expect(roadWords(row("2027-02-14")).when).toBeUndefined();
  });

  it("a booking's own day is a check-in for a hotel and a travel day for a journey, with or without another date to act on", () => {
    const p = plan({ experiences: [], transport: [{ id: "tr1", status: "chosen", kind: "train", travelers: "all", date: "2027-02-12", from_city: "lisbon", to_city: "porto" }] });
    const { rows } = beforeTrip(input({ plan: p }));
    const own = (id: string) => ownDay(rows.find((r) => r.id === id)!);
    expect(rows.find((r) => r.id === "h1")?.act).toBe("bookBefore");
    expect(own("h1")).toEqual({ what: "checkIn", date: "2027-02-09" });
    expect(own("tr1")).toEqual({ what: "travel", date: "2027-02-12" });
  });
});

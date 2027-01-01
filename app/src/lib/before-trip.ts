/**
 * What is left to do and to pay before the trip, in one place (roadmap D.8, shape brief `docs/evidence/D.8/shape-brief.md`).
 * The one function that decides what is "to book", "to do" and "to pay": Prepare's "Before we go" list, Home (planning
 * and the final week), Bookings' To book tab, Transport, Hotels and the hubs' counts all read it, so no two pages disagree.
 *
 *   toBook(plan, reports, today)          // everything chosen (and, flagged `maybe`, shortlisted) still to book, for everyone
 *   beforeTrip({ plan, reports, today, me, … }).rows
 *     // [{ kind: "task", title: "Check your visa", act: "due", date: "2027-01-20", late: 3, action: "done" },
 *     //  { kind: "booking", title: "Harbour Hotel", act: "bookBefore", date: "2027-02-09", who: { kind: "nobody" }, action: "booked" },
 *     //  { kind: "payment", title: "Harbour Hotel", act: "payAt", amount: { value: 790, … }, action: "paid" }]
 *   const { rows, toBook } = useBeforeTrip();   // the same, for whoever is signed in
 *
 * The list is the signed-in traveler's own: my open tasks, the bookings I have taken or nobody has (and a flight I still
 * have to book myself), and the payments I am down to make. A task that names plan items is not a row of its own: it is
 * those items' booking rows ("Book the hire car" is the hire car's row), and it ticks itself once they are booked.
 * Order: late first, then by the date to act on, then anything with no date.
 */
import { useMemo } from "react";
import type { BookingReport } from "@/shared/api";
import type { ContentBundle, PrepTask, TransportLeg } from "@/shared/schema";
import { isBookedTask } from "@/shared/booked";
import { isRealReport, partiesOf, partlyBooked, partsOf, type Parties } from "@/lib/booked";
import { buildIndex, isBooked, legRoute, type IndexedItem } from "@/lib/items";
import { daysBetween } from "@/lib/dates";
import { bookedIds, isOpen } from "@/lib/prep";
import { toPayList, type DueItem } from "@/lib/to-pay";
import { useContent } from "@/lib/content";
import { usePeople } from "@/lib/people";
import { tokenOf } from "@/lib/roster";
import { useToday } from "@/lib/clock";
import { usePrep } from "@/components/prepare/usePrep";

// ------------------------------------------------------------------ to book (for everyone)
export type DueKind = "deadline" | "opens" | "date";
export interface ToBook {
  entry: IndexedItem;
  /** The date to act on: a book-by date (`deadline`), when booking or tickets open (`opens`), else the item's own day (`date`). */
  due?: string;
  dueKind: DueKind;
  /** Date used for sorting (open-now items sort as today). */
  sortKey: string;
  /** What the date is, when it isn't a booking deadline. */
  note?: "onSale" | "checkIn";
  /** Shortlisted, not chosen yet: shown under "Maybes". */
  maybe: boolean;
  /** Booked one person at a time and some already have: who still has to book. */
  stillToBook?: string[];
  /** The legs that ride on this booking (the drives of a car hire), in trip order. */
  parts?: TransportLeg[];
}

const anyItem = (e: IndexedItem) => e.item as unknown as Record<string, string | undefined>;

/** A flight is booked one person at a time: it has no one owner. */
export const isEachOwn = (e: IndexedItem) => e.kind === "transport" && (e.item as TransportLeg).kind === "flight";

/** Chosen (and, flagged `maybe`, shortlisted) things that still need booking, soonest first. A leg that is part of another booking is never listed. */
export function toBook(content: ContentBundle | undefined, reports: readonly BookingReport[], today: string, parties?: Parties): ToBook[] {
  const idx = buildIndex(content);
  const partial = partlyBooked(content, [...reports], undefined, parties);
  const reported = new Set(reports.filter(isRealReport).map((r) => r.target_id).filter((id) => !partial.has(id)));
  const out: ToBook[] = [];
  const push = (entry: IndexedItem, due: string | undefined, dueKind: DueKind, note?: ToBook["note"]) => {
    let sortKey = due ?? "9999-12-31";
    if (dueKind === "opens" && due && due <= today) sortKey = today;
    const missing = partial.get(entry.id);
    const parts = partsOf(content, entry.id);
    out.push({ entry, due, dueKind, sortKey, note, maybe: entry.status === "shortlisted", ...(missing ? { stillToBook: missing } : {}), ...(parts.length ? { parts } : {}) });
  };
  for (const e of idx.values()) {
    if (!e.status || reported.has(e.id) || isBooked(e.status)) continue;
    const it = anyItem(e);
    if (e.status !== "chosen" && e.status !== "shortlisted") continue;
    if (e.kind === "restaurant" && it.needs_booking === "yes") push(e, it.book_by ?? it.date, it.book_by ? "deadline" : "date");
    else if (e.kind === "experience" && it.needs_booking === "yes") {
      if (it.book_by) push(e, it.book_by, "deadline");
      else if (it.booking_opens) push(e, it.booking_opens, "opens");
      else push(e, it.date, "date");
    } else if (e.kind === "transport" && e.status === "chosen") {
      // A drive in a hire car isn't booked itself: the hire is, and lists it as one of its parts.
      if (it.part_of) continue;
      if (it.on_sale) push(e, it.on_sale, "opens", "onSale");
      else push(e, it.date, "date");
    } else if (e.kind === "hotel" && e.status === "chosen") push(e, it.check_in, "date", "checkIn");
  }
  return out.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
}

// ------------------------------------------------------------------ the one row
export type LeftKind = "task" | "booking" | "payment";
/** The row's one action, with one name wherever the item appears: "Done", "I booked this", "Mark as paid". */
export type LeftAction = "done" | "booked" | "paid";
/**
 * The one date that says when to act:
 *   due         a task's due date ("Due Fri 18 Dec")
 *   bookBy      a booking's book-by date ("Book by Wed 20 Jan")
 *   opens       booking or tickets open later ("Opens Fri 15 Jan")
 *   openNow     they are open now ("Open now")
 *   bookBefore  no book-by date: before the item's own day ("Book before Tue 9 Feb")
 *   payBy       a payment's own due day ("Pay by Fri 5 Feb")
 *   payAt       a stay paid at check-in ("Pay at check-in, Tue 9 Feb")
 *   payOn       paid on the item's day ("Pay on Thu 11 Feb")
 *   none        no date at all
 */
export type ActKind = "due" | "bookBy" | "opens" | "openNow" | "bookBefore" | "payBy" | "payAt" | "payOn" | "none";
export type Who = { kind: "me" } | { kind: "other"; token: string } | { kind: "nobody" } | { kind: "each" } | { kind: "group" };

export interface LeftRow {
  key: string;
  kind: LeftKind;
  /** The task's id, the plan item's id, or (a payment) the booking report that carries what is still to pay. */
  id: string;
  title: string;
  act: ActKind;
  date?: string;
  /** Days past `date` when it has passed with the thing still to do (0 otherwise). */
  late: number;
  /** What a booking's date is for, when that is another day than the date to act on: a check-in, a travel day. */
  forDate?: { what: "checkIn" | "travel" | "day"; date: string };
  /** The date to act on is the booking's own day too (book by the 10th, for the 10th): what that day is. `forDate` is left out then, since the row would say one date twice. */
  itsDay?: "checkIn" | "travel" | "day";
  /** Booking opens on this day, still ahead, where the date to act on is its book-by date. Said once the trip has started, when a book-by date no longer is. */
  opensOn?: string;
  who: Who;
  /** A payment's amount still to pay. */
  amount?: { value: number; currency: string };
  action: LeftAction;
  /** Where the row's title goes: the booking's sheet, the task list. */
  href: string;
  /** The plan item (bookings and payments). */
  entry?: IndexedItem;
  task?: PrepTask;
}

/** Words for a booking's one date, from its to-book entry: the date to act on, and the act. */
export function bookingAct(tb: Pick<ToBook, "due" | "dueKind" | "entry">, today: string): Pick<LeftRow, "act" | "date" | "late" | "forDate" | "itsDay" | "opensOn"> {
  const it = anyItem(tb.entry);
  const own = it.check_in ?? it.date;
  const what: "checkIn" | "travel" | "day" = tb.entry.kind === "hotel" ? "checkIn" : tb.entry.kind === "transport" ? "travel" : "day";
  const late = (d?: string) => (d && d < today ? daysBetween(d, today) : 0);
  const forDate = own && own !== tb.due ? { forDate: { what, date: own } } : {};
  const itsDay = own && own === tb.due ? { itsDay: what } : {};
  if (!tb.due) return { act: "none", late: 0 };
  if (tb.dueKind === "deadline") return { act: "bookBy", date: tb.due, late: late(tb.due), ...forDate, ...itsDay, ...(it.booking_opens && it.booking_opens > today ? { opensOn: it.booking_opens } : {}) };
  if (tb.dueKind === "opens") return tb.due <= today ? { act: "openNow", late: 0, ...(own ? { forDate: { what, date: own } } : {}) } : { act: "opens", date: tb.due, late: 0, ...forDate, ...itsDay };
  return { act: "bookBefore", date: tb.due, late: late(tb.due), ...forDate, ...itsDay };
}

/** The day a booking is for, whichever date it has to be booked by. */
export const ownDay = (r: Pick<LeftRow, "act" | "date" | "forDate" | "itsDay">): LeftRow["forDate"] =>
  r.forDate ?? (r.date && (r.itsDay || r.act === "bookBefore") ? { what: r.itsDay ?? "day", date: r.date } : undefined);

/**
 * What is left once the trip has started, in two: what can still be done, and what belonged to the time before it (a task that was due
 * before we left or has no date, a booking or payment whose own day has gone).
 */
export function onTheRoad(rows: readonly LeftRow[], start: string, today: string): { ahead: LeftRow[]; before: LeftRow[] } {
  const isAhead = (r: LeftRow) => {
    if (r.kind === "payment") return true;
    if (r.kind === "task") return !!(r.date && r.date >= start) || !!(r.task?.opens && r.task.opens >= start);
    const own = ownDay(r)?.date;
    return !own || own >= today;
  };
  return { ahead: rows.filter(isAhead), before: rows.filter((r) => !isAhead(r)) };
}

/** Do now: late, or open now. */
export const isNow = (tb: ToBook, today: string) => {
  const a = bookingAct(tb, today);
  return a.late > 0 || a.act === "openNow";
};

/** Who is booking it, for me: nobody yet, me, someone else, or (a flight) each of us our own. */
export function bookingWho(tb: ToBook, owner: { owner?: string | null; owner_id?: string | null } | undefined, isMe: (id?: string | null, name?: string | null) => boolean): Who {
  if (isEachOwn(tb.entry)) return { kind: "each" };
  if (!owner?.owner && !owner?.owner_id) return { kind: "nobody" };
  return isMe(owner.owner_id, owner.owner) ? { kind: "me" } : { kind: "other", token: owner.owner_id ?? owner.owner ?? "" };
}

export interface BeforeTripInput {
  plan: ContentBundle | undefined;
  reports: readonly BookingReport[];
  today: string;
  /** My token (an account id, else a name): the one a flight's "still to book" lists. Undefined when signed out. */
  me: string | undefined;
  isMe: (id?: string | null, name?: string | null) => boolean;
  /** Who said they'd book each item. */
  owners: ReadonlyMap<string, { owner?: string | null; owner_id?: string | null }>;
  /** My tasks as I see them ("Not needed" left out, "No deadline" without a date). */
  tasks: readonly PrepTask[];
  /** Done for me (my tick, the group's tick, or everything it names booked). */
  isDone: (task: PrepTask) => boolean;
  /** Who travelers said each to-book item is for (issue #76). Left out = everyone each item is for. */
  parties?: Parties;
}

const RANK: Record<LeftKind, number> = { task: 0, booking: 1, payment: 2 };

/** Everything left for me before the trip, late first, then by the date to act on, then the undated. */
export function beforeTrip(i: BeforeTripInput): { rows: LeftRow[]; toBook: ToBook[] } {
  const all = toBook(i.plan, i.reports, i.today, i.parties);
  if (!i.plan || !i.me) return { rows: [], toBook: all };
  const live = all.filter((x) => !x.maybe);
  const byId = new Map(live.map((x) => [x.entry.id, x]));
  const booked = bookedIds(i.plan);
  const rows: LeftRow[] = [];
  const bookingRow = (tb: ToBook): LeftRow => ({
    key: `booking:${tb.entry.id}`,
    kind: "booking",
    id: tb.entry.id,
    title: bookingTitleOf(tb.entry),
    ...bookingAct(tb, i.today),
    who: bookingWho(tb, i.owners.get(tb.entry.id), i.isMe),
    action: "booked",
    href: `/bookings?open=${encodeURIComponent(tb.entry.id)}`,
    entry: tb.entry,
  });
  const named = new Set<string>();

  // My open tasks. One that names plan items is those items' booking rows.
  for (const task of i.tasks) {
    if (task.status !== "active" || !isOpen(task, i.today) || i.isDone(task) || isBookedTask(task, booked)) continue;
    const items = (task.items ?? []).filter((id) => byId.has(id));
    if (items.length) {
      for (const id of items) named.add(id);
      continue;
    }
    const late = task.due && task.due < i.today ? daysBetween(task.due, i.today) : 0;
    rows.push({
      key: `task:${task.id}`,
      kind: "task",
      id: task.id,
      title: task.title,
      act: task.due ? "due" : "none",
      ...(task.due ? { date: task.due } : {}),
      late,
      who: task.who === "group" ? { kind: "group" } : { kind: "me" },
      action: "done",
      href: `/prepare/tasks?topic=${encodeURIComponent(task.topic)}`,
      task,
    });
  }

  // Bookings: mine, nobody's, a flight I still have to book myself, and any my tasks name.
  for (const tb of live) {
    const who = bookingWho(tb, i.owners.get(tb.entry.id), i.isMe);
    const mine = who.kind === "me" || who.kind === "nobody" || (who.kind === "each" && (!tb.stillToBook || tb.stillToBook.includes(i.me)));
    if (mine || named.has(tb.entry.id)) rows.push(bookingRow(tb));
  }

  // Payments I am down to make.
  const index = buildIndex(i.plan);
  for (const d of toPayList(i.reports, index)) {
    if (!i.isMe(d.payer_id, d.payer)) continue; // by id; the name only for a legacy row with none (lib/identity.ts)
    rows.push(paymentRow(d, i.today));
  }

  const when = (r: LeftRow) => (r.act === "openNow" ? i.today : (r.date ?? "￿"));
  rows.sort((a, z) => Number(z.late > 0) - Number(a.late > 0) || when(a).localeCompare(when(z)) || RANK[a.kind] - RANK[z.kind] || a.title.localeCompare(z.title));
  return { rows, toBook: all };
}

function paymentRow(d: DueItem, today: string): LeftRow {
  const own = d.entry ? (anyItem(d.entry).check_in ?? anyItem(d.entry).date) : undefined;
  const act: ActKind = !d.due ? "none" : d.due_on && d.due_on !== own ? "payBy" : d.entry?.kind === "hotel" ? "payAt" : "payOn";
  return {
    key: `payment:${d.report.id}`,
    kind: "payment",
    id: d.report.id,
    title: d.title,
    act,
    ...(d.due ? { date: d.due } : {}),
    late: d.due && d.due < today ? daysBetween(d.due, today) : 0,
    who: { kind: "me" },
    amount: { value: d.amount, currency: d.currency },
    action: "paid",
    href: `/bookings?open=${encodeURIComponent(d.target_id)}`,
    entry: d.entry,
  };
}

/** A leg is named by its route ("Faraway → Lisbon"); anything else by its name. The same title as Bookings' row. */
const bookingTitleOf = (e: IndexedItem): string => (e.kind === "transport" ? legRoute(e.item as TransportLeg) : e.name_en);

/** How many of each kind are still to book, for everyone (the hubs, Bookings' tab): maybes left out. */
export function toBookCounts(list: readonly ToBook[]): { all: number; hotel: number; transport: number; restaurant: number; experience: number } {
  const live = list.filter((x) => !x.maybe);
  const of = (k: string) => live.filter((x) => x.entry.kind === k).length;
  return { all: live.length, hotel: of("hotel"), transport: of("transport"), restaurant: of("restaurant"), experience: of("experience") };
}

/** The list for whoever is signed in (empty for a follower, who has no tasks or bookings). */
export function useBeforeTrip(): { rows: LeftRow[]; toBook: ToBook[]; ready: boolean } {
  const { data } = useContent();
  const people = usePeople();
  const prep = usePrep();
  const today = useToday();
  const me = tokenOf(people.me);
  const reports = people.state?.bookings;
  const traveler = people.isTraveler;
  const { myTasks, isDone } = prep;
  const owners = people.itemOwners;
  const isMe = people.isMe;
  const parties = people.state?.booking_parties;
  return useMemo(() => {
    const out = beforeTrip({ plan: data, reports: reports ?? [], today, me: traveler ? me : undefined, isMe, owners, tasks: myTasks, isDone: (x) => isDone(x), parties: partiesOf(parties) });
    return { ...out, ready: !!data };
  }, [data, reports, today, me, traveler, isMe, owners, myTasks, isDone, parties]);
}

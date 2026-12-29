/**
 * What counts as booked, for the app and the Worker alike (bookings live only in D1; the repo's CSVs stop
 * at `chosen`). A booking can name who it covers; a transport leg for several people is only booked once
 * every one of them is covered, and a booking that names nobody covers everyone the item is for.
 *
 *   const booked = fullyBookedIds(content, reports, everyone, parties);   // Set of item ids (`parties`: who a traveler said each is for)
 *   isBookedTask(task, booked)                           // a Prepare task whose plan items are all booked
 */
import type { BookingReport } from "./api";

/** The parts of a report this file reads (a D1 row has them too). */
export type ReportLike = Pick<BookingReport, "target_id"> & Partial<Pick<BookingReport, "status" | "provider" | "confirmation_ref" | "travelers" | "traveler_ids">>;
/**
 * The parts of the plan this file reads. Who is on the trip is not in the plan: callers pass `everyone` (the roster's account ids). A leg's
 * `traveler_ids` are the people it names, as ids (the app's name view adds them beside `travelers`, which then holds the names to show).
 */
export interface PlanLike {
  transport?: readonly { id: string; travelers?: string; traveler_ids?: readonly string[]; part_of?: string }[];
}

/** Not cancelled or replaced. Rows from before the lifecycle (no status) are active. */
export const isActiveReport = (r: ReportLike) => (r.status ?? "active") === "active";

/**
 * A report counts only if it's active and says who it's booked with or has a confirmation number.
 * Every count of what's booked (status, tickets, budget, due dates) goes through this.
 */
export const isRealReport = (r: ReportLike) => isActiveReport(r) && !!(r.provider?.trim() || r.confirmation_ref?.trim());

/*
 * WHO is a token: an account id, compared exactly (two people may share a display name, and a rename changes nothing). `everyone` and `forWhom` are
 * lists of those tokens, and what comes back is too: a screen turns them into names where it shows them. A token that is not an id (a name from a
 * row cached before ids) still compares, as the text it is, but never equals an id.
 */
const tokens = (s: string) => s.split(/\s*,\s*/).map((n) => n.trim()).filter(Boolean);
const isAllWord = (s: string) => s.trim().toLowerCase() === "all";

/** Who an item is for: a transport leg's people (`traveler_ids`, else the tokens of `travelers`, or "all"); anything else is everyone. */
export function itemTravelers(item: { travelers?: string; traveler_ids?: readonly string[] } | undefined, everyone: readonly string[]): string[] {
  if (item?.traveler_ids?.length) return [...item.traveler_ids];
  const s = item?.travelers?.trim();
  if (!s || isAllWord(s)) return [...everyone];
  return tokens(s);
}

/** Who a traveler said each to-book item is for (`booking_parties`, issue #76): item id -> account ids. An item not in it has the default party. */
export type Parties = ReadonlyMap<string, readonly string[]>;

/**
 * THE answer to "who is this booking expected to cover", for the Bookings page, the report form and triage alike: the party a traveler
 * saved on the item, else everyone the item is for (a leg's own people, else everyone). Who is actually covered stays with the reports.
 * A saved id no longer in `everyone` (someone who left) drops out; a saved party with nobody left falls back to the default.
 *
 *   expectedParty(leg, everyone)                          // the leg's people, or everyone
 *   expectedParty(hotel, everyone, [blairId, caseyId])    // [blairId, caseyId], in the order of `everyone`
 */
export function expectedParty(item: { travelers?: string; traveler_ids?: readonly string[] } | undefined, everyone: readonly string[], intended?: readonly string[] | null): string[] {
  if (intended?.length) {
    const saved = everyone.filter((id) => intended.includes(id));
    if (saved.length) return saved;
  }
  return itemTravelers(item, everyone);
}

/** The saved parties as a lookup by item id (the rows of `booking_parties`, as /api/state and triage send them). */
export const partiesOf = (rows: readonly { item_id: string; traveler_ids: readonly string[] }[] | undefined): Parties => new Map((rows ?? []).map((r) => [r.item_id, r.traveler_ids]));

/** Who a booking covers: the people it lists (`traveler_ids`, else the tokens of `travelers`), or everyone the item is for when it lists none or says "all". */
export function reportTravelers(r: ReportLike, forWhom: readonly string[]): string[] {
  if (r.traveler_ids?.length) return r.traveler_ids.includes("all") ? [...forWhom] : [...r.traveler_ids];
  const s = r.travelers?.trim();
  if (!s || isAllWord(s)) return [...forWhom];
  return tokens(s);
}

/** The people an item is for that no real booking covers yet. */
export function stillToBook(forWhom: readonly string[], reports: readonly ReportLike[]): string[] {
  const real = reports.filter(isRealReport);
  if (!real.length) return [...forWhom];
  const covered = new Set(real.flatMap((r) => reportTravelers(r, forWhom)));
  return forWhom.filter((n) => !covered.has(n));
}

/**
 * Items that some, but not all, of their expected party have booked: id → who still has to book. That is every transport leg, and any
 * other item a traveler saved a party on (`parties`); any other item is booked by its first real booking, as it always was.
 *
 *   partlyBooked(content, reports, everyone).get("tr-mel-pek-cx-blair-casey")  // ["Blair"] after Casey's booking
 */
export function partlyBooked(content: PlanLike | undefined, reports: readonly ReportLike[] | undefined, everyone: readonly string[], parties?: Parties): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!content || !reports?.length) return out;
  const byTarget = new Map<string, ReportLike[]>();
  for (const r of reports) if (isRealReport(r)) byTarget.set(r.target_id, [...(byTarget.get(r.target_id) ?? []), r]);
  const legs = new Set<string>();
  for (const leg of content.transport ?? []) {
    legs.add(leg.id);
    const rs = byTarget.get(leg.id);
    if (!rs) continue;
    const missing = stillToBook(expectedParty(leg, everyone, parties?.get(leg.id)), rs);
    if (missing.length) out.set(leg.id, missing);
  }
  for (const [id, party] of parties ?? []) {
    const rs = byTarget.get(id);
    if (!rs || legs.has(id)) continue;
    const missing = stillToBook(expectedParty(undefined, everyone, party), rs);
    if (missing.length) out.set(id, missing);
  }
  return out;
}

/** Ids with real bookings that cover everyone the item is for, and the legs that ride on them. */
export function fullyBookedIds(content: PlanLike | undefined, reports: readonly ReportLike[] | undefined, everyone: readonly string[], parties?: Parties): Set<string> {
  const partial = partlyBooked(content, reports, everyone, parties);
  const out = new Set((reports ?? []).filter(isRealReport).map((r) => r.target_id).filter((id) => !partial.has(id)));
  for (const leg of content?.transport ?? []) if (leg.part_of && out.has(leg.part_of)) out.add(leg.id);
  return out;
}

/**
 * A Prepare task that names plan items (`items` in data/prep-tasks.csv) is done for everyone once every
 * one of them is booked: nobody has to tick it.
 *
 *   isBookedTask({ items: ["tr-mel-chc", "tr-akl-mel"] }, new Set(["tr-mel-chc"]))  // false: one flight to go
 */
export const isBookedTask = (task: { items?: readonly string[] }, booked: ReadonlySet<string>): boolean => !!task.items?.length && task.items.every((id) => booked.has(id));

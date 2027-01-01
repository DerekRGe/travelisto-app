/**
 * The words of one "what is left" row (lib/before-trip.ts), the same on every page where the item appears (roadmap D.8):
 * the status part's state and words, then the one date that says when to act, then what that date is for, then who.
 *
 *   rowWords(row)   // { state: "toBook", words: "To book", when: "Book by Wed 20 Jan", forWhat: "Check-in Tue 9 Feb", who: "Nobody yet" }
 *
 * A row never counts down to two kinds of date, and never in days alone (W-F11).
 */
import { t } from "@/i18n";
import type { StateKind } from "@/components/ItemState";
import { ownDay, type ActKind, type LeftRow, type Who } from "@/lib/before-trip";
import { fmtDay } from "@/lib/dates";
import { nameOfToken } from "@/lib/roster";
import { fmtDue } from "@/lib/to-pay";

/** "Book by Wed 20 Jan", "Open now", "Pay at check-in, Tue 9 Feb"; undefined with no date. */
export function actWords(act: ActKind, date?: string): string | undefined {
  const w = t.common.when;
  const d = date ? fmtDay(date) : "";
  switch (act) {
    case "due":
      return w.due(d);
    case "bookBy":
      return w.bookBy(d);
    case "opens":
      return w.opens(d);
    case "openNow":
      return w.openNow;
    case "bookBefore":
      return w.bookBefore(d);
    case "payBy":
      return w.payBy(d);
    case "payAt":
      return w.payAt(d);
    case "payOn":
      return w.payOn(d);
    default:
      return undefined;
  }
}

/** "Check-in Tue 9 Feb", "Travel Wed 10 Feb", "On Thu 11 Feb". */
export function forWords(f: LeftRow["forDate"]): string | undefined {
  if (!f) return undefined;
  const w = t.common.when;
  return f.what === "checkIn" ? w.checkIn(fmtDay(f.date)) : f.what === "travel" ? w.travel(fmtDay(f.date)) : w.day(fmtDay(f.date));
}

/** The status part's state and words for a booking that is still to book, by who is on it. */
export function bookingState(who: Who, late: number): { state: StateKind; words: string } {
  const s = t.common.state;
  if (late > 0) return { state: "late", words: s.late(late) };
  if (who.kind === "me") return { state: "onIt", words: s.youBooking };
  if (who.kind === "other") return { state: "onIt", words: s.booking(nameOfToken(who.token) ?? t.common.someone) };
  return { state: "toBook", words: s.toBook };
}

/** The same once the trip has started (lib/on-the-road.ts): no days late and no date that has gone, only what is still open. */
export function roadState(who: Who): { state: StateKind; words: string } {
  const st = bookingState(who, 0);
  return st.state === "toBook" ? { ...st, words: t.common.state.notBooked } : st;
}

/**
 * A booking's dates once the trip has started: the day it opens while that is still ahead, and the day it is for. A book-by date is left
 * out, since one that has gone helps nobody. A short row says the first there is (`roadDate`).
 */
export function roadDates(act: Pick<LeftRow, "act" | "date" | "forDate" | "itsDay" | "opensOn">): { when?: string; forWhat?: string } {
  const forWhat = forWords(ownDay(act));
  const opens = act.act === "opens" ? act.date : act.opensOn;
  return { ...(opens ? { when: actWords("opens", opens) } : {}), ...(forWhat ? { forWhat } : {}) };
}
export const roadDate = (act: Parameters<typeof roadDates>[0]): string | undefined => {
  const d = roadDates(act);
  return d.when ?? d.forWhat;
};

export interface RowWords {
  state: StateKind;
  words: string;
  when?: string;
  forWhat?: string;
  who?: string;
}

export function rowWords(row: LeftRow): RowWords {
  const s = t.common.state;
  const w = t.common.when;
  const when = actWords(row.act, row.date);
  const forWhat = forWords(row.forDate);
  if (row.kind === "task") {
    return { ...(row.late > 0 ? { state: "late" as const, words: s.late(row.late) } : { state: "toDo" as const, words: s.toDo }), when, ...(row.who.kind === "group" ? { who: w.anyOne } : {}) };
  }
  if (row.kind === "payment") {
    const amount = row.amount ? fmtDue(row.amount.value, row.amount.currency) : "";
    return { ...(row.late > 0 ? { state: "late" as const, words: s.late(row.late) } : { state: "toPay" as const, words: s.toPay(amount) }), when: when ?? w.payLater, ...(row.late > 0 && amount ? { forWhat: s.toPay(amount) } : {}), who: w.youPay };
  }
  const st = bookingState(row.who, row.late);
  return { ...st, when, forWhat, ...(row.who.kind === "nobody" ? { who: s.nobody } : row.who.kind === "each" ? { who: s.eachOwn } : {}) };
}

/**
 * The same row in the fewest words that still say when to act (the `clear-pages` switch): a date already says the thing is still to
 * book or do ("Book by Wed 20 Jan"), being late says the date has passed, and what it is for and who are in the sheet a tap opens.
 */
export function shortWords(w: RowWords): RowWords {
  if (w.state === "late") return { state: w.state, words: w.words };
  if ((w.state === "toBook" || w.state === "toDo") && w.when) return { state: w.state, words: w.when };
  return { state: w.state, words: w.words, when: w.when };
}

/** A row once the trip has started: its state, a payment's date while it is still to come, and a booking's dates (`roadDates`). */
export function roadWords(row: LeftRow): RowWords {
  if (row.kind === "task") return { state: "toDo", words: t.common.state.toDo };
  if (row.kind === "payment") return { state: "toPay", words: t.common.state.toPay(row.amount ? fmtDue(row.amount.value, row.amount.currency) : ""), when: row.late ? undefined : actWords(row.act, row.date) };
  return { ...roadState(row.who), ...roadDates(row) };
}

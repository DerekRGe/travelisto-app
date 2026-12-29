/**
 * The one sentence each money page opens with (roadmap D.9, W-F6): Budget answers "are we within the target?", Spend
 * answers "what do I owe, or am I owed?". Pure: amounts come in already converted and the words come from a catalog,
 * so a test can read both languages.
 *
 *   budgetSentence({ expected, target, about }, fmt)     // "We expect to spend US$1,083 each, US$379 under our target of US$1,461."
 *   firmnessLine({ booked, quoted, estimate }, fmt)      // "None of it is booked yet: it's all our guess so far."
 *   spendSentence({ logged, owe, owed, about }, locale)  // "You owe Casey US$42.50."
 *
 * "about" leads an amount whenever the exchange rates behind it are not today's (D.1, W-F3).
 */
import { t, locale as currentLocale } from "@/i18n";
import type { Catalog } from "@/i18n";

type Words = Catalog["money"]["statement"];
/** Formats a per-person amount as the page shows it (whole units, in the shown currency). */
type Fmt = (v: number) => string;

/** True when `v` reads as nothing once formatted (under half a unit of the shown currency). */
const isNothing = (v: number, fmt: Fmt) => fmt(Math.abs(v)) === fmt(0);

export interface BudgetFigures {
  /** what the plan is expected to cost each */
  expected: number;
  /** the trip's target each, when it has one (in the same units as `expected`) */
  target?: number;
  /** the rates are not today's */
  about: boolean;
}

/** Are we within the target? With no target, what we expect to spend each. */
export function budgetSentence(f: BudgetFigures, fmt: Fmt, w: Words["budget"] = t.money.statement.budget): { text: string; over: boolean } {
  const amount = fmt(f.expected);
  if (f.target === undefined) return { text: w.noTarget(amount, f.about), over: false };
  const diff = f.expected - f.target;
  if (isNothing(diff, fmt)) return { text: w.on(amount, f.about), over: false };
  const by = fmt(Math.abs(diff));
  const target = fmt(f.target);
  return diff > 0 ? { text: w.over(amount, by, target, f.about), over: true } : { text: w.under(amount, by, target, f.about), over: false };
}

/** How firm the number is, once, in plain words: how much is booked, how much is a price someone found, and the rest our guess. */
export function firmnessLine(split: { booked: number; quoted: number; estimate: number }, fmt: Fmt, w: Words["firmness"] = t.money.statement.firmness): string {
  const booked = isNothing(split.booked, fmt) ? 0 : Math.max(0, split.booked);
  const found = isNothing(split.quoted, fmt) ? 0 : Math.max(0, split.quoted);
  const rest = !isNothing(split.estimate, fmt) && split.estimate > 0;
  if (!booked && !found) return w.none;
  if (!rest && !found) return w.allBooked;
  if (!rest && !booked) return w.allFound;
  return w.parts({ booked: booked ? fmt(booked) : undefined, found: found ? fmt(found) : undefined, rest });
}

export interface Payment {
  /** the other person, as shown */
  who: string;
  /** the amount, as shown (to the cent) */
  amount: string;
}

export interface SpendFigures {
  /** anything at all logged (spends or booking payments) */
  logged: boolean;
  /** the payments I still have to make */
  owe: Payment[];
  /** the payments still owed to me */
  owed: Payment[];
  /** what I owe or am owed in all, as shown, when it is more than one payment */
  oweTotal?: string;
  owedTotal?: string;
  /** some amounts use rates that are not today's */
  about: boolean;
  /** who owes whom cannot be worked out (Q.3: a spend has no amount in any currency yet); never read as all square */
  unavailable?: boolean;
}

/** What do I owe, or am I owed? Nothing logged and all square are said too; an incomplete set is never all square. */
export function spendSentence(f: SpendFigures, w: Words["spend"] = t.money.statement.spend, locale: string = currentLocale()): string {
  if (!f.logged) return w.nothing;
  if (f.unavailable) return w.unavailable;
  if (!f.owe.length && !f.owed.length) return w.square;
  const and = (xs: string[]) => new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(xs);
  const out: string[] = [];
  if (f.owe.length === 1) out.push(w.oweOne(f.owe[0].who, f.owe[0].amount, f.about));
  else if (f.owe.length) out.push(w.oweMany(f.oweTotal ?? "", and(f.owe.map((p) => w.toWhom(p.amount, p.who))), f.about));
  if (f.owed.length === 1) out.push(w.owedOne(f.owed[0].who, f.owed[0].amount, f.about));
  else if (f.owed.length) out.push(w.owedMany(f.owedTotal ?? "", and(f.owed.map((p) => w.fromWhom(p.amount, p.who))), f.about));
  return out.join(" ");
}

/**
 * The split editor's state and what it saves (components/spend/SplitEditor.tsx).
 *   "even"    the people picked share it equally (`split` null shares)
 *   "me"      just me: one person, nobody owes
 *   "amounts" one number per person, adding up to the amount (`shares`)
 */
import { locale } from "@/i18n";
import { evenParts, round2, sharesAddUp, type Shares } from "@/shared/shares";

export type SplitMode = "even" | "me" | "amounts";
export interface SplitState {
  mode: SplitMode;
  /** The people sharing it evenly. */
  people: string[];
  /** Typed amounts by person ("" = not in it), in the spend's currency. */
  amounts: Record<string, string>;
}

/** Where a typed amount is read: the language's number format (default: the app's) and the currency it is in (decides whether it has decimals at all). */
export interface MoneyWhere {
  locale?: string;
  currency?: string;
}

const decimalOf = (loc: string): string => new Intl.NumberFormat(loc).formatToParts(1.1).find((p) => p.type === "decimal")?.value ?? ".";
const hasMinorUnit = (currency: string | undefined, loc: string): boolean => {
  if (!currency) return true;
  try {
    return new Intl.NumberFormat(loc, { style: "currency", currency }).resolvedOptions().maximumFractionDigits !== 0;
  } catch {
    return true;
  }
};

/**
 * A typed amount as a number: "12,50" is 12.5, "1.234,50" and "1,234.50" are 1234.5. With both a comma and a point the last one is the
 * decimal. A single one before exactly three digits ("1,234", "1.234") is ambiguous and is read by where it is typed: grouping when it
 * is not the locale's decimal sign, or when the currency has no minor unit (yen); never guessed. Repeated ("1,234,567") is grouping.
 * Anything else with separators in odd places is NaN. Symbols, letters and spaces are ignored, as before.
 *
 *   parseMoney("1.234", { locale: "de-DE", currency: "XAB" })   // 1234
 *   parseMoney("1.234", { locale: "en-AU", currency: "XAB" })   // 1.234
 */
export function parseMoney(s: string, where: MoneyWhere = {}): number {
  const loc = where.locale ?? locale();
  const t = s.replace(/[\s  '$A-Za-z\p{Sc}]/gu, "");
  if (!/^[\d.,]*$/.test(t)) return NaN;
  const last = Math.max(t.lastIndexOf("."), t.lastIndexOf(","));
  if (last < 0) return Number(t);
  const decimalSep = t.charAt(last);
  const groupSep = decimalSep === "." ? "," : ".";
  const strip = (x: string, sep: string) => x.split(sep).join("");
  const grouped = (x: string, sep: string) => x.split(sep).every((g, i) => (i === 0 ? /^\d{1,3}$/.test(g) : /^\d{3}$/.test(g)));
  const whole = t.slice(0, last);
  const frac = t.slice(last + 1);
  if (t.includes(groupSep)) {
    if (whole.includes(decimalSep) || !grouped(whole, groupSep) || !/^\d*$/.test(frac)) return NaN;
    return Number(`${strip(whole, groupSep)}.${frac}`);
  }
  if (whole.includes(decimalSep)) return grouped(t, decimalSep) ? Number(strip(t, decimalSep)) : NaN;
  const lone = whole === "0" || !/^\d{1,3}$/.test(whole) || frac.length !== 3;
  if (lone || (decimalSep === decimalOf(loc) && hasMinorUnit(where.currency, loc))) return Number(`${whole}.${frac}`);
  return Number(`${whole}${frac}`);
}

/**
 * A saved number as the text a money field starts with, in a form `parseMoney` reads back to the same number whatever the locale or
 * currency. A plain "12.345" is a lone point before three digits, which parseMoney reads as 12345 in a currency with no minor unit,
 * so a saved 12.345 would multiply by 1000 on an edit that never touched the amount. Such a number gets a trailing zero ("12.3450").
 * One place for every preload (amount, card charge, typed shares, "from a prompt", pay-due), so no field has to remember which.
 */
export function moneyText(n: number): string {
  const s = String(n);
  return /^[1-9]\d{0,2}\.\d{3}$/.test(s) ? `${s}0` : s;
}

export function splitState(e: { amount: number; split: string[]; shares?: Shares | null; paid_by: string } | undefined, travelers: readonly string[], me: string): SplitState {
  if (e?.shares) return { mode: "amounts", people: [...e.split], amounts: Object.fromEntries(Object.entries(e.shares).map(([n, v]) => [n, moneyText(v)])) };
  if (e && e.split.length === 1 && e.split[0] === me) return { mode: "me", people: [me], amounts: {} };
  return { mode: "even", people: e ? [...e.split] : [...travelers], amounts: {} };
}

/** Switching to "Set amounts" starts from an even split of what's typed so far, so there's something to nudge. */
export function amountsFromEven(amount: number, people: readonly string[]): Record<string, string> {
  if (!(amount > 0) || !people.length) return {};
  return Object.fromEntries(Object.entries(evenParts(amount, people)).map(([n, v]) => [n, moneyText(v)]));
}

export const typedShares = (amounts: Record<string, string>, where?: MoneyWhere): Shares => {
  const out: Shares = {};
  for (const [n, v] of Object.entries(amounts)) {
    const x = parseMoney(v, where);
    if (v.trim() && Number.isFinite(x) && x > 0) out[n] = round2(x);
  }
  return out;
};

/** Amount not given to anyone yet: positive = still to assign, negative = over. */
export const amountLeft = (amount: number, amounts: Record<string, string>, where?: MoneyWhere): number => round2(amount - Object.values(typedShares(amounts, where)).reduce((a, v) => a + v, 0));

/** What to save: `split` always (the people in it, in trip order), `shares` only for "Set amounts". */
export function splitPayload(state: SplitState, amount: number, me: string, travelers: readonly string[], where?: MoneyWhere): { split: string[]; shares: Shares | null; error?: "pickOne" | "adds" } {
  const order = (names: string[]) => travelers.filter((n) => names.includes(n));
  if (state.mode === "me") return { split: [me], shares: null };
  if (state.mode === "even") {
    const split = order(state.people);
    return split.length ? { split, shares: null } : { split, shares: null, error: "pickOne" };
  }
  const shares = typedShares(state.amounts, where);
  const split = order(Object.keys(shares));
  if (!split.length) return { split, shares: null, error: "pickOne" };
  if (!(amount > 0) || !sharesAddUp(amount, shares)) return { split, shares, error: "adds" };
  return { split, shares: Object.fromEntries(split.map((n) => [n, shares[n]])) };
}

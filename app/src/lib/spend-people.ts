/**
 * People in spend maths are account ids (roadmap 3.16, A11): two members with one display name stay two in every balance, settle-up transfer and total.
 * A server row carries `paid_by_id`, `split_ids` and `shares_by_id`; `tokenRow` turns a row into that form, and the maths in lib/spend.ts then compares
 * the tokens it is given. Rows from before ids, or a name typed in an old draft, hold only names; they are resolved through the roster by one rule:
 *
 *   a value that is a roster account id (or someone who left) is that person;
 *   a name that exactly one roster person has is that person;
 *   a name that two or more roster people share, or nobody has, stays an UNRESOLVED NAME: its own entry in the totals, shown as written,
 *   never merged into any one person. Guessing would put one Sam's money on the other Sam.
 *
 * A token is an account id, else the name itself (a roster person without an id yet, or an unresolved name).
 *
 * "The same name" is the server's rule (worker/expenses.ts, H.10): case and spacing do not count. A trip's database refuses two members with exactly one
 * display name (UNIQUE (trip_id, display_name)), but "Sam" and "sam " pass it and read as one name on a screen, so they are one name here.
 */
import { useMemo } from "react";
import type { Expense } from "@/shared/api";
import { nameOfId, type RosterPerson } from "./roster";

type Roster = readonly RosterPerson[];
const sameName = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
type Spendy = Pick<Expense, "paid_by" | "split" | "shares"> & Partial<Pick<Expense, "paid_by_id" | "split_ids" | "shares_by_id">>;

/** The token a roster person is compared as. */
export const tokenOfPerson = (p: RosterPerson): string => p.id ?? p.name;
export const rosterTokenList = (roster: Roster): string[] => roster.map(tokenOfPerson);

/** An id or a name, as the one token it stands for (rule above). */
export function resolveToken(value: string, roster: Roster): string {
  if (roster.some((p) => p.id === value) || nameOfId(value) !== undefined) return value;
  const same = roster.filter((p) => sameName(p.name, value));
  return same.length === 1 ? tokenOfPerson(same[0]) : value;
}

/** Amounts keyed by token; two keys that resolve to one person add up. */
const rekey = (o: Record<string, number>, f: (k: string) => string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(o)) out[f(k)] = (out[f(k)] ?? 0) + v;
  return out;
};

/** The row with its payer, split and share keys as tokens. Ids the row carries win over names. */
export function tokenRow<T extends Spendy>(e: T, roster: Roster): T {
  const tok = (v: string) => resolveToken(v, roster);
  const ids = e.split_ids && e.split_ids.length === e.split.length ? e.split_ids : null;
  const shares = e.shares_by_id ?? (e.shares ? rekey(e.shares, tok) : e.shares);
  return { ...e, paid_by: e.paid_by_id ?? tok(e.paid_by), split: ids ? [...ids] : e.split.map(tok), shares };
}
export const tokenRows = <T extends Spendy>(rows: readonly T[], roster: Roster): T[] => rows.map((r) => tokenRow(r, roster));

/**
 * How a token is shown: the display name, and when two roster people share it, a number after it ("Sam (2)", in roster order) so the two can be told apart.
 * A token nobody knows (an unresolved name) is shown as it is.
 */
export function labeller(roster: Roster): (token: string) => string {
  const label = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const p of roster) {
    const key = p.name.replace(/\s+/g, " ").trim().toLowerCase();
    const same = roster.filter((q) => sameName(q.name, p.name)).length;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    label.set(tokenOfPerson(p), same > 1 ? `${p.name.trim()} (${n})` : p.name);
  }
  return (token) => label.get(token) ?? nameOfId(token) ?? token;
}

/** For the spend dialogs: everyone as tokens, how each is shown, and which token is the signed-in person (their id when they are on the roster). */
export function useSpendPeople(roster: Roster, me: { id: string | null; name: string | null }) {
  return useMemo(() => {
    const tokens = rosterTokenList(roster);
    const label = labeller(roster);
    const meToken = me.id && tokens.includes(me.id) ? me.id : me.name ? resolveToken(me.name, roster) : (tokens[0] ?? "");
    return { tokens, label, meToken, roster };
  }, [roster, me.id, me.name]);
}

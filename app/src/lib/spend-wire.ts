/**
 * A spend as it goes over the wire and as it is shown. People are account ids in trip data (A11 / roadmap 3.16): the spend dialogs build their
 * body from the names the screen shows, and `withIds` turns every person in it (payer, split, share keys) into an account id just before it is
 * sent. A person the roster has no id for (a phone that started from a cache written before ids) stays under their name, which the Worker
 * still accepts. `withNames` is the way back, for the row the screen shows while the write is on its way.
 */
import type { NewExpense } from "@/shared/api";
import { nameOfId, type RosterPerson } from "./roster";

const keyed = <T>(o: Record<string, T>, f: (k: string) => string): Record<string, T> => Object.fromEntries(Object.entries(o).map(([k, v]) => [f(k), v]));

/** Each person in the spend as their account id (a name that is on the roster; anyone else is left as given). */
export function withIds<T extends Pick<NewExpense, "paid_by" | "split" | "shares">>(e: T, roster: readonly RosterPerson[]): T {
  const id = (who: string) => roster.find((p) => p.name === who)?.id ?? who;
  return { ...e, paid_by: id(e.paid_by), split: e.split.map(id), ...(e.shares ? { shares: keyed(e.shares, id) } : {}) };
}

/** Each person in the spend as the name shown (an id that is on the roster; anyone else is left as given). */
export function withNames<T extends Pick<NewExpense, "paid_by" | "split" | "shares">>(e: T, nameOf: (id: string) => string | undefined): T {
  const name = (who: string) => nameOf(who) ?? who;
  return { ...e, paid_by: name(e.paid_by), split: e.split.map(name), ...(e.shares ? { shares: keyed(e.shares, name) } : {}) };
}

/** The account id of a person on the roster by the name shown, else the name itself. */
export const idOfName = (who: string, roster: readonly RosterPerson[]): string => roster.find((p) => p.name === who)?.id ?? who;

/** A sent body as the server's row reads it (names, as the app shows them): what a row is compared with to see that a write landed. */
export const asRow = <T extends Pick<NewExpense, "paid_by" | "split" | "shares">>(body: T): T => withNames(body, nameOfId);

/** The optimistic row for a body being sent: names to show, and the account ids the body held beside them, so the screen compares people by id before the server answers. */
export function optimisticRow<T extends Pick<NewExpense, "paid_by" | "split" | "shares">>(body: T): T & { paid_by_id?: string; split_ids?: string[]; shares_by_id?: Record<string, number> } {
  const isId = (who: string) => nameOfId(who) !== undefined;
  const allIds = body.split.every(isId);
  return {
    ...asRow(body),
    ...(isId(body.paid_by) ? { paid_by_id: body.paid_by } : {}),
    ...(allIds ? { split_ids: [...body.split] } : {}),
    ...(allIds && body.shares && Object.keys(body.shares).every(isId) ? { shares_by_id: body.shares } : {}),
  };
}

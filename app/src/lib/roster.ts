/**
 * Who is on the trip, as the app knows it (roadmap 2.2): the roster the server sent (`/api/me` and `/api/state`), not a list in the trip's
 * settings. The people layer (lib/people.tsx) keeps it up to date; code that is not a component reads it here, and a component that
 * must re-render when it changes calls `useRoster()`.
 *
 *   rosterNames()   // ["Alex", "Blair", "Casey"]: who a split, a per-person price or "everyone" is for
 *   partySize()     // how many: never 0, so a division is safe before anyone has loaded
 *
 * A person is `{ id, name }`: the account id when the state carries it (the ids are what is compared), else only the name (an offline start
 * from a cache written before ids). Followers are not in it: they are not on a split or a booking.
 */
import { useSyncExternalStore } from "react";
import { t } from "@/i18n";

export interface RosterPerson {
  id: string | null;
  name: string;
}

let current: readonly RosterPerson[] = [];
const listeners = new Set<() => void>();

const same = (a: readonly RosterPerson[], b: readonly RosterPerson[]) => a.length === b.length && a.every((p, i) => p.id === b[i].id && p.name === b[i].name);

/** Replace the roster (an empty list is accepted: a trip nobody has loaded yet). Listeners hear only a real change. */
export function setRoster(next: readonly RosterPerson[]): void {
  if (same(current, next)) return;
  current = next.map((p) => ({ id: p.id, name: p.name }));
  // The value is current at once for code that just reads it; subscribers are told a moment later (this is often called while the people layer renders).
  queueMicrotask(() => {
    for (const l of listeners) l();
  });
}

export const roster = (): readonly RosterPerson[] => current;
export const rosterNames = (): string[] => current.map((p) => p.name);
/** How many people a per-person amount is shared by. At least 1, so dividing before the roster has loaded gives the whole amount, not Infinity. */
export const partySize = (): number => Math.max(1, current.length);
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** The roster, re-rendering the component when it changes. */
export const useRoster = (): readonly RosterPerson[] => useSyncExternalStore(subscribe, roster, roster);

/** The roster a state's `people` map describes: the travelers (owners and travelers), in the order the server sent them. */
export function rosterFromPeople(people: Record<string, { name: string; role: string }> | undefined, names: readonly string[] | undefined): RosterPerson[] {
  if (people) {
    const list = Object.entries(people)
      .filter(([, p]) => p.role === "traveler")
      .map(([id, p]) => ({ id, name: p.name }));
    if (list.length) return list;
  }
  return (names ?? []).map((name) => ({ id: null, name }));
}

// ---- everyone the trip's data may name (roadmap 3.11): the roster above, and the people who left ----
// A plan field names an account id; the id of someone who has left is not on the roster (it lists who is on the trip now), but the state's `people` map keeps them under the
// name they had. Screens that are not components (a label function) read names from here.
let known: Readonly<Record<string, string>> = {};
export function setKnownPeople(people: Record<string, { name: string }> | undefined): void {
  if (!people) return;
  known = Object.fromEntries(Object.entries(people).map(([id, p]) => [id, p.name]));
}
/** The name an account id is shown under now: someone on the trip, or a person who left. Undefined for anyone else. */
export const nameOfId = (id: string | null | undefined): string | undefined => (id ? (current.find((p) => p.id === id)?.name ?? known[id]) : undefined);
// ---- who is who, by token (roadmap 3.15) ----
// Code that decides who a booking, a stop or a cost is for compares account ids. A roster person with no id yet (state cached before ids) is its name: that token compares as
// the text it is and never equals an id. Names are for showing: `nameOfToken` turns a token back into one.
/** The roster as tokens: each traveler's account id (their name for the rare person without one). */
export const rosterTokens = (): string[] => current.map((p) => p.id ?? p.name);
/** The token the signed-in person is: their id, else their name. */
export const tokenOf = (me: { id?: string | null; name?: string | null } | null | undefined): string | undefined => me?.id || me?.name || undefined;
/** The name a token is shown under: someone on the trip or who left by id, or a name-only token as it is. Undefined for an id nobody knows. */
export const nameOfToken = (token: string): string | undefined => nameOfId(token) ?? (current.some((p) => p.id === null && p.name === token) ? token : undefined);
/** The names to show for a list of tokens: an id nobody knows reads "someone", never the id. */
export const namesOfTokens = (tokens: readonly string[]): string[] => tokens.map((tk) => nameOfToken(tk) ?? t.common.someone);

/** The account id of the roster's person with this display name (names are unique on a trip), or undefined. */
export const idOfName = (name: string | null | undefined): string | undefined => (name ? (current.find((p) => p.name === name)?.id ?? undefined) : undefined);

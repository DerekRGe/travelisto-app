/**
 * A day's stops in the order the travelers dragged them into on the Day page (D1 stop_orders, migration 0030).
 * The day file stays the plan; the saved order is laid over it everywhere the day shows (Day page, its map, the
 * itinerary map, Home's "next stop", and the family plan, which the worker reorders when it serves it), until
 * triage writes the order into the day file with fresh times and directions (triage-backlog, step 3f).
 *
 * The order is a list of stop keys (src/shared/stops.ts). It only applies while it still names every stop the
 * day has, so a stop added to the file since makes the app fall back to the file's own order. Once triage has
 * written it into the file it's marked applied, and a deploy built after that ignores it.
 *
 *   applyStopOrder(stops, stopKeys(date, stops), ["…~sh-pony-up", "…~sh-bund-christmas-market", …])
 *     // → { stops: [...], from: [0, 1, …, 9, 8] } with the times re-dealt in the day's own sequence
 */
/** A saved order. `applied_at`: when triage wrote it into the day file (it stops applying once a newer deploy has it). */
export interface StopOrder {
  date: string;
  stop_keys: string[];
  set_by: string;
  set_by_id?: string;
  set_at: string;
  applied_at?: string | null;
}

/** Most stops a day can have in a saved order (the longest day file has about 15). */
export const MAX_ORDERED_STOPS = 60;

type Orderable = { time?: string; kind?: string };

/**
 * The stops in the saved order, or null when it doesn't apply (a stop it doesn't know about) or changes nothing.
 * `keys` are the stops' keys in file order; entries of `order` with no stop are ignored (a stop since removed,
 * or one family don't get). `from[i]` is the file position of the i-th stop.
 *
 * Times are re-dealt: the day keeps its sequence of times (09:30, 11:30, … "evening") and each stop takes the
 * next one in its new place, so the day still reads in order and family's clocks line up. A transport stop
 * keeps its own time, since a flight or train doesn't move when we do.
 */
export function applyStopOrder<S extends Orderable>(stops: readonly S[], keys: readonly string[], order: readonly string[] | undefined): { stops: S[]; from: number[] } | null {
  if (!order?.length || stops.length < 2 || keys.length !== stops.length) return null;
  const at = new Map(keys.map((k, i) => [k, i]));
  if (keys.some((k) => !order.includes(k))) return null;
  const from = order.flatMap((k) => (at.has(k) ? [at.get(k)!] : []));
  if (new Set(from).size !== from.length || from.every((f, i) => f === i)) return null;
  const slots = stops.filter((s) => s.kind !== "transport").map((s) => s.time);
  let next = 0;
  const out = from.map((f) => {
    const s = stops[f];
    if (s.kind === "transport") return s;
    const time = slots[next++];
    return time === s.time ? s : ({ ...s, time } as S);
  });
  return { stops: out, from };
}

/** Whether a stop still follows the stop it followed in the file (the first: is still first), so its researched `travel` still holds. */
export const sameLegAsFile = (from: readonly number[], i: number) => (i === 0 ? from[0] === 0 : from[i - 1] === from[i] - 1);

/** Whether a saved order still applies to content built at `generatedAt`: not yet in the day file, or written there after this build. */
export const orderApplies = (o: Pick<StopOrder, "applied_at">, generatedAt?: string) => !o.applied_at || !generatedAt || o.applied_at > generatedAt;

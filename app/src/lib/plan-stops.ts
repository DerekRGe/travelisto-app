/**
 * A day's stops, edited as a list (roadmap 3.3): add, change, remove and move one up or down. Buttons, not only dragging: a
 * stop moves by one place at a time, so it works by keyboard and with a thumb. Pure, so the editor and its test share it.
 *
 * A stop is the record the day's front matter holds (schema.ts `DayStop`): `time`, `end`, `title`, `kind`, `ref` (the item it is
 * about), `refs` (a block's places), `travel`, `travel_ref`, `group`, `label`, `notes`, `optional`.
 */
export interface Stop {
  time?: string;
  end?: string;
  title: string;
  label?: string;
  ref?: string;
  refs?: string[];
  kind?: string;
  notes?: string;
  group?: string;
  travel?: string;
  travel_ref?: string;
  optional?: boolean;
}

export type StopsAction =
  | { type: "add"; stop: Stop; at?: number }
  | { type: "change"; index: number; patch: Partial<Stop> }
  | { type: "remove"; index: number }
  | { type: "move"; index: number; by: -1 | 1 }
  | { type: "reset"; stops: Stop[] };

export function stopsReducer(stops: Stop[], a: StopsAction): Stop[] {
  switch (a.type) {
    case "add": {
      const at = a.at === undefined ? stops.length : Math.max(0, Math.min(stops.length, a.at));
      return [...stops.slice(0, at), a.stop, ...stops.slice(at)];
    }
    case "change":
      return stops.map((s, i) => (i === a.index ? { ...s, ...a.patch } : s));
    case "remove":
      return stops.filter((_, i) => i !== a.index);
    case "move": {
      const to = a.index + a.by;
      if (to < 0 || to >= stops.length || a.index < 0 || a.index >= stops.length) return stops;
      const next = [...stops];
      [next[a.index], next[to]] = [next[to], next[a.index]];
      return next;
    }
    case "reset":
      return a.stops;
  }
}

/** The stop as the day file keeps it: what is empty is left out, so a saved day has no `time: ""`. */
export function cleanStop(stop: Stop): Stop {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(stop)) {
    if (v === undefined || v === "" || v === false) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = typeof v === "string" ? v.trim() : v;
  }
  return { title: "", ...out } as Stop;
}

/** The stops of a day's front matter, as a list the editor can change. */
export function stopsOf(data: Record<string, unknown>): Stop[] {
  const list = data.stops;
  return Array.isArray(list) ? list.filter((s): s is Stop => typeof s === "object" && s !== null).map((s) => ({ ...s, title: String((s as Stop).title ?? "") })) : [];
}

/**
 * Writes a saved stop order (src/shared/stop-order.ts) into a day file, for triage-backlog step 3f.
 * Each stop's YAML text is kept as written; only the order, the re-dealt times, and the `travel` of every
 * stop that now follows a different stop change. That `travel` described another way there, so it's taken
 * out and listed for triage to research again and write back.
 *
 *   const r = reorderDayFile(text, "2026-11-18", order);
 *   r.text      // the day file in the new order
 *   r.legs      // stops that need fresh directions: [{ i, title, after, old }]
 *   r.renames   // stop keys that changed (a stop without a ref is keyed by its position), for the ack
 */
import matter from "gray-matter";
import { applyStopOrder, sameLegAsFile } from "../src/shared/stop-order";
import { pinStops, stopKeys } from "../src/shared/stops";

type Stop = { id?: string; time?: string; title: string; kind?: string; ref?: string; travel?: string; travel_ref?: string };
export interface LegToResearch {
  /** Position in the new order (0 = first stop of the day: the way there from the hotel). */
  i: number;
  title: string;
  /** The stop it now follows; undefined for the first stop. */
  after?: string;
  /** The directions it had, from the stop it used to follow. */
  old?: string;
  /** The drive those directions were part of (`travel_ref`), taken out with them: put it on the stop the drive now leads to. */
  oldRef?: string;
}
export interface Reordered {
  text: string;
  legs: LegToResearch[];
  renames: Record<string, string>;
  /** "Christmas market: 18:00 → evening". */
  times: string[];
}

const TIME_LINE = /^(\s*-?\s*)time:[^\n]*$/m;
const TRAVEL_LINE = /^\s+travel:[^\n]*\n?/m;
const TRAVEL_REF_LINE = /^\s+travel_ref:[^\n]*\n?/m;

/** The front matter's `stops:` list split into one text block per stop, with what's before and after it. */
function stopBlocks(text: string): { head: string; blocks: string[]; tail: string } {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) throw new Error("no front matter");
  const fm = m[1];
  const start = fm.search(/^stops:[ \t]*\n/m);
  if (start < 0) throw new Error("no stops list in the front matter");
  const listStart = fm.indexOf("\n", start) + 1;
  const rest = fm.slice(listStart);
  const end = rest.search(/^\S/m);
  const list = end < 0 ? rest : rest.slice(0, end);
  const blocks = list.split(/^(?=\s*- )/m).filter((b) => b.trim());
  if (!/^\s*- /.test(list)) throw new Error("the stops list doesn't start with a stop");
  const offset = 4 + listStart; // "---\n"
  return { head: text.slice(0, offset), blocks: blocks.map((b) => (b.endsWith("\n") ? b : `${b}\n`)), tail: text.slice(offset + list.length) };
}

export function reorderDayFile(text: string, date: string, order: readonly string[]): Reordered | null {
  const stops = (matter(text).data.stops ?? []) as Stop[];
  const keys = stopKeys(date, stops);
  const r = applyStopOrder(stops, keys, order);
  if (!r) return null;
  const { head, blocks, tail } = stopBlocks(text);
  if (blocks.length !== stops.length) throw new Error(`found ${blocks.length} stop blocks but ${stops.length} stops; reorder this file by hand`);
  const legs: LegToResearch[] = [];
  const times: string[] = [];
  const out = r.from.map((f, i) => {
    let b = blocks[f];
    const s = r.stops[i];
    if (s.time !== stops[f].time) {
      times.push(`${stops[f].title}: ${stops[f].time ?? "(no time)"} → ${s.time ?? "(no time)"}`);
      b = s.time === undefined ? b : TIME_LINE.test(b) ? b.replace(TIME_LINE, `$1time: "${s.time}"`) : b.replace(/^(\s*- )/, `$1time: "${s.time}"\n    `);
    }
    if (!sameLegAsFile(r.from, i) && s.kind !== "transport") {
      legs.push({ i, title: s.title, ...(i > 0 ? { after: r.stops[i - 1].title } : {}), ...(stops[f].travel ? { old: stops[f].travel } : {}), ...(stops[f].travel_ref ? { oldRef: stops[f].travel_ref } : {}) });
      // A first line holding the travel ("  - travel: …") keeps its dash on the next key. The drive goes with its words.
      for (const [key, line] of [["travel", TRAVEL_LINE], ["travel_ref", TRAVEL_REF_LINE]] as const)
        b = new RegExp(`^\\s*- ${key}:`).test(b) ? b.replace(new RegExp(`^(\\s*)- ${key}:[^\\n]*\\n\\s*`), "$1- ") : b.replace(line, "");
    }
    return b;
  });
  const after = stopKeys(date, r.stops);
  const renames = Object.fromEntries(r.from.flatMap((f, i) => (keys[f] !== after[i] ? [[keys[f], after[i]]] : [])));
  return { text: head + out.join("") + tail, legs, renames, times };
}

/**
 * The same as `reorderDayFile`, on a day's parsed stops (a day in the trip database is its front matter as data, not text): the stops
 * in the new order with re-dealt times, and the `travel` / `travel_ref` of every stop that now follows a different stop taken out.
 */
export function reorderDayStops<S extends Stop>(stops: readonly S[], date: string, order: readonly string[]): Omit<Reordered, "text"> & { stops: S[] } | null {
  const keys = stopKeys(date, stops);
  const r = applyStopOrder(stops, keys, order);
  if (!r) return null;
  const legs: LegToResearch[] = [];
  const times: string[] = [];
  const out = r.from.map((f, i) => {
    const s: S = { ...r.stops[i] };
    if (s.time !== stops[f].time) times.push(`${stops[f].title}: ${stops[f].time ?? "(no time)"} → ${s.time ?? "(no time)"}`);
    if (!sameLegAsFile(r.from, i) && s.kind !== "transport") {
      legs.push({ i, title: s.title, ...(i > 0 ? { after: r.stops[i - 1].title } : {}), ...(stops[f].travel ? { old: stops[f].travel } : {}), ...(stops[f].travel_ref ? { oldRef: stops[f].travel_ref } : {}) });
      delete s.travel;
      delete s.travel_ref;
    }
    return s;
  });
  // Each stop keeps its key (the plan's own writes do the same), so its Went / Skip stays with it and no key changes.
  return { stops: pinStops(date, stops, out.map((s, i) => ({ ...s, id: keys[r.from[i]].slice(date.length + 1) }))), legs, renames: {}, times };
}

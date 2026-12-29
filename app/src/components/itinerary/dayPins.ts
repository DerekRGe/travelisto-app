import { CATEGORY, categoryOf, iconOf } from "@/components/map/categories";
import { walkOrder } from "@/shared/blocks";
import { timeRange } from "./blockView";
import type { MapLine, MapPin, PinIcon } from "@/components/map/types";
import { arc, distanceKm, greatCircle, pacificShift } from "@/lib/geo";
import type { IndexedItem } from "@/lib/items";
import { driveKept, type PlannedStop } from "@/shared/stop-edits";
import { isOptionalTitle, STOP_LEG_KINDS, withoutOptionalMark } from "@/shared/stops";
import type { TransportLeg } from "@/shared/schema";
import { splitStopTitle } from "./Timeline";
import { CJK_ALL_FROM_SYMBOLS, cjk } from "@/lib/cjk";
import { t } from "@/i18n";
import { mapLabelOf, stopLabelSource, tidyLabel } from "@/shared/map-label";

type Pt = [number, number];

/** A stop as the day map needs it. `outcome` and `ghost` come from the day's overlay (src/shared/stop-edits.ts planDay). */
export interface DayMapStop {
  title: string;
  /** The day file's short map label (src/shared/map-label.ts), when the title is long. */
  label?: string;
  time?: string;
  end?: string;
  ref?: string;
  /** A block's places (src/shared/blocks.ts): unnumbered pins, the route meeting the first in walking order. */
  refs?: string[];
  kind?: string;
  /**
   * The drive or ride that leads to this stop (a day file's `travel_ref`): a line from where it starts, through this
   * stop and the ones after it, to where it arrives. Never a pin of its own, and never numbered.
   */
  travel_ref?: string;
  /** A detour the day can do without (src/shared/stops.ts); the title's "(optional)" counts too. */
  optional?: boolean;
  /** Went or Skipped, once someone marked it. */
  outcome?: "done" | "skipped";
  /** Dropped or moved to the other day: no pin and no number (the timeline shows it struck through, unnumbered). */
  ghost?: boolean;
}

/** A stop the map can't place (no item, or an item without coordinates), with the number the timeline gives it. */
export interface Unplotted {
  /** Index in the stops passed in (the timeline's index). */
  k: number;
  /** The timeline's number. */
  n: number;
  name: string;
}

/** The day's planned stops (useDayPlan, with or without ghosts) as the map takes them. */
export function mapStops(planned: readonly PlannedStop<Omit<DayMapStop, "outcome" | "ghost">>[]): DayMapStop[] {
  return planned.map((p) => ({
    title: p.stop.title,
    ...(p.stop.label ? { label: p.stop.label } : {}),
    time: p.stop.time,
    ...(p.stop.end ? { end: p.stop.end } : {}),
    ref: p.stop.ref,
    ...(p.stop.refs ? { refs: p.stop.refs } : {}),
    kind: p.stop.kind,
    // The drive stays on the map while its stop is where the file has it (src/shared/stop-edits.ts driveKept).
    ...(p.stop.travel_ref && driveKept(p) ? { travel_ref: p.stop.travel_ref } : {}),
    optional: p.stop.optional,
    outcome: p.outcome,
    ghost: !!(p.dropped || p.movedOut),
  }));
}

/** A transport leg's two ends; `from` is missing when the leg starts at a place without coordinates (a hotel not chosen yet). */
function legEnds(ref: IndexedItem): { from?: Pt; to: Pt; leg: TransportLeg } | undefined {
  if (ref.kind !== "transport") return undefined;
  const leg = ref.item as TransportLeg;
  if (leg.to_lat == null || leg.to_lng == null) return undefined;
  return { from: leg.from_lat != null && leg.from_lng != null ? [leg.from_lng, leg.from_lat] : undefined, to: [leg.to_lng, leg.to_lat], leg };
}

const pt = (p: Pt) => ({ lng: p[0], lat: p[1] });
const near = (a: Pt, b: Pt, km: number) => distanceKm({ lng: a[0], lat: a[1] }, { lng: b[0], lat: b[1] }) <= km;
/** Stops further apart than this aren't one person's walk or ride (e.g. two travelers' flights from different cities). */
const LOCAL_KM = 60;
/** "Lisbon Airport LIS (local-script text after the name)" → the part before the local script (the map is English; the pin card has the rest). */
const englishName = (place?: string) => place?.split(cjk([CJK_ALL_FROM_SYMBOLS]))[0].replace(/[,，\s]+$/, "").trim();
const ARRIVAL_ICON: Partial<Record<TransportLeg["kind"], PinIcon>> = { flight: "airport", hsr: "station", train: "station" };

/** The day's own path between stops (solid, like the timeline's line) and an optional stop's branch off it (dashed, like its detour). */
const PATH = { color: "var(--ink-3)", width: 2.5, opacity: 0.7 } as const;
const BRANCH = { color: "var(--ink-3)", width: 2, opacity: 0.8, dashed: true } as const;
/** Legs that go straight to where they arrive: no stop happens on the way. Every other leg (a drive, a ride) passes the stops that come before its arrival. */
const DIRECT = STOP_LEG_KINDS;
/** A stop this close to where a drive is going is its arrival. */
const ARRIVE_KM = 1.5;

/** A line's end this close to a pin meets it; further, the map puts a start or end point there (km). */
export const END_KM = 0.15;

/** Every line end on a day map that no pin sits on (within `km`): what the start/end points fill, and what the checks look for. */
export function looseEnds(pins: readonly Pick<MapPin, "lat" | "lng">[], lines: readonly MapLine[], km = END_KM): { line: string; end: "start" | "end"; at: Pt }[] {
  const out: { line: string; end: "start" | "end"; at: Pt }[] = [];
  for (const l of lines)
    for (const [end, at] of [
      ["start", l.coordinates[0]],
      ["end", l.coordinates.at(-1)!],
    ] as const)
      if (!pins.some((p) => near([p.lng, p.lat], at, km))) out.push({ line: l.id, end, at });
  return out;
}

/** Ids of the car hires (other legs are `part_of` them), per index. */
const hiresOf = new WeakMap<Map<string, IndexedItem>, Set<string>>();
function hires(index: Map<string, IndexedItem>): Set<string> {
  let out = hiresOf.get(index);
  if (!out) {
    out = new Set();
    for (const it of index.values()) if (it.kind === "transport" && (it.item as TransportLeg).part_of) out.add((it.item as TransportLeg).part_of!);
    hiresOf.set(index, out);
  }
  return out;
}

/**
 * A day's map: numbered stop pins in the category colour of what each stop is (a meal is food, a shop shopping), the
 * route between them in the order of the day, a pin where a leg arrives, and nothing from any other day. Numbers match
 * the timeline: every stop counts except dropped and moved-away ones (`ghost`), including those the map can't place,
 * which come back in `unplotted` for a "Not on the map" line.
 *
 * - A flight or train is drawn from where it starts to where it lands (a great circle, a gentle arc).
 * - A drive or ride (car, transfer, bus…) runs through the stops that come before its arrival (lunch on the way, a
 *   lookout), in the leg's colour, and ends at the first stop near where it's going (else at its destination). A day
 *   file names it on the first stop it leads to (`travel_ref`, line `travel-<k>`): a drive is never a pin or a number.
 *   (A stop whose `ref` is the drive, the old way, still draws it as `leg-<k>`; validation keeps new ones out.)
 * - A car hire's own stop (`part_of` points at it from its drives) is a place, not a drive: its pick-up or its return,
 *   whichever is nearer where the day is (with nothing placed yet: the pick-up on its first day, `date`, else the
 *   return). A leg that starts and ends at one place is a place too.
 * - Nearby stops not on a leg are joined by the day's path (solid, grey); stops far apart aren't joined.
 * - An optional stop (until someone marks it Went) is an outlined pin off the route, on a short dashed branch from
 *   the stop before it (or the one after, when it comes first); the route runs straight past it.
 * - A skipped stop is a faded, outlined pin, out of the route.
 * - Travelers on separate journeys (different origins the same day) are never joined.
 * - `extra` pins (the night's hotel) are placed alongside, unless a stop is already that item; an arrival that lands
 *   on one doesn't get a second pin.
 * - A day that crosses the Pacific is shifted so it frames across it instead of around the world.
 */
export function dayMap(
  stops: DayMapStop[],
  index: Map<string, IndexedItem>,
  extra: MapPin[] = [],
  opts: { date?: string } = {},
): { pins: MapPin[]; lines: MapLine[]; unplotted: Unplotted[] } {
  const pins: MapPin[] = [];
  const lines: MapLine[] = [];
  const landings: MapPin[] = [];
  const unplotted: Unplotted[] = [];
  const hireIds = hires(index);
  const hiresSeen = new Set<string>();
  /** Optional stops still waiting for a stop on the route to hang from. */
  let waiting: { k: number; at: Pt }[] = [];
  let here: Pt | undefined; // where the route left off
  /** A drive under way: the points it has passed so far, and where it's going. */
  let drive: { k: number; id: string; ref: IndexedItem; leg: TransportLeg; to: Pt; coords: Pt[] } | undefined;
  let n = 0;
  /** What a line's ends are called when no stop is there (a drive from last night's motel): by line id. */
  const endNames = new Map<string, { start?: string; end?: string }>();
  const branch = (k: number, from: Pt, to: Pt) => {
    if (!near(from, to, 0.05) && near(from, to, LOCAL_KM)) lines.push({ id: `detour-${k}`, coordinates: [from, to], ...BRANCH });
  };
  const landing = (k: number, ref: IndexedItem, leg: TransportLeg, to: Pt) =>
    landings.push({
      id: `arrive-${k}`,
      itemId: ref.id,
      lat: to[1],
      lng: to[0],
      label: englishName(leg.to_place) || leg.to_city,
      mapLabel: tidyLabel(englishName(leg.to_place) || leg.to_city),
      kind: "transport",
      icon: ARRIVAL_ICON[leg.kind],
      color: CATEGORY.transport.color,
      href: ref.href,
    });
  const legLine = (id: string, leg: TransportLeg, coords: Pt[]) => {
    const dedup = coords.filter((p, i) => i === 0 || !near(coords[i - 1], p, 0.02));
    if (dedup.length < 2) return;
    const coordinates = leg.kind === "flight" ? greatCircle(dedup[0], dedup[1]) : leg.kind === "hsr" || leg.kind === "train" ? arc(dedup[0], dedup[1], 0.1) : dedup;
    lines.push({ id, coordinates, color: "var(--accent)", width: leg.kind === "flight" ? 2 : 2.5, opacity: 0.85 });
  };
  /** End the drive under way: on to its destination unless the last stop was there. */
  const endDrive = () => {
    if (!drive) return;
    const { k, id, ref, leg, to, coords } = drive;
    const last = coords.at(-1)!;
    if (!near(last, to, ARRIVE_KM)) {
      coords.push(to);
      landing(k, ref, leg, to);
      here = to;
    }
    legLine(id, leg, coords);
    drive = undefined;
  };

  /**
   * The drive a stop's `travel_ref` names starts here: from where the leg starts (else where the day was, when that's
   * near), through this stop and the next ones, to where it arrives. A hire or a flight there is a stop, not a way there.
   */
  const startDrive = (k: number, id: string) => {
    const via = index.get(id);
    const ends = via && !hireIds.has(via.id) ? legEnds(via) : undefined;
    if (!via || !ends || DIRECT.has(ends.leg.kind)) return;
    endDrive();
    const start = ends.from ?? (here && near(here, ends.to, LOCAL_KM) ? here : undefined);
    if (!start) return;
    if (here && !near(here, start, 0.15) && near(here, start, LOCAL_KM)) lines.push({ id: `day-path-${k}-to-drive`, coordinates: [here, start], ...PATH });
    for (const w of waiting) branch(w.k, start, w.at);
    waiting = [];
    drive = { k, id: `travel-${k}`, ref: via, leg: ends.leg, to: ends.to, coords: [start] };
    endNames.set(drive.id, { start: ends.from ? englishName(ends.leg.from_place) : undefined, end: englishName(ends.leg.to_place) });
    here = start;
  };

  stops.forEach((s, k) => {
    // The way there first: it's driven even when the stop at its end was dropped, skipped or left as a detour.
    if (s.travel_ref) startDrive(k, s.travel_ref);
    if (s.ghost) return;
    n += 1;
    const optional = !!s.optional || isOptionalTitle(s.title);
    const name = splitStopTitle(optional ? withoutOptionalMark(s.title) : s.title).name;
    const anchor = s.ref ? index.get(s.ref) : undefined;
    // A block (src/shared/blocks.ts): its places in walking order from where the day was; the route meets it at the
    // first of them (else at its anchor), where its number goes, and the rest are unnumbered pins off the route.
    const places = s.refs ? walkOrder(s.refs.flatMap((id) => (index.get(id) ? [index.get(id)!] : [])), here ? { lng: here[0], lat: here[1] } : undefined) : [];
    const firstPlace = places.find((p) => p.lat != null && p.lng != null);
    const ref = s.refs ? (firstPlace ?? anchor) : anchor;
    let ends = ref && !s.refs ? legEnds(ref) : undefined;
    // A hire's pick-up or return, or a leg that starts and ends in one place: a place on the day, not a journey.
    let placeAt: Pt | undefined;
    if (ends && ref) {
      const isHire = hireIds.has(ref.id);
      if (isHire || (ends.from && near(ends.from, ends.to, 1))) {
        // Pick-up or return: the end nearer to where the day is; before anything has placed the day, the pick-up on
        // the hire's first day and the return after it.
        const pickup =
          here && ends.from
            ? distanceKm(pt(here), pt(ends.from)) <= distanceKm(pt(here), pt(ends.to))
            : !hiresSeen.has(ref.id) && (!opts.date || !ends.leg.date || ends.leg.date === opts.date);
        hiresSeen.add(ref.id);
        placeAt = pickup ? (ends.from ?? ends.to) : ends.to;
        ends = undefined;
      }
    }
    // A stop's pin: where it happens, or where its leg starts (else, with no start, where it arrives).
    const at: Pt | undefined = placeAt ?? (ends ? (ends.from ?? ends.to) : ref?.lat != null && ref.lng != null ? [ref.lng, ref.lat] : undefined);
    if (!ref || !at) {
      unplotted.push({ k, n, name });
      return;
    }
    const skipped = s.outcome === "skipped";
    const detour = optional && s.outcome !== "done" && !skipped;
    const cat = categoryOf(s.refs ? (anchor ?? ref) : ref, s.kind);
    pins.push({
      id: `stop-${k}`,
      itemId: ref.id,
      lat: at[1],
      lng: at[0],
      label: name,
      // On the map: the place, short (src/shared/map-label.ts); the full title stays in the card and the aria-label.
      mapLabel: mapLabelOf(name, stopLabelSource(s, s.refs ? undefined : rowOf(ref))),
      labelLocal: s.refs ? undefined : ref.name_local,
      sublabel: timeRange(s),
      number: n,
      kind: ref.kind,
      href: ref.href,
      color: CATEGORY[cat].color,
      ...(detour || skipped ? { look: "outline" as const } : {}),
      ...(skipped ? { muted: true, showLabel: false } : {}),
    });
    for (const p of places) {
      if (p === firstPlace || p.lat == null || p.lng == null) continue;
      const pc = categoryOf(p, s.kind);
      pins.push({
        id: `place-${k}-${p.id}`,
        itemId: p.id,
        lat: p.lat,
        lng: p.lng,
        label: p.name_en,
        mapLabel: mapLabelOf(p.name_en),
        labelLocal: p.name_local,
        sublabel: name,
        kind: p.kind,
        href: p.href,
        color: CATEGORY[pc].color,
        icon: iconOf(p, pc),
        ...(skipped ? { look: "outline" as const, muted: true, showLabel: false } : {}),
      });
    }
    if (skipped) return;
    if (detour) {
      if (here) branch(k, here, at);
      else waiting.push({ k, at });
      return;
    }
    // A stop on the way: the drive passes it, and ends at it when it's where the drive was going.
    if (drive && !ends) {
      for (const w of waiting) branch(w.k, at, w.at);
      waiting = [];
      drive.coords.push(at);
      here = at;
      if (near(at, drive.to, ARRIVE_KM)) endDrive();
      return;
    }
    if (ends) endDrive();
    // A leg with no known start leaves from wherever the day was (when that's nearby).
    const start = ends ? (ends.from ?? (here && near(here, ends.to, LOCAL_KM) ? here : undefined)) : at;
    for (const w of waiting) branch(w.k, start ?? at, w.at);
    waiting = [];
    if (!start) {
      here = at;
      return;
    }
    if (here && !near(here, start, 0.15) && near(here, start, LOCAL_KM)) lines.push({ id: `day-path-${k}`, coordinates: [here, start], ...PATH });
    if (!ends) {
      here = start;
      return;
    }
    const { to, leg } = ends;
    if (DIRECT.has(leg.kind)) {
      legLine(`leg-${k}`, leg, [start, to]);
      landing(k, ref, leg, to);
      here = to;
      return;
    }
    drive = { k, id: `leg-${k}`, ref, leg, to, coords: [start] };
    endNames.set(drive.id, { start: ends.from ? englishName(leg.from_place) : undefined, end: englishName(leg.to_place) });
    here = start;
  });
  endDrive();

  // The hotel (or any extra) once: not again where a stop is that same item.
  const extras = extra.filter((e) => !pins.some((p) => p.itemId === (e.itemId ?? e.id)));
  // A pin where a leg lands, unless a stop, the hotel or an earlier landing is already there.
  const out = [...pins, ...extras];
  for (const p of landings) if (!out.some((q) => near([q.lng, q.lat], [p.lng, p.lat], 1))) out.push(p);
  // Every line runs between two points: where one starts or ends with no pin (the drive out of last night's motel),
  // an unnumbered start or end point, named for what's there ("Start: Gothic Heights Motel").
  for (const e of looseEnds(out, lines)) {
    if (out.some((p) => near([p.lng, p.lat], e.at, END_KM))) continue; // the other end of a line already got one
    out.push(endPoint(e, endNames.get(e.line)?.[e.end], index));
  }
  const shift = pacificShift([...out.map((p) => p.lng), ...lines.flatMap((l) => l.coordinates.map((c) => c[0]))]);
  return {
    pins: out.map((p) => ({ ...p, lng: shift(p.lng) })),
    lines: lines.map((l) => {
      // Great circles are continuous already; move the whole line with its first point.
      const d = shift(l.coordinates[0][0]) - l.coordinates[0][0];
      return d ? { ...l, coordinates: l.coordinates.map(([x, y]) => [x + d, y] as Pt) } : l;
    }),
    unplotted,
  };
}

/** The item at a line's loose end (last night's hotel, an airport), when one of ours is right there. */
function itemAt(at: Pt, index: Map<string, IndexedItem>): IndexedItem | undefined {
  let best: { it: IndexedItem; km: number } | undefined;
  for (const it of index.values()) {
    if (it.lat == null || it.lng == null || it.kind === "transport" || it.kind === "destination") continue;
    const km = distanceKm(pt(at), { lng: it.lng, lat: it.lat });
    if (km <= END_KM && (!best || km < best.km || (km === best.km && it.kind === "hotel"))) best = { it, km };
  }
  return best?.it;
}

/**
 * A start or end point: where a line begins or finishes with no stop there. Unnumbered, the place's own icon (a bed
 * for where we slept), quieter than the stops (its label goes last), named "Start: …" / "End: …" on tap and for
 * screen readers.
 */
function endPoint(e: { line: string; end: "start" | "end"; at: Pt }, place: string | undefined, index: Map<string, IndexedItem>): MapPin {
  const it = itemAt(e.at, index);
  // "Gothic Heights Motel (Tue night)" → "Gothic Heights Motel"; "The Rest, Porto" → "The Rest".
  const name = (it?.name_en ?? place?.split(",")[0] ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  const hotel = it?.kind === "hotel" || /\b(motel|hotel|lodge|cottage|house|apartment)\b/i.test(place ?? "");
  const airport = /\bairport\b/i.test(`${it?.name_en ?? ""} ${place ?? ""}`);
  const word = e.end === "start" ? t.map.start : t.map.end;
  return {
    id: `${e.end}-${e.line}`,
    ...(it ? { itemId: it.id, href: it.href } : {}),
    lat: e.at[1],
    lng: e.at[0],
    label: name ? `${word}: ${name}` : word,
    mapLabel: name || word,
    icon: hotel ? "hotel" : airport ? "airport" : "city",
    color: hotel ? CATEGORY.hotel.color : airport ? CATEGORY.transport.color : "var(--ink-3)",
    kind: it?.kind,
    showLabel: true,
    labelPriority: 5,
  };
}

/** The row behind an indexed item, as stopLabelSource reads it (a transport leg's number and cities, else its name). */
function rowOf(it: IndexedItem): Parameters<typeof stopLabelSource>[1] {
  if (it.kind !== "transport") return { name_en: it.name_en };
  const leg = it.item as TransportLeg;
  return { kind: leg.kind, number: leg.number, from_city: leg.from_city, to_city: leg.to_city };
}

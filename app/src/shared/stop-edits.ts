/**
 * Changes to a day's stops that any traveler makes at once, with no vote (requirement C1; D1 stop_edits, migrations
 * 0033, 0045 and 0047; worker/stop-edits.ts). Which days: the group rule "Who can change a day's stops directly"
 * (src/shared/group-rules.ts): "near" is today and tomorrow (the rest of the trip while it is under way), "any" is
 * any trip day from today on. Each edit is one row with who made it; Undo reverts it.
 * Like a saved order (stop-order.ts) it is laid over the day file everywhere the day shows, until triage folds it
 * into the day file once the day is over (triage-backlog step 3g) and a deploy that has it replaces the overlay.
 *
 * `planDay` is the one function every reader uses (the Day page, Home's next stop, the itinerary map, and the
 * family plan the worker serves): the day file's stops → the group's saved order → these edits → Went / Skip.
 *
 *   planDay("2026-11-18", (d) => days.get(d)?.stops, { orders, edits, outcomes, generatedAt })
 *     // → { stops: [{ stop, key, file, added?, dropped?, retimed?, movedIn?, movedOut?, outcome, … }], orphans }
 *
 * Keys: a stop in a day file keeps its stop key (stops.ts); an added stop is keyed `${edit.date}~${edit.id}`, so a
 * later edit (a new time, a move) can point at it. A key's own date is the stop's home day; a move puts it on
 * `to_date` (the latest move wins, so moving it back is a move home).
 *
 * Double-applying is prevented two ways: an edit applies only while the content was built before triage wrote it
 * into the day file (`applied_at` vs `generatedAt`, as for orders), and edits match stops by key, so an edit whose
 * stop has gone (a deploy changed the day) does nothing and is listed in `orphans`.
 */
import { applyStopOrder, orderApplies, type StopOrder } from "./stop-order";
import type { PastDays, StopEditScope } from "./group-rules";
import { isOptionalTitle, memberKey, stopKeys, type StopOutcomeState, withoutOptionalMark } from "./stops";
import { tripSettings } from "./trip-settings";

/**
 * Blocks and planned lengths (migration 0045, src/shared/blocks.ts): `add` may carry `end_time` (a planned length) and
 * `refs` (a block's places); `retime` may carry `end_time` too ("" = no set end; left out = keep the end it had);
 * `block` puts one place (`item_id`) into a block or takes it out (`member`), the latest per place winning.
 */
/** `optional` (migration 0047) marks a stop optional (a detour, as `optional: true` in a day file) or not; the latest per stop wins. */
/** `rename` (migration 0105) says a stop's name (`title`, `title_local`; not when `same_name`), `kind` or `address`, and the latest of each wins (`latestRenames`): two people who change different things about one stop keep both. */
/**
 * Changing a day on the day (migration 0109, docs/development/architecture.md section 6): `day_title` (`title`) and `day_summary`
 * (`summary`) are the day's own words and name no stop; `people` (`stop_group`, "" = everyone), `travel` (the way there, "" = none) and
 * `notes` (`note`, "" = none) each replace what the stop had. `notes` replaces where the older `note` adds to it. Latest per stop wins.
 */
export const STOP_EDIT_ACTIONS = ["add", "drop", "move", "retime", "note", "block", "optional", "rename", "day_title", "day_summary", "people", "travel", "notes"] as const;
/** The actions about the day itself: they take no stop key. */
export const DAY_WORD_ACTIONS: readonly string[] = ["day_title", "day_summary"];
/** The actions that came with changing a day in place (switch `day-in-place`). */
export const IN_PLACE_ACTIONS: readonly string[] = [...DAY_WORD_ACTIONS, "people", "travel", "notes"];
export type StopEditAction = (typeof STOP_EDIT_ACTIONS)[number];
/** The kinds a typed-in stop can have (a subset of a day file's stop kinds). */
export const ADDED_STOP_KINDS = ["sight", "meal", "activity", "show", "shopping", "hotel", "free"] as const;
export type AddedStopKind = (typeof ADDED_STOP_KINDS)[number];

/** One edit. Fields not used by its action are null. */
export interface StopEdit {
  /** Made on the phone ("se-…", lowercase), so a retry is the same edit; also the added stop's key suffix. */
  id: string;
  /** The day the stop is on when the edit is made: today or tomorrow on the trip clock when it was made. */
  date: string;
  action: StopEditAction;
  /** The stop it changes (drop, move, retime, note). */
  stop_key?: string | null;
  /** add: a catalogue item (restaurant, experience, shop…) and its English name, or a typed-in name. */
  item_id?: string | null;
  title?: string | null;
  title_local?: string | null;
  /** rename: the name stayed as it was for whoever saved it (a new kind or address only). Missing on one stored before migration 0112. */
  same_name?: boolean | null;
  kind?: AddedStopKind | null;
  /** add: whose part of a split day it belongs to (the day file's `group`). */
  stop_group?: string | null;
  /** The same people as account ids (the Worker sends both; the names are for showing). */
  stop_group_ids?: string[] | null;
  /** add or retime: "HH:MM". */
  time?: string | null;
  /** add or retime: when it ends, "HH:MM". retime: "" takes the end away; null keeps the one it had. */
  end_time?: string | null;
  /** add: a block's places (item ids), unordered. */
  refs?: string[] | null;
  /** block: put `item_id` into the block (`in`) or take it out (`out`). */
  member?: "in" | "out" | null;
  /** optional: true marks the stop optional (a detour), false makes it part of the day again. */
  optional?: boolean | null;
  /** add or note: a short note (travelers only; family never get it). */
  note?: string | null;
  /** add: where an event is, as a traveler typed it (travelers only); triage makes it a place with a pin (migration 0102). */
  address?: string | null;
  /** day_summary: the day's one short line; "" takes it away. */
  summary?: string | null;
  /** travel: how to get to the stop, in words; "" takes it away. */
  travel?: string | null;
  /** move: the other of today and tomorrow. */
  to_date?: string | null;
  set_by: string;
  set_by_id?: string;
  set_at: string;
  reverted_at?: string | null;
  reverted_by?: string | null;
  reverted_by_id?: string | null;
  /** When triage wrote it into the day file. */
  applied_at?: string | null;
  /** When triage reviewed an edit that put a stop on a day after tomorrow (once; migration 0044). */
  reviewed_at?: string | null;
  /** The proposal triage opened because it found the edit unreasonable; the edit stays while it's open. */
  review_changeset?: string | null;
}

/** A stop as the day file has it (the parts this needs). */
export interface EditableStop {
  /** Its name in its key, when the engine gave it one (stops.ts pinStops). */
  id?: string;
  time?: string;
  end?: string;
  refs?: string[];
  title: string;
  ref?: string;
  kind?: string;
  group?: string;
  /** The people `group` names, as account ids (the app's name view adds them; `group` then holds the names to show). */
  group_ids?: string[];
  notes?: string;
  travel?: string;
  /** The transport row `travel` describes (a drive): it goes with `travel` (src/shared/stops.ts). */
  travel_ref?: string;
  optional?: boolean;
}

export const STOP_EDIT_ID = /^se-[a-z0-9]{6,40}$/;
export const STOP_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const newStopEditId = () => `se-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

/** The key an added stop gets. */
export const addedStopKey = (e: Pick<StopEdit, "id" | "date">) => `${e.date}~${e.id}`;
/** The id a stop added in the app keeps for good, in its day's file too (worker/timer-stops.ts): its own photo is stored under it. Nothing for any other stop. */
export const ownStopId = (key: string | undefined): string | undefined => {
  const id = key?.slice(11);
  return id && STOP_EDIT_ID.test(id) ? id : undefined;
};
/** A stop key's home day. */
export const keyDate = (key: string) => key.slice(0, 10);

/** Whether an edit still changes content built at `generatedAt` (not reverted, and not yet in that build's day file). */
export const editApplies = (e: Pick<StopEdit, "reverted_at" | "applied_at">, generatedAt?: string) => !e.reverted_at && orderApplies(e, generatedAt);

/** The calendar date `days` after `date`. */
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The last day that can be changed straight away, by the group's rule (`scope`). "any": the last trip day, at any
 * time. "near": while the trip is under way (trip date from the first to the last trip day) the last trip day;
 * otherwise tomorrow, so before the trip nothing else changes.
 */
export const editWindowEnd = (today: string, scope: StopEditScope) =>
  scope === "any" ? (tripSettings().dates.end > addDays(today, 1) ? tripSettings().dates.end : addDays(today, 1)) : today >= tripSettings().dates.start && today <= tripSettings().dates.end ? tripSettings().dates.end : addDays(today, 1);

/**
 * Whether `date` can be changed straight away: today up to the end of the edit window, and the past trip days this person
 * may change (`past`, pastDaysFor in group-rules.ts): none, all of them once the trip is over, or any that has passed.
 */
export const editableNow = (date: string, today: string, scope: StopEditScope, past: PastDays = "none") => {
  if (date >= today && date <= editWindowEnd(today, scope)) return true;
  const { start, end } = tripSettings().dates;
  return date >= start && date <= end && (past === "all" ? date < today : past === "after" && today > end);
};

/** Whether an edit that puts a stop on `target` is looked at by triage: a day after tomorrow, judged when it was made. */
export const needsReview = (target: string, madeToday: string) => target > addDays(madeToday, 1);

/** The days a stop on `date` can move to: the day before and the day after, when they are in the window. */
export const moveTargets = (date: string, today: string, scope: StopEditScope, past: PastDays = "none"): string[] => [addDays(date, -1), addDays(date, 1)].filter((d) => editableNow(d, today, scope, past));

/** Whether a stop is optional (a detour): `optional: true`, or the usual wording in its title. */
export const isOptionalStop = (s: { optional?: boolean; title: string }) => !!s.optional || isOptionalTitle(s.title);

/** The stop marked optional or not. Not optional also takes the word out of its title ("(optional)"), which marks it too. */
export function withOptional<S extends EditableStop>(stop: S, on: boolean): S {
  if (on) return stop.optional ? stop : { ...stop, optional: true };
  const title = isOptionalTitle(stop.title) ? withoutOptionalMark(stop.title) : stop.title;
  if (!stop.optional && title === stop.title) return stop;
  const { optional: _o, ...rest } = stop;
  return { ...rest, title } as S;
}

const WORD_TIMES: Record<string, number> = { morning: 540, mañana: 540, midday: 720, noon: 720, lunch: 750, afternoon: 840, tarde: 840, evening: 1110, dinner: 1140, night: 1260, noche: 1260 };
/** Minutes after midnight for "09:30", "~18:00" or "evening"; undefined when it can't tell. */
export function timeMinutes(time?: string): number | undefined {
  if (!time) return undefined;
  const m = time.match(/(\d{1,2}):(\d{2})/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const w = time.toLowerCase().match(/[a-zñ]+/g)?.find((x) => x in WORD_TIMES);
  return w ? WORD_TIMES[w] : undefined;
}

const clock = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
/**
 * A time for a stop added between two others ("HH:MM"): halfway between them, to 5 minutes. With only the one above
 * it an hour later, with only the one below an hour earlier (inside the day); undefined when neither has a time.
 */
export function timeBetween(above?: string, below?: string): string | undefined {
  const a = timeMinutes(above);
  const b = timeMinutes(below);
  const round = (m: number) => Math.min(23 * 60 + 55, Math.max(6 * 60, Math.round(m / 5) * 5));
  if (a !== undefined && b !== undefined) return clock(round(b - a >= 10 ? (a + b) / 2 : a + 5));
  if (a !== undefined) return clock(round(a + 60));
  if (b !== undefined) return clock(round(b - 60));
  return undefined;
}

/** One stop as shown, with what the group changed about it. */
export interface PlannedStop<S> {
  stop: S;
  key: string;
  /** Its position in the day file, or null for a stop added in the app or moved in from the other day. */
  file: number | null;
  /** Dragged to another place in the day (a saved order): its time is the slot's. */
  reordered: boolean;
  /** Its researched `travel` still describes the way from the stop shown before it. */
  travelKept: boolean;
  added?: StopEdit;
  movedIn?: StopEdit;
  retimed?: StopEdit;
  noted?: StopEdit;
  /** Marked optional or not in the app (the latest `optional` edit). */
  optionalSet?: StopEdit;
  /** Its name, kind or address changed in the app: its `rename` edits as one (`latestRenames`). */
  renamed?: StopEdit;
  /** Who it is for, the way there, or its notes replaced in the app (the latest edit of each). */
  peopleSet?: StopEdit;
  travelSet?: StopEdit;
  notesSet?: StopEdit;
  /** Shown struck through (only with `ghosts`): dropped, or moved to the other day. */
  dropped?: StopEdit;
  movedOut?: StopEdit;
  /** A block's places put in or taken out in the app (the edits that changed `stop.refs`). */
  members?: StopEdit[];
  /** A block: Went / Skip of each of its places, by item id. The block itself counts as Went once any place is. */
  memberOutcomes?: Record<string, StopOutcomeState>;
  outcome?: StopOutcomeState;
}

export interface DayOverlay {
  orders?: ReadonlyMap<string, StopOrder>;
  edits?: readonly StopEdit[];
  outcomes?: ReadonlyMap<string, StopOutcomeState | { outcome: StopOutcomeState }>;
  generatedAt?: string;
}

export interface PlanOptions<S> {
  /** Keep dropped and moved-out stops in the list, flagged (the traveler's Day page). Otherwise they're left out. */
  ghosts?: boolean;
  /** Leave out stops marked Skipped (family). */
  hideSkipped?: boolean;
  /** The stop an add makes; null leaves it out. Default: its name, time, kind, item and group. */
  make?: (e: StopEdit) => S | null;
  /** The followers' plan: the title a renamed stop may show them (null: it keeps the one it had), and no notes and no way there at all. */
  followersTitle?: (title: string) => string | null;
  /** The keys of a day's stops in file order. Default: stopKeys(date, stops); family stops carry theirs. */
  keys?: (date: string, stops: readonly S[]) => string[];
}

/** The stop an add makes, by default. */
export function addedStop(e: StopEdit): EditableStop {
  const title = [e.title?.trim() || e.item_id || "", e.title_local?.trim()].filter(Boolean).join(" ");
  // An address with no place to carry it stays in the notes; once the edit is linked to its place (item_id), the place's
  // address shows in the stop sheet, so the notes keep only the note.
  const notes = [e.item_id ? "" : e.address, e.note].filter(Boolean).join(" · ");
  return {
    title,
    ...(e.time ? { time: e.time } : {}),
    ...(e.time && e.end_time ? { end: e.end_time } : {}),
    ...(e.item_id ? { ref: e.item_id } : {}),
    ...(e.refs ? { refs: [...e.refs] } : {}),
    ...(e.kind ? { kind: e.kind } : {}),
    ...(e.stop_group ? { group: e.stop_group } : {}),
    ...(e.stop_group_ids?.length ? { group_ids: [...e.stop_group_ids] } : {}),
    ...(notes ? { notes } : {}),
  };
}

/** The latest edit of each action per key (by set_at, then id), among the ones that apply. */
function latestBy(edits: readonly StopEdit[], action: StopEditAction): Map<string, StopEdit> {
  const out = new Map<string, StopEdit>();
  for (const e of edits) {
    if (e.action !== action || !e.stop_key) continue;
    const had = out.get(e.stop_key);
    if (!had || had.set_at < e.set_at || (had.set_at === e.set_at && had.id < e.id)) out.set(e.stop_key, e);
  }
  return out;
}

/**
 * Each stop's renames as one: who and when are the latest's, the name is from the latest that gave a new one, and the kind and the address (with the
 * place made for it) from the latest that says one. So a change of kind saved from a form opened before someone's new name leaves that name,
 * and undoing one change uncovers what it covered. No `title`: no rename gave the stop a new name.
 */
function latestRenames(edits: readonly StopEdit[]): Map<string, StopEdit> {
  const name = latestBy(edits.filter((e) => !e.same_name), "rename");
  const kind = latestBy(edits.filter((e) => e.kind), "rename");
  const where = latestBy(edits.filter((e) => typeof e.address === "string"), "rename");
  const pick = <K extends keyof StopEdit>(from: StopEdit | undefined, ...keys: K[]) => Object.fromEntries(keys.flatMap((k) => (from?.[k] === undefined || from[k] === null ? [] : [[k, from[k]]])));
  return new Map(
    [...latestBy(edits, "rename")].map(([key, { title: _t, title_local: _l, kind: _k, address: _a, item_id: _i, ...last }]) => [
      key,
      { ...last, ...pick(name.get(key), "title", "title_local"), ...pick(kind.get(key), "kind"), ...pick(where.get(key), "address", "item_id") },
    ]),
  );
}

/** Where `row` goes among `list` by its time, next to stops of its own group (a split day). */
function insertByTime<S extends EditableStop>(list: PlannedStop<S>[], row: PlannedStop<S>): void {
  const t = timeMinutes(row.stop.time);
  const group = row.stop.group;
  const same = list.map((r, i) => ({ r, i })).filter(({ r }) => r.stop.group === group);
  if (!same.length) {
    list.push(row);
    return;
  }
  if (t === undefined) {
    list.splice(same.at(-1)!.i + 1, 0, row);
    return;
  }
  const before = same.filter(({ r }) => {
    const m = timeMinutes(r.stop.time);
    return m !== undefined && m <= t;
  });
  if (before.length) {
    list.splice(before.at(-1)!.i + 1, 0, row);
    return;
  }
  const after = same.find(({ r }) => {
    const m = timeMinutes(r.stop.time);
    return m !== undefined && m > t;
  });
  list.splice(after ? after.i : same.at(-1)!.i + 1, 0, row);
}

/**
 * The list laid out by a saved order that names added or moved-in stops. Stops the order doesn't name (added since
 * it was saved) go in by their time; a dropped or moved-away stop it doesn't name stays after the stop it followed.
 * Times are re-dealt like applyStopOrder does, among the stops the order names: a stop with a time of its own
 * (transport, or one retimed in the app) keeps it and doesn't take a slot.
 */
function applyFullOrder<S extends EditableStop>(list: PlannedStop<S>[], order: readonly string[]): PlannedStop<S>[] {
  const byKey = new Map(list.map((r) => [r.key, r]));
  const named = [...new Set(order)].flatMap((k) => (byKey.has(k) ? [byKey.get(k)!] : []));
  const isGhost = (r: PlannedStop<S>) => !!(r.dropped || r.movedOut);
  const out = [...named];
  const base = list.map((r) => r.key);
  for (const r of list) {
    if (named.includes(r)) continue;
    if (isGhost(r)) {
      const before = base[base.indexOf(r.key) - 1];
      const at = before ? out.findIndex((x) => x.key === before) : -1;
      out.splice(at + 1, 0, r);
    } else insertByTime(out, r);
  }
  // Times: the slots of the named, movable stops in their old order go to them in their new one.
  const movable = (r: PlannedStop<S>) => named.includes(r) && !isGhost(r) && r.stop.kind !== "transport" && !r.retimed;
  const slots = list.filter(movable).map((r) => r.stop.time);
  let next = 0;
  return out.map((r, i) => {
    let n = r;
    if (movable(r)) {
      const time = slots[next++];
      if (time !== r.stop.time) n = { ...r, stop: { ...r.stop, time } };
    }
    return base[i] !== r.key && !isGhost(r) ? { ...n, reordered: true } : n;
  });
}

const outcomeOf = (o: StopOutcomeState | { outcome: StopOutcomeState } | undefined) => (typeof o === "string" ? o : o?.outcome);

/**
 * A day's stops with the group's saved order, edits and Went / Skip applied. `stopsOf(date)` gives a day's stops
 * in file order (the other day too, for a stop moved in from it). `orphans`: edits on this day that match no stop.
 */
export function planDay<S extends EditableStop>(
  date: string,
  stopsOf: (date: string) => readonly S[] | undefined,
  overlay: DayOverlay,
  opts: PlanOptions<S> = {},
): { stops: PlannedStop<S>[]; orphans: StopEdit[]; changed: boolean } {
  const keysOf = opts.keys ?? ((d: string, s: readonly S[]) => stopKeys(d, s));
  const make = opts.make ?? ((e: StopEdit) => addedStop(e) as unknown as S);
  const edits = (overlay.edits ?? []).filter((e) => editApplies(e, overlay.generatedAt));
  const fileStops = stopsOf(date) ?? [];
  const fileKeys = keysOf(date, fileStops);

  // 1. The saved order.
  const o = overlay.orders?.get(date);
  const ordered = o && orderApplies(o, overlay.generatedAt) ? applyStopOrder(fileStops, fileKeys, o.stop_keys) : null;
  const from = ordered?.from ?? fileStops.map((_, i) => i);
  let list: PlannedStop<S>[] = from.map((f, i) => ({ stop: ordered ? ordered.stops[i] : fileStops[f], key: fileKeys[f], file: f, reordered: !!ordered && f !== i, travelKept: true }));

  const moves = latestBy(edits, "move");
  const retimes = latestBy(edits, "retime");
  const notes = latestBy(edits, "note");
  const drops = latestBy(edits, "drop");
  const optionals = latestBy(edits, "optional");
  const renames = latestRenames(edits);
  const peoples = latestBy(edits, "people");
  const travels = latestBy(edits, "travel");
  const noteSets = latestBy(edits, "notes");
  const adds = new Map(edits.filter((e) => e.action === "add").map((e) => [addedStopKey(e), e]));
  /** The day a stop is on now. */
  const dayOf = (key: string) => {
    const m = moves.get(key);
    return m?.to_date ?? keyDate(key);
  };
  const used = new Set<StopEdit>();
  /** An added stop's add with its latest rename laid over it (a rename of a stop that was not added in the app matches no add: an orphan). */
  const renamedAdd = (key: string, e0: StopEdit): StopEdit => {
    const who = peoples.get(key);
    const said = noteSets.get(key);
    const e: StopEdit = { ...e0, ...(who ? { stop_group: who.stop_group || null, stop_group_ids: who.stop_group_ids ?? null } : {}), ...(said ? { note: said.note ?? null } : {}) };
    const r = renames.get(key);
    if (!r) return e;
    // A new address on an event (an add with its own address): the old address's place no longer fits, so the stop goes
    // without one (the address shows as text) until triage links the new place (the rename's item_id).
    // A rename's "" takes the address away: that too leaves the old place behind.
    const placeGone = r.address !== undefined && !r.item_id && !!e.address && r.address !== e.address;
    const { item_id: _old, ...rest } = e;
    const base = placeGone ? rest : e;
    return { ...base, title: r.title ?? e.title, title_local: r.title_local ?? e.title_local, kind: r.kind ?? e.kind, address: r.address ?? e.address, ...(r.item_id ? { item_id: r.item_id } : {}) };
  };

  /** The words of a stop as people left them: its name, who it is for, the way there and its notes. An added stop's name, people and note are in its add already (renamedAdd). */
  const dress = (r: PlannedStop<S>): PlannedStop<S> => {
    const name = renames.get(r.key);
    const who = peoples.get(r.key);
    const way = travels.get(r.key);
    const said = noteSets.get(r.key);
    if (!name && !who && !way && !said) return r;
    // Older ones of the same kind were overtaken, not lost: they aren't orphans.
    for (const x of edits) if (x.stop_key === r.key && (x.action === "rename" || x.action === "people" || x.action === "travel" || x.action === "notes")) used.add(x);
    const stop = { ...r.stop } as EditableStop;
    const put = <K extends keyof EditableStop>(k: K, v: EditableStop[K] | null | undefined | "") => {
      if (v) stop[k] = v;
      else delete stop[k];
    };
    if (!r.added) {
      const said1 = [name?.title?.trim(), name?.title_local?.trim()].filter(Boolean).join(" ");
      const title = said1 && opts.followersTitle ? opts.followersTitle(said1) : said1;
      if (name && title) {
        // "(optional)" in the old title marked it optional: a new name without the word keeps it so.
        if (isOptionalTitle(stop.title) && !isOptionalTitle(title)) stop.optional = true;
        stop.title = title;
      }
      if (name?.kind && stop.kind !== "transport") stop.kind = name.kind;
      if (who) {
        put("group", who.stop_group);
        if (who.stop_group_ids?.length) stop.group_ids = [...who.stop_group_ids];
        else delete stop.group_ids;
      }
      if (said && !opts.followersTitle) put("notes", said.note);
    }
    if (way && !opts.followersTitle) {
      put("travel", way.travel);
      // The drive those words went with goes when the words do.
      if (!way.travel) delete stop.travel_ref;
    }
    return { ...r, stop: stop as S, ...(name ? { renamed: name } : {}), ...(who ? { peopleSet: who } : {}), ...(way ? { travelSet: way } : {}), ...(said ? { notesSet: said } : {}) };
  };
  list = list.map(dress);

  // 2. Stops moved to the other day leave (or stay as a ghost).
  list = list.flatMap((r) => {
    if (dayOf(r.key) === date) return [r];
    const m = moves.get(r.key)!;
    used.add(m);
    return opts.ghosts ? [{ ...r, movedOut: m }] : [];
  });

  // 3. New times: the stop takes its new time and its place by it.
  const retime = (r: PlannedStop<S>): PlannedStop<S> => {
    const e = retimes.get(r.key);
    if (!e || (!e.time && e.time !== "")) return r;
    used.add(e);
    // "" takes the time away (a block keeps its own: it is a time range).
    if (!e.time) {
      if (Array.isArray(r.stop.refs)) return r;
      const { time: _time, end: _end, ...rest } = r.stop;
      return { ...r, stop: rest as S, retimed: e };
    }
    // The end: a new one, none ("" — a block keeps its own, it can't be open-ended), or the one it had while it's still after the start.
    let end = e.end_time === "" ? (Array.isArray(r.stop.refs) ? r.stop.end : undefined) : (e.end_time ?? r.stop.end);
    if (end && !(end > e.time)) end = undefined;
    const { end: _old, ...rest } = r.stop;
    const stop = { ...rest, time: e.time, ...(end ? { end } : {}) } as S;
    return e.time === r.stop.time && end === r.stop.end ? { ...r, retimed: e } : { ...r, stop, retimed: e };
  };
  const placed: PlannedStop<S>[] = [];
  const toPlace: PlannedStop<S>[] = [];
  for (const r of list) {
    const n = retime(r);
    if (n.retimed && n.stop.time && n.stop.time !== r.stop.time && !n.movedOut) toPlace.push(n);
    else placed.push(n);
  }
  list = placed;
  for (const r of toPlace) insertByTime(list, r);

  // 4. Stops added to this day, and stops moved in from the other day, by their time.
  const known = new Set(list.map((r) => r.key));
  const fileRefs = new Set(fileStops.map((s) => s.ref).filter(Boolean));
  for (const [key, e] of adds) {
    if (keyDate(key) !== date || dayOf(key) !== date || known.has(key)) continue;
    // Already in this build's day file (written there by triage): never twice.
    if (e.applied_at && e.item_id && fileRefs.has(e.item_id) && keyDate(key) === date) continue;
    const stop = make(renamedAdd(key, e));
    used.add(e);
    if (!stop) continue;
    const r = retime(dress({ stop, key, file: null, reordered: false, travelKept: false, added: e }));
    insertByTime(list, r);
    known.add(key);
  }
  for (const [key, m] of moves) {
    if (m.to_date !== date || keyDate(key) === date || known.has(key) || adds.has(key)) continue;
    const home = keyDate(key);
    const homeStops = stopsOf(home) ?? [];
    const at = keysOf(home, homeStops).indexOf(key);
    if (at < 0) continue; // the stop has gone from its day: an orphan
    used.add(m);
    insertByTime(list, retime(dress({ stop: homeStops[at], key, file: null, reordered: false, travelKept: false, movedIn: m })));
    known.add(key);
  }
  // An added stop moved here from the other day.
  for (const [key, e] of adds) {
    if (known.has(key) || dayOf(key) !== date || keyDate(key) === date) continue;
    const m = moves.get(key);
    const stop = make(renamedAdd(key, e));
    used.add(e);
    if (m) used.add(m);
    if (!stop) continue;
    insertByTime(list, retime(dress({ stop, key, file: null, reordered: false, travelKept: false, added: e, movedIn: m })));
    known.add(key);
  }

  // 4b. A block's places put in or taken out: the latest edit per place wins. Only a block takes them (a stop with refs).
  const memberEdits = new Map<string, StopEdit>();
  for (const e of edits) {
    if (e.action !== "block" || !e.stop_key || !e.item_id || !e.member) continue;
    const k = memberKey(e.stop_key, e.item_id);
    const had = memberEdits.get(k);
    if (!had || had.set_at < e.set_at || (had.set_at === e.set_at && had.id < e.id)) memberEdits.set(k, e);
  }
  if (memberEdits.size)
    list = list.map((r) => {
      if (!Array.isArray(r.stop.refs)) return r;
      const mine = [...memberEdits.values()].filter((e) => e.stop_key === r.key);
      if (!mine.length) return r;
      // Older edits of the same places were overtaken, not lost: they aren't orphans.
      for (const e of edits) if (e.action === "block" && e.stop_key === r.key) used.add(e);
      let refs = [...r.stop.refs];
      for (const e of mine.sort((a, b) => (a.set_at < b.set_at ? -1 : a.set_at > b.set_at ? 1 : a.id < b.id ? -1 : 1))) {
        used.add(e);
        if (e.member === "in" && !refs.includes(e.item_id!)) refs.push(e.item_id!);
        if (e.member === "out") refs = refs.filter((x) => x !== e.item_id);
      }
      return { ...r, stop: { ...r.stop, refs }, members: mine };
    });

  // 5. Optional or not, notes, drops, Went / Skip (a block: Went once any of its places is).
  list = list.flatMap((r0) => {
    const opt = optionals.get(r0.key);
    if (opt) used.add(opt);
    const r = opt ? { ...r0, stop: withOptional(r0.stop, !!opt.optional), optionalSet: opt } : r0;
    // A note added before the notes were last replaced is part of what was replaced.
    const noted = notes.get(r.key);
    if (noted) used.add(noted);
    const note = noted && !(r.notesSet && (r.notesSet.set_at > noted.set_at || (r.notesSet.set_at === noted.set_at && r.notesSet.id > noted.id))) ? noted : undefined;
    const drop = drops.get(r.key);
    if (drop) used.add(drop);
    let memberOutcomes: Record<string, StopOutcomeState> | undefined;
    if (Array.isArray(r.stop.refs))
      for (const id of r.stop.refs) {
        const o = outcomeOf(overlay.outcomes?.get(memberKey(r.key, id)));
        if (o) memberOutcomes = { ...memberOutcomes, [id]: o };
      }
    const outcome = outcomeOf(overlay.outcomes?.get(r.key)) ?? (memberOutcomes && Object.values(memberOutcomes).includes("done") ? "done" : undefined);
    const next: PlannedStop<S> = { ...r, ...(note ? { noted: note } : {}), ...(outcome ? { outcome } : {}), ...(memberOutcomes ? { memberOutcomes } : {}) };
    if (drop && !r.movedOut) {
      if (!opts.ghosts) return [];
      next.dropped = drop;
    }
    if (opts.hideSkipped && outcome === "skipped") return [];
    return [next];
  });

  // 5b. A saved order that also names stops the file doesn't have (added in the app, or moved in): the whole list follows it.
  let fullOrder = false;
  if (o && orderApplies(o, overlay.generatedAt)) {
    const fileSet = new Set(fileKeys);
    if (list.some((r) => o.stop_keys.includes(r.key) && !fileSet.has(r.key))) {
      list = applyFullOrder(list, o.stop_keys);
      fullOrder = true;
    }
  }

  // 6. A stop's researched way there holds while it still follows the stop it followed in the file. A skipped stop
  // is not a starting point any more (nobody went), so what follows it falls back to the map estimate, like after a drop.
  let prev: number | null | undefined;
  let first = true;
  for (const r of list) {
    if (r.dropped || r.movedOut) continue;
    // Words a person wrote for the way there hold until someone changes them.
    r.travelKept = !!r.travelSet?.travel || (r.file !== null && (first ? r.file === 0 : prev !== null && prev === r.file - 1));
    prev = r.outcome === "skipped" ? null : r.file;
    first = false;
  }

  const orphans = edits.filter((e) => !used.has(e) && (e.date === date || e.to_date === date) && e.action !== "add" && !DAY_WORD_ACTIONS.includes(e.action));
  const changed = !!ordered || fullOrder || list.some((r) => r.file === null || r.dropped || r.movedOut || r.retimed || r.noted || r.optionalSet || r.members || r.renamed || r.peopleSet || r.travelSet || r.notesSet) || list.length !== fileStops.length;
  return { stops: list, orphans, changed };
}

/**
 * Whether a stop's drive (`travel_ref`) still starts where the day file has it: the stop wasn't dragged, moved in or
 * added. Its `travel` words can go stale sooner (a stop added just before it), but the drive is still driven, so the
 * map keeps drawing it (components/itinerary/dayPins.ts mapStops).
 */
export const driveKept = (p: Pick<PlannedStop<unknown>, "file" | "reordered" | "movedIn" | "travelKept">) => p.travelKept || (p.file !== null && !p.reordered && !p.movedIn);

/** The stops shown on the day (no ghosts), as plain stops: a moved stop loses directions that no longer fit. */
export function editedStops<S extends EditableStop>(date: string, stopsOf: (date: string) => readonly S[] | undefined, overlay: DayOverlay, opts: Omit<PlanOptions<S>, "ghosts"> = {}): S[] {
  const r = planDay(date, stopsOf, overlay, opts);
  if (!r.changed) return (stopsOf(date) ?? []) as S[];
  return r.stops.map((p) => {
    if (!p.stop.travel || p.travelKept) return p.stop;
    const { travel_ref, ...rest } = p.stop;
    return { ...rest, travel: undefined, ...(travel_ref && driveKept(p) ? { travel_ref } : {}) } as S;
  });
}

/** A day's own title and summary as people last changed them (`day_title`, `day_summary`), with who did; empty when nobody has. */
export interface DayWords {
  title?: StopEdit;
  summary?: StopEdit;
}
export function dayWords(date: string, edits: readonly StopEdit[] | undefined, generatedAt?: string): DayWords {
  const out: DayWords = {};
  for (const e of edits ?? []) {
    if (e.date !== date || !DAY_WORD_ACTIONS.includes(e.action) || !editApplies(e, generatedAt)) continue;
    const k = e.action === "day_title" ? "title" : "summary";
    const had = out[k];
    if (!had || had.set_at < e.set_at || (had.set_at === e.set_at && had.id < e.id)) out[k] = e;
  }
  return out;
}

/** The plan with each day's title and summary as people last changed them. `may`: whether these words may be shown (the followers' guard). */
export function withDayWords<B extends { generatedAt?: string; days: { date: string; title?: string; summary?: string }[] }>(bundle: B, edits: readonly StopEdit[] | undefined, may: (text: string) => boolean = () => true): B {
  if (!edits?.some((e) => DAY_WORD_ACTIONS.includes(e.action) && editApplies(e, bundle.generatedAt))) return bundle;
  return {
    ...bundle,
    days: bundle.days.map((d) => {
      if (!d) return d;
      const { title, summary } = dayWords(d.date, edits, bundle.generatedAt);
      const next = { ...d };
      if (title?.title && may(title.title)) next.title = title.title;
      if (summary && !summary.summary) delete next.summary;
      else if (summary?.summary && may(summary.summary)) next.summary = summary.summary;
      return next;
    }),
  };
}

/** A stop's notes as a person sees and edits them: what the plan (or whoever added it) says, then a note added since. */
export function notesOf(p: PlannedStop<EditableStop>): string {
  const own = p.added ? (p.notesSet ? p.notesSet.note : p.added.note) : p.stop.notes;
  return [own, p.noted?.note].filter(Boolean).join(" · ");
}

/** Whether any overlay could change a plan: nothing to do without one. */
const anyOverlay = (o: DayOverlay) => !!(o.orders?.size || o.edits?.some((e) => editApplies(e, o.generatedAt)));

/**
 * The plan with every day's saved order and edits applied, for pages that read stops but not their keys (the
 * itinerary map, Home's next stop). Went / Skip is left to the page.
 */
export function withDayEdits<B extends { generatedAt?: string; days: { date: string; stops: EditableStop[] }[] }>(bundle: B, overlay: Omit<DayOverlay, "generatedAt">): B {
  const o = { ...overlay, generatedAt: bundle.generatedAt };
  if (!anyOverlay(o)) return bundle;
  const byDate = new Map(bundle.days.map((d) => [d.date, d.stops]));
  let changed = false;
  const days = bundle.days.map((d) => {
    const stops = editedStops(d.date, (x) => byDate.get(x), o);
    if (stops === d.stops) return d;
    changed = true;
    return { ...d, stops };
  });
  return changed ? { ...bundle, days } : bundle;
}

/** "Added by Blair", "Dropped by Casey"…: who changed a stop last, and how. */
export function lastChange<S>(p: PlannedStop<S>): { action: StopEditAction; edit: StopEdit } | undefined {
  const all: [StopEditAction, StopEdit | undefined][] = [
    ["drop", p.dropped],
    ["move", p.movedOut ?? p.movedIn],
    ["retime", p.retimed],
    ["note", p.noted],
    ["optional", p.optionalSet],
    ["add", p.added],
    ["rename", p.renamed],
    ["people", p.peopleSet],
    ["travel", p.travelSet],
    ["notes", p.notesSet],
    ...(p.members ?? []).map((e): [StopEditAction, StopEdit] => ["block", e]),
  ];
  const hit = all.filter((x): x is [StopEditAction, StopEdit] => !!x[1]).sort((a, b) => (a[1].set_at < b[1].set_at ? 1 : -1))[0];
  return hit && { action: hit[0], edit: hit[1] };
}

/** Whether this rename left the name as it was (a new kind or address only). It says so itself; for one stored before it could: the name before it is its stop's latest rename before, else what it was added as. False where neither is known. */
export function keepsName(e: StopEdit, edits: readonly StopEdit[]): boolean {
  if (typeof e.same_name === "boolean") return e.same_name;
  const older = (x: StopEdit) => x.id !== e.id && !x.reverted_at && x.set_at <= e.set_at && (x.action === "rename" ? x.stop_key === e.stop_key && !x.same_name && (x.set_at < e.set_at || x.id < e.id) : x.action === "add" && addedStopKey(x) === e.stop_key);
  const had = edits.filter(older).sort((a, b) => Number(a.action === "rename") - Number(b.action === "rename") || (a.set_at < b.set_at || (a.set_at === b.set_at && a.id < b.id) ? -1 : 1)).at(-1);
  const add = edits.find((x) => x.action === "add" && addedStopKey(x) === e.stop_key);
  const local = (x?: StopEdit) => x?.title_local ?? add?.title_local ?? "";
  return !!had && had.title === e.title && local(had) === local(e);
}

/**
 * One edit in words for the triage routine (`triage-client.ts stop-edits` / `stop-reviews`), which writes it into the
 * day file (SKILL.md step 3g). `stopTitle` names the stop a key points at in the day file.
 *   describeStopEdit(e, (key) => `"Lunch" (${key})`)   // 'OPTIONAL "Lunch" (2027-02-11~n1) (set optional: true)'
 */
export function describeStopEdit(e: StopEdit, stopTitle: (key?: string | null) => string): string {
  switch (e.action) {
    case "add":
      return `ADD ${e.refs ? "BLOCK " : ""}${e.item_id ? `item ${e.item_id} ` : ""}"${[e.title, e.title_local].filter(Boolean).join(" ")}"${e.kind ? ` kind ${e.kind}` : ""}${e.time ? ` at ${e.time}` : ""}${e.end_time ? ` until ${e.end_time}` : ""}${e.refs ? ` refs [${e.refs.join(", ")}]` : ""}${e.stop_group ? ` for ${e.stop_group}` : ""}${e.address ? ` -- address: ${e.address}` : ""}${e.note ? ` -- note: ${e.note}` : ""}  (its key in the app: ${addedStopKey(e)})`;
    case "drop":
      return `DROP ${stopTitle(e.stop_key)}`;
    case "move":
      return `MOVE ${stopTitle(e.stop_key)} to ${e.to_date}`;
    case "retime":
      return !e.time ? `RETIME ${stopTitle(e.stop_key)}: remove its time and end` : `RETIME ${stopTitle(e.stop_key)} to ${e.time}${e.end_time ? ` until ${e.end_time}` : e.end_time === "" ? " (no set end)" : ""}`;
    case "block":
      return `BLOCK ${stopTitle(e.stop_key)}: ${e.member === "out" ? "take out" : "put in"} ${e.item_id}`;
    case "optional":
      return e.optional
        ? `OPTIONAL ${stopTitle(e.stop_key)} (set optional: true)`
        : `NOT OPTIONAL ${stopTitle(e.stop_key)} (remove optional: true and any "(optional)" / "Optional:" from its title)`;
    case "rename":
      return `${e.same_name ? `CHANGE ${stopTitle(e.stop_key)}, its name stays:` : `RENAME ${stopTitle(e.stop_key)} to "${[e.title, e.title_local].filter(Boolean).join(" ")}"`}${e.kind ? ` kind ${e.kind}` : ""}${e.address ? ` -- address: ${e.address}` : ""}`;
    case "day_title":
      return `DAY TITLE of ${e.date}: "${e.title}"`;
    case "day_summary":
      return e.summary ? `DAY SUMMARY of ${e.date}: "${e.summary}"` : `DAY SUMMARY of ${e.date}: remove it`;
    case "people":
      return `PEOPLE of ${stopTitle(e.stop_key)}: ${e.stop_group ? `for ${e.stop_group} (group)` : "for everyone (remove group)"}`;
    case "travel":
      return `TRAVEL to ${stopTitle(e.stop_key)}: ${e.travel ? `"${e.travel}"` : "remove travel and travel_ref"}`;
    case "notes":
      return `NOTES of ${stopTitle(e.stop_key)}, replacing what is there: ${e.note ? `"${e.note}"` : "remove them"}`;
    default:
      return `NOTE on ${stopTitle(e.stop_key)}: ${e.note}`;
  }
}

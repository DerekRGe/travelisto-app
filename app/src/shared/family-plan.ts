/**
 * The plan as family members receive it. The worker swaps this in for content.json when a family
 * member asks for that file (worker/assets.ts), so what's left out here never reaches their device.
 *
 * The FamilyPlan contract in schema.ts is the allow-list: the projection copies only the keys it
 * names, so a new CSV column stays with the travelers until someone adds it there. Family get decided
 * items only, and no prose (day notes and item notes carry prices, seats and who booked what).
 *
 * familyJson() is the only way to produce the file: it checks the serialized result against the
 * contract and throws on any problem, or if an HTML comment survived. familyLeaks() is an extra net over the readable text that's left.
 */
import {
  FamilyDestination,
  FamilyExperience,
  FamilyHotel,
  FamilyImage,
  FamilyLeg,
  FamilyPlace,
  FamilyPlan,
  FamilyRestaurant,
  FamilyShop,
  FamilyStop,
  type ContentBundle,
  type Day,
  type TransportLeg,
} from "./schema";
import { type NameLookup, nameForToken, nameText } from "./plan/people";
import { editApplies, planDay, type StopEdit, withDayWords } from "./stop-edits";
import { isoCurrencies } from "./currencies";
import { perTrip, tripCurrencies, type TripSettings } from "./trip-settings";
import type { StopOrder } from "./stop-order";
import { isOptionalTitle, stopKeys, withoutOptionalMark } from "./stops";

const pick = <T extends object>(row: T, shape: Record<string, unknown>): T =>
  Object.fromEntries(Object.keys(shape).flatMap((k) => (k in row ? [[k, (row as Record<string, unknown>)[k]]] : []))) as T;

const PUBLIC_LEGS = new Set(["flight", "hsr", "train"]);
/** A journey family follow: a decided flight or train, chosen, booked or confirmed (a shortlisted or rejected one, and a drive, are not where anyone is). */
const DECIDED_LEGS = new Set(["chosen", "booked", "confirmed"]);
export const isPublicLeg = (l: Pick<TransportLeg, "status" | "kind">) => DECIDED_LEGS.has(l.status) && PUBLIC_LEGS.has(l.kind);
/** Places family follow on the map, beyond the ones a stop on the plan points at. */
const PUBLIC_PLACES = new Set(["airport", "station"]);

/** "(booked, 1st class)" and the like at the end of a stop's title, in English or as translated. */
const BOOKING_NOTE = /\s*\([^)]*(?<![\p{L}])(?:book(?:ed|ing)|reserv\p{L}*|comprad[oa]s?|pagad[oa]s?)(?![\p{L}])[^)]*\)/giu;
/** The bracketed note at the end of a stop's title: the shape src/components/itinerary/Timeline.tsx splitStopTitle reads as the note. */
const TITLE_NOTE = /^(.*?)\s*[(（][^()（）]*[)）]\s*$/su;

/**
 * A stop's title without the travelers' note at its end: "Dinner at Kai (to book)" is "Dinner at Kai" for family (O-F34).
 * The bracket is the travelers' margin note (what to book, what to order, which entrance), so family never get it, whatever
 * it says; a title that is only a bracket keeps its words. Booking notes inside the title go too (BOOKING_NOTE).
 */
export function withoutTravelersNote(title: string): string {
  const bare = title.replace(BOOKING_NOTE, "").trim();
  const m = TITLE_NOTE.exec(bare);
  return m && m[1].trim() ? m[1].trim() : bare;
}

/**
 * Getting-around stops stay out, except the flights and trains family want to follow. A ref to anything family don't get is dropped.
 * Every stop carries its key (src/shared/stops.ts), so the worker can lay the travelers' saved order over the day
 * (src/shared/stop-order.ts). An optional stop also carries it as `optional_key` and loses the word "optional": the
 * worker serves it only once the travelers marked it Went, and by then it's simply part of the day.
 */
function familyStops(day: Day, legs: Set<string>, airports: Set<string>, kept: Set<string>, names: ReadonlyMap<string, string>): Day["stops"] {
  const keys = stopKeys(day.date, day.stops);
  return day.stops
    .map((s, i) => ({ s, key: keys[i] }))
    .filter(({ s }) => (s.kind && s.kind !== "transport") || (s.ref && (legs.has(s.ref) || airports.has(s.ref))))
    .map(({ s, key }) => {
      const optional = s.optional || isOptionalTitle(s.title);
      const { ref, ...stop } = pick(s, FamilyStop.shape);
      const title = withoutTravelersNote(optional ? withoutOptionalMark(s.title) : s.title);
      // A block keeps its range and its places' names (not their rows, which family get only once chosen).
      const places = s.refs?.flatMap((r) => (names.get(r) ? [names.get(r)!] : []));
      return { ...stop, ...(ref && kept.has(ref) ? { ref } : {}), ...(places?.length ? { places } : {}), title, key, ...(optional ? { optional_key: key } : {}) };
    });
}

/**
 * The family plan as served (worker/assets.ts): the optional stops nobody has marked Went and any stop marked Skipped
 * taken out, each day in the order the travelers saved for it (src/shared/stop-order.ts) with today's and tomorrow's
 * edits laid over it (src/shared/stop-edits.ts: the same planDay every traveler's phone uses), and the stop keys
 * dropped. An added stop carries only its name, time and kind, and its item only when family have that item; never
 * its note or who added it. Unknown shapes pass through.
 */
/**
 * `keepKeys`: leave each served stop's `key` / `optional_key` on it (the worker reads them to know which stop keys
 * family may see, worker/presence.ts). Never sent to a phone that way.
 */
export function withDoneDetours(plan: unknown, done: ReadonlySet<string>, orders: readonly StopOrder[] = [], skipped: ReadonlySet<string> = new Set(), edits: readonly StopEdit[] = [], { keepKeys = false } = {}): unknown {
  if (!Array.isArray((plan as { days?: unknown } | null)?.days)) return plan;
  // The day's title and summary as people changed them, unless the words read like a price or a booking detail.
  const worded = withDayWords(plan as Parameters<typeof withDayWords>[0], edits, (text) => !familyLeaks({ title: text }).length);
  const days: unknown[] = worded.days;
  const generatedAt = (plan as { generatedAt?: unknown }).generatedAt;
  const built = typeof generatedAt === "string" ? generatedAt : undefined;
  type Keyed = { key?: unknown; optional_key?: unknown; time?: string; end?: string; kind?: string; title: string; ref?: string; places?: string[]; group?: string };
  // Stops the travelers marked optional or not in the app (the latest edit per stop): that, not the file, says
  // whether family see it before anyone marks it Went.
  const markedOptional = new Map<string, boolean>();
  for (const e of [...edits].filter((x) => x.action === "optional" && x.stop_key && editApplies(x, built)).sort((a, b) => (a.set_at < b.set_at ? -1 : a.set_at > b.set_at ? 1 : a.id < b.id ? -1 : 1)))
    markedOptional.set(e.stop_key!, !!e.optional);
  const keptOf = (d: unknown): Keyed[] | null => {
    const stops = (d as { stops?: unknown } | null)?.stops;
    if (!Array.isArray(stops)) return null;
    return (stops as (Keyed | null)[]).filter((s) => {
      if (typeof s?.key === "string" && skipped.has(s.key)) return false;
      const marked = typeof s?.key === "string" ? markedOptional.get(s.key) : undefined;
      const key = s?.optional_key ?? (marked ? s?.key : undefined);
      if (marked === false || key === undefined) return true;
      return typeof key === "string" && done.has(key);
    }) as Keyed[];
  };
  const kept = new Map<string, Keyed[]>();
  for (const d of days) {
    const date = (d as { date?: unknown } | null)?.date;
    const k = keptOf(d);
    if (typeof date === "string" && k && k.every((s) => s && typeof s.key === "string")) kept.set(date, k);
  }
  // Items family have, so an added stop may point at one.
  const p = plan as Record<string, unknown>;
  const rows = ["hotels", "restaurants", "experiences", "shopping", "places"].flatMap((g) => (Array.isArray(p[g]) ? (p[g] as { id?: unknown; name_en?: unknown }[]) : []));
  const known = new Set(rows.flatMap((r) => (typeof r?.id === "string" ? [r.id] : [])));
  const names = new Map(rows.flatMap((r) => (typeof r?.id === "string" && typeof r.name_en === "string" ? [[r.id, r.name_en] as const] : [])));
  const followersTitle = (words: string): string | null => {
    const title = withoutTravelersNote(words);
    return title && !familyLeaks({ title }).length ? title : null;
  };
  const make = (e: StopEdit): Keyed | null => {
    const title = followersTitle(e.title ?? "");
    if (!title) return null;
    return {
      title,
      ...(e.time ? { time: e.time } : {}),
      ...(e.time && e.end_time ? { end: e.end_time } : {}),
      ...(e.kind ? { kind: e.kind } : {}),
      ...(e.item_id && known.has(e.item_id) ? { ref: e.item_id } : {}),
      // A block added in the app: the names of its places family have rows for (its others they learn at the next deploy).
      ...(e.refs?.some((r) => names.has(r)) ? { places: e.refs.flatMap((r) => (names.has(r) ? [names.get(r)!] : [])) } : {}),
      ...(e.stop_group ? { group: e.stop_group } : {}),
    };
  };
  const overlay = {
    orders: new Map(orders.map((o) => [o.date, o])),
    edits,
    outcomes: new Map([...skipped].map((k) => [k, "skipped" as const])),
    generatedAt: built,
  };
  return {
    ...(plan as object),
    days: days.map((d) => {
      const date = (d as { date?: unknown } | null)?.date as string;
      const mine = kept.get(date);
      const stops = mine ? planDay(date, (x) => kept.get(x), overlay, { make, followersTitle, hideSkipped: true, keys: (_, s) => s.map((x) => x.key as string) }).stops.map((r) => r.stop) : keptOf(d);
      if (!stops) return d;
      return {
        ...(d as object),
        stops: stops.map((s) => {
          if (!s || typeof s !== "object") return s;
          // The overlay's optional flag (src/shared/stop-edits.ts withOptional) is the travelers' view: family go by optional_key.
          const { optional: _flag, ...rest } = s as Keyed & { optional?: boolean };
          // A family file published before the note was taken out at build time still has it: it goes here too, as it is served.
          const kept = typeof rest.title === "string" ? { ...rest, title: withoutTravelersNote(rest.title) } : rest;
          if (keepKeys) return kept;
          const { key: _key, optional_key: _optional, ...stop } = kept;
          return stop;
        }),
      };
    }),
  };
}

/**
 * The plan's person fields hold account ids (roadmap 3.11, src/shared/plan/people.ts), and followers have no roster to read names from. So the Worker
 * turns the two fields the followers' file carries into names as it serves the file, from the roster of that request: a leg's `travelers` (`all`, or
 * "Blair, Casey") and a stop's `group` ("Blair, Casey"). A rename shows at once, with no republish; an id nobody knows is `someone`, never the id; an id
 * never leaves the Worker in this file. Unknown shapes pass through.
 */
export function withPeopleNames(plan: unknown, lookup: NameLookup, someone: string): unknown {
  const p = plan as { transport?: unknown; days?: unknown; images?: unknown } | null;
  if (!p || typeof p !== "object") return plan;
  const mapRows = (rows: unknown, f: (row: Record<string, unknown>) => Record<string, unknown>) => (Array.isArray(rows) ? rows.map((r) => (r && typeof r === "object" ? f(r as Record<string, unknown>) : r)) : rows);
  const images = p.images && typeof p.images === "object" ? (p.images as Record<string, Record<string, unknown> | null>) : undefined;
  return {
    ...p,
    // An uploaded photo's `uploaded_by` (roadmap O.9): the uploader's name, as the photo's credit shows it.
    ...(images && Object.values(images).some((i) => typeof i?.uploaded_by === "string")
      ? { images: Object.fromEntries(Object.entries(images).map(([id, i]) => [id, i && typeof i.uploaded_by === "string" ? { ...i, uploaded_by: nameForToken(i.uploaded_by, lookup, someone) } : i])) }
      : {}),
    ...(p.transport === undefined ? {} : { transport: mapRows(p.transport, (l) => (typeof l.travelers === "string" ? { ...l, travelers: nameText(l.travelers, "travelers", lookup, someone) } : l)) }),
    ...(p.days === undefined
      ? {}
      : {
          days: mapRows(p.days, (d) =>
            Array.isArray(d.stops) ? { ...d, stops: mapRows(d.stops, (s) => (typeof s.group === "string" ? { ...s, group: nameText(s.group, "group", lookup, someone) } : s)) } : d,
          ),
        }),
  };
}

/** The stop keys a served family plan (withDoneDetours with `keepKeys`) still has: what family may know about. */
export function servedStopKeys(served: unknown): Set<string> {
  const keys = new Set<string>();
  const days = (served as { days?: unknown } | null)?.days;
  if (!Array.isArray(days)) return keys;
  for (const d of days) {
    const stops = (d as { stops?: unknown } | null)?.stops;
    if (!Array.isArray(stops)) continue;
    for (const s of stops as ({ key?: unknown; optional_key?: unknown } | null)[]) {
      if (typeof s?.key === "string") keys.add(s.key);
      if (typeof s?.optional_key === "string") keys.add(s.optional_key);
    }
  }
  return keys;
}

export function familyPlan(bundle: ContentBundle): ContentBundle {
  const chosen = <T extends { status?: string }>(rows: T[], shape: Record<string, unknown>) => rows.filter((r) => r.status === "chosen").map((r) => pick(r, shape));
  const transport = bundle.transport.filter(isPublicLeg).map((l) => pick(l, FamilyLeg.shape));
  const legs = new Set(transport.map((l) => l.id));
  const airports = new Set(bundle.places.filter((p) => p.status !== "rejected" && p.kind === "airport").map((p) => p.id));
  const hotels = chosen(bundle.hotels, FamilyHotel.shape);
  const restaurants = chosen(bundle.restaurants, FamilyRestaurant.shape);
  const experiences = chosen(bundle.experiences, FamilyExperience.shape);
  const shopping = chosen(bundle.shopping, FamilyShop.shape);
  // A block's places (src/shared/blocks.ts) go to family by name on the stop, whatever their status (never rejected):
  // the rows stay travelers-only unless they're chosen.
  const placeNames = new Map([...bundle.restaurants, ...bundle.shopping, ...bundle.experiences, ...bundle.places].filter((r) => (!("status" in r) || r.status !== "rejected") && (!("private" in r) || r.private !== "yes")).map((r) => [r.id, r.name_en]));
  const destinations = chosen(bundle.destinations, FamilyDestination.shape);
  // Stations and airports, unless they belong to a city we didn't choose; other places only when a stop uses them.
  const notVisited = new Set(bundle.destinations.filter((d) => d.status !== "chosen").map((d) => d.id.replace(/^dest-/, "")));
  const onPlan = new Set(bundle.days.flatMap((d) => d.stops.flatMap((s) => (s.ref && s.kind !== "transport" ? [s.ref] : []))));
  // A private place (an event's typed address) never: the stop that uses it reaches family without its link.
  const places = bundle.places.filter((p) => p.status !== "rejected" && p.private !== "yes" && (onPlan.has(p.id) || (PUBLIC_PLACES.has(p.kind) && !notVisited.has(p.city)))).map((p) => pick(p, FamilyPlace.shape));
  const kept = new Set<string>([...hotels, ...restaurants, ...experiences, ...shopping, ...places].map((x) => x.id));
  const refs = new Set([...kept, ...legs, ...destinations.map((d) => d.id)]);
  const days = bundle.days.map((d) => ({
    date: d.date,
    city: d.city,
    title: d.title,
    ...(d.summary ? { summary: d.summary } : {}),
    ...(d.overnight && (d.overnight === "in-flight" || refs.has(d.overnight)) ? { overnight: d.overnight } : {}),
    ...(d.weather ? { weather: d.weather } : {}),
    status: "planned",
    stops: familyStops(d, legs, airports, refs, placeNames),
    html: "",
    path: d.path,
  })) as Day[];
  return {
    generatedAt: bundle.generatedAt,
    ...(bundle.commit ? { commit: bundle.commit } : {}),
    trip: { start: bundle.trip.start, end: bundle.trip.end, overviewHtml: "" },
    destinations,
    hotels,
    restaurants,
    shopping,
    experiences,
    transport,
    places,
    prepTasks: [],
    prepTips: [],
    images: Object.fromEntries(Object.entries(bundle.images).filter(([id, photo]) => kept.has(id) && photo.kind !== "logo").map(([id, photo]) => [id, pick(photo, FamilyImage.shape)])),
    days,
    changesets: [],
    budget: { rows: [], summaryHtml: "" },
    pages: [],
  };
}

/**
 * An extra net: the contract above is the real protection. Only readable fields, never ids or URLs,
 * and only patterns that are clearly money or a booking ("Best seats are on the left" is fine).
 */
const READABLE = new Set(["title", "places", "summary", "weather", "area", "address_local", "cuisine", "duration", "from_place", "to_place"]);
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The trip's currencies (its own and every one prices are shown or quoted in, roadmap D.3), as codes. */
const codes = (s: TripSettings) => tripCurrencies(s).join("|");
/** The trip's currency symbol ("NZ$") and the other common ones. */
const symbols = (s: TripSettings) => [...new Set([s.money.localSymbol, "$", "€", "£", "¥", "￥"])].map(esc).join("|");
const risky = perTrip((s) => {
  const [CODES, SYMBOLS] = [codes(s), symbols(s)];
  return new RegExp(
  [
    `(?:${SYMBOLS})\\s?\\d`,
    `\\b(?:${CODES})\\s?\\d`,
    `\\d\\s?(?:${CODES})\\b`,
    "\\bseat\\s+\\d+[A-K]?\\b",
    "\\basiento\\s+\\d+[A-K]?\\b",
    "\\bbook by (?:\\d|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)",
    "\\breservar antes\\b",
    "non-?refundable",
    "no reembolsable",
    "\\b(?:confirmation|booking) (?:number|ref|reference|code)\\b",
    "\\+\\d{1,3}[\\s-]?\\d{2,}[\\s-]?\\d{3,}",
  ].join("|"),
  "i",
  );
});

/**
 * Any currency code the runtime knows, next to a number ("XAB 99", "99 XAB"), written as a code is (upper case): a price in a currency
 * the trip does not list is still a price. Lower case is left to the trip's own codes above, so "top 5" is not one.
 */
const ISO_MONEY = (() => {
  const all = isoCurrencies().join("|");
  return all ? new RegExp(`\\b(?:${all})\\s?\\d|\\d\\s?(?:${all})\\b`) : /$^/;
})();

/**
 * "booked by Alex": who paid is a booking detail. The plan folder is built with no database, so the travelers' names are not known here:
 * any capitalised word after "booked by" counts (a provider's name too: say "booked through" for those).
 */
const BOOKED_BY_PERSON = /\b(?:[Bb]ooked by|[Rr]eservad[oa] por) \p{Lu}\p{L}+/u;

/** Readable text in the family file that reads like a price, a booking detail or a phone number, with where it is. */
export function familyLeaks(plan: unknown, at = "$", key = ""): string[] {
  if (typeof plan === "string") return READABLE.has(key) && (risky().test(plan) || ISO_MONEY.test(plan) || BOOKED_BY_PERSON.test(plan)) ? [`${at}: ${plan.slice(0, 80)}`] : [];
  if (plan && typeof plan === "object") return Object.entries(plan).flatMap(([k, v]) => familyLeaks(v, `${at}.${k}`, Array.isArray(plan) ? key : k));
  return [];
}

/** Any string still carrying an HTML comment: most likely a `<!-- travelers-only -->` line in a day file's front matter. */
function commentMarks(value: unknown, at: string, file: string): string[] {
  if (typeof value === "string") return value.includes("<!--") ? [`a line with an HTML comment (<!-- travelers-only --> and the like) would reach family. Remove it from ${file}: ${at}`] : [];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => commentMarks(v, `${at}.${k}`, (v as { path?: unknown } | null)?.path && typeof (v as { path: unknown }).path === "string" ? (v as { path: string }).path : file));
}

/** Everything wrong with a family file, already parsed. Empty means it can be published. */
export function familyProblems(parsed: unknown): string[] {
  const contract = FamilyPlan.safeParse(parsed);
  return [
    ...(contract.success ? [] : contract.error.issues.map((i) => `$.${i.path.join(".")}: ${i.message}`)),
    ...commentMarks(parsed, "$", "the plan data"),
    ...familyLeaks(parsed).map((l) => `looks like a price or booking detail: ${l}`),
  ];
}

/** The family file's text, for writing out. Throws if it breaks the contract: nothing may be published then. */
export function familyJson(bundle: ContentBundle): string {
  const json = JSON.stringify(familyPlan(bundle));
  const problems = familyProblems(JSON.parse(json));
  if (problems.length) throw new Error(`family plan rejected (${problems.length}):\n  ${problems.join("\n  ")}`);
  return json;
}

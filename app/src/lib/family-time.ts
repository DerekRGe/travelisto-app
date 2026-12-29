/**
 * Exact moments for the family view. Plan times have no zone: most are trip time, but a flight's
 * departure is local to where it leaves from. Family follow along from other zones, so "now" and
 * "next" have to compare instants, not the date a stop is filed under.
 *
 *   const events = planEvents(data);        // every stop as an instant, with its zone
 *   whereNow(data, Date.now());             // each party: flying, at a stop, at the hotel, not left yet
 */
import { tripToday, zonedTimeToUtc } from "@/shared/deadline";
import { journeyTimes, type JourneyTimes, placeCode, stopEnd } from "@/shared/journey-times";
import { tripSettings } from "@/shared/trip-settings";
import type { ContentBundle, Day, TransportLeg } from "@/shared/schema";
import { stopKeys } from "@/shared/stops";
import type { AirportLookup } from "@/lib/airports";
import { citySlug } from "@/lib/items";
import { zoneAtFor } from "@/lib/journey-zones";
import { nameOfToken, rosterNames } from "@/lib/roster";

/** A place's own zone when it isn't the trip's (settings `cityZones`), else the trip's. */
const zoneOf = (city?: string) => (city && tripSettings().cityZones?.[city]) || tripSettings().timeZone;

export interface PlanEvent {
  at: number;
  zone: string;
  /** City to name beside the time, when it isn't trip time. */
  place?: string;
  day: string;
  title: string;
  ref?: string;
  /** The stop's key (src/shared/stops.ts): how check-ins and Went/Skipped marks find it. */
  key?: string;
  who: string[];
  word?: TimeWord;
  /** When it ends, as an instant (a stop with `end`, and every block). */
  until?: number;
  /** A block's places, by name (src/shared/blocks.ts). */
  places?: string[];
}

export interface Leg {
  from: number;
  to: number;
  toZone: string;
  fromCity: string;
  toCity: string;
  kind: string;
  who: string[];
  fromPt?: [number, number];
  toPt?: [number, number];
  /** The airports it changes planes at, when all are placed (see legPoints). */
  via?: LegStop[];
  /** Each flight's own take-off and landing, for a journey with connections whose every flight is timed. */
  hops?: { from: number; to: number }[];
}

export type NextUp = { at: number; zone: string; place?: string; title?: string; arriveCity?: string; word?: TimeWord };
/** `here`: at the trip's first place with no journey of their own to it (they live there, or the plan has no journey for them), from the trip's first day until their first stop. */
export type PartyStatus = "before" | "here" | "moving" | "stop" | "hotel" | "after";
export interface Party {
  who: string[];
  status: PartyStatus;
  /** The place they are at (status "here"): a city's slug. */
  place?: string;
  title?: string;
  leg?: Leg;
  /** The trip date whose hotel applies (status "hotel"). */
  day?: string;
  next?: NextUp;
}

/** A stop stays "now" until the next one; after a day's last stop, this long later they're at the hotel. */
const LAST_STOP_MS = 3 * 3_600_000;

/** Some stops say "evening" rather than a time: placed in order by these, but shown as the word. */
const WORD_TIMES: Record<string, string> = { morning: "09:00", afternoon: "14:00", evening: "19:00", night: "21:00" };
export type TimeWord = "morning" | "afternoon" | "evening" | "night";
const timeWord = (time: string) => (time in WORD_TIMES ? (time as TimeWord) : undefined);

const instant = (date: string, time: string, zone: string) => {
  const clock = WORD_TIMES[time] ?? time;
  return /^\d{2}:\d{2}$/.test(clock) ? Date.parse(zonedTimeToUtc(date, clock, zone)) : Number.NaN;
};

/**
 * Who a plan field names, as roster names. The plan holds account ids joined by "+" (src/shared/plan/people.ts), which is what
 * a traveler previewing the family view reads; the followers' own file has them as names already ("Blair, Casey":
 * src/shared/family-plan.ts withPeopleNames). "all", nothing, or nobody known is everyone.
 */
function people(text: string | undefined, everyone: string[]): string[] {
  if (!text || text === "all") return everyone;
  const named = text.split(/\+|,|\band\b|\by\b/).map((x) => x.trim()).map((x) => nameOfToken(x) ?? x).filter((x) => everyone.includes(x));
  return named.length ? named : everyone;
}

/** A stop's audience: its group, else the person its title opens with ("Alex lands…"), else everyone. */
function stopPeople(group: string | undefined, title: string, everyone: string[]) {
  if (group) return people(group, everyone);
  const opener = title.split(/:/, 1)[0];
  const named = everyone.filter((p) => title.startsWith(`${p} `) || (opener !== title && opener.split(/\s+|,/).includes(p)));
  return named.length ? named : everyone;
}

/**
 * The cities that are the trip's own places in the family file: the ones its days are in and its chosen destinations. A city
 * off them (the travelers' home) has the zone the settings give it, else the airport table's, else none (lib/journey-zones.ts).
 */
export function familyRoute(data: Pick<ContentBundle, "days"> & Partial<Pick<ContentBundle, "destinations">>): Set<string> {
  const slugs = [...data.days.map((d) => citySlug(d.city)), ...(data.destinations ?? []).map((d) => d.id.replace(/^dest-/, ""))];
  return new Set(slugs.filter((x) => x && x !== "transit"));
}

/** Every leg's journey times, by leg id, with the zones this trip knows (`airports`: the world's table, when the page has it). */
function journeysOf(data: ContentBundle, airports?: AirportLookup): Map<string, JourneyTimes | undefined> {
  const route = familyRoute(data);
  const onRoute = (city: string) => route.has(city);
  return new Map(data.transport.map((l) => [l.id, journeyTimes(l, zoneAtFor(l.kind, onRoute, airports))]));
}

/**
 * Where and when a stop that is a leg's take-off or landing happens: the journey's own end (its date and zone) when it can
 * say, else the leg's date and the zone the settings give its city (the trip's by default), so the stop is still on the day.
 */
function stopWhen(day: Day, time: string, leg?: TransportLeg, times?: JourneyTimes, airports?: AirportLookup): { date: string; zone: string; place?: string } {
  if (!leg) return { date: day.date, zone: tripSettings().timeZone };
  // Any take-off or landing of the journey, a connection included: its own day and zone (shared/journey-times.ts stopEnd).
  const end = stopEnd(day.date, time, times);
  if (end?.zone && end.date) return { date: end.date, zone: end.zone, place: end.city ?? (end.code ? (airports?.(end.code)?.city ?? end.code) : undefined) };
  // The journey's two ends as the shared times have them: a booking may give its times in `segments` only.
  const first = times?.flights[0]?.from;
  const last = times?.flights.at(-1)?.to;
  const known = (end: typeof first) => (end?.zone && end.date && !end.guessed ? { date: end.date, zone: end.zone } : undefined);
  const leaves = { ...(known(first) ?? { date: leg.date, zone: zoneOf(leg.from_city) }), place: leg.from_city };
  const lands = { ...(known(last) ?? { date: leg.arrive_date || leg.date, zone: zoneOf(leg.to_city) }), place: leg.to_city };
  const isLeaving = leg.depart_time === time || first?.time === time;
  const isLanding = leg.arrive_time === time || last?.time === time;
  // The same clock at both ends: the stop's own day says which end it is.
  if (isLeaving && isLanding) return day.date === lands.date && day.date !== leaves.date ? lands : leaves;
  if (isLeaving) return leaves;
  if (isLanding) return lands;
  return { date: day.date, zone: tripSettings().timeZone };
}

/** `airports`: the world's airport table (lib/airports.ts), for an end of a flight nothing else places; without it that end has no zone. */
export function planEvents(data: ContentBundle, airports?: AirportLookup): PlanEvent[] {
  const legs = new Map(data.transport.map((l) => [l.id, l]));
  const times = journeysOf(data, airports);
  const everyone = rosterNames();
  const names = new Map([...(data.restaurants ?? []), ...(data.shopping ?? []), ...(data.experiences ?? []), ...(data.places ?? [])].map((r) => [r.id, r.name_en]));
  const events = data.days.flatMap((day) => {
    // The family file carries each stop's key; a traveler's bundle gets it from the full list.
    const keys = stopKeys(day.date, day.stops);
    return day.stops.flatMap((s, i): PlanEvent[] => {
      if (!s.time) return [];
      const leg = s.ref ? legs.get(s.ref) : undefined;
      const when = stopWhen(day, s.time, leg, s.ref ? times.get(s.ref) : undefined, airports);
      // A stop of a journey that names nobody is for the people on that journey, not for everyone.
      const named = stopPeople(s.group, s.title, everyone);
      const who = !s.group && leg && named.length === everyone.length ? people(leg.travelers, everyone) : named;
      const at = instant(when.date, s.time, when.zone);
      if (Number.isNaN(at)) return [];
      const until = s.end && /^\d{2}:\d{2}$/.test(s.time) && s.end > s.time ? instant(when.date, s.end, when.zone) : Number.NaN;
      // The family file names a block's places on the stop (shared/family-plan.ts); a traveler's bundle has their ids.
      const places = (s as { places?: string[] }).places ?? s.refs?.flatMap((r) => (names.get(r) ? [names.get(r)!] : []));
      return [{ ...(Number.isNaN(until) ? {} : { until }), ...(places?.length ? { places } : {}), at, zone: when.zone, ...(when.zone === tripSettings().timeZone ? {} : { place: when.place }), day: day.date, title: s.title, ...(s.ref ? { ref: s.ref } : {}), key: (s as { key?: string }).key ?? keys[i], ...(timeWord(s.time) ? { word: timeWord(s.time) } : {}), who }];
    });
  });
  return events.sort((a, b) => a.at - b.at);
}

/** An airport a journey changes planes at, placed by the airport table. */
export interface LegStop {
  code: string;
  /** The city it serves, as the trip's settings or the table name it. */
  name: string;
  pt: [number, number];
}
export interface LegPlace {
  fromPt?: [number, number];
  toPt?: [number, number];
  /** The connections between them, in order; absent when the journey has none or one of them cannot be placed (then it is drawn straight). */
  via?: LegStop[];
}

/**
 * Where a leg's two ends are, as [lng, lat]: the row's own coordinates, else (a flight) the airport table's for that end's
 * code, which the booking's `segments` or the place's name ("Test Airport (TST)") give. Both or neither: a leg with one end
 * unplaced is not drawn. The travelers' home airport usually has no coordinates in the plan, and without the table that
 * flight is not on the map. `via`: the airports the booking's segments change planes at, from the table.
 */
export function legPoints(l: TransportLeg, times?: JourneyTimes, airports?: AirportLookup): LegPlace {
  const flight = l.kind === "flight";
  const end = (lat: number | null | undefined, lng: number | null | undefined, code: string | undefined): [number, number] | undefined => {
    if (lat != null && lng != null) return [lng, lat];
    const a = flight && code ? airports?.(code) : undefined;
    return a && [a.lng, a.lat];
  };
  const flights = times?.flights ?? [];
  const fromPt = end(l.from_lat, l.from_lng, flights[0]?.from.code ?? placeCode(l.from_place));
  const toPt = end(l.to_lat, l.to_lng, flights.at(-1)?.to.code ?? placeCode(l.to_place));
  if (!fromPt || !toPt) return {};
  const via = flight
    ? flights.slice(0, -1).map((f): LegStop | undefined => {
        const code = f.to.code;
        const a = code ? airports?.(code) : undefined;
        return code && a ? { code, name: tripSettings().airports?.[code] ?? a.city, pt: [a.lng, a.lat] } : undefined;
      })
    : [];
  return { fromPt, toPt, ...(via.length && via.every((v) => v) ? { via: via as LegStop[] } : {}) };
}

/** Every leg's two ends and connections by leg id (see legPoints), for the family map. */
export function legPlaces(data: ContentBundle, airports?: AirportLookup): Map<string, LegPlace> {
  const times = journeysOf(data, airports);
  return new Map(data.transport.map((l) => [l.id, legPoints(l, times.get(l.id), airports)]));
}

/**
 * Each leg that can be timed, as one stretch of "moving": from its first take-off to its last landing, the wait at a
 * connection included. The moments come from the shared journey times (src/shared/journey-times.ts), so they agree with the
 * calendar and the journey details. A journey whose first take-off or last landing has no moment (an end with no zone), or
 * that would land before it leaves, gives no leg. `airports`: the world's table (lib/airports.ts), for a flight end nothing else places.
 */
export function planLegs(data: ContentBundle, airports?: AirportLookup): Leg[] {
  const times = journeysOf(data, airports);
  return data.transport.flatMap((l): Leg[] => {
    const t = times.get(l.id);
    const first = t?.flights[0]?.from;
    const last = t?.flights.at(-1)?.to;
    // The two ends are enough: a connection in the middle with no zone does not hide the journey.
    if (first?.at === undefined || last?.at === undefined || last.at <= first.at || !last.zone) return [];
    return [{ from: first.at, to: last.at, toZone: last.zone, fromCity: l.from_city, toCity: l.to_city, kind: l.kind, who: people(l.travelers, rosterNames()), ...legPoints(l, t, airports), ...(t?.timed && t.flights.length > 1 ? { hops: t.flights.map((f) => ({ from: f.from.at as number, to: f.to.at as number })) } : {}) }];
  });
}

/** One journey on one day of the plan, for a short sentence: who, where to, and which part of the journey the day is. */
export interface DayTravel {
  who: string[];
  /** Everyone on the trip is on it (and there is more than one of them). */
  everyone: boolean;
  toCity: string;
  /** `starts`: leaves this day and lands on a later one. `arrives`: lands this day, having left earlier. `travels`: both this day. `onTheWay`: between the two. */
  part: "starts" | "arrives" | "travels" | "onTheWay";
  /** The leg's kind ("flight", "train"…). */
  kind: string;
}

/**
 * The journeys under way on a date, in the plan's order. The dates are the plan's own (the day a flight leaves where it
 * leaves from, the day it lands where it lands), as the Days page lists them; the shared journey times give the landing
 * day when the plan does not write it.
 */
export function dayTravel(data: ContentBundle, date: string, airports?: AirportLookup): DayTravel[] {
  const times = journeysOf(data, airports);
  const everyone = rosterNames();
  const known = (end: { date?: string; guessed?: true } | undefined) => (end?.date && !end.guessed ? end.date : undefined);
  return data.transport.flatMap((l): DayTravel[] => {
    const t = times.get(l.id);
    const leaves = known(t?.flights[0]?.from) ?? l.date;
    const lands = l.arrive_date || known(t?.flights.at(-1)?.to) || l.date;
    // East over the date line a flight can land on the date before it leaves: it is then one day's journey on each of the two dates.
    const part = date === leaves && date === lands ? "travels" : lands < leaves ? (date === leaves || date === lands ? "travels" : undefined) : date === leaves ? "starts" : date === lands ? "arrives" : date > leaves && date < lands ? "onTheWay" : undefined;
    if (!part) return [];
    const who = people(l.travelers, everyone);
    return [{ who, everyone: who.length === everyone.length && everyone.length > 1, toCity: l.to_city, part, kind: l.kind }];
  });
}

/**
 * A night only some spend in the air: who is flying (a journey that leaves on `date` or is under way then) and who stays on the
 * ground (not on any overnight journey: someone on a night train is neither). Undefined when nobody flies that night, or
 * everybody does (the day's own "on the plane" says it then).
 */
export function nightSplit(data: ContentBundle, date: string, airports?: AirportLookup): { flying: string[]; staying: string[] } | undefined {
  const overnight = dayTravel(data, date, airports).filter((j) => j.part === "starts" || j.part === "onTheWay");
  // Flights only: an overnight train is not "on the plane".
  const flying = [...new Set(overnight.filter((j) => j.kind === "flight").flatMap((j) => j.who))];
  const away = new Set(overnight.flatMap((j) => j.who));
  const everyone = rosterNames();
  const staying = everyone.filter((n) => !away.has(n));
  return flying.length && flying.length < everyone.length ? { flying, staying } : undefined;
}

/** Whether a journey end is left to the airport table, for its zone or for where it is: the family pages load it only then. */
export function needsFamilyAirports(data: ContentBundle): boolean {
  let asked = false;
  const table: AirportLookup = () => {
    asked = true;
    return undefined;
  };
  planLegs(data, table);
  legPlaces(data, table);
  return asked;
}

function nextOf(e: PlanEvent | undefined): NextUp | undefined {
  return e && { at: e.at, zone: e.zone, ...(e.place ? { place: e.place } : {}), title: e.title, ...(e.word ? { word: e.word } : {}) };
}

function statusFor(person: string, events: PlanEvent[], legs: Leg[], now: number): Omit<Party, "who"> {
  const leg = legs.find((l) => l.who.includes(person) && l.from <= now && now < l.to);
  if (leg) return { status: "moving", leg, next: { at: leg.to, zone: leg.toZone, ...(leg.toZone === tripSettings().timeZone ? {} : { place: leg.toCity }), arriveCity: leg.toCity } };
  const mine = events.filter((e) => e.who.includes(person));
  const next = mine.find((e) => e.at > now);
  const last = mine.filter((e) => e.at <= now).at(-1);
  if (!last) return { status: "before", next: nextOf(next) };
  if (!next) return { status: "after" };
  const lastOfDay = next.day !== last.day;
  if (lastOfDay && now - last.at > LAST_STOP_MS) return { status: "hotel", day: last.day, next: nextOf(next) };
  return { status: "stop", title: last.title, next: nextOf(next) };
}

/** Where the plan has each party now; people in the same situation share a card. */
export function whereNow(data: ContentBundle, now: number, airports?: AirportLookup): Party[] {
  const events = planEvents(data, airports);
  const legs = planLegs(data, airports);
  const parties = new Map<string, Party>();
  const everyone = rosterNames();
  // Someone the plan has no journey to the trip's first place for is there once the trip has begun: nothing says they travel there.
  const first = data.days.map((d) => citySlug(d.city)).find((c) => c && c !== "transit");
  const begun = tripToday(now) >= tripSettings().dates.start;
  const journeys = (person: string) => data.transport.some((l) => citySlug(l.to_city) === first && people(l.travelers, everyone).includes(person));
  for (const person of everyone) {
    const found = statusFor(person, events, legs, now);
    const s: Omit<Party, "who"> = found.status === "before" && begun && first && !journeys(person) ? { ...found, status: "here", place: first } : found;
    const key = JSON.stringify([s.status, s.place, s.title, s.day, s.next?.at, s.next?.title, s.leg?.from]);
    const party = parties.get(key);
    if (party) party.who.push(person);
    else parties.set(key, { who: [person], ...s });
  }
  return [...parties.values()];
}

export const viewerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Hours `zone` is ahead of UTC at this moment. */
export function zoneOffset(at: number, zone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(at / 60_000) * 60_000) / 3_600_000;
}

export { clockTime } from "./time-format";
export const zonedDate = (at: number, zone: string, locale: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: zone, ...opts }).format(at);

/** A day's stops as events: the one place the family pages pick them out (a stop-edits overlay plugs in here). */
export const stopsOn = (events: PlanEvent[], date: string): PlanEvent[] => events.filter((e) => e.day === date);

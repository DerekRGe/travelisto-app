/**
 * Where we sleep, which places we visit and in what order, read from the day files: the one source for nights,
 * the order of the route and its legs. Every surface that shows "Porto · 2 nights", numbers the cities or draws
 * the route between them uses this (src/lib/items.ts buildCities and tripRouteOf), and the build fails when
 * data/destinations.csv (`order`, `arrive`, `depart`, `nights`) disagrees with it (scripts/date-checks.ts).
 *
 * The rules, for a city slug:
 *   nights  how many day files have an `overnight` hotel in that city (a city can be slept in twice, apart)
 *   stays   each unbroken run of those nights: check in on the first night, check out the morning after the last
 *   order   the order the cities are first visited: each day's stops in their order (via their `ref`/`refs` rows'
 *           cities; transport legs don't count), then the night's hotel, then the day's `city`
 *   arrive  the first day the city is visited
 *   depart  the later of the morning after the last night and the last day visited; none for a single-day visit
 *   legs    each pair of cities visited one after the other (both directions count once), in the order first travelled
 *   steps   the path with the day each city is reached: the journey in travel order, an out-and-back included
 *
 * For the whole-trip maps: sleepStops() numbers the cities we sleep in (in the order of their first night, a city slept
 * in twice is one stop), passedThrough() lists every other place once, and journeyLegs() turns the steps into drives
 * and flights.
 *
 * Each day's `overnight` here is the night as src/shared/nights.ts resolves it (withNights): the app and the build pass
 * the resolved days, so the route counts the same nights the pages show.
 *
 * Pure: the app, the build checks and the tests share it.
 */

export interface StayStop {
  ref?: string;
  refs?: readonly string[];
}

export interface StayDay {
  date: string;
  /** The day's city slug ("transit" for none). */
  city?: string;
  /** The night's hotel id ("in-flight" or none: no night on the ground). */
  overnight?: string;
  stops?: readonly StayStop[];
}

/** One unbroken run of nights in one city. */
export interface Stay {
  city: string;
  checkIn: string;
  checkOut: string;
  nights: number;
}

export interface CityVisit {
  city: string;
  /** 1-based, in the order the city is first visited. */
  order: number;
  arrive: string;
  /** None for a city visited on one day only, without a night. */
  depart?: string;
  nights: number;
  stays: Stay[];
  /** Every day the city is visited (a stop, the night's hotel or the day's city), in order. */
  dates: string[];
}

export interface TripRoute {
  /** Cities in the order first visited. */
  visits: CityVisit[];
  /** Every stay in date order (a city slept in twice, apart, has two). */
  stays: Stay[];
  /** The cities one after the other as the days visit them (no immediate repeats). */
  path: string[];
  /** Unique pairs of cities travelled between, in the order first travelled. */
  legs: [string, string][];
  /** `path` with the day each city is reached. */
  steps: JourneyStep[];
}

export interface JourneyStep {
  city: string;
  date: string;
}

/** "Westfield" / "Lake Sintra" / "lisbon" -> "westfield" / "lake-sintra" / "lisbon" (the same as src/lib/items.ts citySlug). */
export function slugOfCity(name: string | undefined): string {
  return (name ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

const nextDate = (iso: string): string => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};

/**
 * The route from the day files. `cityOf(id)` is the city (any spelling) of a data row (hotel, restaurant, sight,
 * place…), undefined for a transport leg or an unknown id. `known(slug)` limits the result to the trip's cities
 * (the destination rows); without it every city a stop mentions counts.
 */
export function tripRoute(days: readonly StayDay[], cityOf: (id: string) => string | undefined, known?: (slug: string) => boolean): TripRoute {
  const keep = (name: string | undefined): string | undefined => {
    const s = slugOfCity(name);
    return s && s !== "transit" && (!known || known(s)) ? s : undefined;
  };
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const dates = new Map<string, string[]>();
  const nightsOf = new Map<string, string[]>();
  const path: string[] = [];
  const steps: JourneyStep[] = [];
  const visit = (city: string | undefined, date: string) => {
    if (!city) return;
    const list = dates.get(city) ?? [];
    if (list.at(-1) !== date) list.push(date);
    dates.set(city, list);
    if (path.at(-1) !== city) {
      path.push(city);
      steps.push({ city, date });
    }
  };

  for (const d of sorted) {
    for (const s of d.stops ?? []) for (const id of [s.ref, ...(s.refs ?? [])]) if (id) visit(keep(cityOf(id)), d.date);
    const night = d.overnight && d.overnight !== "in-flight" ? keep(cityOf(d.overnight)) : undefined;
    if (night) {
      visit(night, d.date);
      nightsOf.set(night, [...(nightsOf.get(night) ?? []), d.date]);
    }
    // The day's own city, when no stop or hotel has placed it (a day with only travel, or stops without refs).
    if (!dates.get(keep(d.city) ?? "")?.includes(d.date)) visit(keep(d.city), d.date);
  }

  const stays: Stay[] = [];
  for (const d of sorted) {
    const night = d.overnight && d.overnight !== "in-flight" ? keep(cityOf(d.overnight)) : undefined;
    if (!night) continue;
    const last = stays.at(-1);
    if (last && last.city === night && last.checkOut === d.date) {
      last.checkOut = nextDate(d.date);
      last.nights++;
    } else stays.push({ city: night, checkIn: d.date, checkOut: nextDate(d.date), nights: 1 });
  }

  const firstSeen = [...new Set(path)];
  const visits = firstSeen.map((city, i): CityVisit => {
    const seen = dates.get(city) ?? [];
    const own = stays.filter((s) => s.city === city);
    const lastNightOut = own.at(-1)?.checkOut;
    const lastDay = seen.at(-1)!;
    const end = lastNightOut && lastNightOut > lastDay ? lastNightOut : lastDay;
    return {
      city,
      order: i + 1,
      arrive: seen[0],
      ...(end !== seen[0] ? { depart: end } : {}),
      nights: (nightsOf.get(city) ?? []).length,
      stays: own,
      dates: seen,
    };
  });

  const legs: [string, string][] = [];
  const pairs = new Set<string>();
  for (let i = 1; i < path.length; i++) {
    const key = [path[i - 1], path[i]].sort().join("|");
    if (pairs.has(key)) continue;
    pairs.add(key);
    legs.push([path[i - 1], path[i]]);
  }
  return { visits, stays, path, legs, steps };
}

/** A city we sleep in, numbered by its first night. */
export interface SleepStop {
  city: string;
  /** 1-based, in the order of the first night there. */
  number: number;
  nights: number;
  stays: Stay[];
}

/** The cities we sleep in, numbered in the order of their first night: a city slept in twice, apart, is one stop. */
export function sleepStops(route: TripRoute): SleepStop[] {
  const out: SleepStop[] = [];
  for (const s of route.stays) {
    const seen = out.find((x) => x.city === s.city);
    if (seen) {
      seen.stays.push(s);
      seen.nights += s.nights;
    } else out.push({ city: s.city, number: out.length + 1, nights: s.nights, stays: [s] });
  }
  return out;
}

/** The places we pass through or visit without sleeping there, each once, in the order first reached. */
export function passedThrough(route: TripRoute): CityVisit[] {
  return route.visits.filter((v) => v.nights === 0);
}

/** A flight on the plan: which day, from and to which city (slugs). */
export interface JourneyFlight {
  date: string;
  from: string;
  to: string;
}

export interface JourneyLeg {
  from: string;
  to: string;
  /** The day the leg reaches `to`. */
  date: string;
  mode: "drive" | "flight";
}

/**
 * The journey as legs in travel order, every one (an out-and-back is two legs: the map draws one continuous line).
 * A step taken on a day with a flight out of its city is that flight; when the flight lands somewhere else (Midhaven
 * for Stonebridge), the leg is the flight there and a drive on.
 */
export function journeyLegs(route: TripRoute, flights: readonly JourneyFlight[] = []): JourneyLeg[] {
  const out: JourneyLeg[] = [];
  for (let i = 1; i < route.steps.length; i++) {
    const from = route.steps[i - 1].city;
    const { city: to, date } = route.steps[i];
    const flight = flights.find((f) => f.date === date && f.from === from) ?? flights.find((f) => f.date === date && f.to === to);
    if (!flight) {
      out.push({ from, to, date, mode: "drive" });
      continue;
    }
    if (flight.from !== from) out.push({ from, to: flight.from, date, mode: "drive" });
    out.push({ from: flight.from, to: flight.to, date, mode: "flight" });
    if (flight.to !== to) out.push({ from: flight.to, to, date, mode: "drive" });
  }
  return out;
}

/** A destination row's `order`, `arrive`, `depart` and `nights` against the day files: one message per field that differs. */
export function destinationDrift(
  row: { id?: string; order?: string | number | null; arrive?: string | null; depart?: string | null; nights?: string | number | null },
  visit: CityVisit | undefined,
): string[] {
  if (!visit) return [];
  const out: string[] = [];
  const str = (v: unknown) => (v == null ? "" : String(v).trim());
  const num = (v: unknown) => (str(v) === "" ? 0 : Number(str(v)));
  const expect = { order: String(visit.order), arrive: visit.arrive, depart: visit.depart ?? "", nights: visit.nights ? String(visit.nights) : "" };
  if (num(row.order) !== visit.order) out.push(`order is ${str(row.order) || "empty"}, the day files visit it ${ordinal(visit.order)}: set order=${expect.order}`);
  if (str(row.arrive) !== expect.arrive) out.push(`arrive is ${str(row.arrive) || "empty"}, the day files first visit it on ${expect.arrive}: set arrive=${expect.arrive}`);
  if (str(row.depart) !== expect.depart)
    out.push(
      `depart is ${str(row.depart) || "empty"}, the day files say ${expect.depart || "empty (one day, no night)"}: set depart=${expect.depart}`,
    );
  if (num(row.nights) !== visit.nights)
    out.push(
      `nights is ${str(row.nights) || "empty"}, the day files sleep there ${visit.nights} night${visit.nights === 1 ? "" : "s"}${
        visit.stays.length > 1 ? ` (${visit.stays.map((s) => `${s.checkIn} → ${s.checkOut}`).join(", ")})` : ""
      }: set nights=${expect.nights}`,
    );
  return out;
}

const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;

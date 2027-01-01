/**
 * A trip's settings: its name, dates, who is going, the local currency and time zone, the map start, the
 * language list and the group-rule defaults. They are data, one record per trip (the `trips` table in D1,
 * `trip.json` at the root of a plan folder), never constants in the code: one build serves many trips.
 *
 * Read them only through `tripSettings()`, and only when you need them (inside a function, or a memo keyed by the
 * trip), never at module scope. A module-scope read would capture whichever trip was current when the module
 * loaded, which in the Worker is the first trip it served.
 *
 * Who supplies the current trip depends on the runtime:
 *  - the browser has one trip per page load: `installTripSettings()` is called once at boot (src/boot.ts), before
 *    anything that reads them is imported;
 *  - the Worker serves many trips at once: worker/trip-context.ts runs each request, cron tick and email inside
 *    an AsyncLocalStorage scope and registers `setScopedSettings()` so this function reads that scope;
 *  - Node (tests, the content build, scripts): `installTripSettings()` once, from the fixture or a plan's trip.json
 *    (src/test/trip-settings.ts, scripts/content-root.ts).
 *
 * Sign-in identity is not here: a member's account and display name are in the shared database (trip_members), and /api/me
 * is what the app trusts. Who is ON the trip (how many a per-person price is for, who a split names) is the roster the server sends there
 * (src/lib/roster.ts), never a setting. The deployment-wide help page address is not a trip fact: it is the Worker's
 * HELP_URL variable (worker/env.ts). The app's own address is the request's own origin.
 */
import { PageWordsSchema } from "./page-words";
import { z } from "zod";
import { symbolFor } from "./currencies";
import { LANGS } from "./languages";

// This is the first module of the app that builds a zod schema (the browser parses the trip's settings before it
// loads anything else), so this is where zod's mode is chosen: it reads the mode as each object schema is created.
// The page's CSP forbids eval. Zod compiles its object parsers with `new Function` when it can and probes for that,
// which the browser reports as a CSP violation even though zod catches it. A Worker cannot eval either.
z.config({ jitless: true });

/** An ISO 4217 code ("XAB"). Which ones a trip offers to enter is `enterableCurrencies()`. */
export type CurrencyCode = string;
/** An ISO 4217 currency code: three upper-case letters. */
export const currencyCode = z.string().regex(/^[A-Z]{3}$/, "currency");
/** At most this many currencies on one trip: enough for every traveler's home and every country on a long route. */
export const MAX_TRIP_CURRENCIES = 12;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "an ISO date (YYYY-MM-DD)");
const isoDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/, "an ISO date and time with an offset");
const text = z.string().trim().min(1).max(120);

export const TripSettingsSchema = z
  .object({
    /** The trip's name, as the app's header, page titles and install prompt show it. */
    name: text,
    /** Short form for tight spots (home-screen icon label, tab titles). */
    shortName: text,
    /** The country, for sentences like "Prices in Portugal". */
    country: text,
    /** Prefix for this trip's browser storage keys. Browser storage is per address already; this keeps one trip's keys readable. */
    storagePrefix: z.string().regex(/^[a-z0-9]{2,12}$/, "2 to 12 lower-case letters or digits"),
    /** First and last trip day; the earliest and latest day any plan may use. */
    dates: z.object({ start: isoDate, end: isoDate, windowStart: isoDate, windowEnd: isoDate }),
    /** IANA time zone of the trip's calendar ("today" on the trip, booking cutoffs). */
    timeZone: z.string().refine((tz) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, "an IANA time zone"),
    money: z.object({
      /** The currency prices are kept in (repo estimates, locked amounts, budget totals). */
      localCurrency: currencyCode,
      /** Its symbol in the app: "NZ$120". */
      localSymbol: z.string().min(1).max(6),
      /** What prices show in until someone picks another currency in Settings. */
      defaultDisplayCurrency: currencyCode,
      /**
       * The trip's currencies (roadmap D.3): prices can be shown and amounts entered in each. Set when the trip is made (its
       * travelers' home currencies and its destinations'), and any traveler can add one (POST /api/trip/currencies). The
       * trip's own currency is always one of them, whether listed or not. Left out: the trip's own currency only.
       */
      currencies: z.array(currencyCode).max(MAX_TRIP_CURRENCIES).refine((l) => new Set(l).size === l.length, "each currency once").optional(),
      /** The budget's target per person, in one of the trip's currencies. Left out: the budget shows no target. */
      target: z.object({ amount: z.number().positive().max(10_000_000), currency: currencyCode }).strict().optional(),
    }),
    map: z.object({
      /** Directions app: "google" (most countries) or "amap" (a country that blocks Google, where Google is blocked). */
      app: z.enum(["google", "amap"]),
      /** Where the map opens before it has pins ([lng, lat], zoom). */
      home: z.object({ center: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]), zoom: z.number().min(0).max(22) }),
      /** The box the transport map keeps legs inside. */
      countryBounds: z.object({ south: z.number(), north: z.number(), west: z.number(), east: z.number() }),
    }),
    /**
     * When places have names in a local script (name_local, address_local): its language tag and the line a driver
     * card shows above them. null: names are in English, no driver card. `pageWords`, optional: a word in that script
     * beside a page's title, by page (src/shared/page-words.ts).
     */
    localScript: z.object({ lang: z.string().min(2), driverPhrase: z.string().min(1), pageWords: PageWordsSchema.optional() }).nullable(),
    /** The trip's towns for the live and typical weather, by the slug day files use in `city:`. WGS-84. */
    weatherCities: z.array(z.object({ city: z.string().min(1), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) })),
    /**
     * Typical weather per town for days the live forecast does not reach: town slug (as in `weatherCities`) → "MM-DD"
     * → [typical high, typical low, cold night, warm afternoon, rain days %], in degrees C. Optional: a trip with none
     * shows only the live forecast. The numbers are the trip's own data (src/shared/climate.ts reads them).
     */
    climate: z.record(z.string(), z.record(z.string().regex(/^\d{2}-\d{2}$/), z.tuple([z.number(), z.number(), z.number(), z.number(), z.number().min(0).max(100)]))).optional(),
    /**
     * The time zone of a place a leg leaves from or reaches when it is not the trip's own (town slug -> IANA zone): a
     * flight's departure time is local to where it leaves from. Optional: every place is in the trip's zone.
     */
    cityZones: z
      .record(
        z.string().min(1),
        z.string().refine((tz) => {
          try {
            new Intl.DateTimeFormat("en", { timeZone: tz });
            return true;
          } catch {
            return false;
          }
        }, "an IANA time zone"),
      )
      .optional(),
    /** Airport names by IATA code, for the flights' stop lists ("MEL" -> "Faraway"). Optional: a code with no name shows alone. */
    airports: z.record(z.string().regex(/^[A-Z0-9]{3}$/), z.string().min(1).max(60)).optional(),
    /** Interface languages offered (src/i18n). English is the source. One language hides the switch. */
    languages: z.array(z.enum(LANGS)).min(1),
    /**
     * Whether a follower a traveler adds needs a second traveler's approval before they are invited ("second-traveler", the
     * default) or is invited at once ("none"). An owner's own additions never need approval.
     */
    followerApproval: z.enum(["second-traveler", "none"]).optional(),
    /**
     * Unavailable hours (issue 73, decided 2026-12-09): whether the trip's travelers mark the hours they can't join, such as work.
     * Off unless true: asked when the trip is made (src/shared/trip-setup.ts), and an owner turns it on or off in Settings, This trip
     * (PATCH /api/trip/settings). Off, the app offers no way in, the Worker refuses writes and the state carries none; the stored
     * hours are kept, and come back when it is turned on again.
     */
    unavailableHours: z.boolean().optional(),
    /**
     * An owner turned the assistant off for this trip (roadmap G.11): off means for this trip what `ASSISTANT=none` means for a
     * copy (worker/assistant.ts `tripAssistant`). Stored only when off, so a trip that never chose and one turned back on read the
     * same. Changed only by an owner (PATCH /api/trip/settings), never by a platform admin's route.
     */
    assistantOff: z.boolean().optional(),
    /** The group rules' defaults; the group changes them in the app (D1 `meta` key `group_rules`), and every reader uses the stored value. */
    groupRules: z.object({
      /** How a proposal passes once its window closes (src/shared/proposals.ts): "no-objection", "majority" or "everyone". */
      proposalPassRule: z.enum(["no-objection", "majority", "everyone"]),
      /** Who can change a day's stops straight away (src/shared/stop-edits.ts): "near" (today and tomorrow) or "any" day from today. */
      stopEditScope: z.enum(["near", "any"]),
      /** Who can change a trip day once the last one has passed: "locked" (nobody) or "admin". */
      afterTripEdits: z.enum(["locked", "admin"]),
      /** The moment the current proposal rule took effect: proposals published before it keep the old rule. A record once deployed. */
      postTripRuleFrom: isoDateTime,
    }),
  })
  .refine((s) => s.dates.windowStart <= s.dates.start && s.dates.start <= s.dates.end && s.dates.end <= s.dates.windowEnd, {
    message: "dates must satisfy windowStart <= start <= end <= windowEnd",
    path: ["dates"],
  });

export type TripSettings = z.infer<typeof TripSettingsSchema>;

/** Parse and check a settings record (a `trips.settings` column, a trip.json, a Worker payload). Throws a readable error. */
export function parseTripSettings(input: unknown): TripSettings {
  const r = TripSettingsSchema.safeParse(input);
  if (!r.success) throw new Error(`Invalid trip settings: ${r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  return r.data;
}

/**
 * The installed trip lives on globalThis, not in this module: a test that resets the module registry
 * (vi.resetModules) and imports the app again must find the same trip, as a second import of the bundle would not occur in a page.
 */
const SLOT = Symbol.for("trip-planner.installed-settings");
const slot = globalThis as unknown as Record<symbol, TripSettings | null | undefined>;
let scoped: (() => TripSettings | undefined) | null = null;

/** Browser boot, Node tests and scripts: the one trip of this process. Replaces any earlier one. */
export function installTripSettings(settings: TripSettings | null): void {
  slot[SLOT] = settings;
}

/** The Worker registers how to find the current request's trip (worker/trip-context.ts). */
export function setScopedSettings(read: (() => TripSettings | undefined) | null): void {
  scoped = read;
}

/** The current trip's settings. Throws if none has been supplied: a read before boot, or outside a request. */
/** True when a trip is in scope. Code that also runs outside any trip (logging in a trip database, a request for an unknown hostname) asks first. */
export function hasTripSettings(): boolean {
  return Boolean(scoped?.() ?? slot[SLOT]);
}

export function tripSettings(): TripSettings {
  const s = scoped?.() ?? slot[SLOT];
  if (!s) throw new Error("Trip settings are not set. In the browser they are installed at boot (src/boot.ts); in the Worker, inside a request (worker/trip-context.ts); in tests, by src/test/trip-settings.ts.");
  return s;
}

/**
 * Something built from the current trip's settings once per trip, for a value that is costly to build or must be
 * the same object each time (a RegExp, a formatter). Call the returned function where you need it; never call it,
 * or `tripSettings()`, at module scope. Keyed by the settings object, so a trip whose settings change gets a new one.
 */
export function perTrip<T>(build: (settings: TripSettings) => T): () => T {
  const built = new WeakMap<TripSettings, T>();
  return () => {
    const s = tripSettings();
    if (!built.has(s)) built.set(s, build(s));
    return built.get(s) as T;
  };
}

/**
 * The trip's currencies (roadmap D.3), from its settings: the list as stored, with the trip's own currency added when the list
 * leaves it out (a trip with no list has its own currency only). Never a constant: one build serves many trips.
 */
export function tripCurrencies(s: TripSettings = tripSettings()): CurrencyCode[] {
  const list = s.money.currencies ?? [];
  return list.includes(s.money.localCurrency) ? [...list] : [s.money.localCurrency, ...list];
}

/** Currencies a person can enter an amount in: the local one first, then the trip's others, once each. */
export function enterableCurrencies(): CurrencyCode[] {
  const local = tripSettings().money.localCurrency;
  return [local, ...tripCurrencies().filter((c) => c !== local)];
}

/**
 * The currency a card charge is offered in first, for an amount in `paidIn`: one of the trip's other currencies (never its own,
 * which the amount converts to anyway), not the one it was paid in. The trip's own when it has no other.
 */
export function cardCurrency(paidIn?: string | null): CurrencyCode {
  const local = tripSettings().money.localCurrency;
  const others = tripCurrencies().filter((c) => c !== local);
  return others.find((c) => c !== paidIn) ?? others[0] ?? local;
}

/** The symbol the app writes before an amount in `code`: the trip's own symbol for its local currency, else the shared one (src/shared/currencies.ts). */
export function currencySymbol(code: string): string {
  const { localCurrency, localSymbol } = tripSettings().money;
  return code === localCurrency ? localSymbol : symbolFor(code);
}

/**
 * A request field holding a currency the current trip offers. Safe at module scope: the check reads the trip's
 * settings only when a value is parsed, inside a request.
 */
export const enterableCurrencyField = currencyCode.refine((c) => enterableCurrencies().includes(c), "currency not offered for this trip");

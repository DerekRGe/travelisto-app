/**
 * The setup form of a new trip (roadmap 4.1): what the form sends, the checks both the form and the Worker run on it, the
 * settings record built from it, and the answers kept for the first outline.
 *
 * Nothing here names a trip, a place, a currency or a language of one trip: they are the person's answers. The Worker builds the
 * trip from this and nothing else (worker/trip-create.ts). Messages are short codes, not sentences: the form shows words from
 * its catalogue (src/i18n/*\/newtrip.ts), in the page's language.
 */
import { z } from "zod";
import { LANGS } from "./api";
import { dropHidden, travelersOf } from "./profile-conditions";
import { isContrastIssue, ThemeSchema, type Theme } from "./theme";
import { BUDGETS, countryCode, PACES, TripProfileFieldsSchema, type Budget, type Pace, type TripProfile, type TripProfileFields } from "./trip-profile";
import { countryCurrency, symbolFor } from "./currencies";
import { currencyCode, MAX_TRIP_CURRENCIES, parseTripSettings, type TripSettings } from "./trip-settings";
import { ResourceLinkSchema, SETUP_LINKS_MAX } from "./trip-resources";

/** A gallery key: lower-case letters, digits and hyphens. */
export const THEME_KEY = /^[a-z0-9][a-z0-9-]{0,62}$/;

// ---------- the address ----------
export const ADDRESS_MIN = 3;
export const ADDRESS_MAX = 40;

/** How a label fails, or null when it is well formed (reserved and taken are the Worker's to say: worker/trip-address.ts). */
export type AddressProblem = "too_short" | "too_long" | "characters" | "hyphen_edge" | "double_hyphen";

/** Lower case and no surrounding spaces: how a typed label is read. */
export const normalLabel = (s: string) => s.trim().toLowerCase();

/** Checks a typed label: 3 to 40 lower-case letters, digits and single hyphens, none at either end. */
export function addressProblem(raw: string): AddressProblem | null {
  const s = normalLabel(raw);
  if (!/^[a-z0-9-]*$/.test(s)) return "characters";
  if (s.length < ADDRESS_MIN) return "too_short";
  if (s.length > ADDRESS_MAX) return "too_long";
  if (s.startsWith("-") || s.endsWith("-")) return "hyphen_edge";
  // Two hyphens in a row are how an internationalised name starts ("xn--"); a plain label never needs them.
  if (s.includes("--")) return "double_hyphen";
  return null;
}

// ---------- the answers ----------
export { BUDGETS, PACES, type Budget, type Pace };
export const SETUP_ROLES = ["owner", "traveler", "follower"] as const;

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "date")
  .refine((v) => {
    const t = Date.parse(`${v}T00:00:00.000Z`);
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
  }, "date");

const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const day = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / day);
export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * day).toISOString().slice(0, 10);

const shortText = (max: number) => z.string().trim().min(1, "required").max(max, "too_long");
/** A person's name on the trip: the same rule as an invitation (no control characters, no angle brackets). */
const personName = shortText(60).regex(/^[^\p{Cc}<>@]+$/u, "characters");
const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "email")
  .regex(/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i, "email");

/** Passport nationalities of one person, as ISO country codes: up to three, each once. */
const nationalities = z
  .array(countryCode)
  .max(3, "too_many")
  .default([])
  .refine((l) => new Set(l).size === l.length, "duplicate");

/** The profile's parts the setup form asks for besides the pace, budget, notes, dates and people it already asks. */
const SetupProfileSchema = TripProfileFieldsSchema.omit({ dateWindow: true, passports: true });

const When = z.discriminatedUnion("kind", [
  z
    .object({ kind: z.literal("dates"), start: isoDate, end: isoDate })
    .strict()
    .superRefine((w, ctx) => {
      if (w.end < w.start) ctx.addIssue({ code: "custom", path: ["end"], message: "end_before_start" });
      else if (daysBetween(w.start, w.end) > 365) ctx.addIssue({ code: "custom", path: ["end"], message: "too_long_a_trip" });
    }),
  z
    .object({ kind: z.literal("unsure"), windowStart: isoDate, windowEnd: isoDate })
    .strict()
    .superRefine((w, ctx) => {
      if (w.windowEnd < w.windowStart) ctx.addIssue({ code: "custom", path: ["windowEnd"], message: "end_before_start" });
      else if (daysBetween(w.windowStart, w.windowEnd) > 730) ctx.addIssue({ code: "custom", path: ["windowEnd"], message: "too_long_a_trip" });
    }),
]);

export const TripSetupSchema = z
  .object({
    /** The trip's name, as people see it, and a short form for tight spots (left out: derived from the name). */
    name: shortText(80),
    shortName: z.string().trim().max(24, "too_long").optional(),
    /** The address: the label in front of the deployment's domain (the Worker adds the rest). */
    address: z.string().transform(normalLabel),
    where: z.object({ country: shortText(80), places: z.array(shortText(60)).max(10, "too_many").default([]) }).strict(),
    when: When,
    timeZone: z.string().refine(validZone, "time_zone"),
    currency: currencyCode,
    /**
     * The trip's currencies the creator confirmed (roadmap D.3): the form proposes each traveler's home currency and the
     * currency of where the trip goes (`proposedCurrencies`). The trip's own currency is added when left out. Left out or empty:
     * the proposal itself.
     */
    currencies: z
      .array(currencyCode)
      .max(MAX_TRIP_CURRENCIES, "too_many")
      .refine((l) => new Set(l).size === l.length, "duplicate")
      .default([]),
    languages: z
      .array(z.enum(LANGS))
      .min(1, "required")
      .refine((l) => new Set(l).size === l.length, "duplicate"),
    people: z
      .array(z.object({ email, name: personName, role: z.enum(SETUP_ROLES).default("traveler"), nationalities }).strict())
      .max(20, "too_many")
      .default([]),
    pace: z.enum(PACES, "required"),
    budget: z.enum(BUDGETS, "required"),
    notes: z.string().trim().max(1000, "too_long").optional(),
    /** The creator's own passport nationalities (entry rules), as each invited person's are on their row. Never a passport number. */
    ownerNationalities: nationalities,
    /**
     * The rest of the trip's profile (roadmap 5.5, src/shared/trip-profile.ts): essentials, interests, style, constraints and the "big
     * change" amount. The pace, the budget and the notes above are the profile's too; the dates and the nationalities make its date
     * window and passports.
     */
    profile: SetupProfileSchema.prefault({}),
    /** Links given to the trip at once (roadmap 5.6): video playlists, blogs. Files follow the trip's creation, one upload each. */
    resources: z.array(ResourceLinkSchema).max(SETUP_LINKS_MAX, "too_many").default([]),
    /**
     * A gallery look's key, or a whole theme the person made in the picker (roadmap 4.2: checked with the shared theme schema, contrast
     * included, below). Left out or null, the trip starts in the plain default look.
     */
    /**
     * Whether anyone will have hours they can't join, such as work (issue 73): turns the trip's unavailable hours on
     * (TripSettings.unavailableHours). Left out: off. The owner can change it later in Settings, This trip.
     */
    unavailableHours: z.boolean().default(false),
    /** The assistant turned off for this trip (TripSettings.assistantOff, roadmap G.11). Left out: on, where the host has one. */
    assistantOff: z.boolean().default(false),
    theme: z.custom<string | Theme | null | undefined>((v) => v === undefined || v === null || typeof v === "string" || (typeof v === "object" && !Array.isArray(v)), "theme").optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const look = v.theme;
    if (typeof look === "string" && !THEME_KEY.test(look)) ctx.addIssue({ code: "custom", path: ["theme"], message: "theme" });
    else if (look && typeof look === "object") {
      const r = ThemeSchema.safeParse(look);
      if (!r.success) for (const i of r.error.issues) ctx.addIssue({ code: "custom", path: ["theme", ...i.path], message: isContrastIssue(i) ? "contrast" : "invalid" });
    }
    const p = addressProblem(v.address);
    if (p) ctx.addIssue({ code: "custom", path: ["address"], message: p });
    const seenEmail = new Map<string, number>();
    const seenName = new Map<string, number>();
    v.people.forEach((person, i) => {
      if (seenEmail.has(person.email)) ctx.addIssue({ code: "custom", path: ["people", i, "email"], message: "duplicate" });
      seenEmail.set(person.email, i);
      const key = person.name.toLowerCase();
      if (seenName.has(key)) ctx.addIssue({ code: "custom", path: ["people", i, "name"], message: "duplicate" });
      seenName.set(key, i);
    });
  });

export type TripSetup = z.infer<typeof TripSetupSchema>;
export type TripSetupInput = z.input<typeof TripSetupSchema>;

/** The field errors of a refused form, as `{ "people.0.email": "email" }`: the first code for each field. */
export function setupFieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of error.issues) {
    const key = i.path.join(".") || "form";
    // Our own messages are lower-case codes ("email", "too_long"); anything else is the library's sentence, so its kind is used instead.
    out[key] ??= /^[a-z_]+$/.test(i.message) ? i.message : i.code;
  }
  return out;
}

// ---------- the settings record ----------
/** A short form of a name for tight spots: the name itself when it fits, else its first words that do. */
export function shortNameOf(name: string, max = 24): string {
  const n = name.trim();
  if (n.length <= max) return n;
  const words = n.split(/\s+/);
  let out = "";
  for (const w of words) {
    if (`${out} ${w}`.trim().length > max) break;
    out = `${out} ${w}`.trim();
  }
  return out || n.slice(0, max).trim();
}

/** The prefix of the trip's browser storage keys: 2 to 12 lower-case letters or digits, from its address. */
export const storagePrefixOf = (label: string): string => {
  const p = label.replace(/[^a-z0-9]/g, "").slice(0, 12);
  return p.length >= 2 ? p : "trip";
};

/** The symbol a new trip writes before its prices (src/shared/currencies.ts), at most six characters, else the code. */
export function symbolOf(code: string): string {
  const sym = symbolFor(code);
  return sym.length <= 6 ? sym : code;
}

/** Who a home currency is proposed for: the creator and everyone invited to travel (a follower does not travel). */
type Proposer = { currency: string; ownerNationalities: readonly string[]; people: readonly { role?: string; nationalities?: readonly string[] }[] };

/**
 * The currencies the form proposes for a new trip (roadmap D.3), in order: the trip's own currency (where it goes), then each
 * traveler's home currency from their passport's country (the creator's first), each once. The creator confirms the list, takes
 * any off and adds others; a traveler can add one later in the app.
 */
export function proposedCurrencies(p: Proposer): string[] {
  const homes = [p.ownerNationalities, ...p.people.filter((x) => (x.role ?? "traveler") !== "follower").map((x) => x.nationalities ?? [])]
    .flatMap((list) => list.map((c) => countryCurrency(c)))
    .filter((c): c is string => Boolean(c));
  return [...new Set([p.currency, ...homes])].slice(0, MAX_TRIP_CURRENCIES);
}

/** The new trip's list: what the creator confirmed (the proposal when nothing was sent), the trip's own currency first. */
export function setupCurrencies(setup: Proposer & { currencies: readonly string[] }): string[] {
  const chosen = setup.currencies.length ? setup.currencies : proposedCurrencies(setup);
  return [...new Set([setup.currency, ...chosen])].slice(0, MAX_TRIP_CURRENCIES);
}

/** The widest map there is: a new trip does not know its country's box or where its map opens until its plan has places. */
const WORLD_BOUNDS = { south: -85, north: 85, west: -180, east: 180 } as const;

/**
 * The trip's settings from the form. What a new trip cannot know yet gets an empty or derived value: no weather towns, no
 * climate numbers, no airports, no other home time zones, the map open on the whole world, directions through Google, and
 * the group's rules at the common defaults (the group changes them in the app). `windowStart`/`windowEnd` are the room the
 * plan may use: a fortnight either side of dates that are fixed, and the window itself when the dates are not.
 */
export function settingsFromSetup(setup: TripSetup, now: Date = new Date()): TripSettings {
  const when = setup.when;
  const dates =
    when.kind === "dates"
      ? { start: when.start, end: when.end, windowStart: addDays(when.start, -14), windowEnd: addDays(when.end, 14) }
      : { start: when.windowStart, end: when.windowEnd, windowStart: when.windowStart, windowEnd: when.windowEnd };
  return parseTripSettings({
    name: setup.name,
    shortName: setup.shortName?.trim() || shortNameOf(setup.name),
    country: setup.where.country,
    storagePrefix: storagePrefixOf(setup.address),
    dates,
    timeZone: setup.timeZone,
    money: { localCurrency: setup.currency, localSymbol: symbolOf(setup.currency), defaultDisplayCurrency: setup.currency, currencies: setupCurrencies(setup) },
    map: { app: "google", home: { center: [0, 20], zoom: 1.5 }, countryBounds: WORLD_BOUNDS },
    localScript: null,
    weatherCities: [],
    languages: setup.languages,
    groupRules: { proposalPassRule: "majority", stopEditScope: "any", afterTripEdits: "admin", postTripRuleFrom: now.toISOString() },
    ...(setup.unavailableHours ? { unavailableHours: true } : {}),
    ...(setup.assistantOff ? { assistantOff: true } : {}),
  });
}

// ---------- what is kept for the first outline ----------
/**
 * The answers kept in the new trip's own database (`meta` key `setup`), for the first outline (roadmap 5). People by name and
 * role only: their addresses are used to invite them and are not kept once they have been invited.
 */
export interface SetupAnswers {
  version: 1;
  createdAt: string;
  name: string;
  where: { country: string; places: string[] };
  when: { kind: "dates"; start: string; end: string } | { kind: "unsure"; windowStart: string; windowEnd: string };
  timeZone: string;
  currency: string;
  languages: string[];
  people: { name: string; role: (typeof SETUP_ROLES)[number] }[];
  pace: Pace;
  budget: Budget;
  notes: string | null;
}

export const answersOf = (setup: TripSetup, now: Date = new Date()): SetupAnswers => ({
  version: 1,
  createdAt: now.toISOString(),
  name: setup.name,
  where: { country: setup.where.country, places: setup.where.places },
  when: setup.when.kind === "dates" ? { kind: "dates", start: setup.when.start, end: setup.when.end } : { kind: "unsure", windowStart: setup.when.windowStart, windowEnd: setup.when.windowEnd },
  timeZone: setup.timeZone,
  currency: setup.currency,
  languages: setup.languages,
  people: setup.people.map((p) => ({ name: p.name, role: p.role })),
  pace: setup.pace,
  budget: setup.budget,
  notes: setup.notes?.trim() ? setup.notes.trim() : null,
});

// ---------- the trip's profile ----------
/**
 * The trip's profile from the form (roadmap 5.5), kept in its own database (`meta` key `profile`). The pace, budget and notes are the
 * form's own answers; the date window is the dates (fixed) or the window (not yet); the passports are the creator's (by account id)
 * and each invited person's (by the name they were invited under, until they join).
 */
export function profileFromSetup(setup: TripSetup, ownerId: string, now: Date = new Date()): TripProfile {
  const p = dropHidden(setup.profile as TripProfileFields, { travelers: travelersOf(setup.people) });
  const passports: TripProfile["passports"] = [
    ...(setup.ownerNationalities.length ? [{ person: ownerId, name: null, nationalities: setup.ownerNationalities }] : []),
    ...setup.people.filter((x) => x.nationalities.length).map((x) => ({ person: null, name: x.name, nationalities: x.nationalities })),
  ];
  return {
    version: 1,
    updatedAt: now.toISOString(),
    updatedBy: ownerId,
    essentials: { ...p.essentials, budget: setup.budget },
    interests: p.interests,
    style: { ...p.style, pace: setup.pace },
    constraints: { ...p.constraints, notes: setup.notes?.trim() ? setup.notes.trim() : p.constraints.notes },
    dateWindow: setup.when.kind === "dates" ? { earliest: setup.when.start, latest: setup.when.end, fixed: true } : { earliest: setup.when.windowStart, latest: setup.when.windowEnd, fixed: false },
    passports,
    bigChange: p.bigChange,
    // The setup form does not ask for sites to search yet: an owner adds them on the Trip profile page once the trip exists.
    sources: p.sources ?? [],
  };
}

// ---------- what the Worker answers ----------
export type AddressStatus = "free" | "taken" | "reserved" | "invalid";
/** GET /api/portal/trips/address/:label. Nothing about who holds a taken address. */
export interface AddressCheck {
  status: AddressStatus;
  /** Which way a label is invalid. */
  problem?: AddressProblem;
  /** The whole address the trip would have, when it is free. */
  hostname?: string;
}

export interface NotInvited {
  name: string;
  reason: "already_member" | "name_taken" | "rate_limited" | "failed";
}

/** POST /api/portal/trips */
export interface CreatedTrip {
  id: string;
  /** The trip's name, as it was made. */
  name: string;
  hostname: string;
  /** Where to open it (the request's own scheme, and the port on this machine). */
  url: string;
  status: "live" | "pending_address";
  /** The people the invitations went to, by name and role. */
  invited: { name: string; role: (typeof SETUP_ROLES)[number]; emailed: boolean }[];
  /** People who could not be invited now, and why; the trip exists either way. */
  notInvited: NotInvited[];
  /** True when this is the trip an earlier request of the same account made at this address. */
  existing: boolean;
  /** The assistant is turned off for the trip as it is stored (roadmap G.11): for an existing trip, what it was made with, not what was just sent. */
  assistantOff: boolean;
  /** Set by the form, not the Worker: how many of the files picked for the trip could not be sent after it was made (roadmap 5.6). */
  filesFailed?: number;
}

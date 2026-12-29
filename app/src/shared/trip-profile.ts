/**
 * The trip's profile (roadmap 5.5): what the old kickoff interview asked, as data every run of the routine reads (5.0's context) and
 * every skill takes its rules from (5.2), instead of text written into a skill. The setup form asks it in four steps (essentials,
 * interests, style, constraints) and the owner changes it later (worker/trip-profile.ts, GET and PUT /api/trip/profile).
 *
 * Stored as JSON in the trip's own database, `meta` key `profile`. A trip made before 5.5 has no profile: every reader takes "absent"
 * as "nothing known yet", never as an error. The setup answers (`meta` key `setup`, src/shared/trip-setup.ts) stay as they were made.
 *
 * Nothing here names a trip, a place, a person, a currency or a language: the lists are generic kinds, the free text is the owner's.
 * People are account ids; someone invited at setup who has not joined yet is held by the name they were invited under until they do.
 * Entry rules depend on a passport's NATIONALITY only: a passport number is never asked for and has no field.
 */
import { z } from "zod";
import { TripSourcesSchema } from "./trip-sources";
import { currencyCode } from "./trip-settings";

export const PROFILE_KEY = "profile";

/** How full the days are, and how much to spend: asked by the setup form, kept in its answers and in the profile. */
export const PACES = ["relaxed", "balanced", "packed"] as const;
export const BUDGETS = ["low", "moderate", "comfortable", "generous"] as const;
export type Pace = (typeof PACES)[number];
export type Budget = (typeof BUDGETS)[number];

/** Generic kinds of interest: none names a destination. The owner adds anything else in `interests.extra`. */
export const INTERESTS = [
  "nature",
  "hiking",
  "beaches",
  "wildlife",
  "food",
  "markets",
  "history",
  "museums",
  "art",
  "architecture",
  "culture",
  "nightlife",
  "shopping",
  "festivals",
  "photography",
  "scenic_drives",
  "adventure",
  "wellness",
  "kids",
] as const;
export const MAX_TOP_INTERESTS = 3;
/** Who drives: nobody (no hired car), one person, or several taking turns. */
export const DRIVING = ["nobody", "one", "shared"] as const;
/** How many places to sleep in: one base, a few, or a new one most nights. */
export const BASES = ["one", "few", "many"] as const;
export const LODGINGS = ["simple", "modest", "comfortable", "upscale"] as const;
/** How the group gets around: its own car, tours, public transport, or a mix. */
export const GETTING_AROUND = ["drive", "tours", "public", "mixed"] as const;
/** How rooms are shared: everyone together, a room per couple or family, a room each, or a mix. */
export const ROOMS = ["together", "per_couple", "per_person", "mixed"] as const;
/** How much walking suits the group. */
export const MOBILITY = ["any", "moderate", "easy", "step_free"] as const;


const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "date")
  .refine((v) => {
    const t = Date.parse(`${v}T00:00:00.000Z`);
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
  }, "date");

/** Free text that may be left empty: trimmed, and an empty answer is null. */
const note = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && !v.trim() ? null : v), z.string().trim().max(max, "too_long").regex(/^[^<>]*$/u, "characters").nullable()).default(null);
/** A list of short answers, each said once (case aside). */
const answers = (max: number, each: number) =>
  z
    .array(z.string().trim().min(1, "required").max(each, "too_long").regex(/^[^\p{Cc}<>]+$/u, "characters"))
    .max(max, "too_many")
    .default([])
    .superRefine((l, ctx) => {
      const seen = new Set<string>();
      l.forEach((v, i) => {
        if (seen.has(v.toLowerCase())) ctx.addIssue({ code: "custom", path: [i], message: "duplicate" });
        seen.add(v.toLowerCase());
      });
    });
const choice = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values, "invalid_value").nullable().default(null);

/** A country as ISO 3166-1 alpha-2 ("PT"): what a passport's nationality is recorded as. */
export const countryCode = z.string().regex(/^[A-Z]{2}$/, "country");

const Essentials = z
  .object({
    /** How many days, when the dates are not fixed yet (with fixed dates the plan's own dates say). */
    lengthDays: z.number().int("whole").min(1, "too_small").max(365, "too_long").nullable().default(null),
    /** Which part of the country, in the owner's words. */
    region: note(120),
    budget: choice(BUDGETS),
    /** Anything about money the choice does not say ("about 3,000 each, flights aside"). */
    budgetNote: note(300),
    departureCities: answers(10, 60),
    driving: choice(DRIVING),
  })
  .strict();

const Interests = z
  .object({
    /** Up to three, from the list, in the order they matter. */
    top: z
      .array(z.enum(INTERESTS, "invalid_value"))
      .max(MAX_TOP_INTERESTS, "too_many")
      .default([])
      .refine((l) => new Set(l).size === l.length, "duplicate"),
    /** Anything the list does not have. */
    extra: note(300),
  })
  .strict();

const Style = z
  .object({
    pace: choice(PACES),
    bases: choice(BASES),
    lodging: choice(LODGINGS),
    gettingAround: choice(GETTING_AROUND),
    rooms: choice(ROOMS),
    note: note(300),
  })
  .strict();

const Constraints = z
  .object({
    mobility: choice(MOBILITY),
    mobilityNote: note(300),
    /** Food restrictions and how much spice: one per line ("no shellfish", "mild only"). */
    food: answers(10, 80),
    mustDos: answers(20, 120),
    hardNos: answers(20, 120),
    /** Anything else (the setup form's old "anything else we should know"). */
    notes: note(1000),
  })
  .strict();

const DateWindow = z
  .object({ earliest: isoDate, latest: isoDate, fixed: z.boolean() })
  .strict()
  .refine((w) => w.latest >= w.earliest, { path: ["latest"], message: "end_before_start" });

/**
 * One traveler's passports, for entry rules. `person` is their account id; someone invited at setup who has not joined yet has no account,
 * and is held by `name` (the name they were invited under) with `person` null.
 */
const Passport = z
  .object({
    person: z.string().trim().min(1).max(100).nullable().default(null),
    name: z.string().trim().max(60, "too_long").regex(/^[^\p{Cc}<>]*$/u, "characters").nullable().default(null),
    nationalities: z
      .array(countryCode)
      .min(1, "required")
      .max(3, "too_many")
      .refine((l) => new Set(l).size === l.length, "duplicate"),
  })
  .strict()
  .refine((p) => Boolean(p.person) || Boolean(p.name), { path: ["name"], message: "required" });

/** What the owner answers: every part may be left empty. */
export const TripProfileFieldsSchema = z
  .object({
    essentials: Essentials.prefault({}),
    interests: Interests.prefault({}),
    style: Style.prefault({}),
    constraints: Constraints.prefault({}),
    /** The stretch of time the trip may use; `fixed` when the dates are decided. */
    dateWindow: DateWindow.nullable().default(null),
    passports: z.array(Passport).max(30, "too_many").default([]),
    /**
     * Above this amount a change is "big": it waits for the owner instead of being made by the routine (roadmap 5.8). In the currency
     * given, which is the trip's own unless the owner chose another. Null: no amount set, the routine's default rule applies.
     */
    bigChange: z
      .object({ amount: z.number().min(0, "too_small").max(1_000_000_000, "too_long"), currency: currencyCode })
      .strict()
      .nullable()
      .default(null),
    /**
     * The sites to search for new places and events (decided 2026-12-10, src/shared/trip-sources.ts), in the owner's order. A profile
     * stored before this has none, and reads as an empty list.
     */
    sources: TripSourcesSchema,
  })
  .strict();

/** The stored profile: the answers, and when and by whom (an account id) they were last changed. */
export const TripProfileSchema = TripProfileFieldsSchema.extend({
  version: z.literal(1),
  updatedAt: z.string().min(1),
  updatedBy: z.string().min(1).max(100),
}).strict();

export type TripProfileFields = z.infer<typeof TripProfileFieldsSchema>;
export type TripProfile = z.infer<typeof TripProfileSchema>;

/** An empty profile's answers: what the form starts from. */
export const emptyProfileFields = (): TripProfileFields => TripProfileFieldsSchema.parse({});

/** The stored JSON read back; null when there is none or it cannot be read (an old trip, or a damaged row: "nothing known yet"). */
export function readProfile(json: string | null | undefined): TripProfile | null {
  if (!json) return null;
  try {
    const r = TripProfileSchema.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/**
 * The profile as it is stored. A trip with no sites to search is stored without the `sources` key, exactly as before it existed: a
 * Worker from before 2026-12-10 refuses a key it does not know and would read the whole profile as none (docs/development/architecture.md, the
 * rollback table). Only a trip that has sites carries the key.
 */
export function storedProfile(p: TripProfile): string {
  const { sources, ...rest } = p;
  return JSON.stringify(sources.length ? p : rest);
}

/** GET /api/trip/profile: the profile, or null for a trip that has none yet; `canEdit` for the trip owner. */
export interface TripProfileResponse {
  profile: TripProfile | null;
  canEdit: boolean;
  /** When a run last looked through the sites to search (null: never). Absent from a Worker older than roadmap O.10g. */
  sources_looked_at?: string | null;
}

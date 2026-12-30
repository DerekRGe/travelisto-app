/**
 * The setup form's state and what it sends (roadmap 4.1): pure, so it is tested without a browser. The checks are the shared
 * schema's (src/shared/trip-setup.ts), the same the Worker runs; the form only decides which step an error belongs to.
 */
import { DEFAULT_TRIP_LANGUAGES, type Lang } from "@/shared/languages";
import type { Theme } from "@/shared/theme";
import { type ConditionContext, dropHidden, travelersOf } from "@/shared/profile-conditions";
import { emptyProfileFields, type TripProfileFields } from "@/shared/trip-profile";
import { countryCurrency, countryFromName, isoCurrencies } from "@/shared/currencies";
import { addressProblem, normalLabel, proposedCurrencies, setupFieldErrors, TripSetupSchema, type TripSetupInput } from "@/shared/trip-setup";
import { type CurrencyCode, MAX_TRIP_CURRENCIES } from "@/shared/trip-settings";

/**
 * The steps, in order. Essentials, interests, style and constraints are the old kickoff interview's four rounds (roadmap 5.5). The
 * steps that need an answer come first and end with the address; every step after it has an answer already (a proposal or a default),
 * so from any of them the person can go straight to the review (roadmap D.13).
 */
export const STEPS = ["trip", "when", "who", "address", "money", "essentials", "interests", "style", "constraints", "resources", "look", "review"] as const;
/** The steps a person may skip: each one starts answered, and the review lets them come back to it. */
export const OPTIONAL_STEPS: readonly StepKey[] = ["money", "essentials", "interests", "style", "constraints", "resources", "look"];
/** The steps that ask the trip's profile, each one section of it (src/components/profile/ProfileFields.tsx). */
export const PROFILE_STEPS = ["essentials", "interests", "style", "constraints"] as const;
export type StepKey = (typeof STEPS)[number];

export interface Person {
  name: string;
  email: string;
  role: "owner" | "traveler" | "follower";
  /** Passport nationalities (ISO country codes), for entry rules. Never a passport number. */
  nationalities: string[];
}

export interface FormState {
  name: string;
  shortName: string;
  country: string;
  places: string[];
  whenKind: "dates" | "unsure";
  start: string;
  end: string;
  windowStart: string;
  windowEnd: string;
  timeZone: string;
  /** The trip's own currency: prices in the plan and the budget are kept in it. Until chosen, it follows the country typed in. */
  currency: CurrencyCode;
  currencyTouched: boolean;
  /** The trip's currencies (roadmap D.3). Until the person changes the list, it is the proposal (`proposedCurrencies`). */
  currencies: CurrencyCode[];
  currenciesTouched: boolean;
  languages: Lang[];
  people: Person[];
  /** The creator's own passport nationalities. */
  ownerNationalities: string[];
  /** Whether anyone will have hours they can't join, such as work: turns the trip's unavailable hours on (issue 73). */
  unavailableHours: boolean;
  /** The assistant turned off for this trip (roadmap G.11): asked only where the Worker offers the choice. */
  assistantOff: boolean;
  /** The trip's profile (roadmap 5.5): its pace, budget and notes are the form's pace, budget and notes. */
  profile: TripProfileFields;
  /** Links given to the trip (roadmap 5.6). The files are held by the form itself: they are sent one by one once the trip exists. */
  links: { url: string; title: string | null; note: string | null }[];
  /** The gallery look the person started from, by key; null is the plain default. */
  theme: string | null;
  /** The whole theme, when the person adjusted the look in the picker (it is what is sent, instead of the key). */
  customTheme: Theme | null;
  address: string;
  /** True once the person has typed in the address themself: until then it follows the name. */
  addressTouched: boolean;
}

/** The currency of the country this device is set to, when the browser says one (a first guess, changed with one tap); else none. */
const deviceCurrency = (): string => {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region;
    return (region && countryCurrency(region)) || "";
  } catch {
    return "";
  }
};

/** The time zone this device is in, when the browser says (a good first guess for where the trip's calendar sits). */
const deviceZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

export const initialState = (): FormState => ({
  name: "",
  shortName: "",
  country: "",
  places: [],
  whenKind: "dates",
  start: "",
  end: "",
  windowStart: "",
  windowEnd: "",
  timeZone: deviceZone(),
  currency: deviceCurrency(),
  currencyTouched: false,
  currencies: [],
  currenciesTouched: false,
  languages: [...DEFAULT_TRIP_LANGUAGES],
  people: [],
  ownerNationalities: [],
  unavailableHours: false,
  assistantOff: false,
  links: [],
  profile: (() => {
    const p = emptyProfileFields();
    return { ...p, essentials: { ...p.essentials, budget: "moderate" }, style: { ...p.style, pace: "balanced" } };
  })(),
  theme: null,
  customTheme: null,
  address: "",
  addressTouched: false,
});

/** The profile as it is sent and reviewed: a question the earlier answers do not call for is not asked, so its answer is not kept (roadmap 5.11). */
export const visibleProfile = (s: FormState): TripProfileFields => dropHidden(s.profile, conditionContext(s));

/** What the questions that depend on earlier answers need from the rest of the form: how many are going, and whether the dates are known. */
export const conditionContext = (s: Pick<FormState, "people" | "whenKind">): ConditionContext => ({ travelers: travelersOf(s.people), datesFixed: s.whenKind === "dates" });

/** What the Worker is sent. Empty optional answers are left out, as the schema reads them. */
export function toInput(s: FormState): TripSetupInput {
  return {
    name: s.name,
    ...(s.shortName.trim() ? { shortName: s.shortName } : {}),
    address: s.address,
    where: { country: s.country, places: s.places },
    when: s.whenKind === "dates" ? { kind: "dates", start: s.start, end: s.end } : { kind: "unsure", windowStart: s.windowStart, windowEnd: s.windowEnd },
    timeZone: s.timeZone,
    currency: tripCurrency(s),
    currencies: tripCurrencyList(s),
    languages: s.languages,
    people: s.people.map((p) => ({ name: p.name, email: p.email, role: p.role, nationalities: p.nationalities })),
    // Required by the setup schema: left unset, its "required" names the field and the step that asks it.
    pace: s.profile.style.pace ?? (undefined as never),
    budget: s.profile.essentials.budget ?? (undefined as never),
    ...(s.profile.constraints.notes?.trim() ? { notes: s.profile.constraints.notes } : {}),
    ownerNationalities: s.ownerNationalities,
    unavailableHours: s.unavailableHours === true,
    // Sent only when off: left out means the same, and is what a Worker without the choice accepts.
    ...(s.assistantOff === true ? { assistantOff: true } : {}),
    resources: s.links,
    // The date window and the passports are made from the dates and the people above (src/shared/trip-setup.ts profileFromSetup).
    profile: (({ dateWindow: _d, passports: _p, ...rest }) => rest)(visibleProfile(s)),
    theme: s.customTheme ?? s.theme,
  };
}

/** A label from a trip's name: lower case, words joined by single hyphens, as long as an address may be. */
export function suggestAddress(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return base;
}

/** Which step asks for each answer: the first segment of a field's path. */
const STEP_OF: Record<string, StepKey> = {
  name: "trip",
  shortName: "trip",
  where: "trip",
  when: "when",
  timeZone: "when",
  currency: "money",
  currencies: "money",
  people: "who",
  languages: "trip",
  assistantOff: "trip",
  ownerNationalities: "who",
  unavailableHours: "who",
  resources: "resources",
  pace: "style",
  budget: "essentials",
  notes: "constraints",
  theme: "look",
  address: "address",
};
/** A profile path's step: its section ("profile.style.rooms" is Style); the "big change" amount is asked with the essentials. */
const PROFILE_STEP_OF: Record<string, StepKey> = { essentials: "essentials", interests: "interests", style: "style", constraints: "constraints", bigChange: "essentials" };
export const stepOfField = (path: string): StepKey => {
  const [first, second] = path.split(".");
  return first === "profile" ? (PROFILE_STEP_OF[second ?? ""] ?? "review") : (STEP_OF[first] ?? "review");
};

/** The field error the form shows at a profile path: the profile's own, or the setup answer it stands for (its pace, budget and notes). */
export function profileErrorKey(errors: Record<string, string>, path: string): string | undefined {
  const own = errors[`profile.${path}`];
  if (own) return own;
  return path === "style.pace" ? errors.pace : path === "essentials.budget" ? errors.budget : path === "constraints.notes" ? errors.notes : undefined;
}

/**
 * The problems of the answers a step asks for, as `{ "people.0.email": "email" }`: the shared schema's own checks, narrowed to the
 * step. Before a step is reached its fields may be empty, so only the step's own are reported.
 */
export function stepErrors(s: FormState, step: StepKey): Record<string, string> {
  const r = TripSetupSchema.safeParse(toInput(s));
  const all = r.success ? {} : setupFieldErrors(r.error);
  return Object.fromEntries(Object.entries(all).filter(([path]) => step === "review" || stepOfField(path) === step));
}

/** The address as typed, read the way the Worker reads it, with the first thing wrong with it (null when well formed). */
export const addressState = (raw: string) => ({ label: normalLabel(raw), problem: addressProblem(raw) });

/**
 * Where a browser has no list of zones: UTC and the whole-hour offsets (IANA's `Etc/GMT-5` is five hours AHEAD of UTC). A person
 * on such a browser can still give their trip a zone; the device's own is added to the list and chosen to begin with.
 */
const FALLBACK_ZONES = ["UTC", ...Array.from({ length: 27 }, (_, i) => `Etc/GMT${i - 14 < 0 ? i - 14 : i - 14 === 0 ? "" : `+${i - 14}`}`).filter((z) => z !== "Etc/GMT")];

/** The IANA time zones to choose from: the browser's own list where it has one, UTC and the whole-hour offsets where it does not. */
export function timeZones(current: string): string[] {
  let list: string[] = [];
  try {
    list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    list = [];
  }
  const zones = list.length ? [...list] : [...FALLBACK_ZONES];
  if (!zones.includes("UTC")) zones.unshift("UTC");
  if (current && !zones.includes(current)) zones.unshift(current);
  return zones;
}

/** Every ISO 4217 currency the browser knows, sorted by code; the trip's current choice too, should the browser not list it. */
export function currencies(current?: string): readonly CurrencyCode[] {
  const all = isoCurrencies();
  return current && !all.includes(current) ? [current, ...all] : all;
}

/** The trip's own currency as the form sends it: the person's choice, else the currency of the country they typed, else the first guess. */
export function tripCurrency(s: Pick<FormState, "currency" | "currencyTouched" | "country">, locale = "en"): CurrencyCode {
  if (s.currencyTouched) return s.currency;
  const country = countryFromName(s.country, locale);
  return (country && countryCurrency(country)) || s.currency;
}

/**
 * The trip's currencies as the form sends them (roadmap D.3): the list the person confirmed, or, until they change it, the proposal
 * (the trip's own currency and each traveler's home currency from their passport). The trip's own is always first.
 */
export function tripCurrencyList(s: Pick<FormState, "currency" | "currencyTouched" | "country" | "currencies" | "currenciesTouched" | "ownerNationalities" | "people">, locale = "en"): CurrencyCode[] {
  const own = tripCurrency(s, locale);
  const list = s.currenciesTouched ? s.currencies : proposedCurrencies({ currency: own, ownerNationalities: s.ownerNationalities, people: s.people });
  return [...new Set([own, ...list].filter(Boolean))].slice(0, MAX_TRIP_CURRENCIES);
}

/** Why a currency is proposed: the trip's own, or whose home it is (by name; "you" for the creator). */
export function currencyReasons(s: Pick<FormState, "currency" | "currencyTouched" | "country" | "ownerNationalities" | "people">, you: string, locale = "en"): Map<string, { own: boolean; people: string[] }> {
  const out = new Map<string, { own: boolean; people: string[] }>();
  const at = (c: string) => out.get(c) ?? out.set(c, { own: false, people: [] }).get(c)!;
  at(tripCurrency(s, locale)).own = true;
  const homes: [string, readonly string[]][] = [[you, s.ownerNationalities], ...s.people.filter((p) => p.role !== "follower").map((p): [string, string[]] => [p.name.trim() || "?", p.nationalities])];
  for (const [who, list] of homes) {
    for (const n of list) {
      const c = countryCurrency(n);
      if (c && !at(c).people.includes(who)) at(c).people.push(who);
    }
  }
  return out;
}

/** A currency's own name in the page's language ("Euro"), or its code where the browser has no name for it. */
export { currencyName } from "@/shared/currencies";

/**
 * The languages the app has an interface catalogue for (src/i18n/<tag>/), the one list every other place reads: the setup form, the
 * owner's settings, the Worker's checks, the person's language picker. Adding a language is one entry here, its native name, and its
 * catalogue folder (src/i18n/index.tsx's CATALOGS must have the same keys, which languages.test.ts checks).
 * English is the source the others are translated from.
 */
export const LANGS = ["en", "es-MX"] as const;
export type Lang = (typeof LANGS)[number];

/** What each language calls itself, for pickers. These name a language, never a place or a trip. */
const NATIVE_NAMES: Record<Lang, string> = { en: "English", "es-MX": "Español (México)" };

export const nativeName = (l: Lang): string => NATIVE_NAMES[l] ?? l;

/** The same name without its region, for a button where the room is tight (the header's language switch at 320 px). */
const SHORT_NAMES: Record<Lang, string> = { en: "English", "es-MX": "Español" };
export const shortName = (l: Lang): string => SHORT_NAMES[l] ?? l;
export const isLang = (v: unknown): v is Lang => typeof v === "string" && (LANGS as readonly string[]).includes(v);

/**
 * The languages a new trip starts with in the setup form (roadmap 5.14). English only until a native speaker has read the Spanish
 * (docs/open-questions.md): then this becomes ["en", "es-MX"] and the test in languages.test.ts changes with it.
 */
export const DEFAULT_TRIP_LANGUAGES: readonly Lang[] = ["en"];

/** A trip's chosen languages: at least one, each with a catalogue, none twice. */
export function parseTripLanguages(v: unknown): { ok: true; languages: Lang[] } | { ok: false } {
  if (!Array.isArray(v) || v.length === 0 || !v.every(isLang) || new Set(v).size !== v.length) return { ok: false };
  return { ok: true, languages: v };
}

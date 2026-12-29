/**
 * The glossary the translator's prompt follows: the engine's starter for the language (./glossary.<lang>.md, true of every trip),
 * then the trip's own terms from its plan note `i18n/glossary.<lang>.md` (its place names, names never translated, recurring terms).
 * A trip with no note still gets the starter. The note comes last and wins where the two differ.
 */
import fs from "node:fs";
import path from "node:path";

/** Where a trip keeps its own terms: a plan note (worker/plan/collections.ts `notes`). */
export const tripGlossaryPath = (lang: string) => `i18n/glossary.${lang}.md`;

/** The engine's starter glossary for a language. Throws when the engine has none: only a language with a translator has one. */
export function starterGlossary(lang: string): string {
  return fs.readFileSync(path.join(import.meta.dirname, `glossary.${lang}.md`), "utf8").trim();
}

/** What the prompt is given when the trip has no note, or an empty one. */
export const NO_TRIP_TERMS = "(This trip has no terms of its own yet: the starter above is the whole glossary.)";

/** The whole glossary: the starter, then the trip's own terms (or a line saying it has none). */
export function glossaryFor(lang: string, tripNote: string | undefined): string {
  const own = tripNote?.trim();
  return `${starterGlossary(lang)}\n\n## This trip's own terms (where they differ from the starter, these win)\n\n${own || NO_TRIP_TERMS}`;
}

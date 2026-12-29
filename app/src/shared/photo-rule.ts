/**
 * Which place photos a deployment stores (roadmap O.9, decided 2026-12-15): the `PHOTO_RULE` variable of the Worker.
 *
 *   open      (the default) a photo a traveler or owner uploads (`uploaded`, with their account id and the day), or an openly licensed
 *             one (`open-license` with its licence, licence link, author, credit, source page and the day it was found; `public-domain`)
 *   credited  also what the 2026-12-10 rule took: a photo found online, shown with its credit and source page (`credited`), and the
 *             older permission records (`permission-granted`, `unresolved`)
 *
 * The shape of every record is `imagePermissionRule`'s (src/shared/schema.ts), whatever the setting: a record already stored stays valid
 * and keeps showing. This rule is about a NEW record: a write that adds a photo, or changes a photo's file or what it rests on. The
 * places that store one ask it: a trip's `images` rows (worker/plan/collections.ts), the shared catalogue's photos and its seed
 * (worker/catalogue.ts, src/shared/plan/catalogue.ts), and so the routine's photo routes, which are the same writes.
 *
 *   photoRuleOf(env.PHOTO_RULE)                                    // "open" unless it says "credited"
 *   photoRuleProblems({ permission: "credited", file }, "open")    // ["permission: …"]
 *   photoRuleProblems(next, "open", stored)                         // [] when `next` keeps the stored record's file and basis
 */
export const PHOTO_RULES = ["open", "credited"] as const;
export type PhotoRule = (typeof PHOTO_RULES)[number];
export const DEFAULT_PHOTO_RULE: PhotoRule = "open";

/** The setting as the Worker reads it: anything but `credited` (unset, a typo) is the default, the stricter rule. */
export const photoRuleOf = (raw: unknown): PhotoRule => (typeof raw === "string" && raw.trim() === "credited" ? "credited" : DEFAULT_PHOTO_RULE);

/** What a new photo may rest on under `open`. */
const OPEN_BASES: ReadonlySet<string> = new Set(["uploaded", "open-license", "public-domain"]);

/** Whether a photo resting on `permission` may be added under `rule`. */
export const ruleAllows = (permission: string | undefined, rule: PhotoRule): boolean => rule === "credited" || OPEN_BASES.has(permission ?? "");

interface PhotoBasis {
  file?: string;
  permission?: string;
  credit?: string;
}

/**
 * Why `next` cannot be stored under `rule` (one line per problem, `field: what to do`), or nothing. `stored`: the record already there
 * for the same row (a trip's item, a catalogue file); keeping its file and basis is an edit of a stored photo, which every setting allows.
 */
export function photoRuleProblems(next: PhotoBasis, rule: PhotoRule, stored?: PhotoBasis | null): string[] {
  if (stored && stored.file === next.file && stored.permission === next.permission) return [];
  if (!ruleAllows(next.permission, rule))
    return [
      `permission: this deployment stores a photo a person uploads ("uploaded") or an openly licensed one ("open-license" or "public-domain", with its licence and credit); a "${next.permission ?? ""}" photo needs the setting PHOTO_RULE=credited (docs/hosting/configuration.md)`,
    ];
  if (rule === "open" && next.permission === "open-license" && !next.credit?.trim()) return ["credit: an openly licensed photo is shown with its credit (\"Photo: <author> / <site>\")"];
  return [];
}

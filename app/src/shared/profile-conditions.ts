/**
 * Questions that depend on earlier answers (roadmap 5.11). The profile form shows a question only when the answers before it make it
 * apply; the conditions are data beside the profile's fields, and name no place. One pure function (`isShown`) reads them, in the setup
 * form, in the owner's Profile page and in the Worker, so all three agree.
 *
 * A hidden question's answer is not kept: `dropHidden` sets it back to "not set", and the form and the Worker both run it before they
 * send or store the profile. (The form keeps the typed answer in its state until then, so going back to an earlier answer and changing
 * it again brings the answer back.) Only an answer the earlier answers rule out is dropped: with the controlling answer empty, the
 * stored answer stays.
 *
 * Two kinds of condition: `{ field, oneOf }` (an earlier answer, by its profile path, is one of these) and `{ count, moreThan }` (a
 * count the form knows from outside the profile, such as how many travelers are going). When the count is not known (the Profile page,
 * the Worker on a later edit) the question is shown and its answer kept: never dropped on a guess.
 */
import type { TripProfileFields } from "./trip-profile";

export type Condition = { field: string; oneOf: readonly string[] } | { count: "travelers"; moreThan: number } | { datesFixed: boolean };

/** What a condition may need besides the profile's own answers. */
export interface ConditionContext {
  /** How many people are going (the creator and each traveler invited); undefined when not known. */
  travelers?: number;
  /** Whether the trip's dates are known (the setup form's "Do you know the dates?"); undefined when not known. */
  datesFixed?: boolean;
}

/** The questions that depend on others, by the path of their own answer. Every other question is always shown. */
export const SHOW_IF = {
  /** Who drives: only when the group gets around in its own car (alone or in a mix). Asked right after how they get around. */
  "essentials.driving": { field: "style.gettingAround", oneOf: ["drive", "mixed"] },
  /** How rooms are shared: only when more than one person is going. */
  "style.rooms": { count: "travelers", moreThan: 1 },
  /** How many days, roughly: only while the dates are not fixed (they already say how long; roadmap D.13, P-F18). */
  "essentials.lengthDays": { datesFixed: false },
} as const satisfies Record<string, Condition>;

export type ConditionalPath = keyof typeof SHOW_IF;

const at = (fields: TripProfileFields, path: string): unknown => path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), fields);

/** Whether a condition holds for these answers. */
export function holds(c: Condition, fields: TripProfileFields, ctx: ConditionContext = {}): boolean {
  if ("field" in c) {
    const v = at(fields, c.field);
    return typeof v === "string" && c.oneOf.includes(v);
  }
  if ("datesFixed" in c) return ctx.datesFixed === undefined || ctx.datesFixed === c.datesFixed;
  // A count that is not known cannot say "no": the question stays.
  return ctx.travelers === undefined || ctx.travelers > c.moreThan;
}

/**
 * Whether the answers rule a question out: the controlling answer is present and is not one that calls for it. An empty or unknown
 * controlling answer rules nothing out (so a profile saved before the condition existed keeps what it says).
 */
function rulesOut(c: Condition, fields: TripProfileFields, ctx: ConditionContext): boolean {
  if ("field" in c) {
    const v = at(fields, c.field);
    return typeof v === "string" && !c.oneOf.includes(v);
  }
  if ("datesFixed" in c) return ctx.datesFixed !== undefined && ctx.datesFixed !== c.datesFixed;
  return ctx.travelers !== undefined && ctx.travelers <= c.moreThan;
}

/**
 * Whether a question is asked where it may already hold an answer (the Profile page): shown by its condition, or because it already
 * holds an answer the owner must be able to see and change.
 */
export function isAsked(path: string, fields: TripProfileFields, ctx: ConditionContext = {}): boolean {
  const c = (SHOW_IF as Record<string, Condition>)[path];
  if (!c || holds(c, fields, ctx)) return true;
  const own = at(fields, path);
  return own !== null && own !== undefined;
}

/** Whether a question is asked, given the answers before it. A question with no condition is always asked. */
export function isShown(path: string, fields: TripProfileFields, ctx: ConditionContext = {}): boolean {
  const c = (SHOW_IF as Record<string, Condition>)[path];
  return c ? holds(c, fields, ctx) : true;
}

/** The profile's answers with every hidden question's answer cleared to "not set": what is sent and stored. */
export function dropHidden(fields: TripProfileFields, ctx: ConditionContext = {}): TripProfileFields {
  const hidden = (p: ConditionalPath) => rulesOut(SHOW_IF[p], fields, ctx);
  return {
    ...fields,
    essentials: { ...fields.essentials, ...(hidden("essentials.driving") ? { driving: null } : {}), ...(hidden("essentials.lengthDays") ? { lengthDays: null } : {}) },
    style: hidden("style.rooms") ? { ...fields.style, rooms: null } : fields.style,
  };
}

/** How many people are going on a setup: the creator, and each person invited who travels (a follower only watches). */
export const travelersOf = (people: readonly { role: string }[]): number => 1 + people.filter((p) => p.role !== "follower").length;

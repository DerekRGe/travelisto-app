/**
 * Robotita: the name the app shows for the trip's assistant (decided 2026-12-05, docs/decisions.md). The assistant is Claude, run as the routine and
 * as `/trip-triage` on the owner's computer. It writes through the Trip API as the reserved id `triage` (src/shared/plan/people.ts ASSISTANT); that id
 * is what trip data stores, and this is the one place that turns it into a name. Robotita is not an account: no email, no sign-in, no membership.
 * The name is the same in every language and on every trip.
 *
 *   assistantAuthor("triage", "triage")   // "Robotita"
 *   assistantAuthor("u-1", "Blair")       // "Blair"
 */
import { ASSISTANT } from "@/shared/plan/people";

export const ASSISTANT_DISPLAY_NAME = "Robotita";

/** Is this id (or the name a Worker answer gives for it) the assistant? */
export const isAssistant = (id: string | null | undefined): boolean => id === ASSISTANT;

/** The name to show for an author the Worker named by `by` (its id `byId`): the assistant's own name for `triage`. */
export const assistantAuthor = (byId: string | null | undefined, by: string): string => (isAssistant(byId) || isAssistant(by) ? ASSISTANT_DISPLAY_NAME : by);

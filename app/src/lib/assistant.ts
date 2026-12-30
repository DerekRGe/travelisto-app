/**
 * Robotita: the name the app shows for the trip's assistant (decided 2026-12-05, docs/decisions.md). Which AI it is, the host chooses
 * (src/shared/assistants.ts). It writes through the Trip API as the reserved id `triage` (src/shared/plan/people.ts ASSISTANT); that id
 * is what trip data stores, and this is the one place that turns it into a name. Robotita is not an account: no email, no sign-in, no membership.
 * The name is the same in every language and on every trip.
 *
 *   assistantAuthor("triage", "triage")   // "Robotita"
 *   assistantAuthor("u-1", "Blair")       // "Blair"
 */
import type { TriageStatus } from "@/shared/api";
import { ASSISTANT } from "@/shared/plan/people";

export const ASSISTANT_DISPLAY_NAME = "Robotita";

/** Is this id (or the name a Worker answer gives for it) the assistant? */
export const isAssistant = (id: string | null | undefined): boolean => id === ASSISTANT;

/** The name to show for an author the Worker named by `by` (its id `byId`): the assistant's own name for `triage`. */
export const assistantAuthor = (byId: string | null | undefined, by: string): string => (isAssistant(byId) || isAssistant(by) ? ASSISTANT_DISPLAY_NAME : by);

/** How the assistant gets to new work here: a change wakes it, only its own schedule runs it, or (as far as the app knows) neither. */
export const assistantRuns = (triage: TriageStatus | null | undefined): "woken" | "scheduled" | "manual" => (triage?.enabled ? "woken" : triage?.scheduled ? "scheduled" : "manual");

/** Does the host run no assistant at all? The app then says what people do by hand (`t.byHand`) and promises none of its work. False while unknown. */
export const noAssistant = (triage: TriageStatus | null | undefined): boolean => triage?.by_hand === true;

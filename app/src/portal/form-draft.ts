/**
 * The new-trip form's answers, kept for this tab (sessionStorage) so the language switch, a reload or a step away does not wipe
 * twelve steps (design review, portal F1). Written as the person answers, read when the form opens, and cleared when the trip is
 * made or the person starts again. Files are never stored (a file cannot be): only that some were added, so the form can say they
 * need adding again. Nothing here goes to a log. Storage that fails (a private window) is no loss: the form works from memory.
 */
import { initialState, STEPS, type FormState, type StepKey } from "./form-state";

const KEY = "travelisto.new-trip-draft.v1";

export interface Draft {
  s: FormState;
  step: StepKey;
  /** Files were added before the page went away: they must be added again. */
  hadFiles: boolean;
}

export function loadDraft(): Draft | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as { s?: unknown; step?: unknown; hadFiles?: unknown } | null;
    if (!raw || typeof raw.s !== "object" || raw.s === null || typeof raw.step !== "string" || !(STEPS as readonly string[]).includes(raw.step)) return null;
    // Over today's blank form, so a field added since the draft was written has its default.
    return { s: { ...initialState(), ...(raw.s as Partial<FormState>) }, step: raw.step as StepKey, hadFiles: raw.hadFiles === true };
  } catch {
    return null;
  }
}

export function saveDraft(draft: Draft): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    // Storage is full or blocked: the form still works from memory.
  }
}

export function clearDraft(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}

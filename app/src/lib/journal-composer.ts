/**
 * The one journal composer, opened from anywhere (post-trip B4). JournalComposerHost (in the shell) renders it;
 * anything else asks for it:
 *
 *   openJournalComposer()                                          // "+ Entry"
 *   openJournalComposer({ date: "2026-11-10", itemId: "bj-duck" })  // about a stop, on its day
 *   openJournalComposer({ date, itemId, files })                    // photos already picked (PhotoButton, a share)
 *
 * The request is linked into a draft already under way, never replacing it. Travelers only: for anyone else the
 * host renders nothing and a request is dropped.
 */
import { useSyncExternalStore } from "react";

export interface ComposerRequestInput {
  /** The trip day (trip date) the entry is about. */
  date?: string;
  /** A plan item (data row id) to link. */
  itemId?: string;
  /** Photos already picked: added to the form at once (shrunk on the phone). */
  files?: File[];
}
export interface ComposerRequest extends ComposerRequestInput {
  /** Each request once: the form applies a request it hasn't seen. */
  seq: number;
}

interface ComposerState {
  open: boolean;
  request: ComposerRequest | null;
  /** The form has something in it (the journal shows "Continue your entry"). */
  composing: boolean;
  /** A host is mounted and this account can post. */
  available: boolean;
}

let state: ComposerState = { open: false, request: null, composing: false, available: false };
let seq = 0;
const listeners = new Set<() => void>();
const set = (change: Partial<ComposerState>) => {
  state = { ...state, ...change };
  listeners.forEach((l) => l());
};

export function openJournalComposer(request: ComposerRequestInput = {}) {
  const empty = !request.date && !request.itemId && !request.files?.length;
  set({ open: true, ...(empty ? {} : { request: { ...request, seq: ++seq } }) });
}
export const closeJournalComposer = () => set({ open: false });
export const setJournalComposing = (composing: boolean) => {
  if (composing !== state.composing) set({ composing });
};
export const setJournalComposerAvailable = (available: boolean) => {
  if (available !== state.available) set({ available, ...(available ? {} : { open: false }) });
};
/** A request has been applied: it isn't applied again by a remounted form. */
export const consumeJournalComposerRequest = (done: number) => {
  if (state.request?.seq === done) set({ request: null });
};

export function useJournalComposer(): ComposerState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => state,
  );
}

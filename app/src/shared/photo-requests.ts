/**
 * "Request a new photo" (decided 2026-12-10; migration 0100, worker/photo-requests.ts, src/lib/photo-request-writes.ts).
 * A traveler who does not like a place's photo (or sees none) asks for another from the photo itself; the routine answers on its
 * next run with a different photo, or says it found no better one. One open request per item.
 */

/** The optional reason is a short line ("wrong place", "not appealing"). Typed by a person: stored and shown, never logged. */
export const PHOTO_REQUEST_REASON_MAX = 140;
/** What the routine may say when it keeps the photo. */
export const PHOTO_REQUEST_NOTE_MAX = 200;
/** How long an answered request stays in the app's state, so the person who asked sees the answer. */
export const PHOTO_REQUEST_SHOWN_DAYS = 30;

/**
 * The note of a request the Worker's timer closed as `kept` because no routine had run for a week (worker/routine-waits.ts). A code, not a
 * sentence: the app says it in the reader's language (`t.photoRequest.keptTimedOut`).
 */
export const PHOTO_REQUEST_TIMED_OUT_NOTE = "no-routine";

export const PHOTO_REQUEST_STATUS = ["open", "replaced", "kept", "cancelled"] as const;
export type PhotoRequestStatus = (typeof PHOTO_REQUEST_STATUS)[number];

export interface PhotoRequest {
  id: string;
  item_id: string;
  status: PhotoRequestStatus;
  /** The photo that was showing when the person asked (its 12-hex file name); absent when the item had no photo. */
  file?: string;
  reason: string;
  /** Account id, and the name to show. */
  requested_by: string;
  requested_by_name: string;
  created_at: string;
  closed_at?: string;
  /** `replaced`: the photo the routine put in its place. */
  new_file?: string;
  /** `kept`: the routine's one sentence. */
  note?: string;
}

/** What the app sends. `file`: the photo the person is looking at, when there is one. */
export interface NewPhotoRequest {
  item_id: string;
  reason?: string;
  file?: string;
}

/** One line, trimmed, with runs of white space as one space. */
export const cleanPhotoReason = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The open request for an item, if any. */
export const openPhotoRequest = (list: readonly PhotoRequest[] | undefined, itemId: string): PhotoRequest | undefined => list?.find((r) => r.item_id === itemId && r.status === "open");

/**
 * The routine's latest answer for an item, while it is still about the photo on screen: `kept` for the photo that is still showing
 * (`file`), or `replaced` by the one showing now. An answer about a photo that has since changed again says nothing.
 */
export function photoRequestAnswer(list: readonly PhotoRequest[] | undefined, itemId: string, file: string | undefined): PhotoRequest | undefined {
  const last = (list ?? [])
    .filter((r) => r.item_id === itemId && (r.status === "kept" || r.status === "replaced"))
    .sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? ""))[0];
  if (!last) return undefined;
  if (last.status === "kept") return (last.file ?? undefined) === file ? last : undefined;
  return last.new_file === file ? last : undefined;
}

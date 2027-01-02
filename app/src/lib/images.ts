/**
 * Item photos (data/images.csv → the bundle's `images`; bytes in R2, served by the worker).
 *
 *   const img = useImage("hill-walk");   // { thumb, medium, full, credit, license, source_url } | undefined
 *   photoUrls(data)                        // every itinerary photo, for "Save for offline"
 *   stopImage(data, stop, ref, key)        // what a Day page stop shows: its photo, or its logo (kind: "logo")
 */
import { type PhotoItem, type PhotoStop, showsImage, wantsPhoto } from "@/shared/photos";
import type { ContentBundle, ImageInfo } from "@/shared/schema";
import { ownStopId, STOP_EDIT_ID } from "@/shared/stop-edits";
import type { IndexedItem, ItemKind } from "./items";
import { useContent } from "./content";

export interface Photo extends ImageInfo {
  /** ~320px square crop, for list rows and thumbnails. */
  thumb: string;
  /** Up to 800px wide: a phone's big photos, at about a third of the bytes. */
  medium: string;
  /** Up to 1280px wide, for bigger screens. */
  full: string;
  /** The stop's own photo, not its place's (`stopImage`). */
  own?: true;
}

/** The phone asked for less data (Android Chrome's Data Saver or a site setting; Safari doesn't report this). */
export const saveData = () => (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

/** Decided by the device, not the window, so turning a phone sideways doesn't fetch a second copy of every photo. */
export const isPhone = () => Math.min(screen.width, screen.height) < 768;

export const photoUrl = (file: string, size: "t" | "m" | "f") => `/api/img/${file}-${size}.webp`;

export function imageFor(data: ContentBundle | undefined, id: string | undefined): Photo | undefined {
  const info = id ? data?.images?.[id] : undefined;
  return info && { ...info, thumb: photoUrl(info.file, "t"), medium: photoUrl(info.file, "m"), full: photoUrl(info.file, "f") };
}

export function useImage(id: string | undefined): Photo | undefined {
  const { data } = useContent();
  return imageFor(data, id);
}

/** The photos of every itinerary stop (thumbnail and the big size this device shows), so the day sheets work offline abroad. Rows for
 *  logistics stops are removed by `scripts/images.ts audit`, so every itinerary photo here is one the app shows. */
export function photoUrls(data: ContentBundle | undefined): string[] {
  const files = new Set<string>();
  for (const d of data?.days ?? []) for (const s of d.stops) if (s.ref && data?.images?.[s.ref]) files.add(data.images[s.ref].file);
  for (const [id, photo] of Object.entries(data?.images ?? {})) if (STOP_EDIT_ID.test(id)) files.add(photo.file);
  return [...files].flatMap((f) => [photoUrl(f, "t"), photoUrl(f, isPhone() ? "m" : "f")]);
}

const PHOTO_FILE: Record<IndexedItem["kind"], PhotoItem["file"]> = {
  destination: "destinations",
  hotel: "hotels",
  restaurant: "restaurants",
  shop: "shopping",
  experience: "experiences",
  transport: "transport",
  place: "places",
};
/** An indexed item as src/shared/photos.ts wantsPhoto() sees it. */
export const photoItem = (x: IndexedItem): PhotoItem => ({ file: PHOTO_FILE[x.kind], kind: (x.item as { kind?: string }).kind });

/** Is this an item whose sheet shows a photo of the place (so one can be asked for while it has none)? Never a hotel, a leg, a driver or a station. */
export const itemWantsPhoto = (kind: ItemKind | undefined, item: { id: string; kind?: string }, stop: PhotoStop = {}): boolean =>
  !!kind && wantsPhoto({ ...stop, ref: item.id }, { file: PHOTO_FILE[kind], kind: item.kind });

/**
 * May this stop take a photo of its own (kept under its own id, `ownStopId`)? One with no place behind it, or only the pin made from the address
 * typed with it (a place of kind `other`), may. A hotel, a station or anything else picked from the trip's list may not: what it shows is its item's.
 */
export const takesOwnPhoto = (ref: IndexedItem | undefined): boolean => !ref || (ref.kind === "place" && itemWantsPhoto(ref.kind, ref.item as { id: string; kind?: string }));

/**
 * The image a Day page stop shows: the photo someone gave this stop (`key`: one added in the app, whatever its kind), else its place's photo
 * where wantsPhoto says, or its logo on any stop (src/shared/photos.ts).
 */
export function stopImage(data: ContentBundle | undefined, stop: PhotoStop, ref: IndexedItem | undefined, key?: string): Photo | undefined {
  const own = imageFor(data, ownStopId(key));
  if (own) return { ...own, own: true };
  if (!ref) return undefined;
  const img = imageFor(data, ref.id);
  return img && showsImage(stop, photoItem(ref), img.kind) ? img : undefined;
}

/** The places on the days that should show a photo and have none (a stop with a photo of its own has one), in the order of the trip and each once, each with the page where a photo can be added. Restaurants, mostly: few have an openly licensed one. */
export function stopsWithoutPhoto(data: ContentBundle | undefined, index: ReadonlyMap<string, IndexedItem>): IndexedItem[] {
  const out = new Map<string, IndexedItem>();
  for (const d of data?.days ?? [])
    for (const s of d.stops) {
      const ref = s.ref ? index.get(s.ref) : undefined;
      if (!ref || out.has(ref.id) || data?.images?.[ref.id] || (s.id && STOP_EDIT_ID.test(s.id) && data?.images?.[s.id]) || !wantsPhoto(s, photoItem(ref))) continue;
      // A place has no page of its own, only a pin on its city's: its photo is added from the stop on the day.
      out.set(ref.id, ref.kind === "place" ? { ...ref, href: `/itinerary/${d.date}` } : ref);
    }
  return [...out.values()];
}

/**
 * The shared place and photo catalogue (roadmap 3.5, docs/development/architecture.md §4): the public facts about a place (its names, where it is,
 * what kind of place, how long a visit usually takes, its official link) and the photos of it, each with its permission record, stored
 * once for every trip. What a trip decided about a place (shortlisted, chosen, rejected), its notes, reasons, prices and dates stay in
 * the trip's own plan; a trip item points at a catalogue place with `catalog_id` and nothing else.
 *
 * The schemas here are strict: a key that is not a public fact is refused, never ignored, so a note cannot ride in on a place.
 */
import { z } from "zod";
import { ImageRecord, CATALOG_ID } from "./schema";

/** What a catalogue place is. One list: the item collections and the plan's `places` kinds both map onto it (`kindFor` in ./plan/catalogue.ts). */
export const CATALOGUE_KINDS = ["destination", "area", "stay", "restaurant", "shop", "sight", "activity", "station", "airport", "other"] as const;
export type CatalogueKind = (typeof CATALOGUE_KINDS)[number];

const text = (max: number) => z.string().trim().min(1).max(max);
const httpLink = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => {
    try {
      const p = new URL(u).protocol;
      return p === "http:" || p === "https:";
    } catch {
      return false;
    }
  }, "url must be an http(s) link");

/** The facts a person or a tool may put in the catalogue about a place. Strict: anything else is refused. */
export const CatalogPlaceInput = z.strictObject({
  kind: z.enum(CATALOGUE_KINDS),
  name_en: text(120),
  name_local: text(120).optional(),
  address_local: text(300).optional(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  locality: text(80).optional(), // the town or district, as the place's own country names it
  country: text(80).optional(),
  visit_minutes: z.number().int().min(5).max(1440).optional(), // how long a visit usually takes
  url: httpLink.optional(), // the place's official link
});
export type CatalogPlaceInput = z.infer<typeof CatalogPlaceInput>;

export const CATALOG_PLACE_KEYS = Object.keys(CatalogPlaceInput.shape) as (keyof CatalogPlaceInput)[];

/** A place as the catalogue holds it. */
export type CatalogPlace = CatalogPlaceInput & { id: string };

/**
 * A photo's record, as the catalogue holds it: the permission record (src/shared/schema.ts → ImageRecord), checked by the same rule.
 * Never an uploaded one (roadmap O.9): a traveler's own photo stays in their trip, and the catalogue is shown to every trip.
 */
export const CatalogPhotoInput = ImageRecord.refine((p) => p.permission !== "uploaded" && !p.uploaded_by, {
  path: ["permission"],
  message: "a photo a traveler uploaded stays in their trip: the shared catalogue takes openly licensed photos (and, where the deployment allows, credited ones)",
});
export type CatalogPhotoInput = z.infer<typeof CatalogPhotoInput>;
export type CatalogPhoto = CatalogPhotoInput;

/** What `catalogueFor` loads for a plan and `applyCatalogue` reads: the places, and each place's photos in order. */
export interface CatalogueData {
  places: CatalogPlace[];
  photos: Record<string, CatalogPhoto[]>;
}

export const isCatalogId = (v: unknown): v is string => typeof v === "string" && CATALOG_ID.test(v);

/** One entry of a seed: a trip item's public facts, and its photo if one may be shown. `item_id` is the trip's item, so the importer can set `catalog_id`. */
export const SeedEntry = z.strictObject({ item_id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/), place: CatalogPlaceInput, photo: CatalogPhotoInput.optional() });
export type SeedEntry = z.infer<typeof SeedEntry>;
export const MAX_SEED_ENTRIES = 20;

// ---------- duplicates ----------
/** The name as compared for duplicates: lower case, accents and punctuation gone. "Café  du Port" and "cafe du port" are one name. */
export function nameKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Metres between two points (haversine). */
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Two places are the same place when their names match and they are this close. */
export const DUPLICATE_METRES = 150;

export function isSamePlace(a: Pick<CatalogPlaceInput, "name_en" | "name_local" | "lat" | "lng">, b: Pick<CatalogPlaceInput, "name_en" | "name_local" | "lat" | "lng">): boolean {
  if (metresBetween(a, b) > DUPLICATE_METRES) return false;
  if (nameKey(a.name_en) === nameKey(b.name_en)) return true;
  return !!a.name_local && !!b.name_local && nameKey(a.name_local) === nameKey(b.name_local);
}

/**
 * The edit screens' "pick from the shared catalogue" control (roadmap 3.10), without the screen: what a search asks, what the picker
 * is showing, what linking does to a form, and what "add this place" may send. The routes are worker/catalogue.ts's.
 *
 * A place is linked by its id (`catalog_id`); the row keeps its own copy of the name, address and position (the form fills them in
 * from the place when it is linked, so the stored row is valid and reads the same), and the catalogue's values win when the plan is
 * published (src/shared/plan/catalogue.ts `applyCatalogue`).
 */
import { CATALOGUE_KINDS, type CatalogPlace, type CatalogPlaceInput, type CatalogueKind, isCatalogId } from "@/shared/catalogue";
import { kindFor, OVERLAY_FIELDS, placeFromRow } from "@/shared/plan/catalogue";
import type { ItemCollection, Row } from "@/shared/plan/source";
import { api, ApiError } from "./people-api";

/** A search result: the place and the picture to show beside it, when it has one that may be shown. */
export interface Found extends CatalogPlace {
  photo: { file: string; credit?: string } | null;
}
export interface PlaceWithPhotos {
  place: CatalogPlace;
  photos: { file: string; credit?: string; permission: string; license?: string; license_url?: string }[];
}

// ---------- what the row asks ----------

const num = (v: string | undefined): number | undefined => {
  const n = v?.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** The row's position, when it has a valid one. */
export function positionOf(values: Record<string, string>): { lat: number; lng: number } | undefined {
  const lat = num(values.lat);
  const lng = num(values.lng);
  return lat !== undefined && lng !== undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
}

/** The search's address. `kind` fits the collection (kindFor); `anyKind` leaves it out; `near` is the row's own position. */
export function searchUrl(q: string, o: { kind?: CatalogueKind; near?: { lat: number; lng: number }; limit?: number }): string {
  const p = new URLSearchParams();
  if (q.trim()) p.set("q", q.trim());
  if (o.kind) p.set("kind", o.kind);
  if (o.near) p.set("near", `${o.near.lat},${o.near.lng}`);
  p.set("limit", String(o.limit ?? 10));
  return `/api/catalogue/places?${p}`;
}

/** The kind of place a row would be, for filtering a search and for adding it. */
export const kindOfRow = (collection: ItemCollection, values: Record<string, string>): CatalogueKind | undefined => kindFor(collection, values as Row);

/** What may be sent to the catalogue from this row (public facts only, the importer's whitelist), or why it cannot be. */
export const publicFacts = (collection: ItemCollection, values: Record<string, string>) => placeFromRow(collection, values as Row);

export type Why = "no-name" | "no-position" | "invalid";
/** Why a row cannot be added yet, in a form the screen can word. */
export function whyNotAddable(collection: ItemCollection, values: Record<string, string>): Why | undefined {
  if (publicFacts(collection, values).ok) return undefined;
  if (!values.name_en?.trim()) return "no-name";
  if (!positionOf(values)) return "no-position";
  return "invalid";
}

// ---------- linking changes a form ----------

/** The fields a link makes the catalogue's, for a collection (and so read-only in the form while it is linked). */
export const ownedByCatalogue = (collection: ItemCollection | undefined): readonly string[] => (collection ? OVERLAY_FIELDS[collection] : []);

/** The form's values once linked to `place`: its link, and the catalogue's facts where it has them. Other fields are left as they are. */
export function linkedValues(collection: ItemCollection, values: Record<string, string>, place: CatalogPlace): Record<string, string> {
  const out: Record<string, string> = { ...values, catalog_id: place.id };
  for (const f of OVERLAY_FIELDS[collection]) {
    const v = place[f as keyof CatalogPlace];
    if (v !== undefined) out[f] = String(v);
  }
  return out;
}

/** The form's values once unlinked: the link is gone, everything else stays as it was. */
export const unlinkedValues = (values: Record<string, string>): Record<string, string> => ({ ...values, catalog_id: "" });

// ---------- the picker's state ----------

export type Failure = "offline" | "failed";

export interface PickerState {
  open: boolean;
  query: string;
  /** Every kind of place, not only the ones that fit this collection. */
  anyKind: boolean;
  /** A search is on its way. */
  searching: boolean;
  /** The last search's answer: undefined before any search ran. */
  results?: Found[];
  failure?: Failure;
  /** The person is being asked to confirm adding the row's place to the shared catalogue. */
  confirming: boolean;
  adding: boolean;
  /** Adding failed: why. */
  addFailure?: Failure;
}

export type PickerAction =
  | { type: "open"; query: string }
  | { type: "close" }
  | { type: "query"; query: string }
  | { type: "anyKind"; on: boolean }
  | { type: "searching" }
  | { type: "found"; results: Found[] }
  | { type: "failed"; failure: Failure }
  | { type: "confirm" }
  | { type: "cancel-confirm" }
  | { type: "adding" }
  | { type: "add-failed"; failure: Failure };

export const initialPicker: PickerState = { open: false, query: "", anyKind: false, searching: false, confirming: false, adding: false };

export function pickerReducer(s: PickerState, a: PickerAction): PickerState {
  switch (a.type) {
    case "open":
      return s.open ? s : { ...initialPicker, open: true, query: a.query };
    case "close":
      return { ...initialPicker, anyKind: s.anyKind };
    case "query":
      return { ...s, query: a.query, confirming: false, addFailure: undefined };
    case "anyKind":
      return { ...s, anyKind: a.on, confirming: false };
    case "searching":
      return { ...s, searching: true, failure: undefined };
    case "found":
      return { ...s, searching: false, results: a.results, failure: undefined };
    case "failed":
      return { ...s, searching: false, failure: a.failure };
    case "confirm":
      // Only once a search has come back with nothing: adding is for a place that is not there.
      return s.results && s.results.length === 0 ? { ...s, confirming: true, addFailure: undefined } : s;
    case "cancel-confirm":
      return { ...s, confirming: false };
    case "adding":
      return { ...s, adding: true, addFailure: undefined };
    case "add-failed":
      return { ...s, adding: false, addFailure: a.failure };
  }
}

/** "Offline" when the request never reached the server, otherwise a plain failure. */
export const failureOf = (e: unknown): Failure => (e instanceof ApiError && e.status === 0 ? "offline" : "failed");

// ---------- the calls ----------

/**
 * One search. With a position the nearest places come first, and the server only looks about 30 km around it, so when that finds
 * nothing the same words are searched everywhere.
 */
export async function searchCatalogue(q: string, o: { kind?: CatalogueKind; near?: { lat: number; lng: number } }): Promise<Found[]> {
  if (o.kind && !(CATALOGUE_KINDS as readonly string[]).includes(o.kind)) throw new Error("not a kind of place");
  const first = await api<{ places: Found[] }>("GET", searchUrl(q, o));
  if (first.places.length || !o.near) return first.places;
  return (await api<{ places: Found[] }>("GET", searchUrl(q, { kind: o.kind }))).places;
}

/** One place, with its photos' records. Undefined when the id is not (or no longer) in the catalogue. */
export async function loadPlace(id: string): Promise<PlaceWithPhotos | undefined> {
  if (!isCatalogId(id)) return undefined;
  try {
    return await api<PlaceWithPhotos>("GET", `/api/catalogue/places/${id}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return undefined;
    throw e;
  }
}

/** Add a place. A place that is already there comes back as it is (`existing`), and is the one to link. */
export const addPlace = (place: CatalogPlaceInput) => api<{ place: CatalogPlace; existing: boolean }>("POST", "/api/catalogue/places", place);

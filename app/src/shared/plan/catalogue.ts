/**
 * A plan and the shared catalogue (roadmap 3.5), both directions, and pure: no Worker, no files.
 *
 *  - `applyCatalogue` resolves the links. A trip item with a `catalog_id` takes the catalogue's public facts (names, address, coordinates)
 *    and, when the trip has no photo of its own for it, the place's first photo that may be shown. It is run when a plan is built or
 *    published, never when it is stored, so the catalogue stays the one owner of those facts and a trip's tables hold only the link.
 *  - `seedCatalogueFromSource` is the other way: what a trip's items would contribute to the catalogue, public fields only, so an importer
 *    can create the places and set `catalog_id`.
 */
import { CatalogPhotoInput, CatalogPlaceInput, type CatalogPhoto, type CatalogPlace, type CatalogueData, type CatalogueKind, isCatalogId, type SeedEntry } from "../catalogue";
import { ITEM_COLLECTIONS, type CsvTable, type ItemCollection, type PlanSource, type Row } from "./source";
import { DEFAULT_PHOTO_RULE, type PhotoRule, photoRuleProblems, ruleAllows } from "../photo-rule";

/** Per collection, the item fields the catalogue owns once a row is linked. Transport legs are not places and cannot be linked. */
export const OVERLAY_FIELDS: Record<ItemCollection, readonly string[]> = {
  destinations: ["name_en", "name_local", "lat", "lng"],
  hotels: ["name_en", "name_local", "address_local", "lat", "lng"],
  restaurants: ["name_en", "name_local", "address_local", "lat", "lng"],
  shopping: ["name_en", "name_local", "address_local", "lat", "lng"],
  experiences: ["name_en", "name_local", "address_local", "lat", "lng"],
  transport: [],
  places: ["name_en", "name_local", "address_local", "lat", "lng"],
};

/** The catalogue kind of an item row. */
export function kindFor(collection: ItemCollection, row: Row): CatalogueKind | undefined {
  switch (collection) {
    case "destinations":
      return "destination";
    case "hotels":
      return "stay";
    case "restaurants":
      return "restaurant";
    case "shopping":
      return "shop";
    case "experiences":
      return row.kind === "sight" ? "sight" : "activity";
    case "places": {
      const k = row.kind;
      if (k === "station" || k === "airport" || k === "area" || k === "sight") return k;
      return k === "hotel" ? "stay" : "other";
    }
    default:
      return undefined;
  }
}

const has = (v: string | undefined): v is string => typeof v === "string" && v.trim() !== "";
const IMAGE_COLUMNS = ["id", "file", "kind", "credit", "license", "source_url", "title", "creator", "license_url", "modifications", "permission", "evidence", "checked_on"] as const;

/** May a catalogue photo be shown? Not while its permission is `unresolved`. A stored `credited` one is, whatever the setting (decided 2026-12-10, O.9). */
export const catalogueMayHold = (permission: string | undefined): boolean => permission !== "unresolved" && permission !== "uploaded";
/**
 * May a trip photo be offered to the catalogue under the deployment's photo rule (src/shared/photo-rule.ts)? A new catalogue photo is a
 * new record: under `open` only an openly licensed one; an uploaded photo never leaves its trip.
 */
export const catalogueMayTake = (permission: string | undefined, rule: PhotoRule): boolean => catalogueMayHold(permission) && ruleAllows(permission, rule);
/** The first photo of a place that may be shown. */
export const showablePhoto = (photos: readonly CatalogPhoto[] | undefined): CatalogPhoto | undefined => photos?.find((p) => catalogueMayHold(p.permission));

/**
 * The plan with its catalogue links resolved, and what was wrong with them. The input is not changed. A link to a place that is not in
 * the catalogue is a problem and the row is left as it is; a link on a row that cannot have one (a transport leg) is a problem too.
 */
export function applyCatalogue(source: PlanSource, catalogue: CatalogueData): { source: PlanSource; problems: string[] } {
  const problems: string[] = [];
  const places = new Map(catalogue.places.map((p) => [p.id, p]));
  const ownImage = new Set(source.images.rows.map((r) => r.id));
  const newImages: Row[] = [];
  const items = { ...source.items };

  for (const c of ITEM_COLLECTIONS) {
    const table = source.items[c];
    if (!table.rows.some((r) => has(r.catalog_id))) continue;
    const rows = table.rows.map((row, i) => {
      if (!has(row.catalog_id)) return row;
      const where = `${table.file}:${i + 2} (${row.id ?? "?"})`;
      if (OVERLAY_FIELDS[c].length === 0) {
        problems.push(`${where}: catalog_id: ${c} rows are not places and cannot link to the catalogue`);
        return row;
      }
      const place = isCatalogId(row.catalog_id) ? places.get(row.catalog_id) : undefined;
      if (!place) {
        problems.push(`${where}: catalog_id "${row.catalog_id}" is not a place in the catalogue`);
        return row;
      }
      const out: Row = { ...row };
      for (const f of OVERLAY_FIELDS[c]) {
        const v = place[f as keyof CatalogPlace];
        if (v !== undefined) out[f] = String(v);
      }
      const photo = showablePhoto(catalogue.photos[place.id]);
      if (photo && has(row.id) && !ownImage.has(row.id)) {
        ownImage.add(row.id);
        newImages.push(imageRow(row.id, photo));
      }
      return out;
    });
    items[c] = { ...table, rows };
  }

  const images: CsvTable = newImages.length
    ? { ...source.images, present: true, columns: [...new Set([...source.images.columns, ...IMAGE_COLUMNS])], rows: [...source.images.rows, ...newImages] }
    : source.images;
  return { source: { ...source, items, images }, problems };
}

/** A catalogue photo as one row of the plan's images table, for the item `id`. */
function imageRow(id: string, photo: CatalogPhoto): Row {
  const row: Row = { id };
  for (const k of IMAGE_COLUMNS) if (k !== "id" && photo[k] !== undefined) row[k] = String(photo[k]);
  return row;
}

// ---------------------------------------------------------------- seeding

/** An item that cannot go in the catalogue, and why. */
export interface SeedSkip {
  item_id: string;
  why: string;
}

/**
 * The public facts of one item row, as the catalogue would hold them. This is the ONE whitelist (the keys of `CatalogPlaceInput`)
 * that both the importer's seed and the edit screen's "add this place" go through, so a note, price, date or status cannot ride
 * in on either. When the row cannot be a catalogue place, `why` says what it lacks.
 */
export function placeFromRow(collection: ItemCollection, row: Row): { ok: true; place: CatalogPlaceInput } | { ok: false; why: string } {
  const kind = kindFor(collection, row);
  if (!kind) return { ok: false, why: "it is not a place" };
  const lat = has(row.lat) ? Number(row.lat) : NaN;
  const lng = has(row.lng) ? Number(row.lng) : NaN;
  const place = CatalogPlaceInput.safeParse({
    kind,
    name_en: row.name_en,
    ...(has(row.name_local) ? { name_local: row.name_local } : {}),
    ...(has(row.address_local) ? { address_local: row.address_local } : {}),
    lat,
    lng,
  });
  if (place.success) return { ok: true, place: place.data };
  return { ok: false, why: has(row.lat) && has(row.lng) ? "its name or coordinates are not valid" : "it has no coordinates" };
}

/**
 * What a plan's items would contribute to the catalogue: for every item with a name and coordinates (and not already linked), its
 * public facts, and its photo when the plan has one that may be shown. ONLY `CATALOG_PLACE_KEYS` leave the item: never a note, reason,
 * price, date, status or who suggested it. An item without coordinates cannot be matched against the places already there, so it
 * is left out and reported. Transport legs are not places.
 */
export function seedCatalogueFromSource(source: PlanSource, images: readonly Row[] = source.images.rows, rule: PhotoRule = DEFAULT_PHOTO_RULE): { entries: SeedEntry[]; skipped: SeedSkip[] } {
  const entries: SeedEntry[] = [];
  const skipped: SeedSkip[] = [];
  const photoOf = new Map<string, Row>();
  for (const r of images) if (has(r.id)) photoOf.set(r.id, r);

  for (const c of ITEM_COLLECTIONS) {
    for (const row of source.items[c].rows) {
      if (!kindFor(c, row) || !has(row.id) || has(row.catalog_id)) continue;
      const made = placeFromRow(c, row);
      if (!made.ok) {
        skipped.push({ item_id: row.id, why: made.why });
        continue;
      }
      const entry: SeedEntry = { item_id: row.id, place: made.place };
      const img = photoOf.get(row.id);
      // A photo goes with its place when its record passes the same rule as here and the deployment's photo rule takes it as a new
      // catalogue photo (a `credited` one, with its source, credit and date, only under PHOTO_RULE=credited).
      if (img && catalogueMayTake(img.permission, rule) && photoRuleProblems(img, rule).length === 0) {
        const { id: _id, ...record } = img;
        const photo = CatalogPhotoInput.safeParse(Object.fromEntries(Object.entries(record).filter(([k, v]) => (IMAGE_COLUMNS as readonly string[]).includes(k) && v !== "")));
        if (photo.success) entry.photo = photo.data;
      }
      entries.push(entry);
    }
  }
  return { entries, skipped };
}

/**
 * The catalogue places and photos one plan links to (roadmap 3.5), loaded in one round trip for `applyCatalogue`
 * (src/shared/plan/catalogue.ts). Reads the shared tables only, through `env.DB`.
 */
import type { CatalogPhoto, CatalogPlace, CatalogueData } from "../../src/shared/catalogue";
import { ITEM_COLLECTIONS, type PlanSource } from "../../src/shared/plan/source";
import { PHOTO_COLS, photoOf, placeOf } from "../catalogue";
import type { Env } from "../env";

/** D1 allows 100 bound values in one statement. */
const CHUNK = 90;

/** The distinct `catalog_id`s a plan's items carry. */
export function catalogIdsIn(source: PlanSource): string[] {
  const ids = new Set<string>();
  for (const c of ITEM_COLLECTIONS) for (const r of source.items[c].rows) if (r.catalog_id?.trim()) ids.add(r.catalog_id.trim());
  return [...ids];
}

/** The places `source` links to, and their photos in order: none when it links to nothing (no query is made). An id that is not there is simply absent; `applyCatalogue` reports it. */
export async function catalogueFor(env: Pick<Env, "DB">, source: PlanSource): Promise<CatalogueData> {
  const ids = catalogIdsIn(source);
  const out: CatalogueData = { places: [], photos: {} };
  if (!ids.length) return out;
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const marks = part.map(() => "?").join(",");
    statements.push(
      env.DB.prepare(`SELECT id, kind, name_en, name_local, address_local, lat, lng, locality, country, visit_minutes, url FROM catalog_places WHERE id IN (${marks})`).bind(...part),
      env.DB.prepare(`SELECT l.place_id, ${PHOTO_COLS} FROM catalog_place_photos l JOIN catalog_photos p ON p.file=l.file WHERE l.place_id IN (${marks}) ORDER BY l.place_id, l.position`).bind(...part),
    );
  }
  const results = await env.DB.batch(statements);
  for (let i = 0; i < results.length; i += 2) {
    for (const r of results[i].results as Parameters<typeof placeOf>[0][]) out.places.push(placeOf(r) as CatalogPlace);
    for (const r of results[i + 1].results as (Parameters<typeof photoOf>[0] & { place_id: string })[]) (out.photos[r.place_id] ??= []).push(photoOf(r) as CatalogPhoto);
  }
  return out;
}

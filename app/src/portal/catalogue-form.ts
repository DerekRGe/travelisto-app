/** The catalogue place form: what is typed, and the strict input the Worker takes (src/shared/catalogue.ts CatalogPlaceInput). Pure, so the rules are tested without a screen. */
import { CatalogPhotoInput, type CatalogPhoto, type CatalogPlace, type CatalogPlaceInput, type CatalogueKind } from "@/shared/catalogue";

export const FORM_FIELDS = ["name_en", "name_local", "address_local", "lat", "lng", "locality", "country", "visit_minutes", "url"] as const;
export type FormField = (typeof FORM_FIELDS)[number];
export type PlaceForm = Record<FormField, string> & { kind: CatalogueKind };

export const formOf = (p: CatalogPlace): PlaceForm => ({
  kind: p.kind,
  name_en: p.name_en,
  name_local: p.name_local ?? "",
  address_local: p.address_local ?? "",
  lat: String(p.lat),
  lng: String(p.lng),
  locality: p.locality ?? "",
  country: p.country ?? "",
  visit_minutes: p.visit_minutes === undefined ? "" : String(p.visit_minutes),
  url: p.url ?? "",
});

const num = (s: string): number => (s.trim() === "" ? Number.NaN : Number(s));

/** The input to send, or the fields that are wrong. Empty optional fields are left out (the Worker takes no nulls). */
export function inputOf(f: PlaceForm): { input: CatalogPlaceInput } | { errors: Partial<Record<FormField, true>> } {
  const errors: Partial<Record<FormField, true>> = {};
  const name_en = f.name_en.trim();
  if (!name_en || name_en.length > 120) errors.name_en = true;
  const lat = num(f.lat);
  if (!(Math.abs(lat) <= 90)) errors.lat = true;
  const lng = num(f.lng);
  if (!(Math.abs(lng) <= 180)) errors.lng = true;
  let visit: number | undefined;
  if (f.visit_minutes.trim() !== "") {
    visit = num(f.visit_minutes);
    if (!Number.isInteger(visit) || visit < 5 || visit > 1440) errors.visit_minutes = true;
  }
  const url = f.url.trim();
  if (url) {
    try {
      if (!/^https?:$/.test(new URL(url).protocol)) errors.url = true;
    } catch {
      errors.url = true;
    }
  }
  if (Object.keys(errors).length) return { errors };
  const opt = (s: string) => (s.trim() ? { v: s.trim() } : undefined);
  const out: CatalogPlaceInput = { kind: f.kind, name_en, lat, lng };
  for (const k of ["name_local", "address_local", "locality", "country"] as const) {
    const v = opt(f[k]);
    if (v) out[k] = v.v;
  }
  if (visit !== undefined) out.visit_minutes = visit;
  if (url) out.url = url;
  return { input: out };
}

// ---- a photo's permission record (the same schema as adding one: CatalogPhotoInput) ----
export const PHOTO_FIELDS = ["credit", "license", "source_url", "title", "creator", "license_url", "modifications", "evidence", "checked_on"] as const;
export type PhotoField = (typeof PHOTO_FIELDS)[number];
export type PhotoForm = Record<PhotoField, string> & { permission: CatalogPhoto["permission"] };

export const photoFormOf = (p: CatalogPhoto): PhotoForm => ({
  permission: p.permission,
  ...(Object.fromEntries(PHOTO_FIELDS.map((k) => [k, p[k] ?? ""])) as Record<PhotoField, string>),
});

/** The record to send (the file and kind stay as they are; empty fields are left out), or the fields the shared schema refuses. */
export function photoInputOf(f: PhotoForm, original: CatalogPhoto): { input: CatalogPhotoInput } | { errors: Partial<Record<PhotoField, true>> } {
  const draft: Record<string, unknown> = { file: original.file, permission: f.permission };
  if (original.kind) draft.kind = original.kind;
  for (const k of PHOTO_FIELDS) if (f[k].trim()) draft[k] = f[k].trim();
  const r = CatalogPhotoInput.safeParse(draft);
  if (r.success) return { input: r.data };
  const errors: Partial<Record<PhotoField, true>> = {};
  for (const issue of r.error.issues) {
    const k = issue.path[0] as PhotoField;
    if ((PHOTO_FIELDS as readonly string[]).includes(k)) errors[k] = true;
  }
  return { errors };
}

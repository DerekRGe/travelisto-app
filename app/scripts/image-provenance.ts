/** Provenance rules for a new item photo (scripts/images.ts). Kept apart so they can be tested without running the CLI. */
import type { ImageRow } from "../src/shared/schema";

/** What `scripts/images.ts` does to every photo. CC attribution has to say so. */
export const MODIFICATIONS = "Resized, cropped and converted to WebP";
/** A logo isn't cropped: it's placed whole on a white canvas. */
export const LOGO_MODIFICATIONS = "Placed on a white background, resized and converted to WebP";

export type Provenance = Pick<ImageRow, "title" | "creator" | "license" | "license_url" | "modifications" | "permission" | "evidence" | "checked_on">;

export interface CommonsMeta {
  title: string; // "File:…"
  artist: string;
  /** What the author asked to be credited as, when it differs from the uploader. */
  attribution: string;
  license: string;
  licenseUrl: string;
}

/** Author's sentence ("This Photo was taken by Jane Doe. Feel free…") to their name; a plain name is unchanged. */
function authorName(raw: string): string {
  const name = raw.match(/taken by ([^.]+)\./i)?.[1] ?? raw;
  return name.trim();
}

const PUBLIC_DOMAIN = /^(cc0|public domain|pdm)/i;
// No "ND" (we crop and resize), no "NC" terms to track. Commons shouldn't host either, so this is a backstop.
const OPEN = /^(cc[ -]by(-sa)?[ -]\d|fal\b|attribution\b)/i;

export function commonsProvenance(m: CommonsMeta, checkedOn: string): Provenance {
  const creator = authorName(m.attribution || m.artist);
  const publicDomain = PUBLIC_DOMAIN.test(m.license);
  if (!publicDomain && !OPEN.test(m.license)) throw new Error(`${m.title}: licence "${m.license}" isn't one we can use (we resize and crop every photo)`);
  if (!publicDomain && !creator) throw new Error(`${m.title}: no author on the file page, so it can't be credited`);
  return {
    title: m.title.replace(/^File:/, "").replace(/\.[a-z0-9]+$/i, ""),
    creator: creator || undefined,
    license: m.license,
    license_url: m.licenseUrl || undefined,
    modifications: MODIFICATIONS,
    permission: publicDomain ? "public-domain" : "open-license",
    evidence: `Commons file page metadata: ${m.license}`,
    checked_on: checkedOn,
  };
}

export interface ManualFlags {
  permission?: string;
  evidence?: string;
  license?: string;
  licenseUrl?: string;
  creator?: string;
  title?: string;
}

/**
 * A photo from anywhere but Commons or Openverse. With no --permission it is `credited` (decided 2026-12-10): shown with its credit
 * and its source page, which the row must carry (the schema refuses it otherwise); nobody claims a licence for it.
 * With --permission, whoever adds it states the permission and where it's written down. `unresolved` is only for rows audited long ago.
 */
export function manualProvenance(f: ManualFlags, checkedOn: string): Provenance {
  if (!f.permission || f.permission === "credited") {
    if (f.license || f.licenseUrl) throw new Error("a credited photo claims no licence: with a licence, add --permission open-license|public-domain and --evidence");
    return { title: f.title, creator: f.creator, modifications: MODIFICATIONS, permission: "credited", checked_on: checkedOn };
  }
  if (f.permission !== "open-license" && f.permission !== "public-domain" && f.permission !== "permission-granted")
    throw new Error('--permission is open-license, public-domain or permission-granted, each with --evidence "where it says so"; leave it out for a photo shown with its credit and source only');
  if (!f.evidence) throw new Error('--evidence is required: the licence text or message that allows this use, and where it is');
  return {
    title: f.title,
    creator: f.creator,
    license: f.license,
    license_url: f.licenseUrl,
    modifications: MODIFICATIONS,
    permission: f.permission,
    evidence: f.evidence,
    checked_on: checkedOn,
  };
}

/** An Openverse record (api.openverse.org/v1/images/<id>/): CC-licensed photos from Flickr and other sites that Commons lacks. */
export interface OpenverseRecord {
  id: string;
  title?: string | null;
  creator?: string | null;
  license: string; // "by", "by-sa", "cc0", "pdm", …
  license_version?: string | null;
  license_url?: string | null;
  foreign_landing_url: string; // the photo's own page (Flickr…)
  source?: string | null; // "flickr"
}

/** "by-sa" + "2.0" -> "CC BY-SA 2.0"; "cc0" -> "CC0 1.0"; "pdm" -> "Public Domain Mark 1.0". */
export function openverseLicense(license: string, version?: string | null): string {
  const v = version && version !== "N/A" ? ` ${version}` : "";
  if (license === "pdm") return `Public Domain Mark${v || " 1.0"}`;
  if (license === "cc0") return `CC0${v || " 1.0"}`;
  return `CC ${license.toUpperCase()}${v}`;
}

/** The same rules as a Commons file (no ND or NC, an author to credit), with the source page as the evidence. */
export function openverseProvenance(r: OpenverseRecord, checkedOn: string): Provenance {
  const license = openverseLicense(r.license, r.license_version);
  const p = commonsProvenance({ title: `File:${r.title || r.id}`, artist: r.creator ?? "", attribution: "", license, licenseUrl: r.license_url ?? "" }, checkedOn);
  return { ...p, title: r.title || undefined, evidence: `Openverse ${r.id} (${r.source ?? "web"}): ${license}, per ${r.foreign_landing_url}` };
}


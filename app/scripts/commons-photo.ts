/**
 * An openly licensed photo of a place, from Wikimedia Commons, with no agent choosing it (roadmap O.9, decided 2026-12-15). Commons'
 * API answers each file's licence, licence link and author (`extmetadata`), so the record writes itself; only a licence that permits
 * reuse with attribution is taken (CC0, public domain, CC BY, CC BY-SA), never a non-free one, an NC or ND one, or one with no author to
 * credit. `npm run images -- auto` (scripts/images.ts) runs it for every place that has no photo, and stores a copy.
 *
 *   const found = await commonsPhoto("Harbour Walk Lisbon", { fetch });
 *   if (found.photo) …found.photo.record (credit, license, license_url, creator, source_url, permission, evidence, checked_on)
 *   else found.refused   // the files looked at and why each was not taken
 *
 * Every call has a timeout (`timeoutMs`, 15 s each), so a slow answer never holds a run up.
 */
import type { ImageRow } from "../src/shared/schema";
import { MODIFICATIONS } from "./image-provenance";
import { foldName } from "../src/shared/discovery";

export type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;
const UA = "trip-engine-planner/1.0 (private trip app)";

/** What a licence lets us do with a photo we resize and crop, credited: `null` is never. */
export function reusableLicence(short: string): "public-domain" | "open-license" | null {
  const s = short.trim();
  if (/^(cc0|cc-zero)\b/i.test(s) || /^(public domain|pd(m)?\b|pd-)/i.test(s)) return "public-domain";
  // CC BY and CC BY-SA, any version; never NC (non-commercial terms to track) or ND (we crop), and nothing else.
  if (/^cc[ -]by(-sa)?[ -]\d(\.\d)?( [a-z]{2,})?$/i.test(s)) return "open-license";
  return null;
}

export interface OpenPhoto {
  /** "File:…" on Commons. */
  file: string;
  /** A ~1600 px rendition to download. */
  url: string;
  /** The photo's record, without its item id and stored file name. */
  record: Omit<ImageRow, "id" | "file">;
}

export interface Lookup {
  photo?: OpenPhoto;
  /** Each file looked at and not taken, with why. */
  refused: { file: string; why: string }[];
}

const strip = (html?: string) => html?.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() || undefined;

async function get(fetch: Fetch, host: string, params: Record<string, string>, timeoutMs: number): Promise<Record<string, unknown>> {
  const u = new URL(`https://${host}/w/api.php`);
  for (const [k, v] of Object.entries({ format: "json", formatversion: "2", origin: "*", ...params })) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`${host} answered ${r.status}`);
  return (await r.json()) as Record<string, unknown>;
}

const FILLER = new Set(["the", "and", "for", "del", "las", "los"]);
const wordsOf = (s: string) => new Set(foldName(s).split(" ").filter((w) => w.length > 2 && !FILLER.has(w)));

/**
 * Whether a title names the place: it has more than half of the name's words. No one looks at what `images auto` picks, and a search
 * answers with whatever shares one word (a person's portrait for a show, a house in a suburb of the same name). A name with no word
 * to compare is not judged.
 */
export function titleNames(title: string, place: string): boolean {
  const want = [...wordsOf(place)];
  const have = wordsOf(title);
  return !want.length || want.filter((w) => have.has(w)).length * 2 > want.length;
}

type Page = { title?: string; index?: number; pageimage?: string; imageinfo?: Record<string, unknown>[] };
const pages = (j: Record<string, unknown>) => ((j.query as { pages?: Page[] } | undefined)?.pages ?? []) as Page[];

/** One file's own page, judged: the photo with its record, or why it is not taken. */
function judge(file: string, ii: Record<string, unknown>, today: string, minWidth: number): OpenPhoto | { why: string } {
  const md = (ii.extmetadata ?? {}) as Record<string, { value?: string }>;
  const licence = strip(md.LicenseShortName?.value) ?? "";
  const basis = reusableLicence(licence);
  if (!basis) return { why: `licence "${licence || "none"}" does not permit reuse with attribution` };
  if (/\.(svg|gif|tiff?)$/i.test(file) || Number(ii.width ?? 0) < minWidth) return { why: "not a photo big enough to show" };
  const author = strip(md.Attribution?.value) || strip(md.Artist?.value);
  const name = author?.match(/taken by ([^.]+)\./i)?.[1]?.trim() ?? author;
  if (basis === "open-license" && !name) return { why: "no author on the file page to credit" };
  // Commons still writes some of these links without the s.
  const licenceUrl = md.LicenseUrl?.value?.replace(/^http:\/\/(?=creativecommons\.org\/)/, "https://");
  if (basis === "open-license" && !licenceUrl) return { why: "no link to the licence text" };
  return {
    file,
    url: String(ii.thumburl || ii.url),
    record: {
      credit: name ? `Photo: ${name.slice(0, 80)} / Wikimedia Commons` : "Wikimedia Commons",
      license: licence,
      ...(licenceUrl ? { license_url: licenceUrl } : {}),
      ...(name ? { creator: name } : {}),
      source_url: String(ii.descriptionurl),
      title: file.replace(/^File:/, "").replace(/\.[a-z0-9]+$/i, ""),
      modifications: MODIFICATIONS,
      permission: basis,
      evidence: `Commons file page metadata: ${licence}`,
      checked_on: today,
    },
  };
}

/** What the file pages of these Commons files say, by title. */
async function filePages(fetch: Fetch, files: readonly string[], timeoutMs: number): Promise<Map<string, Record<string, unknown> | undefined>> {
  const info = await get(fetch, "commons.wikimedia.org", { action: "query", titles: files.join("|"), prop: "imageinfo", iiprop: "url|extmetadata|size", iiurlwidth: "1600" }, timeoutMs);
  return new Map(pages(info).map((p) => [p.title ?? "", p.imageinfo?.[0]]));
}

/** One named Commons file ("File:…"), by the same rules: a person chose it, so its title is not asked to name the place. */
export async function commonsFile(title: string, o: { fetch: Fetch; timeoutMs?: number; today?: string; minWidth?: number }): Promise<OpenPhoto | { why: string }> {
  const name = title.replace(/_/g, " ");
  const ii = (await filePages(o.fetch, [name], o.timeoutMs ?? 15_000)).get(name);
  return ii ? judge(name, ii, o.today ?? new Date().toISOString().slice(0, 10), o.minWidth ?? 800) : { why: "no such file on Wikimedia Commons" };
}

/** The best openly licensed photo Commons has for `query`: the lead image of the matching Wikipedia article first, then a Commons search. */
export async function commonsPhoto(query: string, o: { fetch: Fetch; timeoutMs?: number; today?: string; minWidth?: number }): Promise<Lookup> {
  const timeoutMs = o.timeoutMs ?? 15_000;
  const today = o.today ?? new Date().toISOString().slice(0, 10);
  const files: string[] = [];
  const refused: Lookup["refused"] = [];
  // A lead image is judged by its article's title (a file can be called anything), a search hit by its own.
  const add = (f: string, title: string) => {
    if (files.includes(f)) return;
    if (titleNames(title, query)) files.push(f);
    else if (!refused.some((r) => r.file === f)) refused.push({ file: f, why: `"${title}" does not name the place` });
  };
  const lead = await get(o.fetch, "en.wikipedia.org", { action: "query", generator: "search", gsrsearch: query, gsrlimit: "3", prop: "pageimages", piprop: "name" }, timeoutMs);
  for (const p of pages(lead).sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) if (p.pageimage) add(`File:${p.pageimage.replace(/_/g, " ")}`, p.title ?? "");
  const search = await get(o.fetch, "commons.wikimedia.org", { action: "query", list: "search", srsearch: `${query} filetype:bitmap`, srnamespace: "6", srlimit: "8" }, timeoutMs);
  for (const s of (search.query as { search?: { title: string }[] } | undefined)?.search ?? []) add(s.title, s.title.replace(/^File:/, "").replace(/\.[a-z0-9]+$/i, ""));
  if (!files.length) return { refused };
  const byTitle = await filePages(o.fetch, files.slice(0, 20), timeoutMs);
  for (const file of files) {
    const ii = byTitle.get(file);
    if (!ii) continue;
    const judged = judge(file, ii, today, o.minWidth ?? 800);
    if ("why" in judged) refused.push({ file, why: judged.why });
    else return { refused, photo: judged };
  }
  return { refused };
}

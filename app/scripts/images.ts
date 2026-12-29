/**
 * Item photos (roadmap 5.2a): the draft plan's photo rows, over the Trip API, and WebP files in the trip's storage (served by the
 * worker at /api/img/<file>-t|m|f.webp). The rows are read from GET /api/triage/plan/draft and written through
 * PUT|DELETE /api/triage/plan/images/:id, the routes and checks every plan write uses; people see them once the draft is published.
 *
 *   npm run images -- missing                              # stops and Explore options that should have a photo (src/shared/photos.ts) but don't
 *   npm run images -- audit                                # photos on logistics stops (transfers, flights, airports) to remove
 *   npm run images -- remove <id> [<id>…]                  # drop rows
 *   npm run images -- add <id> https://venue.example/page  # a page (the venue's own site, a guide, a press article): its share image (og:image),
 *                                                          # credited to the site, with the page as its source and today as the day it was found
 *   npm run images -- add <id> https://…/photo.jpg --credit "Photo: Jane Doe" --source https://…/the-page   # an image address: whose it is, and its page
 *   npm run images -- add <id> https://share.google/…     # a Google Images share link: the image, credited to its page
 *   npm run images -- find <id> [--q "search words"] [--sheet "$SCRATCH/<id>.jpg"]
 *                                                          # openly licensed candidates, for when one is as good: Wikimedia (numbered; ★ = Featured/Quality/
 *                                                          # Valued first), then CC-licensed photos from Flickr and others via Openverse; optional contact sheet
 *   npm run images -- find <id> --logo [--q "brand"] [--sheet …]
 *                                                          # the brand's (or airline's) logo on Commons, for a stop with no photo we may show
 *   npm run images -- add <id> "File:Brand logo.svg" --logo [--symbol left|right]   # --symbol: just the symbol at one end of a wide wordmark
 *                                                          # a logo: placed whole on white (never cropped); shows in the stop's small tile
 *   npm run images -- add <id> openverse:<id>              # an Openverse candidate: licence, author and page filled in
 *   npm run images -- add <id> "File:Some photo.jpg"       # a Commons file: credit, licence and source filled in
 *   npm run images -- add <id> https://…/photo.jpg --credit "Photo: Jane Doe" --source https://… --permission permission-granted --evidence "…"
 *                                                          # when a permission WAS checked: record it
 *   npm run images -- auto <id> [<id>…] [--dry-run]        # these places, where they have no photo: the first openly licensed Commons photo (CC0, CC BY,
 *                                                          # CC BY-SA, public domain) with its licence, author and credit, stored and put in
 *                                                          # the draft (scripts/commons-photo.ts); no agent chooses it (roadmap O.9)
 *                                                          # so a file whose title does not name the place is not taken
 *   npm run images -- auto --all [--limit 10] [--dry-run]  # every place in the trip with no photo, whoever added it
 *   npm run images -- share <id> <id with the photo>      # same photo as another item
 *   npm run images -- push                                 # upload any photo the server doesn't have yet (makes a missing -m from the -f)
 *
 * `add` makes a ~320px square thumbnail, a ≤800px phone size and a ≤1280px full-size WebP (kept in app/.images/, git-ignored),
 * uploads all three through PUT /api/triage/images (`--no-upload` skips it, then `push` later), and writes the row to the draft.
 * Every photo is a copy the trip stores: the app never shows an image from another site's address.
 * Every photo records where it came from (CLAUDE.md: photos record their credit and source; decided 2026-12-10). A photo found online
 * is `credited`: the page it came from, the credit as that page gives it, and the day it was found; the row is refused without all
 * three. A Commons or Openverse file brings its own licence and author. --permission open-license|public-domain|permission-granted
 * with --evidence "where it says so" (and --license, --license-url, --creator as they apply) records a permission that was checked.
 * Only a photo of the place: never a picture behind a sign-in or a paywall, and never one whose subject is a private person.
 *
 *   npm run images -- provenance [--check]        # photos by what they record; --check re-reads every Commons licence
 *   npm run images -- apply-provenance <file.json> # after an audit: { "<id>": { field: value } }, all rows validated before writing
 *
 * Which trip and who: as `npm run plan` (scripts/plan.ts): `TRIP_API_URL`, then `TRIP_RUN_TOKEN` (a claimed run), else
 * `TRIAGE_TOKEN`; the Access service token when Access sits in front. app/.triage.env is read for any of them the environment lacks.
 * Exit code: 0 done, 1 refused, 2 usage.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path, { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { commonsProvenance, type CommonsMeta, LOGO_MODIFICATIONS, manualProvenance, type OpenverseRecord, openverseLicense, openverseProvenance } from "./image-provenance";
import { type ApiConfig, ApiError, headersFor } from "./import/api";
import { type Io, makeClient, UsageError } from "./plan";
import { ITEM_COLLECTIONS, type PlanSource, type Row } from "../src/shared/plan/source";
import { type PhotoItem, showsImage, wantsLogo, wantsPhoto } from "../src/shared/photos";
import { ImageRow } from "../src/shared/schema";
import { photoRuleOf, photoRuleProblems } from "../src/shared/photo-rule";
import { type Flags, unknownFlag, wantsHelp } from "./cli-flags";
import { commonsPhoto } from "./commons-photo";
import { withClaim } from "./run-claim";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const COLUMNS = ["id", "file", "kind", "credit", "license", "source_url", "title", "creator", "license_url", "modifications", "permission", "evidence", "checked_on", "uploaded_by"] as const;
const UA = "trip-engine-planner/1.0 (private trip app; owner@example.test)";

// ---------------------------------------------------------------- args
/** Takes `--name [value]` out of `argv`: undefined when absent, "" when it has no value. */
function takeFlag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  const bare = v === undefined || v.startsWith("--");
  argv.splice(i, bare ? 1 : 2);
  return bare ? "" : v;
}

// ---------------------------------------------------------------- the draft's photo rows
interface Draft {
  source: PlanSource;
  stamps: Record<string, Record<string, string> | undefined>;
  /** Which new photos the deployment stores (GET /plan/draft): `open` unless it says `credited`. */
  photo_rule?: string;
}
type Client = ReturnType<typeof makeClient>;

const photoRows = (d: Draft): ImageRow[] => d.source.images.rows.map((r) => ImageRow.parse(r));
/** A row as the write route takes it: text fields, none empty, only the photo table's columns. */
const rowData = (r: ImageRow): Row => Object.fromEntries(COLUMNS.flatMap((c) => (r[c] === undefined || r[c] === "" ? [] : [[c, String(r[c])]])));
/** One photo row into the draft, from the version this command read: someone else's newer change is a conflict, never an overwrite. */
async function putPhoto(api: Client, d: Draft, row: ImageRow) {
  const parsed = ImageRow.parse(row);
  const base = d.stamps.images?.[parsed.id];
  const put = (seen: { base?: string; absent?: true }) => api.call("PUT", `/images/${encodeURIComponent(parsed.id)}`, { data: rowData(parsed), ...seen });
  try {
    await put(base ? { base } : { absent: true });
  } catch (e) {
    // A Worker from before `absent` refuses the field by name: a run takes its tools from `main`, which can be ahead of what is deployed.
    if (!(e instanceof ApiError) || e.status !== 400 || !/\babsent\b/.test(e.message)) throw e;
    await put({});
  }
}

// ---------------------------------------------------------------- plan data
interface Item {
  id: string;
  name_en: string;
  name_local?: string;
  status?: string;
  /** For wantsPhoto: which collection, and the row's own kind. */
  photo: PhotoItem;
}
function items(d: Draft): Map<string, Item> {
  const m = new Map<string, Item>();
  for (const c of ITEM_COLLECTIONS)
    for (const r of d.source.items[c].rows)
      if (r.id)
        m.set(r.id, {
          id: r.id,
          name_en: r.name_en || [r.kind, r.number, r.from_city && `${r.from_city} → ${r.to_city}`].filter(Boolean).join(" "),
          name_local: r.name_local || undefined,
          status: r.status,
          photo: { file: c, kind: r.kind || undefined },
        });
  return m;
}
function itineraryRefs(d: Draft): { ref: string; date: string; title: string; kind?: string }[] {
  const out: { ref: string; date: string; title: string; kind?: string }[] = [];
  const days = d.source.days.filter((x) => /^\d{4}-\d{2}-\d{2}\.md$/.test(x.name)).sort((a, b) => a.name.localeCompare(b.name));
  for (const day of days)
    for (const s of (Array.isArray(day.data.stops) ? day.data.stops : []) as { ref?: string; title: string; kind?: string }[])
      if (s.ref) out.push({ ref: s.ref, date: day.name.slice(0, 10), title: s.title, kind: s.kind });
  return out;
}

/**
 * The places that should show a photo and have none: itinerary stops (in day order, once each) and Explore options (food, experiences,
 * shops, areas) that are on no day. Hotels, transport, drivers and stations show none (src/shared/photos.ts wantsPhoto).
 */
function photoless(d: Draft): { stops: { ref: string; date: string; title: string }[]; options: Item[] } {
  const have = new Set(photoRows(d).map((r) => r.id));
  const all = items(d);
  const refs = itineraryRefs(d);
  const stops: { ref: string; date: string; title: string }[] = [];
  for (const s of refs) if (wantsPhoto(s, all.get(s.ref)?.photo) && !have.has(s.ref) && !stops.some((x) => x.ref === s.ref)) stops.push(s);
  const OPTION_FILES = new Set(["restaurants", "experiences", "shopping", "destinations", "places"]);
  const options = [...all.values()].filter(
    (x) => OPTION_FILES.has(x.photo.file) && x.status !== "rejected" && wantsPhoto({ ref: x.id }, x.photo) && !have.has(x.id) && !refs.some((r) => r.ref === x.id) && !(x.photo.file === "places" && x.photo.kind !== "area" && x.photo.kind !== "sight"),
  );
  return { stops, options };
}

// ---------------------------------------------------------------- wikimedia
interface Candidate {
  file: string; // "File:…"
  url: string; // ~1600px rendition
  /** A small preview for the contact sheet, when the source has one (Openverse). */
  thumb?: string;
  page?: string; // the article it was found on
  credit?: string;
  license?: string;
  /** Licence, author and title as the file page gives them. */
  meta: CommonsMeta;
  source_url: string;
  width?: number;
  height?: number;
}
const strip = (html?: string) => html?.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() || undefined;

async function api(host: string, params: Record<string, string>) {
  const u = new URL(`https://${host}/w/api.php`);
  for (const [k, v] of Object.entries({ format: "json", formatversion: "2", origin: "*", ...params })) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`${host} ${r.status}`);
  return r.json() as Promise<{ query?: { pages?: Record<string, unknown>[] } }>;
}

/** Credit, licence and a ~1600px URL for Commons files. */
async function commonsInfo(files: string[]): Promise<Candidate[]> {
  if (!files.length) return [];
  const j = await api("commons.wikimedia.org", { action: "query", titles: files.join("|"), prop: "imageinfo", iiprop: "url|extmetadata|size", iiurlwidth: "1600" });
  const out: Candidate[] = [];
  for (const p of j.query?.pages ?? []) {
    const ii = (p.imageinfo as Record<string, unknown>[] | undefined)?.[0];
    if (!ii) continue;
    const md = (ii.extmetadata ?? {}) as Record<string, { value?: string }>;
    const artist = strip(md.Artist?.value);
    const meta: CommonsMeta = { title: p.title as string, artist: artist ?? "", attribution: strip(md.Attribution?.value) ?? "", license: strip(md.LicenseShortName?.value) ?? "", licenseUrl: md.LicenseUrl?.value ?? "" };
    out.push({
      meta,
      file: p.title as string,
      url: (ii.thumburl as string) || (ii.url as string),
      credit: artist ? `Photo: ${(meta.attribution || (artist.match(/taken by ([^.]+)\./i)?.[1] ?? artist)).slice(0, 80)} / Wikimedia Commons` : "Wikimedia Commons",
      license: strip(md.LicenseShortName?.value),
      source_url: ii.descriptionurl as string,
      width: ii.width as number,
      height: ii.height as number,
    });
  }
  return out;
}

async function find(io: Io, q: string, zh?: string): Promise<Candidate[]> {
  const files = new Map<string, string | undefined>(); // file -> page
  // 1. The lead image of the best-matching Wikipedia articles (English, then the local language).
  for (const [host, query] of [["en.wikipedia.org", q], ["zh.wikipedia.org", zh]] as const) {
    if (!query) continue;
    const j = await api(host, { action: "query", generator: "search", gsrsearch: query, gsrlimit: "4", prop: "pageimages", piprop: "name" });
    for (const p of (j.query?.pages ?? []).sort((a, b) => (a.index as number) - (b.index as number)))
      if (p.pageimage) files.set(`File:${String(p.pageimage).replace(/_/g, " ")}`, `${host}: ${p.title}`);
  }
  // 2. Commons' curated photos first (community-reviewed for technical quality: sharp, well exposed,
  //    well composed), marked ★ in the list; then a plain Commons search.
  for (const cat of ["Featured_pictures_on_Wikimedia_Commons", "Quality_images", "Valued_images_sorted_by_promotion_date"]) {
    const qi = await api("commons.wikimedia.org", { action: "query", list: "search", srsearch: `${q} incategory:${cat}`, srnamespace: "6", srlimit: "6" });
    for (const s of ((qi.query as { search?: { title: string }[] } | undefined)?.search ?? [])) if (!files.has(s.title)) files.set(s.title, `★ ${cat.split("_")[0].toLowerCase()}`);
  }
  const c = await api("commons.wikimedia.org", { action: "query", list: "search", srsearch: `${q} filetype:bitmap`, srnamespace: "6", srlimit: "8" });
  for (const s of ((c.query as { search?: { title: string }[] } | undefined)?.search ?? [])) if (!files.has(s.title)) files.set(s.title, "commons search");
  const info = await commonsInfo([...files.keys()]);
  const commons = info
    .map((x) => ({ ...x, page: files.get(x.file) }))
    .filter((x) => !/\.(svg|gif|tif)$/i.test(x.file) && (x.width ?? 0) >= 800)
    .sort((a, b) => Number(!!b.page?.startsWith("★")) - Number(!!a.page?.startsWith("★")) || [...files.keys()].indexOf(a.file) - [...files.keys()].indexOf(b.file));
  // 3. Openverse: CC-licensed photos from Flickr and other sites, many of places Commons has nothing of
  //    (shops, new malls, Instagram spots). Only licences that allow our edits.
  const open = await openverse(q).catch((e) => (io.out(`  (Openverse: ${e instanceof Error ? e.message : e})`), []));
  return [...commons, ...open];
}

const OPENVERSE = "https://api.openverse.org/v1/images/";
const openverseCandidate = (r: OpenverseRecord & { url: string; thumbnail?: string; width?: number | null; height?: number | null }): Candidate => ({
  file: `openverse:${r.id}`,
  url: r.url,
  thumb: r.thumbnail,
  page: `openverse: ${r.source ?? "web"}`,
  credit: r.creator ? `Photo: ${r.creator.slice(0, 80)} / ${r.source === "flickr" ? "Flickr" : (r.source ?? "Openverse")}` : undefined,
  license: openverseLicense(r.license, r.license_version),
  meta: { title: r.title ?? r.id, artist: r.creator ?? "", attribution: "", license: openverseLicense(r.license, r.license_version), licenseUrl: r.license_url ?? "" },
  source_url: r.foreign_landing_url,
  width: r.width ?? undefined,
  height: r.height ?? undefined,
});
async function openverse(q: string): Promise<Candidate[]> {
  const u = new URL(OPENVERSE);
  for (const [k, v] of Object.entries({ q, license: "by,by-sa,cc0,pdm", page_size: "12", mature: "false" })) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`${r.status}`);
  const j = (await r.json()) as { results: Parameters<typeof openverseCandidate>[0][] };
  return j.results.map(openverseCandidate).filter((x) => (x.width ?? 1600) >= 800);
}

/** Logos on Commons: SVG and small PNGs are fine here (a logo is placed whole on a white canvas). */
async function findLogo(q: string): Promise<Candidate[]> {
  const c = await api("commons.wikimedia.org", { action: "query", list: "search", srsearch: `${q} logo`, srnamespace: "6", srlimit: "12" });
  const titles = ((c.query as { search?: { title: string }[] } | undefined)?.search ?? []).map((s) => s.title).filter((t) => /\.(svg|png)$/i.test(t));
  return (await commonsInfo(titles)).map((x) => ({ ...x, page: "commons logo" }));
}

/** A page's og:image (or twitter:image) and a site name for the credit. Follows redirects (share.google links). */
async function pageImage(pageUrl: string): Promise<{ image: string; site: string }> {
  const r = await fetch(pageUrl, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36" }, redirect: "follow" });
  if (!r.ok) throw new Error(`page ${r.status}: ${pageUrl}`);
  const html = await r.text();
  const meta = (prop: string) =>
    html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']+)["']`, "i"))?.[1] ??
    html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${prop}["']`, "i"))?.[1];
  const img = meta("og:image") ?? meta("twitter:image");
  if (!img) throw new Error(`no og:image on ${r.url}`);
  const host = new URL(r.url).hostname.replace(/^www\./, "");
  const site = meta("og:site_name") ?? (host.includes("michelin") ? "MICHELIN Guide" : host);
  return { image: new URL(img.replace(/&amp;/g, "&"), r.url).href, site };
}

// ---------------------------------------------------------------- processing
async function download(src: string): Promise<Buffer> {
  if (existsSync(src)) return readFileSync(src);
  // Wikimedia answers 429 to bursts: back off and retry.
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(src, { headers: { "User-Agent": UA, Accept: "image/*" } });
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    if (r.status !== 429 || attempt >= 4) throw new Error(`download ${r.status}: ${src}`);
    await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
  }
}
interface Sizes {
  file: string;
  thumb: Buffer;
  medium: Buffer;
  full: Buffer;
}
function keep(cache: string, s: Sizes): Sizes {
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, `${s.file}-t.webp`), s.thumb);
  writeFileSync(join(cache, `${s.file}-m.webp`), s.medium);
  writeFileSync(join(cache, `${s.file}-f.webp`), s.full);
  return s;
}
const toMedium = (img: ReturnType<typeof sharp>) => img.resize(800, 800, { fit: "inside", withoutEnlargement: true }).webp({ quality: 74 }).toBuffer();
async function process_(cache: string, bytes: Buffer): Promise<Sizes> {
  const file = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  const img = sharp(bytes, { failOn: "none" }).rotate();
  const thumb = await img.clone().resize(320, 320, { fit: "cover", position: sharp.strategy.attention }).webp({ quality: 72 }).toBuffer();
  const full = await img.clone().resize(1280, 1280, { fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
  const medium = await toMedium(img.clone());
  return keep(cache, { file, thumb, medium, full });
}
/**
 * A logo, whole on white: a square thumbnail (the stop's tile, the logo about 80% of it) and 16:10 medium and full
 * sizes (the sheet). Never cropped, so a wide wordmark stays readable; pick the brand's square symbol where there is one.
 */
async function processLogo(cache: string, bytes: Buffer, symbol?: "left" | "right"): Promise<Sizes> {
  let src = await sharp(bytes, { failOn: "none", density: 300 }).flatten({ background: "#ffffff" }).trim({ threshold: 10 }).png().toBuffer();
  // --symbol: a wide wordmark with its symbol at one end (an airline's roundel): keep that square.
  if (symbol) {
    const { width = 0, height = 0 } = await sharp(src).metadata();
    const side = Math.min(width, height);
    src = await sharp(src).extract({ left: symbol === "left" ? 0 : width - side, top: 0, width: side, height }).trim({ threshold: 10 }).png().toBuffer();
  }
  const file = createHash("sha256").update(src).digest("hex").slice(0, 12);
  const place = async (w: number, h: number, boxW: number, boxH: number, quality: number) => {
    const logo = await sharp(src).resize(boxW, boxH, { fit: "inside" }).png().toBuffer();
    return sharp({ create: { width: w, height: h, channels: 3, background: "#ffffff" } }).composite([{ input: logo, gravity: "center" }]).webp({ quality }).toBuffer();
  };
  return keep(cache, { file, thumb: await place(320, 320, 256, 256, 80), medium: await place(800, 500, 480, 280, 80), full: await place(1280, 800, 768, 448, 82) });
}

/** The trip's stored photos (`img/<name>`), through the triage routes with the same sign-in as the plan routes. */
function storage(cfg: ApiConfig, io: Io) {
  const url = (name = "") => `${cfg.base}/api/triage/images${name ? `/${name}` : ""}`;
  return {
    /** The phone size of a photo added before there was one, made from its full size (here, or else the server's copy). */
    async backfillMedium(cache: string, file: string) {
      const local = join(cache, `${file}-f.webp`);
      let full: Buffer;
      if (existsSync(local)) full = readFileSync(local);
      else {
        const r = await cfg.fetch(url(`${file}-f.webp`), { headers: headersFor(cfg, "plan") });
        if (!r.ok) throw new Error(`fetch ${file}-f.webp -> ${r.status}`);
        full = Buffer.from(await r.arrayBuffer());
      }
      mkdirSync(cache, { recursive: true });
      writeFileSync(join(cache, `${file}-m.webp`), await toMedium(sharp(full, { failOn: "none" })));
    },
    async upload(name: string, body: Buffer) {
      // The worker allows 120 changes a minute; on a 429 wait out the window (Retry-After) and try again.
      for (let attempt = 0; ; attempt++) {
        const r = await cfg.fetch(url(name), { method: "PUT", headers: { ...headersFor(cfg, "plan"), "content-type": "image/webp" }, body: new Uint8Array(body) });
        if (r.ok) return;
        if (r.status !== 429 || attempt >= 3) throw new Error(`upload ${name} -> ${r.status}: ${(await r.text()).slice(0, 200)}`);
        const wait = Number(r.headers.get("retry-after") ?? 60) + 2;
        io.out(`  (rate limited; waiting ${wait}s)`);
        await new Promise((res) => setTimeout(res, wait * 1000));
      }
    },
    async uploaded(): Promise<Set<string>> {
      const r = await cfg.fetch(url(), { headers: headersFor(cfg, "plan") });
      if (!r.ok) throw new Error(`list -> ${r.status}: ${(await r.text()).slice(0, 200)}`);
      return new Set(((await r.json()) as { names: string[] }).names);
    },
  };
}

/** A grid of numbered candidates, to look at before choosing. */
async function contactSheet(io: Io, cands: Candidate[], out: string, current?: string, logo = false) {
  const W = 360;
  const H = 240;
  // One at a time: parallel thumbnail requests get rate-limited.
  const tiles: ({ input: Buffer; left: number; top: number } | undefined)[] = [];
  for (const [i, c] of cands.slice(0, 11).entries()) {
    try {
      // Wikimedia's standard 330px step (cheap, and allowed); the full URL if that size isn't there.
      const small = c.thumb ?? c.url.replace(/\/(\d+)px-/, "/330px-");
      const b = await download(small).catch(() => download(c.url));
      const label = Buffer.from(`<svg width="${W}" height="${H}"><rect x="0" y="0" width="44" height="34" fill="black" opacity="0.7"/><text x="10" y="25" font-size="22" font-family="sans-serif" fill="white">${i + 1}</text></svg>`);
      const img = logo ? sharp(b, { density: 150 }).flatten({ background: "#ffffff" }).resize(W, H, { fit: "contain", background: "#ffffff" }) : sharp(b).resize(W, H, { fit: "cover" });
      tiles.push({ input: await img.composite([{ input: label }]).jpeg().toBuffer(), left: (i % 4) * W, top: Math.floor(i / 4) * H });
    } catch (e) {
      io.out(`  (no preview for ${i + 1}: ${e instanceof Error ? e.message : e})`);
      tiles.push(undefined);
    }
  }
  // Tile 0 (top left, outlined): the photo the item has now, to compare against.
  if (current && existsSync(current)) {
    tiles.forEach((x) => {
      if (!x) return;
      const i = (x.top / H) * 4 + x.left / W + 1;
      x.left = (i % 4) * W;
      x.top = Math.floor(i / 4) * H;
    });
    const label = Buffer.from(`<svg width="${W}" height="${H}"><rect x="2" y="2" width="${W - 4}" height="${H - 4}" fill="none" stroke="#e33" stroke-width="5"/><rect x="0" y="0" width="120" height="34" fill="#e33"/><text x="10" y="25" font-size="22" font-family="sans-serif" fill="white">0 now</text></svg>`);
    tiles.unshift({ input: await sharp(current).resize(W, H, { fit: "cover" }).composite([{ input: label }]).jpeg().toBuffer(), left: 0, top: 0 });
  }
  const ok = tiles.filter((x): x is NonNullable<typeof x> => !!x);
  const rows = Math.ceil(ok.length / 4) || 1;
  await sharp({ create: { width: 4 * W, height: rows * H, channels: 3, background: "#ddd" } }).composite(ok).jpeg({ quality: 80 }).toFile(out);
}

// ---------------------------------------------------------------- commands
const USAGE = "usage: images missing | audit | remove <id>… | find <id> [--q …] [--logo] [--sheet <file.jpg>] | add <id> <source> [--logo] [--permission … --evidence …] [--no-upload] | auto <id>… [--dry-run] | auto --all [--limit n] [--dry-run] | share <id> <from id> | push | provenance [--check] | apply-provenance <file.json>";

/** The flags each command has: any other is refused before anything is read or written. */
const FLAGS: Record<string, Flags> = {
  missing: {},
  audit: {},
  remove: {},
  find: { value: ["q", "sheet"], bare: ["logo"] },
  add: { value: ["symbol", "credit", "license", "source", "permission", "evidence", "license-url", "creator", "title"], bare: ["no-upload", "logo"] },
  auto: { value: ["limit"], bare: ["all", "dry-run"] },
  share: {},
  push: {},
  provenance: { bare: ["check"] },
  "apply-provenance": {},
};

/**
 * Run one command against the trip at `cfg.base`. Returns the exit code. `cache` is where processed WebP files are kept
 * (app/.images by default): `push` uploads from there.
 */
export async function images(args: string[], cfg: ApiConfig, io: Io, cache = join(APP, ".images")): Promise<number> {
  const argv = [...args];
  const flag = (name: string) => takeFlag(argv, name);
  const plan = makeClient(cfg);
  const draft = () => plan.call<Draft>("GET", "/draft");
  const store = storage(cfg, io);
  const cmd = argv[0];
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return 0;
  }
  const unknown = Object.hasOwn(FLAGS, cmd ?? "") ? unknownFlag(argv.slice(1), FLAGS[cmd]) : undefined;
  if (unknown) throw new UsageError(`images ${cmd} has no ${unknown}. Nothing was done.\n${USAGE}`);
  if (cmd === "missing" || cmd === "audit") {
    const d = await draft();
    const rows = photoRows(d);
    const have = new Set(rows.map((r) => r.id));
    const all = items(d);
    const refs = itineraryRefs(d);
    // A ref wants a photo if any of its stops does (src/shared/photos.ts).
    const wanted = new Set(refs.filter((s) => wantsPhoto(s, all.get(s.ref)?.photo)).map((s) => s.ref));
    if (cmd === "audit") {
      // Photos on logistics (a transfer, a flight, an airport): remove them, the app shows an icon row.
      const onDays = new Set(refs.map((s) => s.ref));
      // A logo may sit on any stop (showsImage), a flight included.
      const extra = rows.filter((r) => onDays.has(r.id) && !wanted.has(r.id) && !refs.some((s) => s.ref === r.id && showsImage(s, all.get(r.id)?.photo, r.kind)));
      io.out(extra.length ? "Photos the itinerary doesn't need (getting there, not the place):" : "No unneeded photos.");
      for (const r of extra) io.out(`  ${r.id.padEnd(28)} ${all.get(r.id)?.name_en ?? ""}   → npm run images -- remove ${r.id}`);
      return 0;
    }
    const { stops, options } = photoless(d);
    const seen = new Set<string>(stops.map((s) => s.ref));
    // Which new photos this deployment stores (src/shared/photo-rule.ts): the trip skills read this line.
    const rule = photoRuleOf(d.photo_rule);
    io.out(rule === "open" ? "Photo rule: open (a photo a person uploaded, or an openly licensed one: images auto, images find)" : "Photo rule: credited (also a photo found online, with its credit and source page)");
    io.out("Itinerary stops without a photo (a brand's store with no photo of the place: its logo, find --logo):");
    for (const s of stops) io.out(`  ${s.ref.padEnd(28)} ${s.date}  ${all.get(s.ref)?.name_en ?? s.title}`);
    // Flights and trains show their airline's or ferry operator's logo in the icon tile.
    const logos = refs.filter((s) => wantsLogo(s, all.get(s.ref)?.photo) && !have.has(s.ref));
    if (logos.length) {
      io.out("Flights and trains without their operator's logo (share one: npm run images -- share <id> <id with the logo>):");
      for (const s of logos) {
        if (seen.has(s.ref)) continue;
        seen.add(s.ref);
        io.out(`  ${s.ref.padEnd(28)} ${s.date}  ${all.get(s.ref)?.name_en ?? s.title}`);
      }
    }
    if (options.length) {
      io.out("Options in Explore without a photo:");
      for (const x of options) io.out(`  ${x.id.padEnd(28)} ${(x.status ?? "").padEnd(11)} ${x.name_en}`);
    }
    return 0;
  }
  if (cmd === "auto") {
    // Openly licensed photos with no agent choosing (roadmap O.9): for each place with none, the first Commons photo whose licence permits
    // reuse with attribution (scripts/commons-photo.ts), stored as a copy with its licence, author, credit and source. The places are named,
    // so a run never puts a photo nobody looked at on a row it did not write; --all is every place, and --limit caps it.
    // The bare flags come out by hand: `takeFlag` would take the id after one as its value.
    const bare = (name: string) => {
      const i = argv.indexOf(`--${name}`);
      return i >= 0 && argv.splice(i, 1).length > 0;
    };
    const dry = bare("dry-run");
    const every = bare("all");
    const cap = flag("limit");
    const limit = Number(cap ?? 10);
    const ids = [...new Set(argv.slice(1))];
    if (every === ids.length > 0 || (cap !== undefined && !every)) throw new UsageError("usage: images auto <id> [<id>…] [--dry-run]   (the places you added), or images auto --all [--limit n] [--dry-run]   (every place with no photo)");
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new UsageError("--limit is a whole number from 1 to 50");
    const d = await draft();
    const all = items(d);
    const { stops, options } = photoless(d);
    const open = [...stops.map((s) => s.ref), ...options.map((x) => x.id)];
    const strangers = ids.filter((id) => !all.has(id));
    if (strangers.length) throw new UsageError(`no item with id ${strangers.join(", ")} in the draft`);
    for (const id of ids) if (!open.includes(id)) io.out(`  ${id}: skipped (it has a photo, or is not shown with one)`);
    const todo = every ? open.slice(0, limit) : ids.filter((id) => open.includes(id));
    let added = 0;
    for (const id of todo) {
      const it = all.get(id);
      if (!it) continue;
      const query = it.name_en.replace(/\s*\([^)]*\)/g, "");
      const found = await commonsPhoto(query, { fetch }).catch((e: unknown) => (io.out(`  ${id}: Commons did not answer (${e instanceof Error ? e.message : e})`), null));
      if (!found) continue;
      if (!found.photo) {
        io.out(`  ${id}: no openly licensed photo found${found.refused.length ? ` (${found.refused.length} refused: ${found.refused.slice(0, 3).map((r) => r.why).join("; ")})` : ""}`);
        continue;
      }
      const row = ImageRow.parse({ id, file: "000000000000", ...found.photo.record });
      const ruled = photoRuleProblems(row, photoRuleOf(d.photo_rule));
      if (ruled.length) throw new Error(ruled.join("; "));
      if (dry) {
        io.out(`  ${id}: would add ${found.photo.file} [${row.license}] ${row.credit}`);
        continue;
      }
      const { file, thumb, medium, full } = await process_(cache, await download(found.photo.url));
      await store.upload(`${file}-t.webp`, thumb);
      await store.upload(`${file}-m.webp`, medium);
      await store.upload(`${file}-f.webp`, full);
      try {
        await putPhoto(plan, d, { ...row, file });
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 409) throw e;
        io.out(`  ${id}: skipped (someone gave it a photo meanwhile)`);
        continue;
      }
      added++;
      io.out(`  ${id} -> ${file} ${found.photo.file} [${row.license}] ${row.credit}`);
    }
    io.out(`${dry ? "Dry run: " : ""}${added} added of ${todo.length} looked up (${stops.length + options.length} places without a photo). Publish to show them.`);
    return 0;
  }
  if (cmd === "remove") {
    const ids = argv.slice(1);
    if (!ids.length) throw new UsageError("usage: images remove <id> [<id>…]");
    const have = new Set(photoRows(await draft()).map((r) => r.id));
    const gone = ids.filter((id) => have.has(id));
    if (!gone.length) throw new UsageError(`no photo for ${ids.join(", ")}`);
    for (const id of gone) await plan.call("DELETE", `/images/${encodeURIComponent(id)}`);
    io.out(`removed ${gone.length} row(s) from the draft; the files stay in storage (other rows may share them)`);
    return 0;
  }
  if (cmd === "find") {
    const q = flag("q");
    const sheet = flag("sheet");
    const logo = flag("logo") !== undefined;
    const id = argv[1];
    if (!id) throw new UsageError('usage: images find <id> [--q "search words"] [--logo] [--sheet <file.jpg>]');
    const d = await draft();
    const it = items(d).get(id);
    if (!it && !q) throw new UsageError(`unknown id ${id}; pass --q "search words"`);
    const query = q ?? it!.name_en.replace(/\s*\([^)]*\)/g, "");
    const cands = logo ? await findLogo(query) : await find(io, query, q ? undefined : it?.name_local);
    io.out(`${cands.length} candidates for "${query}"${it?.name_local ? ` / ${it.name_local}` : ""}:`);
    cands.forEach((c, i) => io.out(`  ${String(i + 1).padStart(2)}. ${c.file}  ${c.width}x${c.height}  [${c.license ?? "?"}] ${c.credit ?? ""}  (${c.page})`));
    if (sheet && cands.length) {
      const now = photoRows(d).find((r) => r.id === id);
      await contactSheet(io, cands, sheet, now && join(cache, `${now.file}-f.webp`), logo);
      io.out(`Contact sheet: ${sheet}`);
    }
    return 0;
  }
  if (cmd === "add") {
    const noUpload = flag("no-upload") !== undefined;
    const logo = flag("logo") !== undefined;
    const symbol = flag("symbol") as "left" | "right" | undefined;
    if (symbol && symbol !== "left" && symbol !== "right") throw new UsageError("--symbol left|right");
    const credit = flag("credit");
    const license = flag("license");
    const source = flag("source");
    const manual = { permission: flag("permission"), evidence: flag("evidence"), licenseUrl: flag("license-url"), creator: flag("creator"), title: flag("title"), license };
    const today = new Date().toISOString().slice(0, 10);
    const [id, src] = argv.slice(1);
    if (!id || !src) throw new UsageError("usage: images add <id> <File:…|openverse:<id>|image url|page url|path> [--credit …] [--source …] [--permission … --evidence …] [--no-upload]");
    const d = await draft();
    if (!items(d).has(id)) throw new UsageError(`unknown id ${id} (add its row first: npm run plan -- add …)`);
    // A wrong flag fails before any network call. A Commons or Openverse file brings its own record.
    const fromCommons = src.startsWith("File:") || /commons\.wikimedia\.org\/wiki\/File:/.test(src);
    const fromOpenverse = src.startsWith("openverse:");
    if (!fromCommons && !fromOpenverse) manualProvenance(manual, today);
    // An image address (or a file on disk) is where the bytes come from, never the page the photo is credited to: that page is --source.
    // A download address may carry signed query data, and it is not where a person can see whose photo it is.
    const googleShare = /^https:\/\/(share\.google|(www\.)?google\.[a-z.]+\/imgres)/.test(src);
    const directImage = !/^https?:/.test(src) || /\.(jpe?g|png|webp|avif)(\?|$)/i.test(src);
    if (!fromCommons && !fromOpenverse && !googleShare && directImage && !source) throw new UsageError("this photo needs the page it came from: --source https://… (the image's own address is not its source page)");
    let url = src;
    let meta: Partial<Candidate> = {};
    // A Google Images share (share.google/… or google.com/imgres?…): the image and the page it's from.
    if (googleShare) {
      const final = (await fetch(src, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36" }, redirect: "follow" })).url;
      const q = new URL(final).searchParams;
      if (!q.get("imgurl")) throw new Error(`couldn't read the image from ${src} (got ${final})`);
      url = q.get("imgurl")!;
      const page = q.get("imgrefurl") ?? undefined;
      meta = { source_url: page, credit: page ? `Photo: ${new URL(page).hostname.replace(/^www\./, "")}` : undefined };
    }
    let openRecord: OpenverseRecord | undefined;
    if (fromOpenverse) {
      const r = await fetch(`${OPENVERSE}${src.slice("openverse:".length)}/`, { headers: { "User-Agent": UA } });
      if (!r.ok) throw new Error(`Openverse ${r.status}: ${src}`);
      const rec = (await r.json()) as Parameters<typeof openverseCandidate>[0];
      openRecord = rec;
      const c = openverseCandidate(rec);
      url = c.url;
      meta = { source_url: c.source_url, credit: c.credit };
    }
    const commonsFile = src.startsWith("File:") ? src : src.match(/commons\.wikimedia\.org\/wiki\/(File:[^?#]+)/)?.[1];
    if (commonsFile) {
      const [c] = await commonsInfo([decodeURIComponent(commonsFile).replace(/_/g, " ")]);
      if (!c) throw new Error(`no such Commons file: ${commonsFile}`);
      url = c.url;
      meta = c;
    } else if (url === src && /^https?:/.test(src) && !/\.(jpe?g|png|webp|avif)(\?|$)/i.test(src)) {
      // A web page (a restaurant guide, an official site, a press article): use its share image (og:image).
      const page = await pageImage(src);
      url = page.image;
      meta = { source_url: src, credit: `Photo: ${page.site}` };
    }
    const provenance = openRecord ? openverseProvenance(openRecord, today) : meta.meta ? commonsProvenance(meta.meta, today) : manualProvenance(manual, today);
    const bytes = await download(url);
    const { file, thumb, medium, full } = logo ? await processLogo(cache, bytes, symbol) : await process_(cache, bytes);
    // A logo is credited as one ("Logo: <brand> / Wikimedia Commons"), and says it wasn't cropped.
    const shown = logo ? { kind: "logo" as const, modifications: symbol ? `Cropped to its symbol. ${LOGO_MODIFICATIONS}` : LOGO_MODIFICATIONS } : {};
    const autoCredit = logo ? meta.credit?.replace(/^Photo: /, "Logo: ").replace(/^Wikimedia Commons$/, "Logo: Wikimedia Commons") : meta.credit;
    const record = { id, file, ...provenance, ...shown, credit: credit ?? autoCredit, source_url: source ?? meta.source_url };
    // A photo shown on its credit and source needs both: say which flag is missing, in words, before the schema refuses the row.
    if (record.permission === "credited") {
      if (!record.credit) throw new UsageError('this photo needs its credit: --credit "Photo: <site or photographer, as the source page names it>"');
      if (!/^https?:/.test(record.source_url ?? "")) throw new UsageError("this photo needs the page it came from: --source https://…");
    }
    // The row's record passes the schema, and the deployment's photo rule (src/shared/photo-rule.ts), before anything is uploaded.
    const row = ImageRow.parse(record);
    const ruled = photoRuleProblems(row, photoRuleOf(d.photo_rule), photoRows(d).find((r) => r.id === id));
    if (ruled.length) throw new UsageError(`${ruled.join("; ")}. Look for an openly licensed photo instead: npm run images -- find ${id}, or npm run images -- auto ${id}`);
    // Then the files, so the draft never names a photo the trip does not hold.
    if (!noUpload) {
      await store.upload(`${file}-t.webp`, thumb);
      await store.upload(`${file}-m.webp`, medium);
      await store.upload(`${file}-f.webp`, full);
    }
    await putPhoto(plan, d, row);
    io.out(`${id} -> ${file} (thumb ${(thumb.length / 1024).toFixed(0)} KB, medium ${(medium.length / 1024).toFixed(0)} KB, full ${(full.length / 1024).toFixed(0)} KB) ${row.credit ?? ""} [${row.license ?? ""}]`);
    io.out(noUpload ? "not uploaded: run push before publishing" : `uploaded to ${cfg.base}`);
    return 0;
  }
  if (cmd === "provenance") {
    const rows = photoRows(await draft());
    const unresolved = rows.filter((r) => r.permission === "unresolved");
    io.out(`${rows.length} photos, ${rows.filter((r) => r.permission === "credited").length} shown on their credit and source, ${unresolved.length} unresolved:`);
    for (const r of unresolved) io.out(`  ${r.id.padEnd(26)} ${r.source_url ?? ""}`);
    if (flag("check") !== undefined) {
      const commons = rows.filter((r) => r.source_url?.includes("commons.wikimedia.org/wiki/File:"));
      const titles = [...new Set(commons.map((r) => decodeURIComponent(r.source_url!.split("/wiki/")[1]).replace(/_/g, " ")))];
      const info = new Map<string, Candidate>();
      for (let i = 0; i < titles.length; i += 40) for (const c of await commonsInfo(titles.slice(i, i + 40))) info.set(c.source_url, c);
      let drift = 0;
      for (const r of commons) {
        const c = [...info.values()].find((x) => decodeURIComponent(x.source_url) === decodeURIComponent(r.source_url!));
        if (c?.license === r.license) continue;
        drift++;
        io.out(`  CHANGED ${r.id}: draft "${r.license}", file page "${c?.license ?? "missing"}"`);
      }
      io.out(`${commons.length} Commons rows re-read, ${drift} changed.`);
    }
    return 0;
  }
  if (cmd === "apply-provenance") {
    if (!argv[1]) throw new UsageError("usage: images apply-provenance <file.json>");
    const changes = JSON.parse(readFileSync(argv[1], "utf8")) as Record<string, Record<string, string>>;
    const d = await draft();
    const raw = d.source.images.rows;
    const unknown = Object.keys(changes).filter((id) => !raw.some((r) => r.id === id));
    if (unknown.length) throw new UsageError(`no photo row for ${unknown.join(", ")}`);
    // Every changed row passes the schema before the first one is written.
    const next = raw.filter((r) => changes[r.id]).map((r) => ImageRow.parse({ ...r, ...changes[r.id] }));
    for (const r of next) await putPhoto(plan, d, r);
    io.out(`${next.length} of ${raw.length} rows updated in the draft. Run npm run plan -- check.`);
    return 0;
  }
  if (cmd === "share") {
    const [id, from] = argv.slice(1);
    if (!id || !from) throw new UsageError("usage: images share <id> <id with the photo>");
    const d = await draft();
    if (!items(d).has(id)) throw new UsageError(`unknown id ${id}`);
    const src = photoRows(d).find((r) => r.id === from);
    if (!src) throw new UsageError(`${from} has no photo`);
    await putPhoto(plan, d, { ...src, id });
    io.out(`${id} -> ${src.file} (same as ${from})`);
    return 0;
  }
  if (cmd === "push") {
    const have = await store.uploaded();
    const want = [...new Set(photoRows(await draft()).map((r) => r.file))].flatMap((f) => [`${f}-t.webp`, `${f}-m.webp`, `${f}-f.webp`]);
    const todo = want.filter((n) => !have.has(n));
    for (const n of todo) if (n.endsWith("-m.webp") && !existsSync(join(cache, n))) await store.backfillMedium(cache, n.slice(0, 12));
    const lost = todo.filter((n) => !existsSync(join(cache, n)));
    if (lost.length) throw new Error(`not in ${cache} (re-run add for these items): ${lost.join(", ")}`);
    for (const n of todo) await store.upload(n, readFileSync(join(cache, n)));
    io.out(`${todo.length} uploaded, ${want.length - todo.length} already there (${cfg.base})`);
    return 0;
  }
  throw new UsageError(USAGE);
}

// ---------------------------------------------------------------- the command line
/** app/.triage.env (git-ignored): the same keys as the environment, for a computer that keeps them in a file. */
function loadEnvFile(): Record<string, string> {
  const p = join(APP, ".triage.env");
  const out: Record<string, string> = {};
  if (!existsSync(p)) return out;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = withClaim({ ...loadEnvFile(), ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v)) });
  const base = (env.TRIP_API_URL || "http://localhost:5173").replace(/\/+$/, "");
  const io: Io = { out: (line) => process.stdout.write(`${line}\n`) };
  images(process.argv.slice(2), { base, env, fetch }, io).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`✗ ${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(e instanceof UsageError ? 2 : 1);
    },
  );
}

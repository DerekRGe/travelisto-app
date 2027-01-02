/**
 * The photos of the made-up trips (issue 43, fixtures/photos/): one WebP a photo in git, and the three sizes the app asks for made from it on
 * the machine that runs the preview.
 *
 *   npm run fixture-photos -- add "File:Some photo.jpg" <trip>:<item id> [<trip>:<item id>…]   # a Wikimedia Commons file, for these items
 *   npm run fixture-photos -- seed                     # puts every photo in the local file store that `npm run dev` reads
 *   npm run fixture-photos -- check                    # what is wrong with the folder, if anything (the same check the tests run)
 *
 * `add` keeps only an openly licensed photo (scripts/commons-photo.ts says which licences), makes one small WebP of it, and writes its row
 * with its source page, its credit, its licence and the day it was found to `data/images.csv` of each trip named.
 *
 * Why plain files and never an archive: a WebP is already compressed, so an archive saves nothing, and nobody can see in a pull request what
 * an archive holds. A picture that reaches the folder is always one this script made: decoded and encoded again, which drops its metadata
 * (a camera's location) and anything hidden after the picture. Each file is named by its own SHA-256, so a changed byte is a failed check.
 * `fixturePhotoProblems` holds the folder to all of that (docs/development/fixture-photos.md).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import sharp from "sharp";
import { ImageRow } from "../src/shared/schema";
import { commonsFile, type Fetch, reusableLicence } from "./commons-photo";
import { APP_DIR } from "./content-root";
import { FIXTURE_TRIPS, type FixtureTrip, fixtureRoot } from "./fixture-trips";

export const FIXTURE_PHOTOS_DIR = path.resolve(APP_DIR, "..", "fixtures", "photos");

/** The longest side of a photo in git. The app's own full size goes to 1280; this is enough for a laptop's day page at about half the bytes. */
export const PHOTO_MAX_SIDE = 1024;
/** One photo in git. `add` lowers the quality until it fits. */
export const PHOTO_MAX_BYTES = 110 * 1024;
/** All of them together: what a clone downloads. */
export const PHOTOS_MAX_TOTAL = 12 * 1024 * 1024;

const FILE_NAME = /^[a-f0-9]{12}\.webp$/;
/** The columns a fixture photo's row has, in order: what the plan's photo table takes, without the ones only a logo or an upload uses. */
export const PHOTO_COLUMNS = ["id", "file", "credit", "license", "source_url", "title", "creator", "license_url", "modifications", "permission", "evidence", "checked_on"] as const;

const nameOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex").slice(0, 12);

/** A picture from anywhere, as the one small WebP git keeps: turned upright, no metadata, never over `PHOTO_MAX_BYTES`. */
export async function toFixturePhoto(original: Uint8Array): Promise<{ file: string; bytes: Buffer }> {
  // A very detailed picture (leaves, gravel) is made smaller before it is made poor.
  for (const side of [PHOTO_MAX_SIDE, 800])
    for (const quality of [72, 64, 56, 48, 40]) {
      const bytes = await sharp(original, { failOn: "error" }).rotate().resize(side, side, { fit: "inside", withoutEnlargement: true }).webp({ quality, effort: 6 }).toBuffer();
      if (bytes.byteLength <= PHOTO_MAX_BYTES) return { file: nameOf(bytes), bytes };
    }
  throw new Error(`The photo is over ${PHOTO_MAX_BYTES / 1024} KB even small and at a low quality: choose another.`);
}

/** The three sizes the app asks for (src/lib/images.ts), from the one in git: as scripts/images.ts makes a real trip's. */
export async function photoSizes(bytes: Uint8Array): Promise<Record<"t" | "m" | "f", Uint8Array>> {
  const [t, m] = await Promise.all([
    sharp(bytes).resize(320, 320, { fit: "cover", position: sharp.strategy.attention }).webp({ quality: 72 }).toBuffer(),
    sharp(bytes).resize(800, 800, { fit: "inside", withoutEnlargement: true }).webp({ quality: 74 }).toBuffer(),
  ]);
  return { t, m, f: bytes };
}

const imagesCsv = (root: string) => path.join(root, "data", "images.csv");

/** A trip folder's photo rows, as written. None when it has no `data/images.csv`. */
export function photoRowsOf(root: string): Record<string, string>[] {
  const file = imagesCsv(root);
  return existsSync(file) ? Papa.parse<Record<string, string>>(readFileSync(file, "utf8"), { header: true, skipEmptyLines: true }).data : [];
}

/** The plan's rows a photo can be of, by file. */
const PHOTO_TARGETS = ["destinations.csv", "restaurants.csv", "shopping.csv", "experiences.csv", "places.csv"];

/** The ids a trip folder's photos may name. */
function photoTargets(root: string): Set<string> {
  const files = PHOTO_TARGETS.map((f) => path.join(root, "data", f)).filter((f) => existsSync(f));
  return new Set(files.flatMap((f) => Papa.parse<Record<string, string>>(readFileSync(f, "utf8"), { header: true, skipEmptyLines: true }).data.map((r) => r.id)));
}

const isHttps = (s: string | undefined): boolean => !!s && URL.canParse(s) && new URL(s).protocol === "https:";

/** What is missing from a photo's record for a public repository, whoever wrote the row: the licence itself is read, not the word beside it. */
function recordProblems(row: ImageRow): string[] {
  const basis = reusableLicence(row.license ?? "");
  return [
    !basis && `its licence "${row.license || "none"}" is not CC0, public domain, CC BY or CC BY-SA`,
    basis && basis !== row.permission && `its licence "${row.license}" is ${basis}, and its permission says ${row.permission}`,
    !row.credit?.trim() && "it credits nobody",
    !isHttps(row.source_url) && "it has no https link to its source page",
    basis === "open-license" && !isHttps(row.license_url) && "it has no https link to its licence",
  ].filter((x) => typeof x === "string");
}

function writeRows(root: string, rows: readonly Record<string, string | undefined>[]): void {
  const sorted = [...rows].sort((a, b) => (a.id ?? "").localeCompare(b.id ?? ""));
  writeFileSync(imagesCsv(root), `${Papa.unparse({ fields: [...PHOTO_COLUMNS], data: sorted.map((r) => PHOTO_COLUMNS.map((c) => r[c] ?? "")) }, { newline: "\n" })}\n`);
}

/**
 * What is wrong with the photos in git, one sentence each that says how to fix it. Every file is opened, so a file that only calls itself a
 * picture, or one with something after the picture, does not pass.
 */
export async function fixturePhotoProblems(dir: string = FIXTURE_PHOTOS_DIR, trips: readonly Pick<FixtureTrip, "name" | "root">[] = FIXTURE_TRIPS): Promise<string[]> {
  const problems: string[] = [];
  const used = new Set<string>();
  for (const t of trips) {
    const targets = photoTargets(t.root);
    for (const row of photoRowsOf(t.root)) {
      const parsed = ImageRow.safeParse(row);
      if (!parsed.success) {
        problems.push(`${t.name}: the photo of "${row.id}" is not a whole record: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
        continue;
      }
      if (parsed.data.permission !== "open-license" && parsed.data.permission !== "public-domain") problems.push(`${t.name}: the photo of "${row.id}" is ${parsed.data.permission}. This repository is public: only an openly licensed or public domain photo may be in it.`);
      for (const p of recordProblems(parsed.data)) problems.push(`${t.name}: the photo of "${row.id}": ${p}`);
      if (!targets.has(parsed.data.id)) {
        problems.push(`${t.name}: there is a photo of "${row.id}", which is no place in its plan: delete the row, or correct its id`);
        continue;
      }
      used.add(parsed.data.file);
      if (!existsSync(path.join(dir, `${parsed.data.file}.webp`))) problems.push(`${t.name}: the photo of "${row.id}" names ${parsed.data.file}.webp, which is not in fixtures/photos/`);
    }
  }
  let total = 0;
  for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
    const where = `fixtures/photos/${name}`;
    if (!FILE_NAME.test(name)) {
      problems.push(`${where}: only photos named by their hash belong here (add one with "npm run fixture-photos -- add")`);
      continue;
    }
    const bytes = readFileSync(path.join(dir, name));
    total += bytes.byteLength;
    if (!used.has(name.slice(0, 12))) problems.push(`${where}: no trip shows it: delete the file`);
    if (bytes.byteLength > PHOTO_MAX_BYTES) problems.push(`${where}: ${Math.ceil(bytes.byteLength / 1024)} KB, over the ${PHOTO_MAX_BYTES / 1024} KB a photo may be`);
    if (nameOf(bytes) !== name.slice(0, 12)) problems.push(`${where}: its name is not its content's hash, so the file was changed after it was added: add the photo again`);
    // RIFF says how long the file is: more bytes than that is something hidden after the picture.
    if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP" || bytes.readUInt32LE(4) + 8 !== bytes.byteLength) {
      problems.push(`${where}: not a whole WebP and nothing else`);
      continue;
    }
    try {
      const img = sharp(bytes, { failOn: "warning" });
      const m = await img.metadata();
      await img.stats(); // reads every pixel
      if (m.exif || m.xmp || m.iptc || m.icc) problems.push(`${where}: it carries metadata, which can hold where a photo was taken: add the photo again`);
      if ((m.pages ?? 1) > 1) problems.push(`${where}: an animation, not a photo`);
      if (Math.max(m.width ?? 0, m.height ?? 0) > PHOTO_MAX_SIDE) problems.push(`${where}: ${m.width}x${m.height}, over ${PHOTO_MAX_SIDE} on its longest side`);
    } catch {
      problems.push(`${where}: cannot be read as a picture`);
    }
  }
  if (total > PHOTOS_MAX_TOTAL) problems.push(`fixtures/photos/ is ${(total / 1024 / 1024).toFixed(1)} MB, over the ${PHOTOS_MAX_TOTAL / 1024 / 1024} MB everyone who clones the repository downloads`);
  return problems;
}

/** The part of an R2 bucket the seed uses. */
interface Store {
  head(key: string): Promise<unknown>;
  put(key: string, value: Uint8Array, options: { httpMetadata: { contentType: string } }): Promise<unknown>;
}

/**
 * Puts every photo, in its three sizes, where every local trip finds it (`shared/img/`, which a trip falls back to: worker/attachments.ts).
 * A photo already there is left: its name is its content, so it cannot be an older one. Returns how many were put.
 */
export async function putFixturePhotos(store: Store, dir: string = FIXTURE_PHOTOS_DIR): Promise<number> {
  let added = 0;
  for (const name of existsSync(dir) ? readdirSync(dir).filter((n) => FILE_NAME.test(n)) : []) {
    const key = (size: string) => `shared/img/${name.slice(0, 12)}-${size}.webp`;
    // The full size goes last, so a seed that was stopped half way is finished by the next one.
    if (await store.head(key("f"))) continue;
    const sizes = await photoSizes(readFileSync(path.join(dir, name)));
    for (const size of ["t", "m", "f"] as const) await store.put(key(size), sizes[size], { httpMetadata: { contentType: "image/webp" } });
    added++;
  }
  return added;
}

/**
 * The same, into the local file store kept in `state` (Wrangler's `--persist-to` folder). It is Miniflare's R2, a folder on this machine: no
 * account, no container and no network. Run it while no dev server uses that folder.
 */
export async function seedFixturePhotos(state: string, dir: string = FIXTURE_PHOTOS_DIR): Promise<number> {
  const { getPlatformProxy } = await import("wrangler");
  // A config with the bucket alone: the Worker's own also names Workers AI, which has no local version and stops the proxy from starting.
  const bucket = /"binding":\s*"FILES",\s*"bucket_name":\s*"([^"]+)"/.exec(readFileSync(path.join(APP_DIR, "wrangler.jsonc"), "utf8"))?.[1];
  if (!bucket) throw new Error("wrangler.jsonc names no FILES bucket");
  mkdirSync(state, { recursive: true });
  const configPath = path.join(state, "fixture-photos.wrangler.json");
  writeFileSync(configPath, JSON.stringify({ name: "fixture-photos", compatibility_date: "2026-09-01", r2_buckets: [{ binding: "FILES", bucket_name: bucket }] }));
  const proxy = await getPlatformProxy<{ FILES: Store }>({ configPath, persist: { path: path.join(state, "v3") }, remoteBindings: false });
  try {
    return await putFixturePhotos(proxy.env.FILES, dir);
  } finally {
    await proxy.dispose();
  }
}

/** One Commons file as the photo of these items (`<trip>:<item id>`). */
export async function addFixturePhoto(title: string, targets: readonly string[], o: { fetch: Fetch; dir?: string; rootOf?: (trip: string) => string; today?: string }): Promise<{ file: string; bytes: number; credit?: string }> {
  const dir = o.dir ?? FIXTURE_PHOTOS_DIR;
  const places = targets.map((x) => {
    const [trip, id, ...more] = x.split(":");
    if (!trip || !id || more.length) throw new Error(`"${x}" is not <trip>:<item id>`);
    const root = (o.rootOf ?? fixtureRoot)(trip);
    if (!photoTargets(root).has(id)) throw new Error(`"${id}" is no place in ${trip}'s plan (a city, restaurant, shop, experience or place)`);
    return { root, id };
  });
  if (!places.length) throw new Error("name at least one <trip>:<item id>");
  const found = await commonsFile(title, { fetch: o.fetch, today: o.today });
  if ("why" in found) throw new Error(`${title}: ${found.why}`);
  const res = await o.fetch(found.url, { headers: { "User-Agent": "travelisto-fixtures/1.0" }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${title}: the picture answered ${res.status}`);
  const { file, bytes } = await toFixturePhoto(new Uint8Array(await res.arrayBuffer()));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${file}.webp`), bytes);
  for (const { root, id } of places) {
    const row = ImageRow.parse({ id, file, ...found.record });
    writeRows(root, [...photoRowsOf(root).filter((r) => r.id !== id), Object.fromEntries(PHOTO_COLUMNS.map((c) => [c, row[c]]))]);
  }
  return { file, bytes: bytes.byteLength, credit: found.record.credit };
}

const USAGE = 'usage: fixture-photos add "File:…" <trip>:<item id> [<trip>:<item id>…] | seed | check';

/** `env` and `seed` are a test's: which folder the photos go into, without putting them there. */
export async function main(args: readonly string[], env: NodeJS.ProcessEnv = process.env, seed: (state: string) => Promise<number> = seedFixturePhotos): Promise<number> {
  const say = (s: string) => process.stdout.write(`${s}\n`);
  const [cmd, ...rest] = args;
  if (cmd === "add" && rest.length > 1) {
    const r = await addFixturePhoto(rest[0], rest.slice(1), { fetch });
    say(`${r.file}.webp (${Math.round(r.bytes / 1024)} KB) ${r.credit ?? ""}. A photo it replaced may now be unused: run "npm run fixture-photos -- check".`);
    return 0;
  }
  if (cmd === "seed" && !rest.length) {
    say(`${await seed(env.PREVIEW_STATE_DIR ?? path.join(APP_DIR, ".wrangler", "state"))} photos added to the local file store`);
    return 0;
  }
  if (cmd === "check" && !rest.length) {
    const problems = await fixturePhotoProblems();
    for (const p of problems) say(p);
    if (!problems.length) say("The fixture photos are whole, small and recorded.");
    return problems.length ? 1 : 0;
  }
  say(USAGE);
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));

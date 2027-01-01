/** The photos of the made-up trips (issue 43): what may be in git, and how they reach the local file store. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Fetch } from "./commons-photo";
import { addFixturePhoto, fixturePhotoProblems, PHOTO_MAX_SIDE, photoRowsOf, putFixturePhotos, seedFixturePhotos, toFixturePhoto } from "./fixture-photos";

let dir: string;
let photos: string;
const trip = () => ({ name: "a-trip", root: path.join(dir, "a-trip") });
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "fixture-photos-"));
  photos = path.join(dir, "photos");
  mkdirSync(path.join(dir, "a-trip", "data"), { recursive: true });
  writeFileSync(path.join(dir, "a-trip", "data", "experiences.csv"), "id,name_en\nx-tower,The Tower\nx-view,The View\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A camera's picture, with where it was taken in its metadata. */
const camera = () =>
  sharp({ create: { width: 2000, height: 1500, channels: 3, background: { r: 96, g: 138, b: 160 } } })
    .withExif({ IFD0: { Copyright: "A. Person" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "38/1 42/1 0/1" } })
    .jpeg()
    .toBuffer();

/** Commons, answering for one file with this licence, and its picture. */
const commons = (licence: string): Fetch => async (input) => {
  const u = new URL(String(input));
  if (u.hostname === "upload.example.test") return new Response(new Uint8Array(await camera()));
  return Response.json({
    query: { pages: [{ title: "File:A tower.jpg", imageinfo: [{ url: "https://upload.example.test/a.jpg", width: 2000, descriptionurl: "https://commons.wikimedia.org/wiki/File:A_tower.jpg", extmetadata: { LicenseShortName: { value: licence }, LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" }, Artist: { value: "<a href='x'>A. Person</a>" } } }] }] },
  });
};
const add = (licence = "CC BY-SA 4.0") => addFixturePhoto("File:A_tower.jpg", ["a-trip:x-tower", "a-trip:x-view"], { fetch: commons(licence), dir: photos, rootOf: () => trip().root, today: "2027-01-01" });
const problems = () => fixturePhotoProblems(photos, [trip()]);

describe("the photos in git", () => {
  it("the repository's own are whole, small, openly licensed and each shown by a trip", async () => {
    expect(await fixturePhotoProblems()).toEqual([]);
  }, 60_000);

  it("a photo added is small, carries no metadata, and is recorded with its source, credit, licence and day for each place", async () => {
    const { file } = await add();
    const m = await sharp(readFileSync(path.join(photos, `${file}.webp`))).metadata();
    expect([m.format, m.width, m.exif]).toEqual(["webp", PHOTO_MAX_SIDE, undefined]);
    expect(photoRowsOf(trip().root).map((r) => r.id)).toEqual(["x-tower", "x-view"]);
    expect(photoRowsOf(trip().root)[0]).toMatchObject({ file, credit: "Photo: A. Person / Wikimedia Commons", license: "CC BY-SA 4.0", source_url: "https://commons.wikimedia.org/wiki/File:A_tower.jpg", permission: "open-license", checked_on: "2027-01-01" });
    expect(await problems()).toEqual([]);
  });

  it("a photo that is not openly licensed is refused and nothing is written", async () => {
    await expect(add("CC BY-NC 4.0")).rejects.toThrow(/does not permit reuse/);
    expect(photoRowsOf(trip().root)).toEqual([]);
  });

  it("a photo for something that is not in the plan is refused before anything is written, and found in a row written by hand", async () => {
    await expect(addFixturePhoto("File:A_tower.jpg", ["a-trip:x-tower", "a-trip:x-towr"], { fetch: commons("CC0"), dir: photos, rootOf: () => trip().root })).rejects.toThrow(/"x-towr" is no place in a-trip's plan/);
    expect(photoRowsOf(trip().root)).toEqual([]);
    expect(existsSync(photos)).toBe(false);
    await add();
    writeFileSync(path.join(dir, "a-trip", "data", "experiences.csv"), "id,name_en\nx-tower,The Tower\n");
    expect(await problems()).toEqual([expect.stringContaining('a photo of "x-view", which is no place in its plan')]);
  });

  it("reads the licence itself in a row written by hand, and asks for a credit and both links", async () => {
    await add();
    const csv = path.join(trip().root, "data", "images.csv");
    const good = readFileSync(csv, "utf8");
    const changed = async (from: string, to: string) => {
      expect(good).toContain(from);
      writeFileSync(csv, good.replaceAll(from, to));
      return (await problems()).join("\n");
    };
    expect(await changed(",CC BY-SA 4.0,", ",CC BY-NC 4.0,")).toMatch(/licence "CC BY-NC 4.0" is not CC0/);
    expect(await changed(",CC BY-SA 4.0,", ",CC0,")).toMatch(/"CC0" is public-domain, and its permission says open-license/);
    expect(await changed("Photo: A. Person / Wikimedia Commons", "")).toMatch(/credits nobody|not a whole record/);
    expect(await changed("https://commons.wikimedia.org/wiki/File:A_tower.jpg", "http://example.test/a")).toMatch(/source page|not a whole record/);
    expect(await changed("https://creativecommons.org/licenses/by-sa/4.0", "http://example.test/licence")).toMatch(/no https link to its licence/);
  });

  it("finds a changed file, something hidden after the picture, metadata, a stray file, an unused photo and a missing one", async () => {
    const { file } = await add();
    const at = path.join(photos, `${file}.webp`);
    const good = readFileSync(at);
    writeFileSync(at, Buffer.concat([good, Buffer.from("PK\u0003\u0004 an archive")]));
    expect((await problems()).join("\n")).toMatch(/not its content's hash[\s\S]*not a whole WebP and nothing else/);
    writeFileSync(at, good);

    // Named honestly by its own hash, but straight from a camera.
    const raw = await sharp(await camera()).resize(400).keepExif().webp().toBuffer();
    const { createHash } = await import("node:crypto");
    const name = createHash("sha256").update(raw).digest("hex").slice(0, 12);
    writeFileSync(path.join(photos, `${name}.webp`), raw);
    expect((await problems()).join("\n")).toMatch(/no trip shows it[\s\S]*carries metadata/);
    rmSync(path.join(photos, `${name}.webp`));

    writeFileSync(path.join(photos, "photos.zip"), "x");
    expect(await problems()).toEqual([expect.stringContaining("photos.zip: only photos named by their hash belong here")]);
    rmSync(path.join(photos, "photos.zip"));

    renameSync(at, path.join(dir, "elsewhere"));
    expect(await problems()).toEqual([expect.stringContaining('"x-tower" names'), expect.stringContaining('"x-view" names')]);
  });

  it("refuses a picture that cannot be read whole", async () => {
    const half = (await camera()).subarray(0, 4000);
    await expect(toFixturePhoto(half)).rejects.toThrow();
  });
});

describe("the local file store", () => {
  it("gets each photo in the three sizes the app asks for, once", async () => {
    const { file } = await add();
    const kept = new Map<string, Uint8Array>();
    const store = { head: async (k: string) => kept.get(k) ?? null, put: async (k: string, v: Uint8Array) => void kept.set(k, v) };
    expect(await putFixturePhotos(store, photos)).toBe(1);
    expect([...kept.keys()].sort()).toEqual(["f", "m", "t"].map((s) => `shared/img/${file}-${s}.webp`));
    expect((await sharp(kept.get(`shared/img/${file}-t.webp`)).metadata()).width).toBe(320);
    expect(await putFixturePhotos(store, photos)).toBe(0);
    expect(readdirSync(photos)).toHaveLength(1);
  });

  // For real: the Worker's whole config cannot be used for this (it names Workers AI, which has no local version), and only starting it shows that.
  it("is the R2 that Wrangler keeps in a folder here, and a second seed adds nothing", async () => {
    await add();
    const state = path.join(dir, "state");
    expect(await seedFixturePhotos(state, photos)).toBe(1);
    expect(await seedFixturePhotos(state, photos)).toBe(0);
  }, 60_000);
});

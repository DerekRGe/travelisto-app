/**
 * The importer's catalogue part (roadmap 3.10, scripts/import/catalogue.ts) against the real Worker in the Node harness: an imported
 * plan's places go into the shared catalogue and its rows link to them. Two trips importing the same invented place end up on ONE
 * catalogue row, a second run adds nothing, a photo whose permission is unresolved never goes in, and linking changes nothing the
 * published plan says.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { run } from "../scripts/import-trip";
import { seedCatalogueFromSource } from "../src/shared/plan/catalogue";
import { fixtureSettings } from "../src/test/trip-settings";
import worker from "./index";
import { ADMIN_TOKEN, createHarness, type Harness, TRIAGE_TOKEN } from "./test-harness";

// Each journey imports a plan once or twice through the real routes: slower than the 15 s a single request gets, and slower still on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const A = { id: "imported-a", host: "imported-a.test" };
const B = { id: "imported-b", host: "imported-b.test" };
const SETTINGS = path.join(FIXTURE_ROOT, "trip.json");
const scratch: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "import-catalogue-"));
  scratch.push(d);
  return d;
};

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
  await h.addTrip(A.id, A.host, fixtureSettings());
  await h.addTrip(B.id, B.host, fixtureSettings());
}, 60_000);
afterAll(async () => {
  await h?.dispose();
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
});
beforeEach(async () => {
  await h.reset();
  h.env.PHOTO_RULE = "credited"; // the plan these tests replace holds credited and older photos: the whole-plan door takes them only under this setting
  const keys = [...(await h.files.list({ prefix: "trips/" })).objects, ...(await h.files.list({ prefix: "shared/" })).objects].map((o) => o.key);
  if (keys.length) await h.files.delete(keys);
});

const worldFor = (host: string) =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const req = new Request(`http://${host}${url.pathname}${url.search}`, { ...(init as RequestInit), headers: { "cf-connecting-ip": "203.0.113.7", ...((init?.headers as Record<string, string>) ?? {}) } });
    return worker.fetch(req, h.env, { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext);
  }) as typeof fetch;

async function cli(trip: typeof A, repo: string, extra: string[]) {
  const lines: string[] = [];
  const code = await run([repo, "--trip", trip.id, "--url", "http://localhost", "--settings", SETTINGS, "--out", tmp(), ...extra], {
    env: { TRIP_ADMIN_TOKEN: ADMIN_TOKEN, TRIAGE_TOKEN },
    fetch: worldFor(trip.host),
    out: (l) => lines.push(l),
    now: () => new Date("2026-12-25T00:00:00Z"),
  });
  return { code, text: lines.join("\n") };
}

/** A copy of the fixture plan, for a test to change. */
const planCopy = () => {
  const dir = tmp();
  cpSync(FIXTURE_ROOT, dir, { recursive: true });
  return dir;
};
const MEMBER = (t: typeof A) => ({ as: "alex@example.com", host: t.host });
const draft = async (t: typeof A) => (await h.call("GET", "/api/plan/draft", undefined, MEMBER(t))).json.source as { items: Record<string, { rows: Record<string, string>[] }> };
const published = async (t: typeof A) => (await h.call("GET", "/content/content.json", undefined, MEMBER(t))).json as Record<string, unknown>;
const count = async (table: string) => (await h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
const linkedIds = (source: Awaited<ReturnType<typeof draft>>) => Object.fromEntries(Object.values(source.items).flatMap((t) => t.rows.filter((r) => r.catalog_id).map((r) => [r.id, r.catalog_id])));

const SEEDED = seedCatalogueFromSource(readPlanFolder(FIXTURE_ROOT));

describe("import-trip's catalogue part against the Worker", () => {
  it("puts the plan's places in the catalogue and links the rows in the one upload; a second trip with the same place lands on the same row; private facts stay out", async () => {
    const first = await cli(A, FIXTURE_ROOT, ["--publish"]);
    expect(first.code, first.text).toBe(0);
    expect(first.text).toMatch(new RegExp(`Catalogue: ${SEEDED.entries.length} place\\(s\\) would be created or matched`));
    expect(first.text).toMatch(new RegExp(`catalogue: ${SEEDED.entries.length} place\\(s\\) created, 0 matched`));
    expect(await count("catalog_places")).toBe(SEEDED.entries.length);
    const linkedA = linkedIds(await draft(A));
    expect(Object.keys(linkedA).sort()).toEqual(SEEDED.entries.map((e) => e.item_id).sort());

    // The other trip has the same invented place, with its own notes: it is matched, not added again.
    const dirB = planCopy();
    const restaurants = path.join(dirB, "data/restaurants.csv");
    writeFileSync(restaurants, readFileSync(restaurants, "utf8").replace("A fictional shack on the quay.", "Our own private note about the shack."));
    const second = await cli(B, dirB, ["--publish"]);
    expect(second.code, second.text).toBe(0);
    expect(second.text).toMatch(new RegExp(`catalogue: 0 place\\(s\\) created, ${SEEDED.entries.length} matched`));
    expect(await count("catalog_places")).toBe(SEEDED.entries.length);
    expect(linkedIds(await draft(B))).toEqual(linkedA);

    // Only public facts are in the catalogue: neither trip's notes, nor who suggested the place.
    const everything = JSON.stringify((await h.db.prepare("SELECT * FROM catalog_places").all()).results);
    for (const private_ of ["fictional shack", "private note", "Claude", "chosen", "2027-02-09"]) expect(everything).not.toContain(private_);
  });

  it("a second run adds nothing and sets no link twice, and --only catalogue links a draft that was uploaded without links", async () => {
    expect((await cli(A, FIXTURE_ROOT, [])).code).toBe(0);
    const places = await count("catalog_places");
    const links = linkedIds(await draft(A));

    const again = await cli(A, FIXTURE_ROOT, ["--only", "catalogue"]);
    expect(again.code, again.text).toBe(0);
    expect(again.text).toMatch(new RegExp(`catalogue: 0 place\\(s\\) created, ${SEEDED.entries.length} matched`));
    expect(again.text).toMatch(new RegExp(`links on the draft: 0 set, ${SEEDED.entries.length} already linked`));
    expect(await count("catalog_places")).toBe(places);
    expect(linkedIds(await draft(A))).toEqual(links);

    // A draft with no links (the plan alone, the catalogue opted out of) is linked by the catalogue part afterwards, one row at a time.
    expect((await cli(A, FIXTURE_ROOT, ["--only", "plan", "--replace"])).code).toBe(0);
    expect(linkedIds(await draft(A))).toEqual({});
    const linking = await cli(A, FIXTURE_ROOT, ["--only", "catalogue", "--publish"]);
    expect(linking.code, linking.text).toBe(0);
    expect(linking.text).toMatch(new RegExp(`links on the draft: ${SEEDED.entries.length} set, 0 already linked`));
    expect(linking.text).toMatch(/published as version/);
    expect(linkedIds(await draft(A))).toEqual(links);
    expect(await count("catalog_places")).toBe(places);
  });

  it("--no-catalogue leaves the catalogue alone", async () => {
    const r = await cli(A, FIXTURE_ROOT, ["--no-catalogue"]);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/catalogue/i);
    expect(await count("catalog_places")).toBe(0);
    expect(linkedIds(await draft(A))).toEqual({});
  });

  it("sends 20 entries a call and carries every row of a larger plan", async () => {
    const dir = planCopy();
    const file = path.join(dir, "data/shopping.csv");
    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    const header = lines[0].split(",");
    const extra = Array.from({ length: 45 }, (_, i) => {
      const row: Record<string, string> = { id: `extra-shop-${i}`, status: "suggested", name_en: `Invented Shop ${i}`, lat: String(38.5 + i * 0.01), lng: "-8.2", city: "lisbon", kind: "store" };
      return header.map((c) => (row[c] ?? "").replace(/,/g, " ")).join(",");
    });
    writeFileSync(file, `${[...lines, ...extra].join("\n")}\n`);
    const r = await cli(A, dir, ["--only", "plan,catalogue"]);
    const want = seedCatalogueFromSource(readPlanFolder(dir)).entries.length;
    expect(want).toBeGreaterThan(45);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(new RegExp(`catalogue: ${want} place\\(s\\) created`));
    expect(await count("catalog_places")).toBe(want);
  });

  describe("photos", () => {
    const webp = (n: string) => {
      const b = new Uint8Array(32);
      b.set(new TextEncoder().encode("RIFF"), 0);
      b.set(new TextEncoder().encode("WEBP"), 8);
      b.set(new TextEncoder().encode(n.slice(0, 8)), 16);
      return b;
    };
    const OK = "0123456789ab";
    const UNRESOLVED = "ba9876543210";
    /** The fixture plan with two photo records: a permitted one for the first restaurant and an unresolved one for the second. */
    const withPhotos = () => {
      const dir = planCopy();
      const [a, b] = readPlanFolder(FIXTURE_ROOT).items.restaurants.rows;
      writeFileSync(
        path.join(dir, "data/images.csv"),
        `id,file,kind,credit,license,source_url,modifications,permission,evidence,checked_on\n${a.id},${OK},,Photo: A. Person,CC0,https://example.test/p,cropped,public-domain,page says CC0,2026-11-27\n${b.id},${UNRESOLVED},,,,,,unresolved,no licence found,2026-11-27\n`,
      );
      const files = tmp();
      mkdirSync(path.join(files, "img"), { recursive: true });
      for (const f of [OK, UNRESOLVED]) for (const s of ["t", "m", "f"]) writeFileSync(path.join(files, `img/${f}-${s}.webp`), webp(`${f}${s}`));
      return { dir, files };
    };
    const sharedImages = async () => (await h.files.list({ prefix: "shared/img/" })).objects.map((o) => o.key).sort();

    it("puts a permitted photo's three sizes in the shared store and its record on the place; an unresolved photo is never seeded; a second run uploads nothing", async () => {
      const { dir, files } = withPhotos();
      const first = await cli(A, dir, ["--files", files]);
      expect(first.code, first.text).toBe(0);
      expect(first.text).toMatch(/photos: 1 uploaded to the shared store, 0 left out/);
      expect(first.text).toMatch(/1 photo\(s\) left out because their permission is unresolved/);
      expect(await sharedImages()).toEqual(["t", "m", "f"].map((s) => `shared/img/${OK}-${s}.webp`).sort());
      expect(await count("catalog_photos")).toBe(1);
      expect((await h.db.prepare("SELECT permission FROM catalog_photos").first<{ permission: string }>())?.permission).toBe("public-domain");
      expect(JSON.stringify((await h.db.prepare("SELECT * FROM catalog_photos").all()).results)).not.toContain(UNRESOLVED);

      const second = await cli(A, dir, ["--files", files, "--only", "catalogue"]);
      expect(second.code, second.text).toBe(0);
      expect(second.text).toMatch(/photos: 0 uploaded to the shared store, 0 left out/);
      expect(await count("catalog_photos")).toBe(1);
      expect(await count("catalog_place_photos")).toBe(1);
    });

    it("says so when the photo's files are not at hand, and attaches the photo on a later run that has them", async () => {
      const { dir, files } = withPhotos();
      const none = await cli(A, dir, []);
      expect(none.code, none.text).toBe(0);
      expect(none.text).toMatch(/photos: 0 uploaded to the shared store, 1 left out/);
      expect(none.text).toMatch(/no --files folder to take the photo from/);
      expect(await count("catalog_photos")).toBe(0);
      const later = await cli(A, dir, ["--only", "catalogue", "--files", files]);
      expect(later.code, later.text).toBe(0);
      expect(later.text).toMatch(/photos: 1 uploaded to the shared store, 0 left out/);
      expect(await count("catalog_photos")).toBe(1);
    });
  });

  it("linking changes nothing the published plan says (the catalogue was seeded from the rows)", async () => {
    expect((await cli(A, FIXTURE_ROOT, ["--publish"])).code).toBe(0);
    expect((await cli(B, FIXTURE_ROOT, ["--publish", "--no-catalogue"])).code).toBe(0);
    const strip = (o: Record<string, unknown>) => JSON.parse(JSON.stringify(o).replace(/,?"catalog_id":"cp-[0-9a-f]+"/g, "").replace(/"generatedAt":"[^"]*"/, '"generatedAt":""')) as unknown;
    const linked = await published(A);
    expect(JSON.stringify(linked)).toContain("catalog_id");
    expect(strip(linked)).toEqual(strip(await published(B)));
  });
});

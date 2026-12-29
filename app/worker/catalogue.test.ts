/**
 * The shared place and photo catalogue (roadmap 3.5): two trips, one place row. Who may do what, the duplicate rule, the photo's
 * permission record, and that nothing here reads or writes a trip's own database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readPlanFolder } from "../scripts/plan-folder";
import { FIXTURE_ROOT, readTripSettings } from "../scripts/content-root";
import { buildPlan } from "../src/shared/plan/build";
import { applyCatalogue } from "../src/shared/plan/catalogue";
import { catalogueFor } from "./plan/catalogue-data";
import { readPlanSource, writePlanSource } from "./plan/store";
import worker from "./index";
import { ADMIN_TOKEN, createHarness, FIXTURE_TRIP, TRIAGE_TOKEN, type Harness } from "./test-harness";

let h: Harness;
const B_HOST = "trip-b.test";
const A_HOST = "trip-a.test"; // a third trip, whose routine run tries to change trip B's photo
const PORTAL = "portal.test";
const AGENT_TOKEN = "test-agent-token";
const ALEX = { as: "alex@example.com" }; // owner of both trips, platform admin
const BLAIR = { as: "blair@example.com", host: B_HOST }; // a traveler, at trip B's address
const MUM = { as: "mum@example.com" }; // a follower

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("trip-b", B_HOST, { ...readTripSettings(), name: "Second Trip" });
  await h.addTrip("trip-a", A_HOST, { ...readTripSettings(), name: "Third Trip" });
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  h.env.PHOTO_RULE = undefined;
  // The bucket outlives a reset: take back what an earlier test uploaded.
  const left = await h.files.list({ prefix: "shared/" });
  for (const o of left.objects) await h.files.delete(o.key);
});

const PIER = { kind: "restaurant", name_en: "Pier Fish Shack", name_local: "Barraca do Cais", address_local: "1 Pier Road", lat: 38.6, lng: -8.3, locality: "Lisbon", visit_minutes: 60, url: "https://example.test/pier" };
const rows = async (table: string) => (await h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

const webp = (size = 64) => {
  const b = new Uint8Array(size);
  b.set(new TextEncoder().encode("RIFF"), 0);
  b.set(new TextEncoder().encode("WEBP"), 8);
  return b;
};
const FILE = "0123456789ab";
/** A photo shown on its credit and source alone (decided 2026-12-10): taken by the catalogue as by a trip, with all three. */
const CREDITED = { file: FILE, permission: "credited", credit: "Photo: Example Guide", source_url: "https://example.test/photo", checked_on: "2026-12-03" };
const RECORD = { file: FILE, permission: "open-license", license: "CC BY 4.0", license_url: "https://example.test/licence", creator: "A. Person", source_url: "https://example.test/photo", modifications: "resized", evidence: "the page's licence line", checked_on: "2026-11-27", credit: "Photo: A. Person" };
async function uploadSizes(file = FILE) {
  for (const s of ["t", "m", "f"]) expect((await h.call("PUT", `/api/triage/catalogue/photos/${file}-${s}.webp`, undefined, { triage: true, raw: webp(), headers: { "content-type": "image/webp" } })).status).toBe(200);
}
const add = async (body: unknown = PIER, who: object = ALEX) => h.call("POST", "/api/catalogue/places", body, who);

describe("adding and finding places", () => {
  it("adds a place, finds it by name (any case or accent), by distance and by kind, and reads it back", async () => {
    const made = await add();
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ existing: false, place: PIER });
    const id = made.json.place.id as string;
    expect(id).toMatch(/^cp-[0-9a-f]{10}$/);
    await add({ ...PIER, name_en: "Old Town Museum", name_local: undefined, kind: "sight", lat: 38.7, lng: -8.3, visit_minutes: 90, url: undefined, locality: undefined, address_local: undefined });

    const byName = await h.call("GET", "/api/catalogue/places?q=PIER%20fish", undefined, ALEX);
    expect(byName.status).toBe(200);
    expect(byName.json.places.map((p: { id: string }) => p.id)).toEqual([id]);
    expect(byName.json.places[0].photo).toBeNull();
    expect((await h.call("GET", `/api/catalogue/places?q=${encodeURIComponent("barraca")}`, undefined, ALEX)).json.places).toHaveLength(1);
    const near = await h.call("GET", "/api/catalogue/places?near=38.605,-8.3", undefined, ALEX);
    expect(near.json.places.map((p: { name_en: string }) => p.name_en)).toEqual(["Pier Fish Shack", "Old Town Museum"]); // nearest first
    expect((await h.call("GET", "/api/catalogue/places?near=40,-8.3", undefined, ALEX)).json.places).toEqual([]);
    expect((await h.call("GET", "/api/catalogue/places?kind=sight", undefined, ALEX)).json.places.map((p: { name_en: string }) => p.name_en)).toEqual(["Old Town Museum"]);
    expect((await h.call("GET", "/api/catalogue/places?limit=1", undefined, ALEX)).json.places).toHaveLength(1);
    expect((await h.call("GET", `/api/catalogue/places/${id}`, undefined, ALEX)).json).toEqual({ place: { id, ...PIER }, photos: [] });
    expect((await h.call("GET", "/api/catalogue/places/cp-ffffffffff", undefined, ALEX)).status).toBe(404);
    expect((await h.call("GET", "/api/catalogue/places/not-an-id", undefined, ALEX)).status).toBe(404);
    expect((await h.call("GET", "/api/catalogue/places?near=nowhere", undefined, ALEX)).status).toBe(400);
    expect((await h.call("GET", "/api/catalogue/places?kind=castle", undefined, ALEX)).status).toBe(400);
  });

  it("returns the place that is already there (200) for the same name within 150 m, and adds one that is farther or named otherwise", async () => {
    const first = (await add()).json.place.id as string;
    const same = await add({ ...PIER, name_en: "PIER  fish shack!", lat: 38.6008 }); // about 90 m, other case and punctuation
    expect(same.status).toBe(200);
    expect(same.json).toMatchObject({ existing: true, place: { id: first, name_en: "Pier Fish Shack" } });
    expect((await add({ ...PIER, lat: 38.6025 })).status).toBe(201); // about 280 m: another place of that name
    expect((await add({ ...PIER, name_en: "Pier Bakery", name_local: undefined })).status).toBe(201); // same spot, another name
    expect(await rows("catalog_places")).toBe(3);
  });

  it("refuses anything that is not a public fact, and a bad value, and writes nothing", async () => {
    for (const body of [{ ...PIER, notes: "we loved it" }, { ...PIER, price: "20" }, { ...PIER, reason: "too far" }, { ...PIER, lat: 91 }, { ...PIER, kind: "castle" }, { ...PIER, name_en: "" }, { ...PIER, url: "javascript:alert(1)" }, { ...PIER, visit_minutes: 2 }]) {
      const r = await add(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    expect(await rows("catalog_places")).toBe(0);
  });

  it("is for owners, travelers and triage: a follower is refused", async () => {
    expect((await h.call("GET", "/api/catalogue/places", undefined, MUM)).status).toBe(403);
    expect((await add(PIER, MUM)).status).toBe(403);
    expect(await rows("catalog_places")).toBe(0);
    expect((await h.call("GET", "/api/catalogue/places", undefined, { as: "stranger@example.com" })).status).toBe(403);
    expect((await h.call("GET", "/api/catalogue/places", undefined, { host: "trip.test", as: undefined, headers: { "x-dev-user": "nobody@example.com" } })).status).toBe(401);
    const t = await h.call("POST", "/api/triage/catalogue/places", PIER, { triage: true });
    expect(t.status).toBe(201);
    expect((await h.call("GET", "/api/triage/catalogue/places?q=pier", undefined, { triage: true })).json.places).toHaveLength(1);
    expect((await h.call("GET", "/api/triage/catalogue/places")).status).toBe(401);
    // who wrote it: an account id, or the literal 'triage'
    await add({ ...PIER, name_en: "Second", lat: 10, lng: 10 }, { as: "blair@example.com" });
    const by = await h.db.prepare("SELECT name_en, created_by_id AS by FROM catalog_places ORDER BY name_en").all<{ name_en: string; by: string }>();
    expect(by.results).toEqual([{ name_en: "Pier Fish Shack", by: "triage" }, { name_en: "Second", by: h.id("Blair") }]);
  });
});

describe("two trips, one place", () => {
  it("a place a member of one trip adds is found, linked and shown by another trip, which keeps its own decisions", async () => {
    const id = (await add(PIER, ALEX)).json.place.id as string; // trip one's owner
    const found = await h.call("GET", "/api/catalogue/places?q=pier", undefined, BLAIR); // a traveler at trip B's address
    expect(found.status).toBe(200);
    expect(found.json.places.map((p: { id: string }) => p.id)).toEqual([id]);
    expect((await add({ ...PIER, name_en: "pier FISH shack" }, BLAIR)).json).toMatchObject({ existing: true, place: { id } }); // trip B adding it again gets the same row
    expect(await rows("catalog_places")).toBe(1);

    // Trip B links it. Its own row keeps what it decided (status, notes); the facts come from the catalogue.
    const plan = readPlanFolder(FIXTURE_ROOT);
    Object.assign(plan.items.restaurants.rows[0], { catalog_id: id, name_en: "x", notes: "OUR PRIVATE NOTE" });
    await writePlanSource(h.tripDbFor("trip-b"), plan, "import");
    const source = await readPlanSource(h.tripDbFor("trip-b"));
    const { source: resolved, problems } = applyCatalogue(source, await catalogueFor(h.env, source));
    expect(problems).toEqual([]);
    const built = buildPlan(resolved, { generatedAt: "2026-11-27T00:00:00.000Z" });
    expect(built.errors).toEqual([]);
    const linked = (JSON.parse(built.files!.content) as { restaurants: { id: string; name_en: string; status: string; notes?: string }[] }).restaurants.find((r) => r.id === plan.items.restaurants.rows[0].id)!;
    expect(linked).toMatchObject({ name_en: "Pier Fish Shack", status: "chosen", notes: "OUR PRIVATE NOTE" });
    // and nothing of the trip's decision or notes is in the catalogue
    const stored = JSON.stringify((await h.db.prepare("SELECT * FROM catalog_places").all()).results);
    expect(stored).not.toContain("OUR PRIVATE NOTE");
    expect(stored).not.toContain("chosen");
  });

  it("catalogueFor makes no query for a plan with no links, and tells applyCatalogue which ids are missing", async () => {
    const source = readPlanFolder(FIXTURE_ROOT);
    expect(await catalogueFor(h.env, source)).toEqual({ places: [], photos: {} });
    source.items.hotels.rows[0].catalog_id = "cp-ffffffffff";
    const data = await catalogueFor(h.env, source);
    expect(data.places).toEqual([]);
    expect(applyCatalogue(source, data).problems[0]).toContain("cp-ffffffffff");
  });

  it("never touches a trip's own database, and never returns anything of a trip's", async () => {
    const plan = readPlanFolder(FIXTURE_ROOT);
    plan.items.restaurants.rows[0].notes = "OUR PRIVATE NOTE";
    await writePlanSource(h.tripDb, plan, "import");
    await h.reset(); // trip databases start empty again, and nothing has been opened since
    expect(h.tripDbsTouched()).toEqual([]);
    const id = (await add()).json.place.id as string;
    await uploadSizes();
    await h.call("POST", `/api/catalogue/places/${id}/photos`, RECORD, ALEX);
    const reads = [`/api/catalogue/places?q=pier`, `/api/catalogue/places/${id}`, `/api/catalogue/places?near=38.6,-8.3`];
    for (const p of reads) expect((await h.call("GET", p, undefined, ALEX)).text).not.toMatch(/OUR PRIVATE NOTE|Second Trip|fixture/);
    await h.call("POST", "/api/triage/catalogue/seed", { entries: [{ item_id: "x-1", place: PIER }] }, { triage: true });
    expect(h.tripDbsTouched()).toEqual([]);
    expect(h.refused).toEqual([]);
  });
});

describe("photos", () => {
  it("stores a photo's record once, links it to places, shows it as the place's picture and serves its bytes to every trip", async () => {
    const id = (await add()).json.place.id as string;
    const other = (await add({ ...PIER, name_en: "Pier Bakery", name_local: undefined })).json.place.id as string;
    const noBytes = await h.call("POST", `/api/catalogue/places/${id}/photos`, RECORD, ALEX);
    expect(noBytes.status).toBe(409);
    expect(await rows("catalog_photos")).toBe(0);
    await uploadSizes();
    const r = await h.call("POST", `/api/catalogue/places/${id}/photos`, RECORD, ALEX);
    expect(r.status).toBe(201);
    expect(r.json.photos).toEqual([RECORD]);
    expect((await h.call("POST", `/api/catalogue/places/${other}/photos`, { ...RECORD, credit: "different credit" }, ALEX)).status).toBe(201); // the same file for another place
    expect(await rows("catalog_photos")).toBe(1); // stored once, and the first record kept
    expect(await rows("catalog_place_photos")).toBe(2);
    expect((await h.call("GET", `/api/catalogue/places/${other}`, undefined, ALEX)).json.photos[0].credit).toBe("Photo: A. Person");
    expect((await h.call("GET", "/api/catalogue/places?q=pier%20fish", undefined, ALEX)).json.places[0].photo).toEqual({ file: FILE, credit: "Photo: A. Person" });
    // shown on any trip that is asked (a trip's own copy would come first)
    const img = await h.call("GET", `/api/img/${FILE}-t.webp`, undefined, BLAIR);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/webp");
    expect((await h.call("GET", `/api/img/${FILE}-t.webp`, undefined, MUM)).status).toBe(200);
    expect((await h.call("GET", "/api/img/ffffffffffff-t.webp", undefined, ALEX)).status).toBe(404);
  });

  it("checks the permission record by the same rule as a trip's photos", async () => {
    const id = (await add()).json.place.id as string;
    await uploadSizes();
    const { creator: _c, ...noCreator } = RECORD;
    const bad = await h.call("POST", `/api/catalogue/places/${id}/photos`, noCreator, ALEX);
    expect(bad.status).toBe(400);
    expect(bad.json.error).toContain("creator");
    for (const body of [{ ...RECORD, evidence: undefined }, { ...RECORD, checked_on: "yesterday" }, { ...RECORD, permission: "free-for-all" }, { ...RECORD, file: "XYZ" }, { ...RECORD, trip_note: "ours" }, { file: FILE, permission: "unresolved", license: "CC0", evidence: "e", checked_on: "2026-11-27" }, { ...CREDITED, credit: undefined }, { ...CREDITED, source_url: undefined }, { ...CREDITED, source_url: "a guide book" }, { ...CREDITED, checked_on: undefined }, { ...CREDITED, license: "CC BY 4.0" }])
      expect((await h.call("POST", `/api/catalogue/places/${id}/photos`, body, ALEX)).status, JSON.stringify(body)).toBe(400);
    expect(await rows("catalog_photos")).toBe(0);
  });

  it("keeps an unresolved photo out of the place's picture, and lets a resolved record replace it", async () => {
    h.env.PHOTO_RULE = "credited"; // where an unresolved record may still be added
    const id = (await add()).json.place.id as string;
    await uploadSizes();
    const open = { file: FILE, permission: "unresolved", evidence: "no licence found", checked_on: "2026-11-27" };
    expect((await h.call("POST", `/api/catalogue/places/${id}/photos`, open, ALEX)).status).toBe(201);
    expect((await h.call("GET", "/api/catalogue/places?q=pier", undefined, ALEX)).json.places[0].photo).toBeNull();
    await h.call("POST", `/api/catalogue/places/${id}/photos`, RECORD, ALEX);
    expect((await h.call("GET", "/api/catalogue/places?q=pier", undefined, ALEX)).json.places[0].photo.file).toBe(FILE);
    expect(await rows("catalog_photos")).toBe(1);
  });

  it("takes a photo shown on its credit and source, and shows it as the place's picture (decided 2026-12-10), under PHOTO_RULE=credited", async () => {
    h.env.PHOTO_RULE = "credited";
    const id = (await add()).json.place.id as string;
    await uploadSizes();
    expect((await h.call("POST", `/api/catalogue/places/${id}/photos`, CREDITED, ALEX)).status).toBe(201);
    expect(await h.db.prepare("SELECT permission, credit, source_url, checked_on, evidence, license FROM catalog_photos WHERE file=?").bind(FILE).first()).toEqual({ permission: "credited", credit: "Photo: Example Guide", source_url: "https://example.test/photo", checked_on: "2026-12-03", evidence: null, license: null });
    expect((await h.call("GET", "/api/catalogue/places?q=pier", undefined, ALEX)).json.places[0].photo).toMatchObject({ file: FILE, credit: "Photo: Example Guide" });
  });

  it("under the default rule (PHOTO_RULE unset): refuses a new credited photo, keeps showing a stored one, never takes an upload, and the seed leaves a credited photo out", async () => {
    const id = (await add()).json.place.id as string;
    await uploadSizes();
    const refused = await h.call("POST", `/api/catalogue/places/${id}/photos`, CREDITED, ALEX);
    expect(refused.status).toBe(400);
    expect(refused.json.error).toMatch(/PHOTO_RULE=credited/);
    expect((await h.call("POST", `/api/catalogue/places/${id}/photos`, RECORD, ALEX)).status).toBe(201);
    // One stored under the 2026-12-03 rule still shows, and its credit can be corrected.
    h.env.PHOTO_RULE = "credited";
    const other = (await add({ ...PIER, name_en: "Pier Bakery", name_local: undefined })).json.place.id as string;
    await uploadSizes("ba9876543210");
    expect((await h.call("POST", `/api/catalogue/places/${other}/photos`, { ...CREDITED, file: "ba9876543210" }, ALEX)).status).toBe(201);
    h.env.PHOTO_RULE = undefined;
    expect((await h.call("GET", `/api/catalogue/places/${other}`, undefined, ALEX)).json.photos[0].permission).toBe("credited");
    expect((await h.call("PUT", "/api/admin/catalogue/photos/ba9876543210", { ...CREDITED, file: "ba9876543210", credit: "Photo: Example Guide (corrected)" }, ALEX)).status).toBe(200);
    const upload = { file: "ba9876543210", permission: "uploaded", uploaded_by: h.id("Blair"), checked_on: "2026-12-08" };
    expect((await h.call("POST", `/api/catalogue/places/${id}/photos`, upload, ALEX)).status).toBe(400);
    // The seed: the place goes in, its credited photo does not.
    await uploadSizes("cccccccccccc");
    const seeded = await h.call("POST", "/api/triage/catalogue/seed", { entries: [{ item_id: "pier-cafe", place: { ...PIER, name_en: "Pier Cafe", lat: 10, lng: 10 }, photo: { ...CREDITED, file: "cccccccccccc" } }] }, { triage: true });
    expect(seeded.status, seeded.text).toBe(200);
    expect(seeded.json).toMatchObject({ created: 1, photos_skipped: ["pier-cafe"] });
  });

  it("takes only WebP, only from triage, and only with a known name", async () => {
    const put = (path: string, raw: Uint8Array | string, extra: object = { triage: true }) => h.call("PUT", path, undefined, { raw: raw as BodyInit, headers: { "content-type": "image/webp" }, ...extra });
    expect((await put(`/api/triage/catalogue/photos/${FILE}-t.webp`, "not an image")).status).toBe(415);
    expect((await put(`/api/triage/catalogue/photos/bad-name.webp`, webp())).status).toBe(400);
    expect((await put(`/api/triage/catalogue/photos/${FILE}-t.webp`, webp(), {})).status).toBe(401);
    expect((await h.files.list({ prefix: "shared/img/" })).objects).toEqual([]);
    await uploadSizes();
    expect((await h.files.list({ prefix: "shared/img/" })).objects.map((o) => o.key)).toEqual([`shared/img/${FILE}-f.webp`, `shared/img/${FILE}-m.webp`, `shared/img/${FILE}-t.webp`]);
  });
});

describe("shared image keys are create-only", () => {
  const putAt = (name: string, raw: Uint8Array, host?: string) => h.call("PUT", `/api/triage/catalogue/photos/${name}`, undefined, { triage: true, raw, headers: { "content-type": "image/webp" }, ...(host ? { host } : {}) });
  const bytesAt = async (name: string) => new Uint8Array(await (await h.files.get(`shared/img/${name}`))!.arrayBuffer());

  it("an identical retry succeeds; different bytes under a taken key are refused (409) and the stored image stays", async () => {
    const first = webp(64);
    expect((await putAt(`${FILE}-t.webp`, first)).status).toBe(200);
    const again = await putAt(`${FILE}-t.webp`, webp(64));
    expect(again.status).toBe(200);
    expect(again.json).toEqual({ ok: true, name: `${FILE}-t.webp`, size: 64 });
    const other = webp(80);
    expect((await putAt(`${FILE}-t.webp`, other)).status).toBe(409);
    expect(await bytesAt(`${FILE}-t.webp`)).toEqual(first);
  });

  // Q.15 (audit R11): the size cap is enforced while the body is read, not after all of it was buffered.
  describe("the upload's size cap stops the read (Q.15)", () => {
    const CAP = 2 * 1024 * 1024;
    const CHUNK = 64 * 1024;
    /** A body made as it is read, in `CHUNK`-byte pieces (a WebP header first), that counts how much was pulled. */
    function lazyWebp(size: number) {
      let pulled = 0;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(ctrl) {
            if (pulled >= size) return ctrl.close();
            const n = Math.min(CHUNK, size - pulled);
            const piece = pulled === 0 ? webp(n) : new Uint8Array(n);
            pulled += n;
            ctrl.enqueue(piece);
          },
        },
        { highWaterMark: 0 },
      );
      return { stream, pulled: () => pulled };
    }
    async function streamed(name: string, body: ReadableStream<Uint8Array>, headers: Record<string, string> = {}, path = "/api/triage/catalogue/photos") {
      const waits: Promise<unknown>[] = [];
      const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
      const req = new Request(`http://${FIXTURE_TRIP.hostname}${path}/${name}`, {
        method: "PUT",
        headers: { "cf-connecting-ip": "203.0.113.7", authorization: `Bearer ${TRIAGE_TOKEN}`, "content-type": "image/webp", ...headers },
        body,
        duplex: "half",
      } as RequestInit);
      const res = await worker.fetch(req, h.env, ctx);
      await Promise.all(waits);
      return { status: res.status, json: JSON.parse(await res.text()) as { error?: string } };
    }

    it("a chunked body with no Content-Length is stopped at the cap: size refusal, nothing stored, little pulled", async () => {
      const body = lazyWebp(20 * CAP);
      const r = await streamed(`${FILE}-t.webp`, body.stream);
      expect(r.status).toBe(413);
      expect(r.json.error).toBe("Photo is over 2 MB");
      expect(body.pulled()).toBeGreaterThan(CAP);
      expect(body.pulled()).toBeLessThanOrEqual(CAP + 2 * CHUNK);
      expect((await h.files.list({ prefix: "shared/img/" })).objects).toEqual([]);
    });

    it("an honest oversized Content-Length is refused before any of the body is read", async () => {
      const body = lazyWebp(3 * CAP);
      const r = await streamed(`${FILE}-t.webp`, body.stream, { "content-length": String(3 * CAP) });
      expect(r.status).toBe(413);
      expect(body.pulled()).toBe(0);
      expect((await h.files.list({ prefix: "shared/img/" })).objects).toEqual([]);
    });

    it("a trip's own photo upload is stopped at the cap the same way", async () => {
      const chunked = lazyWebp(20 * CAP);
      const r = await streamed(`${FILE}-t.webp`, chunked.stream, {}, "/api/triage/images");
      expect(r.status).toBe(413);
      expect(chunked.pulled()).toBeGreaterThan(CAP);
      expect(chunked.pulled()).toBeLessThanOrEqual(CAP + 2 * CHUNK);
      const declared = lazyWebp(3 * CAP);
      const d = await streamed(`${FILE}-t.webp`, declared.stream, { "content-length": String(3 * CAP) }, "/api/triage/images");
      expect(d.status).toBe(413);
      expect(declared.pulled()).toBe(0);
      const list = await h.call("GET", "/api/triage/images", undefined, { triage: true });
      expect(list.json.names).not.toContain(`${FILE}-t.webp`);
    });

    it("a streamed body at the cap is stored, and the identical retry succeeds", async () => {
      const first = await streamed(`${FILE}-t.webp`, lazyWebp(CAP).stream);
      expect(first.status).toBe(200);
      const again = await streamed(`${FILE}-t.webp`, lazyWebp(CAP).stream);
      expect(again.status).toBe(200);
      expect(again.json).toEqual({ ok: true, name: `${FILE}-t.webp`, size: CAP });
    });
  });

  it("trip A's run token cannot change an image trip B's plan references", async () => {
    // Trip B's plan links a catalogue place whose photo is FILE.
    await uploadSizes();
    const id = (await add(PIER, BLAIR)).json.place.id as string;
    expect((await h.call("POST", `/api/catalogue/places/${id}/photos`, RECORD, ALEX)).status).toBeLessThan(300);
    const plan = readPlanFolder(FIXTURE_ROOT);
    Object.assign(plan.items.restaurants.rows[0], { catalog_id: id });
    await writePlanSource(h.tripDbFor("trip-b"), plan, "import");
    expect(JSON.stringify(await catalogueFor(h.env, await readPlanSource(h.tripDbFor("trip-b"))))).toContain(FILE);
    const original = await bytesAt(`${FILE}-m.webp`);

    // The routine claims trip A and, with that run's token at trip A's address, tries to replace the photo.
    Object.assign(h.env, { AGENT_TOKEN, PORTAL_HOST: PORTAL });
    try {
      const claim = await h.call("POST", "/api/agent/runs", { trip: "trip-a" }, { host: PORTAL, headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
      expect(claim.status).toBe(201);
      const swapped = await h.call("PUT", `/api/triage/catalogue/photos/${FILE}-m.webp`, undefined, {
        host: A_HOST,
        raw: webp(99),
        headers: { "content-type": "image/webp", authorization: `Bearer ${claim.json.token}` },
      });
      expect(swapped.status).toBe(403); // refused as a run token, before the key is looked at (was 409, create-only)
      expect(await bytesAt(`${FILE}-m.webp`)).toEqual(original);
    } finally {
      await h.db.prepare("DELETE FROM agent_runs").run();
    }
  });

  // Review fixes (H.1): another trip reaches trip B's plan through the shared photo records. Photos are the operator's to write.
  /** Trip B's plan links a catalogue place; `photo` (if given) is attached to it by the operator first. */
  async function tripBLinks(photo?: object) {
    const id = (await add(PIER, BLAIR)).json.place.id as string;
    if (photo) {
      await uploadSizes();
      expect((await h.call("POST", `/api/triage/catalogue/places/${id}/photos`, photo, { triage: true })).status).toBe(201);
    }
    const plan = readPlanFolder(FIXTURE_ROOT);
    Object.assign(plan.items.restaurants.rows[0], { catalog_id: id });
    await writePlanSource(h.tripDbFor("trip-b"), plan, "import");
    return id;
  }
  const bPhotos = async () => (await catalogueFor(h.env, await readPlanSource(h.tripDbFor("trip-b")))).photos;
  /** Trip A's run token, at trip A's address. */
  async function asTripARun<T>(fn: (who: object) => Promise<T>): Promise<T> {
    Object.assign(h.env, { AGENT_TOKEN, PORTAL_HOST: PORTAL });
    try {
      const claim = await h.call("POST", "/api/agent/runs", { trip: "trip-a" }, { host: PORTAL, headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
      expect(claim.status).toBe(201);
      return await fn({ host: A_HOST, headers: { authorization: `Bearer ${claim.json.token}` } });
    } finally {
      await h.db.prepare("DELETE FROM agent_runs").run();
    }
  }
  const TRIP_A_TRAVELER = { as: "casey@example.com", host: A_HOST };
  const OTHER = "abcdefabcdef";

  it("a run token cannot pre-place a photo's bytes under an unused name (only the operator uploads)", async () => {
    await asTripARun(async (who) => {
      for (const s of ["t", "m", "f"]) {
        const r = await h.call("PUT", `/api/triage/catalogue/photos/${OTHER}-${s}.webp`, undefined, { ...who, raw: webp(99), headers: { ...(who as { headers: object }).headers, "content-type": "image/webp" } });
        expect(r.status, s).toBe(403);
      }
    });
    expect((await h.files.list({ prefix: "shared/img/" })).objects).toEqual([]);
    // The operator's upload of the real photo then goes through, with its own bytes.
    await uploadSizes(OTHER);
    expect((await h.files.list({ prefix: "shared/img/" })).objects).toHaveLength(3);
  });

  it("trip A (a run token or a traveler) cannot add a photo to a place trip B's plan links", async () => {
    const id = await tripBLinks();
    await uploadSizes(OTHER); // bytes the operator put there for something else
    const record = { ...RECORD, file: OTHER };
    await asTripARun(async (who) => {
      expect((await h.call("POST", `/api/triage/catalogue/places/${id}/photos`, record, who)).status).toBe(403);
      expect((await h.call("POST", "/api/triage/catalogue/seed", { entries: [{ item_id: "x-1", place: PIER, photo: record }] }, who)).status).toBe(403);
    });
    expect((await h.call("POST", `/api/catalogue/places/${id}/photos`, record, TRIP_A_TRAVELER)).status).toBe(403);
    expect((await h.call("POST", `/api/catalogue/places/${id}/photos`, record, BLAIR)).status).toBe(403); // nor trip B's own traveler
    expect(await bPhotos()).toEqual({});
    expect(await rows("catalog_photos")).toBe(0);
  });

  it("trip A cannot settle the credit or permission of trip B's unresolved photo", async () => {
    h.env.PHOTO_RULE = "credited"; // where an unresolved record may still be added
    const open = { file: FILE, permission: "unresolved", evidence: "no licence found", checked_on: "2026-11-27" };
    await tripBLinks(open);
    const forged = { ...RECORD, credit: "Photo: someone else" };
    await asTripARun(async (who) => {
      expect((await h.call("POST", `/api/triage/catalogue/places/${(await add({ ...PIER, name_en: "Elsewhere", lat: 50, lng: 5 })).json.place.id}/photos`, forged, who)).status).toBe(403);
      expect((await h.call("POST", "/api/triage/catalogue/seed", { entries: [{ item_id: "x-1", place: { ...PIER, name_en: "Elsewhere", lat: 50, lng: 5 }, photo: forged }] }, who)).status).toBe(403);
    });
    expect((await h.call("POST", `/api/catalogue/places/${(await add({ ...PIER, name_en: "Elsewhere 2", lat: 51, lng: 5 })).json.place.id}/photos`, forged, TRIP_A_TRAVELER)).status).toBe(403);
    expect((await h.db.prepare("SELECT permission, credit FROM catalog_photos WHERE file=?").bind(FILE).first())).toEqual({ permission: "unresolved", credit: null });
  });

  it("the operator still adds photos: the triage token, and a platform admin on either path", async () => {
    const id = await tripBLinks();
    await uploadSizes();
    expect((await h.call("POST", `/api/catalogue/places/${id}/photos`, RECORD, ALEX)).status).toBe(201);
    expect((await h.call("POST", `/api/admin/catalogue/places/${id}/photos`, RECORD, ALEX)).status).toBe(201);
    expect((await h.call("POST", `/api/triage/catalogue/places/${id}/photos`, RECORD, { triage: true })).status).toBe(201);
    expect(Object.values(await bPhotos()).flat().map((p) => p.file)).toEqual([FILE]);
  });

  it("two concurrent uploads to one key leave one stored object and one refusal", async () => {
    const res = await Promise.all([putAt(`${FILE}-f.webp`, webp(70)), putAt(`${FILE}-f.webp`, webp(71))]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await h.files.list({ prefix: "shared/img/" })).objects.map((o) => o.key)).toEqual([`shared/img/${FILE}-f.webp`]);
  });
});

describe("reading the catalogue as a platform admin (the admin screen)", () => {
  it("searches and opens a place under /api/admin/catalogue, for a platform admin only, and offers no way to add a place there", async () => {
    const id = (await add()).json.place.id as string;
    expect((await h.call("GET", "/api/admin/catalogue/places?q=pier", undefined, { as: "blair@example.com" })).status).toBe(403);
    expect((await h.call("GET", `/api/admin/catalogue/places/${id}`, undefined, { as: "blair@example.com" })).status).toBe(403);
    const found = await h.call("GET", "/api/admin/catalogue/places?q=pier", undefined, ALEX);
    expect(found.status).toBe(200);
    expect(found.json.places[0]).toMatchObject({ id, name_en: "Pier Fish Shack" });
    const one = await h.call("GET", `/api/admin/catalogue/places/${id}`, undefined, ALEX);
    expect(one.json).toMatchObject({ place: { id, name_en: "Pier Fish Shack" }, photos: [] });
    expect((await h.call("GET", "/api/admin/catalogue/places/cp-ffffffffff", undefined, ALEX)).status).toBe(404);
    expect((await h.call("POST", "/api/admin/catalogue/places", PIER, ALEX)).status).toBe(404);
  });
});

describe("changing the catalogue", () => {
  it("is the operator's: a traveler cannot edit or delete, a platform admin can, and the token can", async () => {
    const id = (await add()).json.place.id as string;
    const edited = { ...PIER, name_en: "Pier Fish House", visit_minutes: 45 };
    expect((await h.call("PUT", `/api/admin/catalogue/places/${id}`, edited, { as: "blair@example.com" })).status).toBe(403);
    expect((await h.call("DELETE", `/api/admin/catalogue/places/${id}`, undefined, { as: "blair@example.com" })).status).toBe(403);
    expect((await h.call("PUT", `/api/catalogue/places/${id}`, edited, ALEX)).status).toBe(404); // there is no member route to change one
    expect((await h.call("DELETE", `/api/catalogue/places/${id}`, undefined, ALEX)).status).toBe(404);
    expect((await h.call("GET", `/api/catalogue/places/${id}`, undefined, ALEX)).json.place.name_en).toBe("Pier Fish Shack");

    const put = await h.call("PUT", `/api/admin/catalogue/places/${id}`, edited, ALEX);
    expect(put.status).toBe(200);
    expect((await h.call("GET", `/api/catalogue/places?q=fish%20house`, undefined, BLAIR)).json.places[0]).toMatchObject({ id, name_en: "Pier Fish House", visit_minutes: 45 });
    expect((await h.call("PUT", `/api/admin/catalogue/places/${id}`, { ...edited, notes: "x" }, ALEX)).status).toBe(400);
    expect((await h.call("PUT", "/api/admin/catalogue/places/cp-ffffffffff", edited, ALEX)).status).toBe(404);

    await uploadSizes();
    await h.call("POST", `/api/catalogue/places/${id}/photos`, RECORD, ALEX);
    expect((await h.call("DELETE", `/api/admin/catalogue/places/${id}/photos/${FILE}`, undefined, ALEX)).status).toBe(200);
    expect((await h.call("GET", `/api/catalogue/places/${id}`, undefined, ALEX)).json.photos).toEqual([]);

    const del = await h.call("DELETE", `/api/admin/catalogue/places/${id}`, undefined, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
    expect(del.status).toBe(200);
    expect((await h.call("GET", `/api/catalogue/places/${id}`, undefined, ALEX)).status).toBe(404);
    expect(await rows("catalog_place_photos")).toBe(0);
    // a trip that still links it is told at its next publish
    const plan = readPlanFolder(FIXTURE_ROOT);
    plan.items.hotels.rows[0].catalog_id = id;
    expect(applyCatalogue(plan, await catalogueFor(h.env, plan)).problems[0]).toContain(id);
  });
});

describe("editing a photo's record", () => {
  const edited = { ...RECORD, credit: "Photo: B. Person", creator: "B. Person", license: "CC BY-SA 4.0", checked_on: "2026-11-28" };
  /** Trip A's run token, at trip A's address (the routine working on one trip). */
  async function asRunToken<T>(fn: (who: object) => Promise<T>): Promise<T> {
    Object.assign(h.env, { AGENT_TOKEN, PORTAL_HOST: PORTAL });
    try {
      const claim = await h.call("POST", "/api/agent/runs", { trip: "trip-a" }, { host: PORTAL, headers: { authorization: `Bearer ${AGENT_TOKEN}` } });
      expect(claim.status).toBe(201);
      return await fn({ host: A_HOST, headers: { authorization: `Bearer ${claim.json.token}` } });
    } finally {
      await h.db.prepare("DELETE FROM agent_runs").run();
    }
  }
  const stored = async () => (await h.db.prepare("SELECT credit, creator, license, permission FROM catalog_photos WHERE file=?").bind(FILE).first<{ credit: string; creator: string; license: string; permission: string }>())!;

  it("is the operator's: a platform admin or the token edits a resolved record; a traveler (403) and a run token (refused at the gate) are not", async () => {
    const id = (await add()).json.place.id as string;
    await uploadSizes();
    expect((await h.call("POST", `/api/admin/catalogue/places/${id}/photos`, RECORD, ALEX)).status).toBe(201);
    const url = `/api/admin/catalogue/photos/${FILE}`;

    expect((await h.call("PUT", url, edited, { as: "blair@example.com" })).status).toBe(403);
    expect((await h.call("PUT", url, edited, { as: "casey@example.com", host: A_HOST })).status).toBe(403);
    // A run token is a bearer that is not the admin token: the admin gate refuses it as a bad token (401), before the photo rule (403) is reached.
    await asRunToken(async (who) => expect([401, 403]).toContain((await h.call("PUT", url, edited, who)).status));
    expect(await stored()).toMatchObject({ credit: "Photo: A. Person", license: "CC BY 4.0" });

    const ok = await h.call("PUT", url, edited, ALEX);
    expect(ok.status).toBe(200);
    expect(ok.json.photo).toEqual(edited);
    expect(await stored()).toMatchObject({ credit: "Photo: B. Person", creator: "B. Person", license: "CC BY-SA 4.0" });
    expect((await h.call("GET", `/api/catalogue/places/${id}`, undefined, ALEX)).json.photos[0].credit).toBe("Photo: B. Person");
    expect((await h.call("PUT", url, { ...edited, credit: "Photo: C. Person" }, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } })).status).toBe(200);
  });

  it("checks the record by the same schema as adding one, names the file in the address, and writes nothing when it refuses", async () => {
    const id = (await add()).json.place.id as string;
    await uploadSizes();
    await h.call("POST", `/api/admin/catalogue/places/${id}/photos`, RECORD, ALEX);
    const url = `/api/admin/catalogue/photos/${FILE}`;
    const { creator: _c, ...noCreator } = edited;
    for (const body of [noCreator, { ...edited, evidence: undefined }, { ...edited, checked_on: "yesterday" }, { ...edited, permission: "free-for-all" }, { ...edited, trip_note: "ours" }, { ...edited, file: "ffffffffffff" }, { ...CREDITED, credit: undefined }, { ...CREDITED, source_url: undefined }, { ...CREDITED, checked_on: undefined }])
      expect((await h.call("PUT", url, body, ALEX)).status, JSON.stringify(body)).toBe(400);
    expect((await h.call("PUT", "/api/admin/catalogue/photos/ffffffffffff", { ...edited, file: "ffffffffffff" }, ALEX)).status).toBe(404);
    expect((await h.call("PUT", "/api/admin/catalogue/photos/XYZ", edited, ALEX)).status).toBe(404);
    expect(await stored()).toMatchObject({ credit: "Photo: A. Person", creator: "A. Person" });
  });
});

describe("seeding", () => {
  const entry = (item_id: string, over: object = {}) => ({ item_id, place: { ...PIER, ...over } });
  const seed = (entries: unknown[], who: object = { triage: true }, path = "/api/triage/catalogue/seed") => h.call("POST", path, { entries }, who);

  it("creates or matches places and answers which catalogue place each item is", async () => {
    const r = await seed([entry("a-1"), entry("b-1", { name_en: "pier fish shack", lat: 38.6004 }), entry("c-1", { name_en: "Elsewhere", lat: 50, lng: 5 })]);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ created: 2, matched: 1, photos_skipped: [] });
    expect(r.json.ids["a-1"]).toBe(r.json.ids["b-1"]);
    expect(r.json.ids["c-1"]).not.toBe(r.json.ids["a-1"]);
    expect(await rows("catalog_places")).toBe(2);
    const again = await seed([entry("a-9")], { as: "alex@example.com" }, "/api/admin/catalogue/seed"); // a platform admin, any address
    expect(again.json).toMatchObject({ created: 0, matched: 1, ids: { "a-9": r.json.ids["a-1"] } });
    expect((await h.db.prepare("SELECT DISTINCT created_by_id AS by FROM catalog_places").all()).results).toEqual([{ by: "triage" }]);
  });

  it("carries a photo whose bytes are there, and says which it left out", async () => {
    await uploadSizes();
    const r = await seed([{ ...entry("a-1"), photo: RECORD }, { ...entry("b-1", { name_en: "Elsewhere", lat: 50, lng: 5 }), photo: { ...RECORD, file: "ffffffffffff" } }]);
    expect(r.status).toBe(200);
    expect(r.json.photos_skipped).toEqual(["b-1"]);
    expect((await h.call("GET", `/api/catalogue/places/${r.json.ids["a-1"]}`, undefined, ALEX)).json.photos).toEqual([RECORD]);
    expect(await rows("catalog_photos")).toBe(1);
  });

  it("refuses anything private in an entry, a repeated item, too many entries, and anyone but triage or the operator", async () => {
    expect((await seed([{ ...entry("a-1"), notes: "ours" }])).status).toBe(400);
    expect((await seed([entry("a-1", { notes: "ours" })])).status).toBe(400);
    expect((await seed([entry("a-1"), entry("a-1")])).status).toBe(400);
    expect((await seed(Array.from({ length: 21 }, (_, i) => entry(`i-${i}`, { name_en: `Place ${i}`, lat: i })))).status).toBe(400);
    expect((await seed([entry("a-1")], { as: "blair@example.com" }, "/api/admin/catalogue/seed")).status).toBe(403);
    expect((await seed([entry("a-1")], { as: "blair@example.com" }, "/api/catalogue/seed")).status).toBe(404);
    expect((await seed([entry("a-1")], {})).status).toBe(401);
    expect(await rows("catalog_places")).toBe(0);
  });
});

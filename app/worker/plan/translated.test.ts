/**
 * Spanish for published plan versions (roadmap 3.8): a translated copy of each file is stored beside the version it translates
 * (worker/plan/translated.ts), a Spanish reader gets it when it exists and that version's English file when it does not, and a new
 * publish starts again in English. The model is not involved here: a test stores a file the way the translator command would.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readPlanFolder } from "../../scripts/plan-folder";
import { FIXTURE_ROOT, readTripSettings } from "../../scripts/content-root";
import type { PlanSource } from "../../src/shared/plan/source";
import { createHarness, type Harness } from "../test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const MUM = { as: "mum@example.com" };
const TRIAGE = { triage: true };
const DEPLOYED_ES = { marker: "the deploy's own Spanish file" };

const realAssets = () => h.env.ASSETS;
let assets: Fetcher;

beforeAll(async () => {
  h = await createHarness();
  assets = realAssets();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
  // The deployment carries a Spanish copy too: a published trip must never be served it.
  h.env.ASSETS = { fetch: async (req: Request) => (new URL(req.url).pathname.startsWith("/content/es-MX/") ? Response.json(DEPLOYED_ES) : assets.fetch(req)) } as unknown as Fetcher;
});
afterEach(() => {
  h.env.ASSETS = assets;
});

const publish = async (host?: string) => (await h.call("POST", "/api/plan/publish", {}, { ...ALEX, ...(host ? { host } : {}) })).json.version as number;
const seedAndPublish = async () => {
  expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
  return publish();
};
const get = (path: string, who: Record<string, unknown>, host?: string, headers?: Record<string, string>) => h.call("GET", path, undefined, { ...who, ...(host ? { host } : {}), ...(headers ? { headers } : {}) });
const english = async (name: string) => (await h.call("GET", `/api/triage/plan/published/files/${name}`, undefined, TRIAGE)).json;
const put = (version: number, name: string, body: unknown, lang = "es-MX", opts: Record<string, unknown> = TRIAGE) =>
  h.call("PUT", `/api/triage/plan/published/${version}/lang/${lang}/${name}`, undefined, { ...opts, raw: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } } as never);

/** The English content with one visible change, standing in for what the translator stores. */
const spanishContent = async () => {
  const c = structuredClone(await english("content"));
  c.restaurants[0].name_en = "Pescadería Prueba";
  return c;
};
const nameOf = (c: { restaurants: { name_en: string }[] }) => c.restaurants[0].name_en;

describe("what a Spanish reader gets of a published version", () => {
  it("English until a translated file is stored, then the translated one, for every file; the next publish is English again", async () => {
    const v1 = await seedAndPublish();
    const en = await english("content");
    const enPrivate = await english("private");
    const enPages = await english("pages");

    // Nothing stored yet: that version's English, at every Spanish address.
    const before = await get("/content/es-MX/content.json", BLAIR);
    expect(before.status).toBe(200);
    expect(before.json).toEqual(en);
    expect(before.json).not.toEqual(DEPLOYED_ES);
    expect((await get("/api/plan/private?lang=es-MX", BLAIR)).json).toEqual(enPrivate);
    const enEtag = before.headers.get("etag");

    // The translator stores the four files.
    const es = await spanishContent();
    const esPrivate = { ...enPrivate, budget: { ...enPrivate.budget, summaryHtml: "<p>Presupuesto</p>" } };
    const esPages = structuredClone(enPages);
    esPages[0].title = "Título en español";
    const esFamily = JSON.parse((await h.call("GET", "/content/family.json", undefined, MUM)).text);
    esFamily.restaurants[0].name_en = "Pescadería Prueba";
    for (const [name, body] of [["content", es], ["pages", esPages], ["private", esPrivate], ["family", esFamily]] as const) {
      const r = await put(v1, name, body);
      expect(r.status, `${name}: ${r.text}`).toBe(200);
    }

    const after = await get("/content/es-MX/content.json", BLAIR);
    expect(nameOf(after.json)).toBe("Pescadería Prueba");
    expect(after.headers.get("etag")).not.toBe(enEtag);
    expect(after.headers.get("content-language")).toBe("es-MX");
    expect((await get("/content/es-MX/pages.json", BLAIR)).json[0].title).toBe("Título en español");
    expect((await get("/api/plan/private?lang=es-MX", BLAIR)).json.budget.summaryHtml).toBe("<p>Presupuesto</p>");
    // English readers are untouched.
    expect(nameOf((await get("/content/content.json", BLAIR)).json)).toBe(nameOf(en));
    expect((await get("/content/content.json", BLAIR)).headers.get("etag")).toBe(enEtag);
    expect((await get("/api/plan/private", BLAIR)).json).toEqual(enPrivate);
    // A reader who holds the translated file revalidates for nothing; one who held the English file gets the translation.
    const etag = after.headers.get("etag")!;
    expect((await get("/content/es-MX/content.json", BLAIR, undefined, { "if-none-match": etag })).status).toBe(304);
    expect((await get("/content/es-MX/content.json", BLAIR, undefined, { "if-none-match": enEtag! })).status).toBe(200);
    // A better translation of the same version is a new validator.
    const better = structuredClone(es);
    better.restaurants[0].name_en = "Pescadería Mejor";
    expect((await put(v1, "content", better)).status).toBe(200);
    const again = await get("/content/es-MX/content.json", BLAIR);
    expect(nameOf(again.json)).toBe("Pescadería Mejor");
    expect(again.headers.get("etag")).not.toBe(etag);

    // A follower is served the family file: the translated one, never the private part, in any language.
    const fam = await get("/content/es-MX/content.json", MUM);
    expect(fam.status).toBe(200);
    expect(nameOf(fam.json)).toBe("Pescadería Prueba");
    expect((await get("/content/es-MX/family.json", MUM)).json.restaurants[0].name_en).toBe("Pescadería Prueba");
    for (const [path, status] of [["/content/private.json", 404], ["/content/es-MX/private.json", 404], ["/api/plan/private", 403], ["/api/plan/private?lang=es-MX", 403]] as const) expect((await get(path, MUM)).status, path).toBe(status);
    expect((await get("/content/es-MX/pages.json", MUM)).json).toEqual([]);
    expect(fam.text).not.toContain("est_local_night");

    // The next publish: its own English, never the old translation.
    const edited: Record<string, string> = { ...fixture.items.restaurants.rows[0], name_en: "Renamed In V2" };
    expect((await h.call("PUT", `/api/plan/items/${edited.id}`, { kind: "restaurant", data: edited }, ALEX)).status).toBe(200);
    const v2 = await publish();
    expect(v2).toBe(v1 + 1);
    const next = await get("/content/es-MX/content.json", BLAIR);
    expect(nameOf(next.json)).toBe("Renamed In V2");
    expect(next.headers.get("content-language")).toBeNull();
    expect(nameOf((await get("/content/es-MX/content.json", MUM)).json)).toBe("Renamed In V2");
    expect(JSON.stringify((await get("/api/plan/private?lang=es-MX", BLAIR)).json)).not.toContain("Presupuesto");
    // Version 1's translation is still there, beside version 1, and is not served.
    expect((await h.files.list({ prefix: `trips/fixture/plan/v${v1}/es-MX/` })).objects).toHaveLength(4);
  });

  it("never serves the deployment's own Spanish file to a trip with a published plan", async () => {
    await seedAndPublish();
    for (const path of ["/content/es-MX/content.json", "/content/es-MX/pages.json", "/content/es-MX/family.json"]) {
      for (const who of [BLAIR, MUM]) {
        const r = await get(path, who);
        expect(r.text, path).not.toContain(DEPLOYED_ES.marker);
        expect(r.text, path).not.toContain("the deploy");
      }
    }
    expect((await get("/content/es-MX/private.json", BLAIR)).status).toBe(404);
    expect((await get("/content/fr/content.json", BLAIR)).status, "a language the app does not have is English").toBe(200);
  });

  it("a trip without a published plan still gets the deployment's Spanish copy; another trip's translation is not its own", async () => {
    await h.addTrip("trip-b", "b.trip.test", readTripSettings());
    const v1 = await seedAndPublish();
    expect((await put(v1, "content", await spanishContent())).status).toBe(200);
    expect(nameOf((await get("/content/es-MX/content.json", BLAIR)).json)).toBe("Pescadería Prueba");
    // Trip B has not published: the deployment's files, as before.
    expect((await get("/content/es-MX/content.json", BLAIR, "b.trip.test")).json).toEqual(DEPLOYED_ES);
    // Trip B publishes the same plan: English, until its own translator has run.
    expect((await h.call("PUT", "/api/plan/source", fixture, { ...ALEX, host: "b.trip.test" })).status).toBe(200);
    expect(await publish("b.trip.test")).toBe(1);
    expect(nameOf((await get("/content/es-MX/content.json", BLAIR, "b.trip.test")).json)).not.toBe("Pescadería Prueba");
    expect((await h.files.list({ prefix: "trips/trip-b/plan/v1/es-MX/" })).objects).toHaveLength(0);
  });

  it("costs English readers and Spanish readers the same reads of the database", async () => {
    const v1 = await seedAndPublish();
    const calls = { n: 0 };
    const ns = h.env.TRIP_DB;
    h.env.TRIP_DB = {
      idFromName: (n: string) => ns.idFromName(n),
      get: (id: never) => {
        const stub = ns.get(id) as unknown as Record<string, (...a: unknown[]) => unknown>;
        return new Proxy(stub, { get: (t, p) => (typeof Reflect.get(t, p) === "function" ? (...a: unknown[]) => (String(p).startsWith("stmt") && calls.n++, (Reflect.get(t, p) as (...x: unknown[]) => unknown).apply(t, a)) : Reflect.get(t, p)) });
      },
    } as never;
    try {
      const cost = async (path: string) => {
        calls.n = 0;
        await get(path, BLAIR);
        return calls.n;
      };
      const en = await cost("/content/content.json");
      const esUntranslated = await cost("/content/es-MX/content.json");
      expect((await put(v1, "content", await spanishContent())).status).toBe(200);
      const esTranslated = await cost("/content/es-MX/content.json");
      expect(esUntranslated).toBe(en);
      expect(esTranslated).toBe(en);
      expect(en).toBeLessThanOrEqual(7);
    } finally {
      h.env.TRIP_DB = ns;
    }
  });
});

describe("storing a translated file", () => {
  it("refuses a version that is not the current one (409), so a slow translator cannot write onto a newer plan", async () => {
    const v1 = await seedAndPublish();
    const old = await spanishContent();
    const edited: Record<string, string> = { ...fixture.items.restaurants.rows[0], name_en: "Renamed In V2" };
    await h.call("PUT", `/api/plan/items/${edited.id}`, { kind: "restaurant", data: edited }, ALEX);
    const v2 = await publish();
    const r = await put(v1, "content", old);
    expect(r.status).toBe(409);
    expect(r.json.current).toBe(v2);
    expect((await put(v2 + 1, "content", old)).status).toBe(409);
    expect((await h.files.list({ prefix: "trips/fixture/plan/v1/es-MX/" })).objects).toHaveLength(0);
    expect(nameOf((await get("/content/es-MX/content.json", BLAIR)).json)).toBe("Renamed In V2");
  });

  it("refuses an unknown language or file, a body that is not JSON, one that is too large, and one that is another plan's", async () => {
    const v1 = await seedAndPublish();
    const es = await spanishContent();
    expect((await put(v1, "content", es, "fr")).status).toBe(400);
    expect((await put(v1, "content", es, "en")).status).toBe(400);
    expect((await put(v1, "secrets", es)).status).toBe(400);
    expect((await put(v1, "content", "not json {")).status).toBe(400);
    expect((await put(v1, "content", " ".repeat(9 * 1024 * 1024))).status).toBe(413);
    // generatedAt is the English file's: a translation of another plan is refused.
    const other = { ...es, generatedAt: "2020-01-01T00:00:00.000Z" };
    const r = await put(v1, "content", other);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("generatedAt");
    expect((await put(v1, "private", { budget: {} })).status).toBe(400);
    const { generatedAt: _gone, ...noStamp } = es;
    expect((await put(v1, "content", noStamp)).status).toBe(400);
    // pages are a list the same length as the English one.
    expect((await put(v1, "pages", { not: "a list" })).status).toBe(400);
    expect((await put(v1, "pages", (await english("pages")).slice(1))).status).toBe(400);
    expect((await h.files.list({ prefix: "trips/fixture/plan/v1/es-MX/" })).objects).toHaveLength(0);
  });

  it("refuses a family file that carries a private field, and stores nothing", async () => {
    const v1 = await seedAndPublish();
    const family = structuredClone(await english("family"));
    family.hotels[0].est_local_night = "100";
    const r = await put(v1, "family", family);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("family contract");
    expect(await h.files.head("trips/fixture/plan/v1/es-MX/family.json")).toBeNull();
    // The unchanged one is fine.
    expect((await put(v1, "family", await english("family"))).status).toBe(200);
  });

  it("is for the triage token and the trip's owner: a traveler, a follower and a stranger are refused", async () => {
    const v1 = await seedAndPublish();
    const es = await spanishContent();
    for (const who of [BLAIR, MUM, { as: "stranger@example.com" }]) {
      const r = await h.call("PUT", `/api/plan/published/${v1}/lang/es-MX/content`, undefined, { ...who, raw: JSON.stringify(es), headers: { "content-type": "application/json" } });
      expect(r.status, JSON.stringify(who)).toBe(403);
      expect((await h.call("GET", "/api/plan/published", undefined, who)).status).toBe(403);
      expect((await h.call("GET", "/api/plan/published/files/private", undefined, who)).status).toBe(403);
    }
    expect((await h.call("PUT", `/api/triage/plan/published/${v1}/lang/es-MX/content`, undefined, { raw: JSON.stringify(es) })).status).toBe(401);
    const owner = await h.call("PUT", `/api/plan/published/${v1}/lang/es-MX/content`, undefined, { ...ALEX, raw: JSON.stringify(es), headers: { "content-type": "application/json" } });
    expect(owner.status, owner.text).toBe(200);
  });
});

describe("asking what is published", () => {
  it("is a 404 until something is published, then the version, its time and which languages are complete", async () => {
    expect((await h.call("GET", "/api/triage/plan/published", undefined, TRIAGE)).status).toBe(404);
    expect((await h.call("GET", "/api/triage/plan/published/files/content", undefined, TRIAGE)).status).toBe(404);
    const v1 = await seedAndPublish();
    const state = (await h.call("GET", "/api/triage/plan/published", undefined, TRIAGE)).json;
    expect(state.version).toBe(v1);
    expect(state.generatedAt).toBe((await english("content")).generatedAt);
    expect(state.langs).toEqual({ "es-MX": { complete: false, files: [], untranslated: null } });
    // Files stored one by one: complete when all four are there and nothing was left in English.
    for (const name of ["content", "pages", "private"]) expect((await put(v1, name, await english(name))).status).toBe(200);
    expect((await h.call("GET", "/api/triage/plan/published", undefined, TRIAGE)).json.langs["es-MX"].complete).toBe(false);
    expect((await put(v1, "family", await english("family"))).status).toBe(200);
    expect((await h.call("GET", "/api/triage/plan/published", undefined, TRIAGE)).json.langs["es-MX"]).toEqual({ complete: true, files: ["content", "pages", "private", "family"], untranslated: null });
    // The translator says how much it left in English: not complete while any is.
    const withLeft = await h.call("PUT", `/api/triage/plan/published/${v1}/lang/es-MX/content`, undefined, { triage: true, raw: JSON.stringify(await english("content")), headers: { "x-untranslated": "3", "content-type": "application/json" } });
    expect(withLeft.status).toBe(200);
    expect((await h.call("GET", "/api/triage/plan/published", undefined, TRIAGE)).json.langs["es-MX"]).toMatchObject({ complete: false, untranslated: 3 });
    // A new version is not translated.
    const edited: Record<string, string> = { ...fixture.items.restaurants.rows[0], name_en: "Renamed In V2" };
    await h.call("PUT", `/api/plan/items/${edited.id}`, { kind: "restaurant", data: edited }, ALEX);
    await publish();
    expect((await h.call("GET", "/api/triage/plan/published", undefined, TRIAGE)).json.langs["es-MX"]).toEqual({ complete: false, files: [], untranslated: null });
  });

  it("hands the translator the English files, the trip's settings and the glossary notes of the plan", async () => {
    await seedAndPublish();
    for (const name of ["content", "pages", "private", "family"]) {
      const r = await h.call("GET", `/api/triage/plan/published/files/${name}`, undefined, TRIAGE);
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    expect((await h.call("GET", "/api/triage/plan/published/files/nope", undefined, TRIAGE)).status).toBe(404);
    expect((await h.call("GET", "/api/triage/plan/published/settings", undefined, TRIAGE)).json.languages).toEqual(expect.arrayContaining(["en"]));
    const notes = (await h.call("GET", "/api/triage/plan/draft", undefined, TRIAGE)).json.source.notes.map((n: { path: string }) => n.path);
    expect(notes).toEqual(expect.arrayContaining(["i18n/glossary.es-MX.md", "i18n/overrides.es-MX.json"]));
  });
});

describe("the translation cache", () => {
  const hash = (n: number) => n.toString(16).padStart(32, "0");

  it("keeps rows per language, replaces a row with the same hash, and counts failures in their own rows", async () => {
    const rows = [{ hash: hash(1), text: "Hola" }, { hash: hash(2), text: "Adiós" }];
    expect((await h.call("PUT", "/api/triage/plan/translations", { lang: "es-MX", rows }, TRIAGE)).json.stored).toBe(2);
    expect((await h.call("PUT", "/api/triage/plan/translations", { lang: "es-MX", rows: [{ hash: hash(1), text: "Hola otra vez" }] }, TRIAGE)).status).toBe(200);
    expect((await h.call("PUT", "/api/triage/plan/translations", { lang: "es-MX:failed", rows: [{ hash: hash(3), text: "2" }] }, TRIAGE)).status).toBe(200);
    const read = async (lang: string) => (await h.call("GET", `/api/triage/plan/translations?lang=${encodeURIComponent(lang)}`, undefined, TRIAGE)).json.rows as { hash: string; text: string }[];
    expect((await read("es-MX")).sort((a, b) => a.hash.localeCompare(b.hash))).toEqual([{ hash: hash(1), text: "Hola otra vez" }, { hash: hash(2), text: "Adiós" }]);
    expect(await read("es-MX:failed")).toEqual([{ hash: hash(3), text: "2" }]);
  });

  it("refuses what is not a cache row, in a language the app has, a few at a time", async () => {
    const bad = async (body: unknown) => (await h.call("PUT", "/api/triage/plan/translations", body, TRIAGE)).status;
    expect(await bad({ lang: "fr", rows: [] })).toBe(400);
    expect(await bad({ lang: "en", rows: [] })).toBe(400);
    expect(await bad({ lang: "es-MX", rows: [{ hash: "short", text: "x" }] })).toBe(400);
    expect(await bad({ lang: "es-MX", rows: [{ hash: hash(1), text: 5 }] })).toBe(400);
    expect(await bad({ lang: "es-MX", rows: Array.from({ length: 501 }, (_, i) => ({ hash: hash(i), text: "x" })) })).toBe(413);
    expect((await h.call("GET", "/api/triage/plan/translations?lang=fr", undefined, TRIAGE)).status).toBe(400);
    expect((await h.call("GET", "/api/plan/translations?lang=es-MX", undefined, BLAIR)).status).toBe(403);
  });
});

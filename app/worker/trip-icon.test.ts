/**
 * A trip's own icon (roadmap 5.13), end to end through the Worker: a run stores a candidate, the owner makes it the trip's icon, and the
 * page's icon link, the manifest and the four PNG paths serve it, byte for byte; a trip without one keeps the seal tile; wrong, non-PNG
 * and oversized images are refused; a traveler cannot set it and another trip cannot read it; removing it brings the tile back.
 * The images are made here (flat squares), never a real photo.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setLogSink } from "../src/shared/log-core";
import { themeVersion } from "../src/shared/theme";
import { GALLERY } from "../src/shared/theme-presets";
import { fixtureSettings } from "../src/test/trip-settings";
import { encodePng } from "./png-icon";
import worker from "./index";
import { ADMIN_EMAIL, createHarness, FIXTURE_TRIP, type Harness, TRIAGE_TOKEN } from "./test-harness";
import { setTripIcon } from "./trip-icon";
import { setTripTheme } from "./themes";
import { clearTripCache } from "./trips";

let h: Harness;
const OWNER = ADMIN_EMAIL;
const TRAVELER = "blair@example.com";
const FOLLOWER = "mum@example.com";
const BETA = "beta-icons.test";
const TEAL = GALLERY[0].theme;
const SHELL = '<!doctype html><html lang="en"><head><title>app</title><meta name="theme-color" content="#fff" /><link rel="icon" href="/icons/icon.svg" type="image/svg+xml" /><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" /><script type="application/json" id="trip-theme"></script></head><body></body></html>';

/** A flat square PNG of one colour: each size gets its own colour, so a served image says which one it is. */
async function square(size: number, rgb: [number, number, number]): Promise<Uint8Array> {
  const px = new Uint8Array(size * size * 4);
  for (let i = 0; i < px.length; i += 4) px.set([...rgb, 255], i);
  return encodePng(px, size);
}
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
let P512: Uint8Array;
let P192: Uint8Array;
let P180: Uint8Array;
const images = (over: Partial<Record<"512" | "192" | "180", Uint8Array>> = {}) => ({ "512": b64(over["512"] ?? P512), "192": b64(over["192"] ?? P192), "180": b64(over["180"] ?? P180) });

/** A request with the raw bytes kept (the harness's `call` reads text, which would spoil a PNG). */
async function bytesOf(path: string, as?: string, host: string = FIXTURE_TRIP.hostname) {
  const res = await worker.fetch(new Request(`http://${host}${path}`, { headers: as ? { "x-dev-user": as } : {} }), h.env, { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext);
  return { status: res.status, headers: res.headers, bytes: new Uint8Array(await res.arrayBuffer()) };
}
const candidate = (body: unknown = { images: images(), model: "test-image-model", prompt: "A flat lighthouse on teal" }) =>
  h.call("POST", "/api/triage/icons", body, { triage: true });
const linksOf = (html: string) => ({ icon: html.match(/<link rel="icon"[^>]*>/)?.[0] ?? "", apple: html.match(/<link rel="apple-touch-icon"[^>]*>/)?.[0] ?? "" });
const PNG_PATHS = [
  ["/icons/icon-192.png", 192],
  ["/icons/icon-512.png", 512],
  ["/icons/icon-maskable-512.png", 512],
  ["/icons/apple-touch-icon.png", 180],
] as const;

beforeAll(async () => {
  h = await createHarness();
  h.env.ASSETS = { fetch: async () => new Response(SHELL, { headers: { "content-type": "text/html" } }) } as unknown as Fetcher;
  [P512, P192, P180] = await Promise.all([square(512, [200, 80, 40]), square(192, [40, 160, 90]), square(180, [30, 60, 200])]);
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  setLogSink(() => {});
  await h.db.prepare("UPDATE trips SET icon=NULL, life='active'").run();
  await h.addTrip("beta-icons", BETA, { ...fixtureSettings(), name: "Second Trip 2028", shortName: "Second 28", storagePrefix: "st28" });
  expect(await setTripTheme(h.env, FIXTURE_TRIP.id, { theme: TEAL })).toBe(true);
  clearTripCache();
});

describe("a trip without its own icon", () => {
  it("keeps the seal tile: the SVG link, the SVG in the manifest, and the drawn PNGs", async () => {
    const page = await h.call("GET", "/", undefined, { as: TRAVELER });
    expect(linksOf(page.text).icon).toContain(`href="/icons/icon.svg?v=${themeVersion(TEAL)}"`);
    expect(linksOf(page.text).apple).toContain(`href="/icons/apple-touch-icon.png?v=${themeVersion(TEAL)}"`);
    const manifest = await h.call("GET", "/manifest.webmanifest", undefined, { as: TRAVELER });
    expect(manifest.json.icons.map((i: { type: string }) => i.type)).toContain("image/svg+xml");
    for (const [path, size] of PNG_PATHS) {
      const r = await bytesOf(path);
      expect(r.status, path).toBe(200);
      expect(new DataView(r.bytes.buffer).getUint32(16), path).toBe(size);
      expect([P512, P192, P180].some((p) => Buffer.from(p).equals(Buffer.from(r.bytes))), path).toBe(false);
    }
    expect((await h.call("GET", "/api/trip/theme", undefined, { as: OWNER })).json.icon).toBeNull();
  });
});

describe("a run's candidate, then the owner's choice", () => {
  it("stores the candidate without changing the trip; the owner makes it the favicon and home-screen icon; removing it brings the tile back", async () => {
    const stored = await candidate();
    expect(stored.status).toBe(201);
    const id: string = stored.json.id;
    expect(id).toMatch(/^[a-f0-9]{12}$/);
    // Stored in the trip's own files, with where it came from; nothing anyone sees has changed.
    const meta = await (await h.files.get(`trips/${FIXTURE_TRIP.id}/icon/${id}/meta.json`))!.json<Record<string, unknown>>();
    expect(meta).toMatchObject({ id, source: "generated", model: "test-image-model", prompt: "A flat lighthouse on teal" });
    expect(linksOf((await h.call("GET", "/", undefined, { as: TRAVELER })).text).icon).toContain("/icons/icon.svg");

    // Any member reads the candidate's image for the card; a follower, a stranger and another trip do not.
    const seen = await bytesOf(`/api/look/icons/${id}/192`, TRAVELER);
    expect(seen.status).toBe(200);
    expect(seen.headers.get("content-type")).toBe("image/png");
    expect(seen.headers.get("x-content-type-options")).toBe("nosniff");
    expect(seen.headers.get("cache-control")).toMatch(/^private/);
    expect(Buffer.from(seen.bytes).equals(Buffer.from(P192))).toBe(true);
    expect((await bytesOf(`/api/look/icons/${id}/192`, FOLLOWER)).status).toBe(403);
    expect((await bytesOf(`/api/look/icons/${id}/192`, "stranger@example.com")).status).toBe(403);
    expect((await bytesOf(`/api/look/icons/${id}/192`, TRAVELER, BETA)).status).toBe(404);
    expect((await bytesOf(`/api/look/icons/${id}/64`, TRAVELER)).status).toBe(404);

    // Only an owner sets it; another trip's owner cannot set this trip's candidate on theirs.
    expect((await h.call("PUT", "/api/trip/icon", { id }, { as: TRAVELER })).status).toBe(403);
    expect((await h.call("PUT", "/api/trip/icon", { id }, { as: OWNER, host: BETA })).status).toBe(404);
    expect((await h.call("PUT", "/api/trip/icon", { id: "ffffffffffff" }, { as: OWNER })).status).toBe(404);
    const set = await h.call("PUT", "/api/trip/icon", { id }, { as: OWNER });
    expect(set.status).toBe(200);
    expect(set.json.icon).toEqual({ id, source: "generated" });
    expect((await h.call("GET", "/api/trip/theme", undefined, { as: OWNER })).json.icon).toEqual({ id, source: "generated" });

    // The page: its favicon is the 192 PNG, and both links carry the icon's id in their version.
    const v = `${themeVersion(TEAL)}.${id}`;
    const html = (await h.call("GET", "/", undefined, { as: TRAVELER })).text;
    const links = linksOf(html);
    // The app's own logo draws the same picture (issue 67): the page's theme data names the icon's version.
    expect(JSON.parse(html.match(/<script[^>]*id="trip-theme"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? "{}").icon).toBe(v);
    expect(links.icon).toBe(`<link rel="icon" href="/icons/icon-192.png?v=${v}" type="image/png" />`);
    expect(links.apple).toContain(`href="/icons/apple-touch-icon.png?v=${v}"`);
    // The manifest: the PNGs only (the SVG is the seal), each at the new version.
    const manifest = await h.call("GET", "/manifest.webmanifest", undefined, { as: TRAVELER });
    expect(manifest.json.icons.map((i: { src: string }) => i.src)).toEqual([`/icons/icon-192.png?v=${v}`, `/icons/icon-512.png?v=${v}`, `/icons/icon-maskable-512.png?v=${v}`]);
    // Every PNG path is the stored image, byte for byte (the maskable one is the 512 image, the iPhone's the 180).
    const want = { 512: P512, 192: P192, 180: P180 } as const;
    for (const [path, size] of PNG_PATHS) {
      const r = await bytesOf(path);
      expect(r.status, path).toBe(200);
      expect(r.headers.get("content-type"), path).toBe("image/png");
      expect(Buffer.from(r.bytes).equals(Buffer.from(want[size])), path).toBe(true);
    }
    // The other trip keeps its tile.
    expect((await bytesOf("/icons/icon-192.png", undefined, BETA)).bytes.length).not.toBe(P192.length);

    // Back to the seal: owners only.
    expect((await h.call("DELETE", "/api/trip/icon", undefined, { as: TRAVELER })).status).toBe(403);
    expect((await h.call("DELETE", "/api/trip/icon", undefined, { as: OWNER })).status).toBe(200);
    expect(linksOf((await h.call("GET", "/", undefined, { as: TRAVELER })).text).icon).toContain(`href="/icons/icon.svg?v=${themeVersion(TEAL)}"`);
    expect(Buffer.from((await bytesOf("/icons/icon-192.png")).bytes).equals(Buffer.from(P192))).toBe(false);
  });

  it("an image its files no longer hold falls back to the tile, never a 500", async () => {
    expect(await setTripIcon(h.env, FIXTURE_TRIP.id, { id: "0123456789ab", source: "generated", at: "2026-11-30T00:00:00.000Z", by: null })).toBe(true);
    for (const [path, size] of PNG_PATHS) {
      const r = await bytesOf(path);
      expect(r.status, path).toBe(200);
      expect(new DataView(r.bytes.buffer).getUint32(16), path).toBe(size);
    }
  });
});

describe("what is refused", () => {
  it("a wrong size, a file that is not a PNG, an oversized image, a bad body and a caller with no token", async () => {
    const storedKeys = async () => (await h.files.list({ prefix: `trips/${FIXTURE_TRIP.id}/icon/` })).objects.map((o) => o.key);
    const before = await storedKeys();
    const wrong = await candidate({ images: images({ "512": P192 }), model: "m", prompt: "p" });
    expect(wrong.status).toBe(400);
    expect(wrong.json.code).toBe("wrong_size");
    const notPng = await candidate({ images: images({ "180": new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>".padEnd(64, " ")) }), model: "m", prompt: "p" });
    expect(notPng.status).toBe(415);
    expect(notPng.json.code).toBe("not_png");
    // A real PNG header for 192 px, padded past the 192 image's cap.
    const big = new Uint8Array(260 * 1024);
    big.set(P192.slice(0, 33));
    const tooLarge = await candidate({ images: images({ "192": big }), model: "m", prompt: "p" });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.json.code).toBe("too_large");
    expect((await candidate({ images: images(), model: "m" })).status).toBe(400); // no prompt
    expect((await candidate({ images: { "512": b64(P512) }, model: "m", prompt: "p" })).status).toBe(400); // two sizes missing
    expect((await h.call("POST", "/api/triage/icons", { images: images(), model: "m", prompt: "p" }, { as: OWNER })).status).toBe(401);
    // Nothing was stored by any of them.
    expect(await storedKeys()).toEqual(before);
  });

  it("an archived trip takes no icon, from the routine or the owner", async () => {
    const id = (await candidate()).json.id as string;
    await h.db.prepare("UPDATE trips SET life='archived' WHERE id=?").bind(FIXTURE_TRIP.id).run();
    clearTripCache();
    expect((await h.call("PUT", "/api/trip/icon", { id }, { as: OWNER })).json.code).toBe("trip_archived");
    expect((await h.call("POST", "/api/trip/icon/upload", { images: images() }, { as: OWNER })).status).toBe(409);
    expect((await h.call("DELETE", "/api/trip/icon", undefined, { as: OWNER })).status).toBe(409);
    expect((await h.call("POST", "/api/triage/icons", { images: images(), model: "m", prompt: "p" }, { headers: { authorization: `Bearer ${TRIAGE_TOKEN}` } })).status).toBe(409);
  });
});

describe("the owner's own image", () => {
  it("is stored and made the trip's icon at once; a traveler cannot upload one", async () => {
    expect((await h.call("POST", "/api/trip/icon/upload", { images: images() }, { as: TRAVELER })).status).toBe(403);
    const up = await h.call("POST", "/api/trip/icon/upload", { images: images() }, { as: OWNER });
    expect(up.status).toBe(201);
    expect(up.json.icon.source).toBe("uploaded");
    const meta = await (await h.files.get(`trips/${FIXTURE_TRIP.id}/icon/${up.json.icon.id}/meta.json`))!.json<Record<string, unknown>>();
    expect(meta).toMatchObject({ source: "uploaded", by: h.id("Alex") });
    expect(meta).not.toHaveProperty("prompt");
    expect(Buffer.from((await bytesOf("/icons/apple-touch-icon.png")).bytes).equals(Buffer.from(P180))).toBe(true);
    expect(linksOf((await h.call("GET", "/", undefined, { as: TRAVELER })).text).icon).toContain(`/icons/icon-192.png?v=${themeVersion(TEAL)}.${up.json.icon.id}`);
  });
});

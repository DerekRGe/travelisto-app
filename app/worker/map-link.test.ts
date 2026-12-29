/** POST /api/map-link: a pasted map link as coordinates, and what resolving a short link must never reach. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveShortLink } from "./map-link";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = { as: "blair@example.com" };
const realFetch = globalThis.fetch;
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});
afterEach(() => vi.restoreAllMocks());

const SHORT_HOSTS = ["https://maps.app.goo.gl", "https://surl.amap.com", "https://www.google.com", "https://evil.example.net", "https://169.254.169.254"];
/** Only the map fetches are mocked; the local D1 proxy keeps the real fetch. */
function mockFetch(impl: (url: string) => Response | Promise<Response>) {
  vi.restoreAllMocks();
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    if (SHORT_HOSTS.some((s) => url.startsWith(s))) return impl(url);
    return realFetch(input as RequestInfo, init);
  });
}
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });
const locate = (link: string, o: object = BLAIR) => h.call("POST", "/api/map-link", { link }, o);
const mapCalls = (spy: ReturnType<typeof mockFetch>) => spy.mock.calls.map((c) => String(c[0])).filter((u) => SHORT_HOSTS.some((s) => u.startsWith(s)));

describe("POST /api/map-link", () => {
  it("reads a link that carries its coordinates without fetching anything", async () => {
    const spy = mockFetch(() => new Response("no"));
    const r = await locate("https://maps.apple.com/?ll=37.3349,-122.0090&q=Park");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, lat: 37.3349, lng: -122.009, from: "apple" });
    expect(mapCalls(spy)).toHaveLength(0);
  });

  it("follows a short link's redirects to the coordinates", async () => {
    const spy = mockFetch((u) => (u.startsWith("https://maps.app.goo.gl") ? redirect("https://www.google.com/maps/place/Foo/@41.4036,2.1744,17z/data=!3d41.4037!4d2.1745") : new Response("page")));
    const r = await locate("https://maps.app.goo.gl/abc123");
    expect(r.json).toMatchObject({ ok: true, lat: 41.4037, lng: 2.1745, resolved: true });
    expect(mapCalls(spy)).toEqual(["https://maps.app.goo.gl/abc123"]);
  });

  it("follows more than one hop, and converts an Amap short link from GCJ-02", async () => {
    mockFetch((u) => (u.startsWith("https://surl.amap.com") ? redirect("https://www.google.com/maps/dir/") : redirect("https://uri.amap.com/marker?position=116.397428,39.90923")));
    const r = await locate("https://surl.amap.com/xyz");
    expect(r.json.ok).toBe(true);
    expect(r.json.from).toBe("amap");
    expect(r.json.lat).toBeLessThan(39.9092);
  });

  it("never fetches a host that is not a known map service, and never follows a redirect off the list", async () => {
    const spy = mockFetch(() => new Response("x"));
    for (const l of ["https://evil.example.net/maps", "https://169.254.169.254/latest/meta-data", "http://maps.app.goo.gl/abc", "https://localhost/x"]) {
      expect((await locate(l)).json.ok, l).toBe(false);
    }
    expect(mapCalls(spy)).toHaveLength(0);

    const spy2 = mockFetch(() => redirect("https://169.254.169.254/latest/meta-data"));
    expect((await locate("https://maps.app.goo.gl/abc")).json.ok).toBe(false);
    expect(mapCalls(spy2)).toEqual(["https://maps.app.goo.gl/abc"]);

    const spy3 = mockFetch(() => redirect("https://evil.example.net/steal"));
    expect((await locate("https://maps.app.goo.gl/abc")).json.ok).toBe(false);
    expect(mapCalls(spy3)).toEqual(["https://maps.app.goo.gl/abc"]);

    const spy4 = mockFetch(() => redirect("http://www.google.com/maps"));
    expect((await locate("https://maps.app.goo.gl/abc")).json.ok).toBe(false);
    expect(mapCalls(spy4)).toHaveLength(1);
  });

  it("gives up on a redirect loop after a few hops", async () => {
    const spy = mockFetch(() => redirect("https://maps.app.goo.gl/again"));
    expect((await locate("https://maps.app.goo.gl/loop")).json.ok).toBe(false);
    expect(mapCalls(spy).length).toBeLessThanOrEqual(5);
  });

  it("times out", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_i, init) => new Promise<Response>((_res, rej) => (init as RequestInit).signal?.addEventListener("abort", () => rej(new Error("aborted")))));
    const t0 = Date.now();
    expect((await resolveShortLink("https://maps.app.goo.gl/slow")).ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 10_000);

  it("is not a way to read a page: a final page is never returned", async () => {
    mockFetch(() => new Response("<html>secret</html>", { status: 200 }));
    const r = await locate("https://maps.app.goo.gl/abc");
    expect(r.json).toEqual({ ok: false });
  });

  it("is for travelers only", async () => {
    expect((await locate("https://maps.apple.com/?ll=1,2", { as: "mum@example.com" })).status).toBe(403);
  });
});

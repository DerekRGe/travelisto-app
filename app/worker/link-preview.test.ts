/** POST /api/link-preview: what a pasted link says, read server-side, and what it must never reach. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isPublicHost, parsePreview, safeUrl } from "./link-preview";
import { createHarness, type Harness } from "./test-harness";
import { fixtureSettings } from "../src/test/trip-settings";
import { sharedFiles } from "./files";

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

const PAGE = `<html><head><title>Fallback</title><meta property="og:title" content="Siji &amp; Minfu roast duck"><meta property="og:description" content="Crispy skin"><meta name="twitter:image" content="/p.jpg"><meta property="og:site_name" content="Instagram"></head></html>`;
const html = (body: string, headers: Record<string, string> = {}) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8", ...headers } });
/** Only the preview fetches are mocked; everything else (the local D1 proxy) keeps the real one. */
function mockFetch(impl: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
    if (url.startsWith("https://example.org") || url.startsWith("https://short.example.net") || url.startsWith("https://www.booking.com")) return impl(url, init);
    return realFetch(input as RequestInfo, init);
  });
}
const preview = (url: string, o: object = BLAIR) => h.call("POST", "/api/link-preview", { url }, o);

describe("helpers", () => {
  it("accepts public names and refuses everything else", () => {
    for (const ok of ["www.instagram.com", "vm.tiktok.com", "xn--abc.cn"]) expect(isPublicHost(ok), ok).toBe(true);
    for (const bad of ["localhost", "127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.169.254", "2130706433", "0x7f.1", "[::1]", "intranet", "router.local", "db.internal", "a.b.localhost"]) expect(isPublicHost(bad), bad).toBe(false);
    expect(isPublicHost("trip.example.org", "trip.example.org")).toBe(false);
  });
  it("is https only, default port, no credentials", () => {
    expect(safeUrl("http://example.org/")).toBeNull();
    expect(safeUrl("https://example.org:8443/")).toBeNull();
    expect(safeUrl("https://user:pw@example.org/")).toBeNull();
    expect(safeUrl("https://example.org/a")?.hostname).toBe("example.org");
  });
  it("reads Open Graph first, then Twitter, then the title", () => {
    const p = parsePreview(PAGE, new URL("https://www.instagram.com/p/x"));
    expect(p).toMatchObject({ ok: true, title: "Siji & Minfu roast duck", description: "Crispy skin", image: "https://www.instagram.com/p.jpg", site: "Instagram" });
    expect(parsePreview("<title>Just a title</title>", new URL("https://www.a.com/"))).toMatchObject({ ok: true, title: "Just a title", site: "a.com" });
  });
});

describe("POST /api/link-preview", () => {
  it("returns the title, description, image and site", async () => {
    mockFetch(() => html(PAGE));
    const r = await preview("https://example.org/p/1");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, title: "Siji & Minfu roast duck", site: "Instagram" });
  });

  it("refuses private addresses, internal names, own host and non-https without fetching", async () => {
    const spy = mockFetch(() => html(PAGE));
    for (const u of ["https://127.0.0.1/", "https://10.1.2.3/x", "https://[::1]/", "https://localhost/", "https://printer.local/", "https://metadata.internal/", "http://example.org/", "https://example.org:8080/", "https://localhost:8443/x"]) {
      const r = await preview(u);
      expect(r.status, u).toBe(400);
    }
    expect(spy.mock.calls.filter((c) => String(c[0]).startsWith("https://example.org"))).toHaveLength(0);
  });

  it("follows a redirect by hand but stops at one that leads somewhere private", async () => {
    const calls: string[] = [];
    mockFetch((url) => {
      calls.push(url);
      if (url.startsWith("https://short.example.net")) return new Response(null, { status: 302, headers: { location: "https://example.org/real" } });
      return html(PAGE);
    });
    expect((await preview("https://short.example.net/x")).json.ok).toBe(true);
    expect(calls.filter((u) => !u.endsWith("/p.jpg"))).toEqual(["https://short.example.net/x", "https://example.org/real"]);

    calls.length = 0;
    mockFetch((url) => (calls.push(url), new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest/meta-data" } })));
    expect((await preview("https://example.org/evil")).json.ok).toBe(false);
    expect(calls).toEqual(["https://example.org/evil"]);
  });

  it("gives up on a redirect loop", async () => {
    const spy = mockFetch(() => new Response(null, { status: 302, headers: { location: "https://example.org/again" } }));
    expect((await preview("https://example.org/loop")).json.ok).toBe(false);
    expect(spy.mock.calls.filter((c) => String(c[0]).startsWith("https://example.org")).length).toBeLessThanOrEqual(4);
  });

  it("only reads HTML, and not a huge page", async () => {
    mockFetch(() => new Response("{}", { headers: { "content-type": "application/json" } }));
    expect((await preview("https://example.org/data")).json.ok).toBe(false);
    mockFetch(() => html(PAGE, { "content-length": String(50 * 1024 * 1024) }));
    expect((await preview("https://example.org/huge")).json.ok).toBe(false);
    // No declared length: only the first 256 kB is read, so a tag past that is never seen.
    mockFetch(() => html(`<title>Early</title>${"x".repeat(300 * 1024)}<meta property="og:title" content="Late">`));
    expect((await preview("https://example.org/long")).json).toMatchObject({ ok: true, title: "Early" });
  });

  it("times out after 3 seconds", async () => {
    mockFetch((_u, init) => new Promise<Response>((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted")))));
    const t0 = Date.now();
    expect((await preview("https://example.org/slow")).json.ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 10_000);

  it("answers a repeat from the cache", async () => {
    const spy = mockFetch(() => html(PAGE));
    await preview("https://example.org/cached");
    const again = await preview("https://example.org/cached");
    expect(again.json.title).toBe("Siji & Minfu roast duck");
    expect(spy.mock.calls.filter((c) => String(c[0]) === "https://example.org/cached")).toHaveLength(1);
  });

  it("what one trip looked up, its title and its picture, never answers another trip", async () => {
    await h.addTrip("beta", "beta.test", { ...fixtureSettings(), name: "Beta" });
    const there = { ...BLAIR, host: "beta.test" };
    const pages: string[] = [];
    // A picture of its own: stored files outlive a reset.
    mockFetch((url) => (url.endsWith("/apart.jpg") ? new Response(new Uint8Array([0xff, 0xd8, 0xff]), { headers: { "content-type": "image/jpeg" } }) : (pages.push(url), html(PAGE.replace("/p.jpg", "/apart.jpg").replace("Crispy skin", `Read ${pages.length}`)))));
    const url = "https://example.org/private-link";
    const here = (await preview(url)).json;
    expect(here.description).toBe("Read 1");
    expect((await h.call("GET", here.image, undefined, BLAIR)).status).toBe(200);
    expect((await h.call("GET", here.image, undefined, there)).status).toBe(404);
    expect((await preview(url, there)).json.description).toBe("Read 2");
    expect((await preview(url)).json.description).toBe("Read 1");
  });

  it("a picture kept for the whole engine, as they once were, is served only to travelers of a trip whose idea names it", async () => {
    await h.addTrip("beta", "beta.test", { ...fixtureSettings(), name: "Beta" });
    const path = `/api/link-preview/img/${"a".repeat(40)}`;
    await sharedFiles(h.env).put(`link-preview/${"a".repeat(40)}`, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
    const get = async (who: object) => (await h.call("GET", path, undefined, who)).status;
    expect(await get(BLAIR)).toBe(404);
    await h.tripDb.prepare("INSERT INTO backlog (id,type,title,created_by_id,created_at,status,updated_at,preview_image) VALUES ('bl-old','idea','Old',?,'t','new','t',?)").bind(h.id("Blair"), path).run();
    expect(await get(BLAIR)).toBe(200);
    expect(await get({ as: "mum@example.com" })).toBe(403);
    // Another trip's traveler cannot get it by saving an idea that names it: the idea is kept without the picture.
    const there = { ...BLAIR, host: "beta.test" };
    const made = await h.call("POST", "/api/backlog", { type: "idea", title: "Guess", preview_image: path }, there);
    expect(made.status).toBe(201);
    expect(made.json.preview_image).toBeNull();
    expect(await get(there)).toBe(404);
  });

  it("keeping a new answer drops those older than a week", async () => {
    mockFetch(() => html(PAGE));
    const age = (days: number) => Date.now() - days * 86_400_000;
    await h.db.batch([["old", 8], ["recent", 6]].map(([url, days]) => h.db.prepare("INSERT INTO link_previews (url,ok,fetched_at) VALUES (?,1,?)").bind(url, age(Number(days)))));
    await preview("https://example.org/new");
    const urls = (await h.db.prepare("SELECT url FROM link_previews ORDER BY url").all<{ url: string }>()).results.map((r) => r.url);
    expect(urls).toEqual([expect.stringMatching(/ https:\/\/example\.org\/new$/), "recent"]);
  });

  it("is for travelers only and rate limited", async () => {
    mockFetch(() => html(PAGE));
    expect((await preview("https://example.org/a", { as: "mum@example.com" })).status).toBe(403);
    let last = 200;
    for (let i = 0; i < 32; i++) last = (await preview(`https://example.org/p${i}`)).status;
    expect(last).toBe(429);
  }, 20_000); // 33 real requests through the worker
});

describe("triage names a link idea", () => {
  it("rewrites title and type in the ack and with the retitle endpoint, keeping the preview", async () => {
    const made = await h.call("POST", "/api/backlog", { type: "link", title: "Link from Blair (instagram.com)", url: "https://www.instagram.com/reel/x/", preview_title: "Reel", preview_site: "Instagram" }, BLAIR);
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ type: "link", preview_title: "Reel", preview_site: "Instagram" });
    const id = made.json.id;
    const patched = await h.call("PATCH", `/api/triage/backlog/${id}`, { title: "Siji Minfu roast duck", type: "restaurant" }, { triage: true });
    expect(patched.json).toMatchObject({ title: "Siji Minfu roast duck", type: "restaurant", status: "new" });
    await h.call("POST", "/api/triage/ack", { backlog: [{ id, status: "done", title: "Siji Minfu (Northgate)", type: "restaurant", resolution_note: "Added." }] }, { triage: true });
    const row = await h.tripDb.prepare("SELECT title,type,status,preview_title FROM backlog WHERE id=?").bind(id).first<any>();
    expect(row).toMatchObject({ title: "Siji Minfu (Northgate)", type: "restaurant", status: "done", preview_title: "Reel" });
    expect((await h.call("PATCH", `/api/triage/backlog/${id}`, {}, { triage: true })).status).toBe(400);
    expect((await h.call("PATCH", "/api/triage/backlog/bl-nope", { title: "x" }, { triage: true })).status).toBe(404);
    expect((await h.call("PATCH", `/api/triage/backlog/${id}`, { title: "x" }, BLAIR)).status).toBe(401);
  });

  it("keeps the page's picture and serves it from the app, never the site's own address", async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const calls: string[] = [];
    mockFetch((url) => (calls.push(url), url.endsWith("/p.jpg") ? new Response(jpeg, { headers: { "content-type": "image/jpeg" } }) : html(PAGE)));
    const r = await preview("https://example.org/with-picture");
    expect(r.json.image).toMatch(/^\/api\/link-preview\/img\/[0-9a-f]{40}$/);
    const img = await h.call("GET", r.json.image, undefined, BLAIR);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    // The same picture again (another page, or the cache expired): not downloaded twice.
    await preview("https://example.org/with-picture-2");
    expect(calls.filter((u) => u.endsWith("/p.jpg"))).toHaveLength(1);
    // An idea keeps it; an outside address in its place is dropped, not stored.
    const made = await h.call("POST", "/api/backlog", { type: "idea", title: "Duck", url: "https://example.org/with-picture", preview_image: r.json.image }, BLAIR);
    expect(made.status).toBeLessThan(300);
    const evil = await h.call("POST", "/api/backlog", { type: "idea", title: "Duck 2", url: "https://example.org/x", preview_image: "https://tracker.example.net/pixel.gif" }, BLAIR);
    expect(evil.status).toBeLessThan(300);
    const rows = await h.tripDb.prepare("SELECT title, preview_image FROM backlog WHERE title LIKE 'Duck%' ORDER BY title").all<{ title: string; preview_image: string | null }>();
    expect(rows.results.map((x) => x.preview_image)).toEqual([r.json.image, null]);
  });

  it("leaves the picture out when it isn't a plain photo, is too big, or sits somewhere private", async () => {
    const page = (img: string) => html(`<title>T</title><meta property="og:image" content="${img}">`);
    mockFetch((url) => (url.includes("/pic") ? new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }) : page("https://example.org/pic.svg")));
    expect((await preview("https://example.org/svg")).json).toMatchObject({ ok: true, title: "T" });
    expect((await preview("https://example.org/svg")).json.image).toBeUndefined();
    mockFetch((url) => (url.includes("/big") ? new Response(new Uint8Array(1_600_000), { headers: { "content-type": "image/png" } }) : page("https://example.org/big.png")));
    expect((await preview("https://example.org/large")).json.image).toBeUndefined();
    const calls: string[] = [];
    mockFetch((url) => (calls.push(url), page("https://169.254.169.254/latest/meta-data/x.png")));
    expect((await preview("https://example.org/private")).json.image).toBeUndefined();
    expect(calls.some((u) => u.includes("169.254"))).toBe(false);
    // Nothing is served for a name that was never stored, and family members have no ideas page to show it on.
    expect((await h.call("GET", `/api/link-preview/img/${"0".repeat(40)}`, undefined, BLAIR)).status).toBe(404);
  });
});

describe("a link idea added with a placeholder title (O.10d)", () => {
  const PLACEHOLDER = "Link from Blair (example.org)";
  const add = (body: object) => h.call("POST", "/api/backlog", { type: "idea", title: PLACEHOLDER, ...body }, BLAIR);

  it("takes the page's title and sorts the type by its host", async () => {
    mockFetch(() => html(PAGE));
    const made = await add({ url: "https://www.booking.com/hotel/x.html", title_derived: true });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ title: "Siji & Minfu roast duck", type: "hotel", preview_title: "Siji & Minfu roast duck", preview_site: "Instagram" });
    const row = await h.tripDb.prepare("SELECT title,type,preview_title FROM backlog WHERE id=?").bind(made.json.id).first<any>();
    expect(row).toMatchObject({ title: "Siji & Minfu roast duck", type: "hotel", preview_title: "Siji & Minfu roast duck" });
  });

  it("keeps the placeholder for a page it cannot read", async () => {
    mockFetch(() => new Response("nope", { status: 404 }));
    expect((await add({ url: "https://example.org/gone", title_derived: true })).json).toMatchObject({ title: PLACEHOLDER, type: "idea", preview_title: null });
    mockFetch(() => Promise.reject(new Error("unreachable")));
    expect((await add({ url: "https://example.org/down", title_derived: true })).json.title).toBe(PLACEHOLDER);
  });

  it("keeps the placeholder for a private address without fetching it", async () => {
    const seen: string[] = [];
    mockFetch((u) => (seen.push(u), html(PAGE)));
    for (const url of ["https://127.0.0.1/a", "https://169.254.169.254/latest", "https://intranet/a", "https://router.local/a", "http://example.org/a"]) {
      expect((await add({ url, title_derived: true })).json.title, url).toBe(PLACEHOLDER);
    }
    expect(seen).toEqual([]); // the mock covers example.org only; the unsafe ones are refused before any fetch
    // A public name that redirects to a private address stops at the redirect.
    mockFetch(() => new Response(null, { status: 302, headers: { location: "https://169.254.169.254/x" } }));
    expect((await add({ url: "https://example.org/redirect", title_derived: true })).json.title).toBe(PLACEHOLDER);
  });

  it("never replaces a title a person typed, or a title the app already read", async () => {
    const seen: string[] = [];
    mockFetch((u) => (seen.push(u), html(PAGE)));
    expect((await add({ url: "https://example.org/a", title: "Our dinner spot" })).json.title).toBe("Our dinner spot");
    expect((await add({ url: "https://example.org/b", title_derived: true, preview_title: "Already read" })).json.title).toBe(PLACEHOLDER);
    expect(seen).toEqual([]);
  });
});

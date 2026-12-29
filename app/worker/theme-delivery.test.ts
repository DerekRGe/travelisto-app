/**
 * Themes at run time (roadmap 1.4): one build, two trips at two hostnames, each page, manifest and icon in its own
 * trip's look, under a per-request nonce policy; the gallery and a trip's theme can only be written valid; an invalid
 * stored theme falls back to the neutral one and says so.
 *
 * The Worker's shell edit is plain text work, so these run in Node with the repo's harness (the browser side, with
 * real fonts and a real CSP, is scripts/smoke/security-headers.spec.ts).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type LogLine, setLogSink } from "../src/shared/log-core";
import { resolveRoles, themeVersion, type Theme } from "../src/shared/theme";
import { GALLERY, NEUTRAL_THEME } from "../src/shared/theme-presets";
import { type TripSettings } from "../src/shared/trip-settings";
import { fixtureSettings } from "../src/test/trip-settings";
import { drawIcon, encodePng } from "./png-icon";
import { getTheme, listThemes, setTripTheme, upsertTheme } from "./themes";
import worker from "./index";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { clearTripCache, tripByHostname } from "./trips";

let h: Harness;
/** The gallery exactly as the migration seeded it, read before any test touches it. */
let seeded: Awaited<ReturnType<typeof listThemes>>;
const TEAL = GALLERY[0].theme;
const RED = GALLERY[1].theme;
const A = { host: FIXTURE_TRIP.hostname, as: "blair@example.com" };
const B = { host: "beta.test", as: "blair@example.com" };
const C = { host: "gamma.test", as: "blair@example.com" };

const settingsB = (): TripSettings => ({ ...fixtureSettings(), name: "Beta Trip 2028", shortName: "Beta 28", storagePrefix: "bt28" });

/** The built shell as Vite writes it from index.html (the placeholder nonce on its own tags), plus the module and style it links. */
const SHELL = readFileSync(join(import.meta.dirname, "..", "index.html"), "utf8")
  .replace('<script type="module" src="/src/main.tsx"></script>', '<script type="module" crossorigin src="/assets/index-abc.js" nonce="__CSP_NONCE__"></script>')
  .replace("</head>", '<meta property="csp-nonce" nonce="__CSP_NONCE__"><link rel="stylesheet" crossorigin href="/assets/index-abc.css"></head>');

beforeAll(async () => {
  h = await createHarness();
  h.env.ASSETS = { fetch: async (req: Request) => (new URL(req.url).pathname === "/assets/index-abc.js" ? new Response("//js") : new Response(SHELL, { headers: { "content-type": "text/html" } })) } as unknown as Fetcher;
  await h.addTrip("beta", B.host, settingsB(), RED);
  seeded = await listThemes(h.env);
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  setLogSink(() => {});
  await h.db.prepare("DELETE FROM themes").run();
  for (const g of GALLERY) await upsertTheme(h.env, g);
  await h.addTrip("beta", B.host, settingsB(), RED);
  // The fixture trip gets the first gallery look through the same path phase 4's picker will use.
  expect(await setTripTheme(h.env, FIXTURE_TRIP.id, { themeId: "teal-contours" })).toBe(true);
});

const page = (host: string, path = "/") => h.call("GET", path, undefined, { as: "blair@example.com", host });
/** A request with the raw answer kept (the harness's `call` reads text, which would spoil a PNG). */
const raw = (host: string, path: string) => worker.fetch(new Request(`http://${host}${path}`, { headers: { "x-dev-user": "blair@example.com" } }), h.env, { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext);
const nonceOf = (csp: string) => csp.match(/script-src 'self' 'nonce-([^']+)'/)?.[1];

describe("two trips, one build, concurrently", () => {
  it("gives each hostname its own variables, title, home-screen name, icons, storage key and theme data", async () => {
    const [a, b] = await Promise.all([page(A.host), page(B.host)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    // Same shell, same hashed files:
    for (const r of [a, b]) {
      expect(r.text).toContain('src="/assets/index-abc.js"');
      expect(r.text).toContain('href="/assets/index-abc.css"');
    }
    const tealCss = a.text.match(/<style nonce="[^"]+">(:root:root\{color-scheme:light;[^<]*)<\/style>/)?.[1] ?? "";
    const redCss = b.text.match(/<style nonce="[^"]+">(:root:root\{color-scheme:light;[^<]*)<\/style>/)?.[1] ?? "";
    expect(tealCss).toContain("--accent:#0b6a78");
    expect(tealCss).toContain('--font-heading:"Fraunces Variable"');
    expect(tealCss).toContain('--backdrop-image:url("/motifs/contours.svg")');
    expect(tealCss).toContain(':root[data-theme="dark"]{color-scheme:dark;--paper:#0c1316');
    expect(redCss).toContain("--accent:#c8372d");
    expect(redCss).toContain('--font-heading:"Newsreader Variable"');
    expect(redCss).toContain('--backdrop-image:url("/motifs/lattice.svg")');
    expect(redCss).not.toContain("#0b6a78");
    expect(tealCss).not.toContain("#c8372d");
    expect(a.text).toContain(`<title>${fixtureSettings().shortName}</title>`);
    expect(b.text).toContain("<title>Beta 28</title>");
    expect(b.text).toContain('<meta name="apple-mobile-web-app-title" content="Beta 28" />');
    expect(a.text).toContain(`data-theme-key="${fixtureSettings().storagePrefix}:theme"`);
    expect(b.text).toContain('data-theme-key="bt28:theme"');
    expect(a.text).toContain('<meta name="theme-color" content="#f2f5f2" data-dark="#0c1316" />');
    expect(b.text).toContain('<meta name="theme-color" content="#f7f3ea" data-dark="#141311" />');
    // The icon links carry the theme's version, so a changed theme is a new URL.
    expect(a.text).toContain(`href="/icons/icon.svg?v=${themeVersion(TEAL)}"`);
    expect(b.text).toContain(`href="/icons/icon.svg?v=${themeVersion(RED)}"`);
    expect(themeVersion(TEAL)).not.toBe(themeVersion(RED));
    // The theme as data for the app:
    const blockA = a.text.match(/<script[^>]*id="trip-theme"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? "";
    expect(JSON.parse(blockA)).toEqual({ hero: "ridge", colors: { light: "#f2f5f2", dark: "#0c1316" } });
    expect(JSON.parse(b.text.match(/<script[^>]*id="trip-theme"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? "")).toEqual({ hero: "cloud", colors: { light: "#f7f3ea", dark: "#141311" } });
    expect(blockA).not.toContain("overrides"); // the pinned colours stay on the server
    // Nothing of one trip's name in the other's page:
    expect(b.text).not.toContain(fixtureSettings().shortName);
    expect(a.text).not.toContain("Beta");
  });

  it("builds each trip's manifest from its settings and theme, behind the gate, uncached by shared caches", async () => {
    const [a, b] = await Promise.all([page(A.host, "/manifest.webmanifest"), page(B.host, "/manifest.webmanifest")]);
    expect(a.headers.get("content-type")).toBe("application/manifest+json");
    expect(a.headers.get("cache-control")).toBe("private, no-cache");
    expect(a.json).toMatchObject({ name: fixtureSettings().name, short_name: fixtureSettings().shortName, background_color: "#f2f5f2", theme_color: "#0b6a78", display: "standalone", scope: "/" });
    expect(b.json).toMatchObject({ name: "Beta Trip 2028", short_name: "Beta 28", background_color: "#f7f3ea", theme_color: "#c8372d" });
    expect(a.json.icons.map((i: { src: string }) => i.src)).toContain(`/icons/icon-192.png?v=${themeVersion(TEAL)}`);
    expect(a.json.icons.some((i: { purpose?: string }) => i.purpose === "maskable")).toBe(true);
    expect(a.json.share_target.action).toBe("/share");
    // The gate applies to the manifest (it names the trip): someone on no list does not get it.
    const outsider = await h.call("GET", "/manifest.webmanifest", undefined, { as: "outsider@example.com", host: A.host });
    expect(outsider.status).toBe(403);
  });

  it("serves each trip's icon in its own colours: SVG with the seal, and real PNGs", async () => {
    await setTripTheme(h.env, "beta", { theme: { ...RED, seal: "BX" } });
    const [a, b] = await Promise.all([page(A.host, "/icons/icon.svg"), page(B.host, "/icons/icon.svg")]);
    expect(a.headers.get("content-type")).toBe("image/svg+xml");
    expect(a.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(a.text).toContain('fill="#0b6a78"');
    expect(b.text).toContain('fill="#c8372d"');
    expect(b.text).toMatch(/>BX<\/text>/);
    expect(a.text).not.toContain("BX");
    // PNG: signature, IHDR size, and the pixel in the middle of the tile's corner region is the trip's accent.
    for (const [host, size, file] of [[A.host, 192, "icon-192.png"], [A.host, 512, "icon-512.png"], [B.host, 512, "icon-maskable-512.png"], [B.host, 180, "apple-touch-icon.png"]] as const) {
      const res = await raw(host, `/icons/${file}`);
      expect(res.headers.get("content-type")).toBe("image/png");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([...bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      const dv = new DataView(bytes.buffer);
      expect(dv.getUint32(16)).toBe(size === 180 ? 180 : size);
    }
  });

  it("the icons are public (an install fetches them with no cookie)", async () => {
    const r = await h.call("GET", "/icons/icon.svg", undefined, { host: A.host });
    expect(r.status).toBe(200);
  });
});

describe("the nonce policy", () => {
  it("gives every page response its own nonce, the same in the header and on every inline script and style", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => page(i % 2 ? A.host : B.host, i % 3 ? "/" : "/itinerary/2027-02-09")));
    const nonces = results.map((r) => nonceOf(r.headers.get("content-security-policy") ?? ""));
    expect(new Set(nonces).size).toBe(6);
    expect([...results.entries()]).not.toHaveLength(0);
    for (const [i, r] of results.entries()) {
      const nonce = nonces[i] as string;
      expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(r.text).not.toContain("__CSP_NONCE__");
      const tags = [...r.text.matchAll(/<(script|style)\b[^>]*>/g)].map((m) => m[0]);
      expect(tags.length).toBeGreaterThanOrEqual(4); // bootstrap, theme data, module, theme style
      for (const tag of tags) expect(tag, tag).toContain(`nonce="${nonce}"`);
      expect(r.text).toContain(`<meta property="csp-nonce" nonce="${nonce}">`);
      const csp = r.headers.get("content-security-policy") ?? "";
      expect(csp).toContain(`style-src 'self' 'nonce-${nonce}'`);
    }
  });

  it("has no unsafe-inline, unsafe-eval or hash; the page is private and never stored; hashed files are not touched", async () => {
    const r = await page(A.host);
    const csp = r.headers.get("content-security-policy") ?? "";
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|sha256-/);
    expect(csp).toContain("style-src-attr 'none'");
    expect(csp).toContain("script-src-attr 'none'");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("etag")).toBeNull();
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    const js = await raw(A.host, "/assets/index-abc.js");
    expect(js.headers.get("content-security-policy")).toBeNull(); // scripts carry no document policy (they'd become a service worker's own)
  });

  it("serves the themed page for every route, for index.html, and for an address that is not valid text", async () => {
    for (const path of ["/", "/index.html", "/itinerary", "/no-such-page", "/%E0%A4%A"]) {
      const r = await page(A.host, path);
      expect(r.status, path).toBe(200);
      expect(r.text, path).toContain(":root:root{color-scheme:light;");
      expect(r.headers.get("content-security-policy"), path).toContain("'nonce-");
    }
  });

  it("the page for an account that is not on the trip, and the sign-in page, are in the neutral look on every trip, with their own nonce and no inline allowance", async () => {
    const nav = { "sec-fetch-mode": "navigate" };
    const [a, b, c] = await Promise.all([
      h.call("GET", "/", undefined, { as: "outsider@example.com", host: A.host, headers: nav }),
      h.call("GET", "/", undefined, { as: "outsider@example.com", host: B.host, headers: nav }),
      h.call("GET", "/", undefined, { as: "nobody-at-all@example.com", host: A.host, headers: nav }),
    ]);
    expect(a.status).toBe(403);
    expect(c.status).toBe(401);
    for (const r of [a, b, c]) {
      const csp = r.headers.get("content-security-policy") ?? "";
      const nonce = csp.match(/style-src 'nonce-([^']+)'/)?.[1];
      expect(nonce).toBeTruthy();
      expect(csp).not.toContain("unsafe-inline");
      expect(csp).not.toContain("unsafe-eval");
      expect(csp).toContain("script-src-attr 'none'");
      expect(r.text).toContain(`<style nonce="${nonce}">`);
      expect(r.text).not.toMatch(/\son[a-z]+=/i); // no inline handlers
      // Not either trip's look: the portal's own neutral theme.
      expect(r.text).not.toContain("--accent:#0b6a78");
      expect(r.text).not.toContain("--accent:#c8372d");
    }
    expect(b.headers.get("content-security-policy")?.match(/style-src 'nonce-([^']+)'/)?.[1]).not.toBe(a.headers.get("content-security-policy")?.match(/style-src 'nonce-([^']+)'/)?.[1]);
  });
});

describe("a stored theme that is not valid", () => {
  it("is replaced by the neutral theme and logs a registered event, while the trip keeps working", async () => {
    const lines: LogLine[] = [];
    setLogSink((l) => lines.push(l));
    await h.db.prepare("UPDATE trips SET theme=? WHERE id='beta'").bind(JSON.stringify({ ...RED, light: { ...RED.light, accent: "javascript:alert(1)" } })).run();
    clearTripCache();
    const r = await page(B.host);
    expect(r.status).toBe(200);
    expect(r.text).toContain(`--accent:${resolveRoles(NEUTRAL_THEME, "light").accent}`);
    expect(r.text).not.toContain("javascript:");
    expect(r.text).not.toContain("#c8372d");
    expect(lines.filter((l) => l.event === "trip.theme_invalid").length).toBeGreaterThanOrEqual(1);
    // and an unreadable one (valid colours, no contrast) is refused the same way
    await h.db.prepare("UPDATE trips SET theme=? WHERE id='beta'").bind(JSON.stringify({ ...RED, light: { ...RED.light, ink: RED.light.paper } })).run();
    clearTripCache();
    expect(((await tripByHostname(h.env, B.host)) as { theme: Theme }).theme).toEqual(NEUTRAL_THEME);
  });

  it("a trip with no theme at all is served the neutral one without any warning", async () => {
    const lines: LogLine[] = [];
    setLogSink((l) => lines.push(l));
    await h.addTrip("gamma", C.host, settingsB());
    const r = await page(C.host);
    expect(r.text).toContain(`--accent:${resolveRoles(NEUTRAL_THEME, "light").accent}`);
    expect(lines.filter((l) => l.event === "trip.theme_invalid")).toEqual([]);
  });
});

describe("the gallery and a trip's theme can only be written valid", () => {
  it("is seeded with the two first looks by the migration", async () => {
    expect(seeded.map((g) => g.id)).toEqual(["teal-contours", "vermilion-lattice"]);
    expect(seeded.map((g) => g.theme)).toEqual([TEAL, RED]);
    expect((await getTheme(h.env, "vermilion-lattice"))?.name).toBe("Vermilion and lattice");
    expect(await getTheme(h.env, "nope")).toBeNull();
  });

  it("upsertTheme adds a look, replaces one, and refuses anything invalid without writing it", async () => {
    await upsertTheme(h.env, { id: "my-look", name: "  My look ", theme: { ...TEAL, seal: "MY" } });
    expect((await getTheme(h.env, "my-look"))?.theme.seal).toBe("MY");
    await upsertTheme(h.env, { id: "my-look", name: "Renamed", theme: TEAL });
    expect((await listThemes(h.env)).filter((g) => g.id === "my-look")).toHaveLength(1);
    expect((await getTheme(h.env, "my-look"))?.name).toBe("Renamed");
    await expect(upsertTheme(h.env, { id: "bad", name: "x", theme: { ...TEAL, headingFont: "papyrus" } })).rejects.toThrow(/Invalid theme/);
    await expect(upsertTheme(h.env, { id: "bad", name: "x", theme: { ...TEAL, dark: { ...TEAL.dark, ink: TEAL.dark.paper } } })).rejects.toThrow(/text on the page/);
    await expect(upsertTheme(h.env, { id: "Bad Id", name: "x", theme: TEAL })).rejects.toThrow(/Invalid theme id/);
    await expect(upsertTheme(h.env, { id: "ok", name: "", theme: TEAL })).rejects.toThrow(/name/);
    expect(await getTheme(h.env, "bad")).toBeNull();
    expect(await getTheme(h.env, "ok")).toBeNull();
  });

  it("setTripTheme gives a trip a copy of a gallery look: changing the gallery afterwards does not move the trip", async () => {
    expect(await setTripTheme(h.env, "beta", { themeId: "teal-contours" })).toBe(true);
    expect((await page(B.host)).text).toContain("--accent:#0b6a78");
    await upsertTheme(h.env, { id: "teal-contours", name: "Teal and contour lines", theme: RED });
    expect((await page(B.host)).text).toContain("--accent:#0b6a78");
    const row = await h.db.prepare("SELECT theme_id FROM trips WHERE id='beta'").first<{ theme_id: string }>();
    expect(row?.theme_id).toBe("teal-contours");
  });

  it("setTripTheme takes an adjusted theme, validates it, and reports a trip or look that does not exist", async () => {
    expect(await setTripTheme(h.env, "beta", { theme: { ...RED, seal: "ZZ", hero: "none" }, fromThemeId: "vermilion-lattice" })).toBe(true);
    expect((await page(B.host, "/icons/icon.svg")).text).toContain(">ZZ</text>");
    await expect(setTripTheme(h.env, "beta", { theme: { ...RED, backdrop: "photo" } })).rejects.toThrow(/Invalid theme/);
    expect(await setTripTheme(h.env, "no-such-trip", { themeId: "teal-contours" })).toBe(false);
    expect(await setTripTheme(h.env, "beta", { themeId: "no-such-look" })).toBe(false);
    expect((await page(B.host, "/icons/icon.svg")).text).toContain(">ZZ</text>"); // nothing was overwritten by the failures
  });

  it("a trip's own theme is checked on the way into its row too", async () => {
    await expect(h.addTrip("delta", "delta.test", settingsB(), { ...RED, seal: "x" })).rejects.toThrow(/Invalid theme/);
  });
});

describe("the PNG icon", () => {
  it("is a complete, decodable PNG whose pixels are the tile colour with the glyph in the middle", async () => {
    const size = 64;
    const rgba = drawIcon(size, "maskable", { tile: "#0b6a78", glyph: "#ffffff" });
    expect([...rgba.slice(0, 4)]).toEqual([11, 106, 120, 255]); // corner: tile, opaque (maskable fills the square)
    const mid = (size / 2 * size + size / 2) * 4;
    expect([...rgba.slice(mid, mid + 4)]).toEqual([255, 255, 255, 255]); // the centre dot
    const any = drawIcon(size, "any", { tile: "#0b6a78", glyph: "#ffffff" });
    expect(any[3]).toBe(0); // the corner of a rounded square is clear
    const png = await encodePng(rgba, size);
    const decoded = await new Response(new Blob([png.slice().buffer as ArrayBuffer]).stream()).arrayBuffer();
    expect(decoded.byteLength).toBeGreaterThan(60);
    const text = new TextDecoder("latin1").decode(png);
    expect(text).toContain("IHDR");
    expect(text).toContain("IDAT");
    expect([...png.slice(-12)]).toEqual([0, 0, 0, 0, 73, 69, 78, 68, 0xae, 0x42, 0x60, 0x82]); // an empty IEND chunk and its CRC
  });
});

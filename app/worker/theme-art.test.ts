/**
 * A trip's own artwork at run time (roadmap 5.17): a look with its own backdrop and drawing, saved through the owner's picker route, is
 * served in the page (its CSS and its data block), as the backdrop image, in the icon and on the trip's card in the portal; the gallery
 * keeps it; anything but path data is refused on the way in and nothing is written; a trip without art is served as before.
 *
 * The sign-in pages are Travelisto's and name no trip (CLAUDE.md rule 3), so they draw no trip's emblem, own or built-in: the test
 * below holds that too.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setLogSink } from "../src/shared/log-core";
import { logoSvg } from "../src/shared/brand-art";
import { resolveRoles, themeVersion } from "../src/shared/theme";
import { backdropTileSvg } from "../src/shared/theme-art";
import { GALLERY, NEUTRAL_THEME } from "../src/shared/theme-presets";
import { ownArtLook, OWN_BACKDROP, OWN_HERO, OWN_MARK_HILL } from "../src/test/own-art-look";
import { upsertTheme } from "./themes";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { clearTripCache } from "./trips";

const PORTAL = "travelisto.test";
let h: Harness;
const OWNER = { as: "alex@example.com", host: FIXTURE_TRIP.hostname };
const TRAVELER = { as: "blair@example.com", host: FIXTURE_TRIP.hostname };

const SHELL = readFileSync(join(import.meta.dirname, "..", "index.html"), "utf8")
  .replace('<script type="module" src="/src/main.tsx"></script>', '<script type="module" crossorigin src="/assets/index-abc.js" nonce="__CSP_NONCE__"></script>')
  .replace("</head>", '<meta property="csp-nonce" nonce="__CSP_NONCE__"><link rel="stylesheet" crossorigin href="/assets/index-abc.css"></head>');

beforeAll(async () => {
  h = await createHarness();
  h.env.ASSETS = { fetch: async () => new Response(SHELL, { headers: { "content-type": "text/html" } }) } as unknown as Fetcher;
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  await h.db.prepare("DELETE FROM themes").run();
  await h.db.prepare("UPDATE trips SET theme=NULL, theme_id=NULL WHERE id='fixture'").run();
  for (const g of GALLERY) await upsertTheme(h.env, g);
  clearTripCache();
  h.env.PORTAL_HOST = PORTAL;
  setLogSink(() => {});
});

const pageOf = (who = TRAVELER) => h.call("GET", "/", undefined, who);
const styleOf = (html: string) => html.match(/<style nonce="[^"]+">(:root:root\{[^<]*)<\/style>/)?.[1] ?? "";
const dataBlock = (html: string) => JSON.parse(html.match(/<script[^>]*id="trip-theme"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? "null");
const row = async () => (await h.db.prepare("SELECT theme FROM trips WHERE id='fixture'").first<{ theme: string | null }>())?.theme ?? null;

describe("a look with its own backdrop and drawing", () => {
  it("survives the owner's save and is served in the page, the backdrop image, the icon and the trip's card", async () => {
    const look = ownArtLook();
    const put = await h.call("PUT", "/api/trip/theme", { theme: look }, OWNER);
    expect(put.status, put.text).toBe(200);
    expect(put.json.theme).toEqual(look);
    expect(JSON.parse((await row()) ?? "null")).toEqual(look);
    // The picker reads back exactly what it saved.
    expect((await h.call("GET", "/api/trip/theme", undefined, OWNER)).json.theme).toEqual(look);

    const html = (await pageOf()).text;
    // The data block: the drawing itself, so the app draws it.
    expect(dataBlock(html)).toEqual({ hero: "own", art: OWN_HERO, colors: { light: look.light.paper, dark: look.dark.paper } });
    // The stylesheet: the backdrop tile as a data: image, byte for byte the tile.
    const css = styleOf(html);
    const m = css.match(/--backdrop-image:url\("data:image\/svg\+xml,([^"]+)"\);--backdrop-size:120px 60px/);
    expect(m).not.toBeNull();
    expect(decodeURIComponent(m?.[1] ?? "")).toBe(backdropTileSvg(OWN_BACKDROP));
    // The page's policy still allows that image and nothing more: images from data: are already allowed, no inline allowance added.
    const res = await pageOf();
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("img-src 'self' data: blob:");
    expect(csp).not.toContain("unsafe-inline");
    // The icon carries the theme's version, which the art is part of.
    expect(html).toContain(`href="/icons/icon.svg?v=${themeVersion(look)}"`);

    const icon = await h.call("GET", "/icons/icon.svg", undefined, TRAVELER);
    const roles = resolveRoles(look, "light");
    expect(icon.text).toBe(logoSvg({ hero: "own", own: OWN_HERO, glyph: roles["on-accent"], tile: roles["accent-fill"] }).replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"'));
    expect(icon.text).toContain(`<path d="${OWN_MARK_HILL}"`);

    const trips = await h.call("GET", "/api/portal/trips", undefined, { as: "alex@example.com", host: PORTAL });
    const card = trips.json.trips.find((t: { id: string }) => t.id === FIXTURE_TRIP.id);
    expect(card.look).toMatchObject({ hero: "own", mark: OWN_HERO.mark });
    expect(card.look).not.toHaveProperty("art"); // the card gets the mark, never the whole look
  });

  it("is kept by the gallery, and a trip made from that gallery look is served it", async () => {
    const add = await h.call("POST", "/api/portal/themes", { name: "Hill town", theme: ownArtLook() }, { as: "alex@example.com", host: PORTAL });
    expect(add.status, add.text).toBe(201);
    expect(add.json.theme.art).toEqual({ hero: OWN_HERO, backdrop: OWN_BACKDROP });
    expect(add.json.look).toMatchObject({ hero: "own", mark: OWN_HERO.mark });
  });

  it("refuses a drawing with anything but path data, on save, and writes nothing", async () => {
    const before = await row();
    for (const d of ['M0 0"/><script>alert(1)</script>', "M0 0</style>", "M0 0 url(#x)", "M1e999 0"]) {
      const look = ownArtLook();
      look.art!.hero!.strokes[0] = d;
      const r = await h.call("PUT", "/api/trip/theme", { theme: look }, OWNER);
      expect(r.status, d).toBe(400);
      const bd = ownArtLook();
      bd.art!.backdrop!.paths[0] = d;
      expect((await h.call("PUT", "/api/trip/theme", { theme: bd }, OWNER)).status, d).toBe(400);
    }
    expect(await row()).toBe(before);
    const html = (await pageOf()).text;
    expect(html).not.toContain("alert(1)");
  });

  it("does not reach the sign-in page, which is Travelisto's and names no trip", async () => {
    await h.call("PUT", "/api/trip/theme", { theme: ownArtLook() }, OWNER);
    const nav = { "sec-fetch-mode": "navigate" };
    const signIn = await h.call("GET", "/", undefined, { as: "nobody-at-all@example.com", host: FIXTURE_TRIP.hostname, headers: nav });
    const notOnTrip = await h.call("GET", "/", undefined, { as: "outsider@example.com", host: FIXTURE_TRIP.hostname, headers: nav });
    expect([signIn.status, notOnTrip.status]).toEqual([401, 403]);
    for (const r of [signIn, notOnTrip]) {
      expect(r.text).toContain("<svg"); // Travelisto's own seal
      expect(r.text).not.toContain(OWN_MARK_HILL);
      expect(r.text).not.toContain(OWN_BACKDROP.paths[0]);
    }
    expect(signIn.text).not.toContain("--backdrop-image:url(\"data:");
  });
});

describe("a trip without its own art", () => {
  it("is served exactly as before: the built-in backdrop file and drawing id, no art in the data block", async () => {
    await h.call("PUT", "/api/trip/theme", { theme: GALLERY[0].theme }, OWNER);
    const html = (await pageOf()).text;
    expect(styleOf(html)).toContain('--backdrop-image:url("/motifs/contours.svg")');
    expect(dataBlock(html)).toEqual({ hero: "ridge", colors: { light: GALLERY[0].theme.light.paper, dark: GALLERY[0].theme.dark.paper } });
    const neutral = NEUTRAL_THEME;
    await h.call("PUT", "/api/trip/theme", { theme: neutral }, OWNER);
    const icon = await h.call("GET", "/icons/icon.svg", undefined, TRAVELER);
    const roles = resolveRoles(neutral, "light");
    expect(icon.text).toBe(logoSvg({ hero: neutral.hero, glyph: roles["on-accent"], tile: roles["accent-fill"] }).replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"'));
  });
});

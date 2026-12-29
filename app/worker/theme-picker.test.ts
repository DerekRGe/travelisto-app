/**
 * The theme picker's Worker side (roadmap 4.2): a trip made with a theme of its own, the owner's PUT /api/trip/theme, and the shared
 * gallery. The things that must hold: only an owner changes a trip's look; nothing invalid is ever written, so nothing invalid can
 * reach a page (and the page's policy still has its nonce and no 'unsafe-inline'); a gallery entry holds only the look and can never
 * replace a built-in one; and one trip's look never moves another's.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type LogLine, setLogSink } from "../src/shared/log-core";
import { themeVars } from "../src/shared/theme";
import { editColour } from "../src/shared/theme-edit";
import { GALLERY, NEUTRAL_THEME } from "../src/shared/theme-presets";
import { fixtureSettings } from "../src/test/trip-settings";
import { GALLERY_PER_ACCOUNT, getTheme, listThemes, upsertTheme } from "./themes";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { useHostnameAttacher } from "./trip-address";
import { clearTripCache } from "./trips";

const PORTAL = "travelisto.test";
const BETA = "beta.test";
let h: Harness;
const ALEX = { as: "alex@example.com", host: PORTAL }; // platform admin, holds trips.create, owner of every seeded trip
const BLAIR = { as: "blair@example.com", host: PORTAL }; // traveler, no grants
const onFixture = (as: string) => ({ as, host: FIXTURE_TRIP.hostname });

/** The shell as Vite writes it, as the harness's static assets answer it (the same stand-in worker/theme-delivery.test.ts uses). */
const SHELL = readFileSync(join(import.meta.dirname, "..", "index.html"), "utf8")
  .replace('<script type="module" src="/src/main.tsx"></script>', '<script type="module" crossorigin src="/assets/index-abc.js" nonce="__CSP_NONCE__"></script>')
  .replace("</head>", '<meta property="csp-nonce" nonce="__CSP_NONCE__"><link rel="stylesheet" crossorigin href="/assets/index-abc.css"></head>');

const mine = editColour(NEUTRAL_THEME, "accent", "#a02060");
const logs: LogLine[] = [];
let baseline: string | null;

beforeAll(async () => {
  h = await createHarness();
  h.env.ASSETS = { fetch: async () => new Response(SHELL, { headers: { "content-type": "text/html" } }) } as unknown as Fetcher;
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  await h.db.prepare("DELETE FROM trips WHERE id<>'fixture'").run();
  await h.db.prepare("DELETE FROM themes").run();
  await h.db.prepare("UPDATE trips SET theme=NULL, theme_id=NULL WHERE id='fixture'").run(); // an earlier test's PUT stays in the row
  // Dated as the migration dates them: made "now", they could share a millisecond with a look a test saves, and the list is oldest first.
  for (const g of GALLERY) await upsertTheme(h.env, g, "2026-12-04T00:00:00.000Z");
  clearTripCache();
  baseline = (await h.db.prepare("SELECT theme FROM trips WHERE id='fixture'").first<{ theme: string | null }>())?.theme ?? null;
  h.env.PORTAL_HOST = PORTAL;
  logs.length = 0;
  setLogSink((l) => logs.push(l));
});
afterEach(() => {
  h.env.PORTAL_HOST = undefined;
  useHostnameAttacher(null);
  setLogSink(() => {});
});

const tripRow = (id: string) => h.db.prepare("SELECT theme, theme_id FROM trips WHERE id=?").bind(id).first<{ theme: string | null; theme_id: string | null }>();
const page = (who: { as: string; host: string }) => h.call("GET", "/", undefined, who);
const accentOf = (html: string) => html.match(/<style nonce="[^"]+">:root:root\{color-scheme:light;[^<]*?--accent:(#[0-9a-f]{6})/)?.[1];

const form = (over: Record<string, unknown> = {}) => ({
  name: "Ridge Walk",
  address: "ridge-walk",
  where: { country: "Portugal", places: [] },
  when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" },
  timeZone: "UTC",
  currency: "EUR",
  languages: ["en"],
  people: [],
  pace: "balanced",
  budget: "moderate",
  ...over,
});

describe("a trip made with a theme of its own", () => {
  it("saves the custom theme as the trip's snapshot, from no gallery entry, and serves it", async () => {
    useHostnameAttacher(null);
    const r = await h.call("POST", "/api/portal/trips", form({ theme: mine }), ALEX);
    expect(r.status, r.text).toBe(201);
    const row = (await tripRow(r.json.id))!;
    expect(row.theme_id).toBeNull();
    expect(JSON.parse(row.theme!)).toEqual(mine);
    expect(logs.some((l) => l.event === "trip.created" && (l.fields as Record<string, unknown>).themed === true)).toBe(true);
  });

  it("a gallery key still works", async () => {
    const r = await h.call("POST", "/api/portal/trips", form({ theme: GALLERY[1].id }), ALEX);
    expect(r.status, r.text).toBe(201);
    expect((await tripRow(r.json.id))!.theme_id).toBe(GALLERY[1].id);
  });

  it.each([
    ["a colour that is not a colour", (t: any) => (t.light.accent = "red"), "theme.light.accent"],
    ["CSS in a colour", (t: any) => (t.dark.paper = "#000000;} body{display:none"), "theme.dark.paper"],
    ["a font outside the list", (t: any) => (t.headingFont = "comic-sans"), "theme.headingFont"],
    ["a backdrop outside the list", (t: any) => (t.backdrop = "../../etc"), "theme.backdrop"],
    ["a seal that is too long", (t: any) => (t.seal = "ABCDEFGH"), "theme.seal"],
    ["a key the theme does not have", (t: any) => (t.tripName = "Ridge Walk"), "theme"],
  ])("refuses %s, naming the field, and makes no trip", async (_what, damage, field) => {
    const t = JSON.parse(JSON.stringify(NEUTRAL_THEME));
    damage(t);
    const r = await h.call("POST", "/api/portal/trips", form({ theme: t }), ALEX);
    expect(r.status, r.text).toBe(400);
    expect(Object.keys(r.json.fields)).toContain(field);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trips WHERE hostname='ridge-walk.test'").first<{ n: number }>())!.n).toBe(0);
  });

  it("refuses a look that is too hard to read", async () => {
    const r = await h.call("POST", "/api/portal/trips", form({ theme: editColour(NEUTRAL_THEME, "ink", "#d0d4d8") }), ALEX);
    expect(r.status).toBe(400);
    expect(r.json.fields).toEqual({ theme: "contrast" });
  });
});

describe("PUT /api/trip/theme", () => {
  it("lets the trip's owner change the look, and the next page, manifest and icon are in it", async () => {
    const before = await page(onFixture("alex@example.com"));
    expect(accentOf(before.text)).toBe(NEUTRAL_THEME.light.accent);
    const put = await h.call("PUT", "/api/trip/theme", { theme: mine }, onFixture("alex@example.com"));
    expect(put.status, put.text).toBe(200);
    expect(put.json.theme).toEqual(mine);
    expect(JSON.parse((await tripRow("fixture"))!.theme!)).toEqual(mine);

    // Served at once in this isolate: no deploy, no wait.
    const after = await page(onFixture("blair@example.com"));
    expect(accentOf(after.text)).toBe("#a02060");
    const manifest = await h.call("GET", "/manifest.webmanifest", undefined, onFixture("blair@example.com"));
    expect(manifest.json.theme_color).toBe("#a02060");
    expect(after.text).toContain("/icons/icon.svg?v=");
    expect(after.text).not.toContain(before.text.match(/\/icons\/icon\.svg\?v=([a-z0-9]+)/)![1]);
    expect(logs.some((l) => l.event === "trip.theme_changed")).toBe(true);
  });

  it("every variable the page carries is the one the shared function makes (what the preview shows)", async () => {
    await h.call("PUT", "/api/trip/theme", { theme: mine }, onFixture("alex@example.com"));
    const html = (await page(onFixture("alex@example.com"))).text;
    const vars = Object.entries(themeVars(mine, "light", true));
    expect(vars).not.toHaveLength(0);
    for (const [k, v] of vars) expect(html, k).toContain(`--${k}:${v}`);
  });

  it("refuses everyone who is not an owner of this trip, and changes nothing", async () => {
    // A traveler and a follower of the trip.
    for (const who of ["blair@example.com", "casey@example.com", "mum@example.com"]) {
      const r = await h.call("PUT", "/api/trip/theme", { theme: mine }, onFixture(who));
      expect(r.status, who).toBe(403);
      expect((await h.call("GET", "/api/trip/theme", undefined, onFixture(who))).status, who).toBe(403);
    }
    // Signed in but not on the trip.
    expect((await h.call("PUT", "/api/trip/theme", { theme: mine }, onFixture("stranger@example.com"))).status).toBe(403);
    // Not signed in.
    expect((await h.call("PUT", "/api/trip/theme", { theme: mine }, { as: "nobody-at-all@example.com", host: FIXTURE_TRIP.hostname })).status).toBe(401);
    expect((await tripRow("fixture"))!.theme).toBe(baseline);
  });

  it("the owner of ANOTHER trip cannot change this one, and an owner's change to theirs leaves this one alone", async () => {
    await h.addTrip("beta", BETA, { ...fixtureSettings(), name: "Beta Trip", shortName: "Beta", storagePrefix: "betatrip" }, GALLERY[1].theme, { members: false });
    await h.db.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at,added_by) VALUES ('beta','seed-stranger','owner','Stranger','2026-01-01T00:00:00.000Z',NULL)").run();
    const beta = { as: "stranger@example.com", host: BETA };
    // Their own trip, fine.
    const own = await h.call("PUT", "/api/trip/theme", { theme: mine }, beta);
    expect(own.status, own.text).toBe(200);
    expect(accentOf((await page(beta)).text)).toBe("#a02060");
    // The fixture trip: refused, and still in its own look.
    expect((await h.call("PUT", "/api/trip/theme", { theme: GALLERY[0].theme }, onFixture("stranger@example.com"))).status).toBe(403);
    expect((await tripRow("fixture"))!.theme).toBe(baseline);
    expect(accentOf((await page(onFixture("alex@example.com"))).text)).toBe(NEUTRAL_THEME.light.accent);
  });

  it.each([
    ["a colour that is not a colour", (t: any) => (t.light.paper = "white"), "theme.light.paper", "invalid"],
    ["CSS in a colour", (t: any) => (t.light.accent = "#fff;}</style><script>alert(1)</script>"), "theme.light.accent", "invalid"],
    ["a font outside the list", (t: any) => (t.bodyFont = "Comic Sans MS"), "theme.bodyFont", "invalid"],
    ["a value far too long", (t: any) => (t.headingFont = "x".repeat(200_000)), "theme.headingFont", "invalid"],
    ["a seal with a digit", (t: any) => (t.seal = "A1"), "theme.seal", "invalid"],
    ["a pinned colour that is not allowed", (t: any) => (t.overrides = { light: { "not-a-role": "#000000" } }), "theme.overrides.light", "invalid"],
    ["a key the theme does not have", (t: any) => (t.name = "Ridge Walk"), "theme", "invalid"],
    ["text that does not read on the page", (t: any) => Object.assign(t.light, editColour(NEUTRAL_THEME, "ink", "#d0d4d8").light), "theme", "contrast"],
  ])("refuses %s with the field named, and writes nothing a page could carry", async (_what, damage, field, code) => {
    const t = JSON.parse(JSON.stringify(NEUTRAL_THEME));
    damage(t);
    const r = await h.call("PUT", "/api/trip/theme", { theme: t }, onFixture("alex@example.com"));
    expect(r.status, r.text).toBe(400);
    expect(r.json.code).toBe(code);
    expect(Object.keys(r.json.fields).some((k) => k === field || k.startsWith(`${field}.`)), JSON.stringify(r.json.fields)).toBe(true);
    // Nothing was stored, and the page is exactly as before: its variables, its nonce and its policy.
    expect((await tripRow("fixture"))!.theme).toBe(baseline);
    const served = await page(onFixture("alex@example.com"));
    expect(served.text).not.toMatch(/alert\(1\)|display:none/);
    expect(accentOf(served.text)).toBe(NEUTRAL_THEME.light.accent);
  });

  it("refuses a body that is not a theme or is too large", async () => {
    const who = onFixture("alex@example.com");
    expect((await h.call("PUT", "/api/trip/theme", { theme: "teal-contours" }, who)).status).toBe(400);
    expect((await h.call("PUT", "/api/trip/theme", {}, who)).status).toBe(400);
    expect((await h.call("PUT", "/api/trip/theme", { theme: mine, extra: 1 }, who)).status).toBe(400);
    const big = await h.call("PUT", "/api/trip/theme", undefined, { ...who, raw: JSON.stringify({ theme: { pad: "x".repeat(4 * 1024 * 1024) } }), headers: { "content-type": "application/json" } });
    expect(big.status).toBe(413);
    expect((await tripRow("fixture"))!.theme).toBe(baseline);
  });

  it("whatever was saved, the served page keeps a per-request nonce and no 'unsafe-inline'", async () => {
    await h.call("PUT", "/api/trip/theme", { theme: mine }, onFixture("alex@example.com"));
    const [a, b] = [await page(onFixture("alex@example.com")), await page(onFixture("alex@example.com"))];
    const csp = a.headers.get("content-security-policy") ?? "";
    const nonce = csp.match(/script-src 'self' 'nonce-([^']+)'/)?.[1];
    const styleNonce = csp.match(/style-src 'self' 'nonce-([^']+)'/)?.[1];
    expect(nonce).toBeTruthy();
    expect(styleNonce).toBe(nonce);
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).toContain("style-src-attr 'none'");
    // The theme block is the nonce'd <style>, and the nonce changes with every response.
    expect(a.text).toContain(`<style nonce="${nonce}">:root:root{`);
    expect(b.headers.get("content-security-policy")).not.toBe(csp);
    expect(a.text).not.toMatch(/\sstyle="/);
  });

  it("GET gives an owner the trip's theme, the gallery and whether they may add to it", async () => {
    const r = await h.call("GET", "/api/trip/theme", undefined, onFixture("alex@example.com"));
    expect(r.status, r.text).toBe(200);
    expect(JSON.stringify(r.json.theme)).toBe(JSON.stringify(baseline ? JSON.parse(baseline) : NEUTRAL_THEME));
    expect(r.json.canSave).toBe(true);
    expect(r.json.looks.map((l: { id: string; builtIn: boolean }) => [l.id, l.builtIn])).toEqual(GALLERY.map((g) => [g.id, true]));
    expect(Object.keys(r.json.looks[0]).sort()).toEqual(["builtIn", "id", "look", "mine", "name", "theme"]);
  });
});

describe("the shared gallery", () => {
  const save = (body: unknown, who = ALEX) => h.call("POST", "/api/portal/themes", body, who);
  /** The keys of a look, and only those. */
  const LOOK_KEYS = ["backdrop", "bodyFont", "dark", "headingFont", "hero", "light", "seal"];

  it("needs trips.create or platform.admin: a traveler with neither is refused, and so is a visitor", async () => {
    expect((await save({ name: "Sea glass", theme: mine }, BLAIR)).status).toBe(403);
    expect((await save({ name: "Sea glass", theme: mine }, { as: "nobody-at-all@example.com", host: PORTAL })).status).toBe(401);
    await h.db.prepare("INSERT INTO account_grants (user_id,\"grant\",max_trips,granted_by,created_at) VALUES ('seed-blair','trips.create',NULL,NULL,'2026-01-01T00:00:00.000Z')").run();
    expect((await save({ name: "Sea glass", theme: mine }, BLAIR)).status).toBe(201);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM themes").first<{ n: number }>())!.n).toBe(GALLERY.length + 1);
  });

  it("stores only the look, under a new key, and records who added it", async () => {
    const withSeal = { ...mine, seal: "SG" };
    const r = await save({ name: "  Sea   glass ", theme: withSeal });
    expect(r.status, r.text).toBe(201);
    expect(r.json).toMatchObject({ name: "Sea glass", builtIn: false, mine: true });
    expect(r.json.id).toMatch(/^look-[0-9a-f]{12}$/);
    const stored = (await h.db.prepare("SELECT id, name, theme, created_by FROM themes WHERE id=?").bind(r.json.id).first<{ name: string; theme: string; created_by: string }>())!;
    expect(stored.created_by).toBe("seed-alex");
    expect(stored.name).toBe("Sea glass");
    // EXACTLY the look's keys, nothing else.
    expect(Object.keys(JSON.parse(stored.theme)).sort()).toEqual(LOOK_KEYS);
    expect(JSON.parse(stored.theme)).toEqual(withSeal);
    // The gallery row has only these columns' worth of data: no trip, no person's name or address.
    expect(stored.theme).not.toMatch(/alex|example\.com|trip/i);
  });

  it("refuses anything that is not only a look: extra keys on the theme, extra fields on the request, an unreadable look", async () => {
    expect((await save({ name: "Sea glass", theme: { ...mine, tripName: "Ridge Walk" } })).status).toBe(400);
    expect((await save({ name: "Sea glass", theme: mine, id: "teal-contours" })).status).toBe(400);
    expect((await save({ name: "Sea glass", theme: mine, tripId: "fixture" })).status).toBe(400);
    const unreadable = await save({ name: "Sea glass", theme: editColour(NEUTRAL_THEME, "ink", "#d0d4d8") });
    expect(unreadable.status).toBe(400);
    expect(unreadable.json).toMatchObject({ code: "invalid", fields: { theme: "contrast" } });
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM themes").first<{ n: number }>())!.n).toBe(GALLERY.length);
  });

  it.each([
    [undefined, "empty"],
    ["", "empty"],
    ["x".repeat(41), "too_long"],
    ["<script>alert(1)</script>", "characters"],
    ["Sea & glass", "characters"],
  ])("refuses the name %j (%s)", async (name, problem) => {
    const r = await save({ name, theme: mine });
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ code: "name", fields: { name: problem } });
  });

  it("can never overwrite a built-in look or another person's entry: every save is a new key, the built-ins stay as they were", async () => {
    const builtIns = await listThemes(h.env);
    const a = await save({ name: GALLERY[0].name, theme: mine });
    const b = await save({ name: GALLERY[0].name, theme: mine });
    expect(new Set([a.json.id, b.json.id, ...GALLERY.map((g) => g.id)]).size).toBe(GALLERY.length + 2);
    expect(await listThemes(h.env)).toEqual([...builtIns, ...(await listThemes(h.env)).slice(builtIns.length)]);
    for (const g of GALLERY) expect((await getTheme(h.env, g.id))?.theme).toEqual(g.theme);
    expect((await getTheme(h.env, GALLERY[0].id))?.createdBy).toBeNull();
  });

  it("limits how many an account may keep", async () => {
    for (let i = 0; i < GALLERY_PER_ACCOUNT; i++) await h.db.prepare("INSERT INTO themes (id,name,theme,created_at,updated_at,created_by) VALUES (?,?,?,?,?,?)").bind(`look-seed${i}`, `Look ${i}`, JSON.stringify(mine), "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", "seed-alex").run();
    const r = await save({ name: "One more", theme: mine });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("too_many");
  });

  it("shows saved looks to the next person who makes a trip, as theirs only to the one who saved it", async () => {
    const saved = await save({ name: "Sea glass", theme: mine });
    await h.db.prepare("INSERT INTO account_grants (user_id,\"grant\",max_trips,granted_by,created_at) VALUES ('seed-blair','trips.create',NULL,NULL,'2026-01-01T00:00:00.000Z')").run();
    const forAlex = (await h.call("GET", "/api/portal/new-trip", undefined, ALEX)).json.looks.find((l: { id: string }) => l.id === saved.json.id);
    const forBlair = (await h.call("GET", "/api/portal/new-trip", undefined, BLAIR)).json.looks.find((l: { id: string }) => l.id === saved.json.id);
    expect(forAlex).toMatchObject({ name: "Sea glass", mine: true, builtIn: false, theme: mine });
    expect(forBlair).toMatchObject({ name: "Sea glass", mine: false, builtIn: false, theme: mine });
    expect(forBlair.look.light.accent).toBe("#a02060");
  });

  it("a name typed by one account is never written to a log", async () => {
    const r = await save({ name: "Zebra moonrise", theme: mine });
    expect(r.status).toBe(201);
    await save({ name: "<b>Zebra moonrise</b>", theme: mine });
    expect(logs.some((l) => l.event === "gallery.look_added")).toBe(true);
    expect(JSON.stringify(logs)).not.toContain("Zebra");
  });

  describe("removal by a platform admin", () => {
    it("lists who saved each look, and removes a saved look; a built-in look and a stranger's request are refused", async () => {
      const saved = await save({ name: "Sea glass", theme: mine });
      const list = await h.call("GET", "/api/admin/themes", undefined, ALEX);
      expect(list.status).toBe(200);
      expect(list.json.looks).toEqual([...GALLERY.map((g) => ({ id: g.id, name: g.name, builtIn: true, saved_by: null })), { id: saved.json.id, name: "Sea glass", builtIn: false, saved_by: "alex@example.com" }]);
      expect((await h.call("GET", "/api/admin/themes", undefined, BLAIR)).status).toBe(403);
      expect((await h.call("DELETE", `/api/admin/themes/${saved.json.id}`, undefined, BLAIR)).status).toBe(403);
      expect((await h.call("DELETE", `/api/admin/themes/${GALLERY[0].id}`, undefined, ALEX)).status).toBe(409);
      expect((await h.call("DELETE", "/api/admin/themes/look-nonexistent", undefined, ALEX)).status).toBe(404);
      expect((await h.call("DELETE", `/api/admin/themes/${saved.json.id}`, undefined, ALEX)).status).toBe(200);
      expect(await getTheme(h.env, saved.json.id)).toBeNull();
      expect(await getTheme(h.env, GALLERY[0].id)).not.toBeNull();
      expect(logs.some((l) => l.event === "gallery.look_removed")).toBe(true);
    });

    it("a trip that was made from a look keeps its copy when the look is removed", async () => {
      useHostnameAttacher(null);
      const saved = await save({ name: "Sea glass", theme: mine });
      const made = await h.call("POST", "/api/portal/trips", form({ theme: saved.json.id }), ALEX);
      expect(made.status, made.text).toBe(201);
      await h.call("DELETE", `/api/admin/themes/${saved.json.id}`, undefined, ALEX);
      expect(JSON.parse((await tripRow(made.json.id))!.theme!)).toEqual(mine);
    });
  });
});

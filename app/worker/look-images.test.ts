import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { createHarness } from "./test-harness";
import { useHostnameAttacher } from "./trip-address";
import { ownArtLook } from "../src/test/own-art-look";
import { lookImageKey } from "./look-images";

let h: Awaited<ReturnType<typeof createHarness>>;
let png: Uint8Array<ArrayBuffer>;
beforeAll(async () => {
  h = await createHarness();
  png = Uint8Array.from(await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 20, g: 20, b: 20, alpha: 0.5 } } }).png().toBuffer());
});
afterAll(async () => h.dispose());
beforeEach(async () => { await h.reset(); h.env.PREVIEW = undefined; h.env.PORTAL_HOST = undefined; useHostnameAttacher(null); });
const upload = (as = "alex@example.com", bytes = png, extra: Record<string, string> = {}) => h.call("POST", "/api/portal/look-images", undefined, { as, raw: bytes, headers: { "content-type": "image/png", ...extra } });

describe("shared look artwork", () => {
  it("stores one immutable image, survives a gallery save and is served only to signed-in accounts", async () => {
    const first = await upload();
    expect(first.status, first.text).toBe(201);
    const id = first.json.id;
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    expect((await upload()).json.id).toBe(id);
    const stored = await h.env.FILES!.get(`shared/${lookImageKey(id)}`);
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(png);
    const theme = ownArtLook();
    theme.art!.backdrop = { size: [320, 320], paths: [], image: id };
    theme.art!.hero = { ...theme.art!.hero!, strokes: [], image: id };
    const saved = await h.call("POST", "/api/portal/themes", { name: "Woodland", theme });
    expect(saved.status, saved.text).toBe(201);
    expect(saved.json.theme.art).toEqual(theme.art);
    expect((await h.call("PUT", "/api/trip/theme", { theme })).status).toBe(200);
    expect((await h.call("GET", "/api/trip/theme")).json.theme.art).toEqual(theme.art);
    const read = await h.call("GET", `/api/portal/look-images/${id}.png`);
    expect(read.status).toBe(200);
    expect(read.headers.get("content-type")).toBe("image/png");
    expect(read.headers.get("cache-control")).toContain("private");
    expect((await h.call("GET", `/api/portal/look-images/${id}.png`, undefined, { as: "nobody-at-all@example.com" })).status).toBe(401);
  });
  it("refuses an unprivileged upload, cross-origin writes, non-PNG content and preview writes", async () => {
    const before = (await h.env.FILES!.list({ prefix: "shared/look-images/" })).objects.length;
    expect((await upload("blair@example.com")).status).toBe(403);
    expect((await upload("alex@example.com", png, { origin: "https://untrusted.example" })).status).toBe(403);
    expect((await upload("alex@example.com", png, { "content-type": "text/plain" })).status).toBe(415);
    expect((await upload("alex@example.com", png.slice(0, 33))).status).toBe(400);
    h.env.PREVIEW = "1";
    expect((await upload()).status).toBe(403);
    h.env.PREVIEW = undefined;
    expect((await h.env.FILES!.list({ prefix: "shared/look-images/" })).objects).toHaveLength(before);
  });
  it("reuses uploaded art and fonts on an existing trip and a newly created trip", async () => {
    const portal = "travelisto.test";
    h.env.PORTAL_HOST = portal;
    const uploaded = await h.call("POST", "/api/portal/look-images", undefined, { host: portal, raw: png, headers: { "content-type": "image/png" } });
    expect(uploaded.status, uploaded.text).toBe(201);
    const id = uploaded.json.id;
    const theme = ownArtLook();
    theme.headingFont = "bricolage";
    theme.bodyFont = "hanken";
    theme.art!.backdrop = { size: [320, 320], paths: [], image: id };
    theme.art!.hero = { ...theme.art!.hero!, strokes: [], image: id };
    const saved = await h.call("POST", "/api/portal/themes", { name: "Reusable woodland", theme }, { host: portal });
    expect(saved.status, saved.text).toBe(201);
    const created = await h.call("POST", "/api/portal/trips", {
      name: "Woodland walk", address: "woodland-walk", where: { country: "Portugal", places: [] },
      when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" },
      timeZone: "UTC", currency: "EUR", languages: ["en"], people: [], pace: "balanced", budget: "moderate", theme: saved.json.id,
    }, { host: portal });
    expect(created.status, created.text).toBe(201);
    const row = await h.db.prepare("SELECT theme FROM trips WHERE id=?").bind(created.json.id).first<{ theme: string }>();
    expect(JSON.parse(row!.theme)).toEqual(theme);
    // Applying the same gallery artwork to an existing trip is independent of the newly made trip's snapshot.
    expect((await h.call("PUT", "/api/trip/theme", { theme })).status).toBe(200);
    expect((await h.call("GET", "/api/trip/theme")).json.theme).toEqual(theme);
    expect((await h.call("GET", `/api/portal/look-images/${id}.png`, undefined, { host: portal })).status).toBe(200);
    h.env.PORTAL_HOST = undefined;
  });
  it("bounds upload frequency and does not let a key escape the artwork prefix", async () => {
    for (let n = 0; n < 10; n++) expect((await upload()).status).toBe(201);
    expect((await upload()).status).toBe(429);
    expect((await h.call("GET", "/api/portal/look-images/not-a-hash.png")).status).toBe(404);
  });
});

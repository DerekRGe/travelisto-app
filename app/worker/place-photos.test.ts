/**
 * A place's photo a traveler uploads (roadmap O.9): the bytes (`PUT /api/place-photos/:name`, worker/place-photos.ts), its record through the
 * plan's door as theirs, the group seeing it before a publish (`photo_uploads` in /api/state), and the routine woken to publish it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import type { PlanSource } from "../src/shared/plan/source";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const FOLLOWER = { as: "mum@example.com" };
const ITEM = "lx-belem-walk";
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);

const webp = (fill: number, size = 64) => {
  const b = new Uint8Array(size).fill(fill);
  b.set(new TextEncoder().encode("RIFF"), 0);
  b.set(new TextEncoder().encode("WEBP"), 8);
  return b;
};
const jpeg = (fill: number) => {
  const b = new Uint8Array(64).fill(fill);
  b.set([0xff, 0xd8, 0xff, 0xe0], 0);
  return b;
};
async function nameOf(full: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", full));
  return [...d.slice(0, 6)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const put = (name: string, raw: Uint8Array, who: object = BLAIR, type = "image/webp") => h.call("PUT", `/api/place-photos/${name}`, undefined, { ...who, raw: raw as BodyInit, headers: { "content-type": type } });
/** All three sizes of a photo, as the phone sends them; its name. */
async function sendPhoto(full: Uint8Array, who: object = BLAIR): Promise<string> {
  const name = await nameOf(full);
  for (const [s, bytes] of [["f", full], ["m", webp(2)], ["t", webp(3)]] as const) expect((await put(`${name}-${s}.webp`, bytes, who)).status).toBe(200);
  return name;
}
const record = (file: string, by: string) => ({ id: ITEM, file, permission: "uploaded", uploaded_by: by, checked_on: "2026-12-08", modifications: "Resized and re-encoded on the phone" });
const dirty = async () => (await h.tripDb.prepare("SELECT value FROM meta WHERE key='triage_dirty_at'").first<{ value: string }>())?.value ?? null;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  h.env.PHOTO_RULE = undefined;
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
  expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBeLessThan(300);
  expect((await h.call("POST", "/api/plan/publish", { summary: "first" }, ALEX)).status).toBe(200);
  await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_dirty_at'").run();
});

describe("the bytes", () => {
  it("stores a traveler's three sizes, serves them to every member, and refuses a follower", async () => {
    const name = await sendPhoto(webp(1));
    const img = await h.call("GET", `/api/img/${name}-m.webp`, undefined, FOLLOWER);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/webp");
    expect((await put(`${name}-t.webp`, webp(3), FOLLOWER)).status).toBe(403);
  });

  it("takes a JPEG where the browser cannot make WebP, and serves it as one", async () => {
    const full = jpeg(7);
    const name = await nameOf(full);
    expect((await put(`${name}-f.webp`, full, BLAIR, "image/jpeg")).status).toBe(200);
    expect((await h.call("GET", `/api/img/${name}-f.webp`, undefined, ALEX)).headers.get("content-type")).toBe("image/jpeg");
  });

  it("checks the name against the full size, refuses what is not an image, and never replaces stored bytes", async () => {
    const full = webp(1);
    const name = await nameOf(full);
    expect((await put(`aaaaaaaaaaaa-f.webp`, full)).status).toBe(400);
    expect((await put(`${name}-t.webp`, new TextEncoder().encode("<svg onload=alert(1)>"))).status).toBe(415);
    expect((await put("not-a-name.webp", full)).status).toBe(400);
    expect((await put(`${name}-t.webp`, webp(3))).status).toBe(200);
    expect((await put(`${name}-t.webp`, webp(3))).status).toBe(200); // a retry
    expect((await put(`${name}-t.webp`, webp(4))).status).toBe(409); // other bytes under a stored name
  });
});

describe("the record, and who sees it when", () => {
  it("a traveler's upload is theirs in the draft, wakes the routine, and the group sees it before a publish; followers once it is published", async () => {
    const name = await sendPhoto(webp(1));
    const r = await h.call("PUT", `/api/plan/images/${ITEM}`, { data: record(name, h.id("Blair")) }, BLAIR);
    expect(r.status, r.text).toBeLessThan(300);
    expect(await dirty()).not.toBeNull();
    const state = await h.call("GET", "/api/state", undefined, ALEX);
    expect(state.json.photo_uploads).toEqual([{ item_id: ITEM, photo: { file: name, uploaded_by: h.id("Blair"), modifications: "Resized and re-encoded on the phone" } }]);
    // Published: the plan holds it (followers are served it by name: src/shared/family-plan.test.ts), and it leaves the list.
    // The routine's guarded publish carries it: an upload is not "other unpublished work".
    const status = (await h.call("GET", "/api/triage/plan/draft/triage-status", undefined, { triage: true })).json;
    expect(status.otherUnpublished).toBe(0);
    expect((await h.call("POST", "/api/triage/plan/publish", { triage_since: status.generation }, { triage: true })).status).toBe(200);
    expect((await h.call("GET", "/api/state", undefined, ALEX)).json.photo_uploads).toEqual([]);
  });

  it("an upload does not hide an ordinary draft edit from the guard", async () => {
    const name = await sendPhoto(webp(1));
    expect((await h.call("PUT", `/api/plan/images/${ITEM}`, { data: record(name, h.id("Blair")) }, BLAIR)).status).toBeLessThan(300);
    const first = fixture.items.restaurants.rows[0];
    expect((await h.call("PUT", `/api/plan/items/${first.id}`, { kind: "restaurant", data: { ...first, name_en: "Renamed" } }, ALEX)).status).toBe(200);
    const status = (await h.call("GET", "/api/triage/plan/draft/triage-status", undefined, { triage: true })).json;
    expect(status.otherUnpublished).toBe(1);
    expect((await h.call("POST", "/api/triage/plan/publish", { triage_since: status.generation }, { triage: true })).status).toBe(409);
  });

  it("refuses an upload recorded as somebody else's, and one from a follower", async () => {
    const name = await sendPhoto(webp(1));
    expect((await h.call("PUT", `/api/plan/images/${ITEM}`, { data: record(name, h.id("Alex")) }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", `/api/plan/images/${ITEM}`, { data: record(name, h.id("Mum")) }, FOLLOWER)).status).toBe(403);
    expect((await h.call("GET", "/api/state", undefined, ALEX)).json.photo_uploads).toEqual([]);
  });

  it("a stop someone typed into a day has a photo under its own id: shown at once, replaced by another, and published; the followers' plan never names it", async () => {
    const stop = "se-potluck0001";
    const put = async (fill: number, who: typeof BLAIR, name: string) => {
      const file = await sendPhoto(webp(fill), who);
      const r = await h.call("PUT", `/api/plan/images/${stop}`, { data: { ...record(file, h.id(name)), id: stop } }, who);
      expect(r.status, r.text).toBeLessThan(300);
      return file;
    };
    await put(1, BLAIR, "Blair");
    const file = await put(9, ALEX, "Alex");
    expect((await h.call("GET", "/api/state", undefined, BLAIR)).json.photo_uploads).toMatchObject([{ item_id: stop, photo: { file } }]);
    const published = await h.call("POST", "/api/plan/publish", { summary: "a photo" }, ALEX);
    expect(published.status, published.text).toBe(200);
    const plan = async (name: string) => (await h.files.get(`trips/fixture/plan/v2/${name}.json`))!.text();
    expect(JSON.parse(await plan("content")).images[stop]).toMatchObject({ file });
    expect(await plan("family")).not.toContain(file);
    // Any other id that is no row of the plan still stops a publish.
    expect((await h.call("PUT", "/api/plan/images/no-such-place", { data: { ...record(file, h.id("Alex")), id: "no-such-place" } }, ALEX)).status).toBeLessThan(300);
    expect((await h.call("POST", "/api/plan/publish", { summary: "stray" }, ALEX)).status).toBe(422);
  });
});

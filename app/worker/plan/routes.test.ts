/**
 * The plan's write routes, check and publish (roadmap 3.2). The done-when in miniature is the last describe: the fixture plan seeded
 * through the API, published as version 1, an edit that only reaches readers when version 2 is published, and everything that reads the
 * plan (the files, the private part, the family file, the target catalogue) agreeing on the version, with no redeploy.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readPlanFolder } from "../../scripts/plan-folder";
import { FIXTURE_ROOT, readTripSettings } from "../../scripts/content-root";
import type { PlanSource } from "../../src/shared/plan/source";
import { CONTENT, createHarness, type Harness, PRIVATE } from "../test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const MUM = { as: "mum@example.com" };
const STRANGER = { as: "stranger@example.com" };
const TRIAGE = { triage: true };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  // The bucket is not reset with the databases: a version left by an earlier test would be a number already taken.
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
});

const restaurant = (): Record<string, string> => structuredClone(fixture.items.restaurants.rows[0]);
const seed = async (opts: Record<string, unknown> = ALEX) => {
  const r = await h.call("PUT", "/api/plan/source", fixture, opts);
  expect(r.status, r.text).toBe(200);
};
const count = async (sql: string) => (await h.tripDb.prepare(sql).first<{ n: number }>())!.n;
const changes = async () => (await h.tripDb.prepare("SELECT tbl, row_id, action, by_id, before, after, version FROM plan_changes ORDER BY id").all<Record<string, string | null>>()).results ?? [];
const storedFiles = async (tripId = "fixture") => (await h.files.list({ prefix: `trips/${tripId}/plan/` })).objects.map((o) => o.key).sort();
const FILE_NAMES = ["content", "pages", "private", "family", "source"];
/** The keys a version's row lists, under the trip's prefix: one publish attempt's own folder (roadmap H.8). */
const listedKeys = async (v: number) => {
  const row = await h.tripDb.prepare("SELECT files FROM plan_versions WHERE version=?").bind(v).first<{ files: string }>();
  return Object.values(JSON.parse(row!.files) as Record<string, { key: string }>).map((f) => `trips/fixture/${f.key}`).sort();
};
/** A recorded version's files: its attempt's five, and the copies at the fixed keys a Worker from before H.8 reads. */
const versionFiles = async (v: number) => [...(await listedKeys(v)), ...FILE_NAMES.map((n) => `trips/fixture/plan/v${v}/${n}.json`)].sort();

describe("the draft and the whole-plan write", () => {
  it("an owner replaces the draft, and the draft comes back as written with how far it is ahead", async () => {
    await seed();
    const draft = await h.call("GET", "/api/plan/draft", undefined, BLAIR);
    expect(draft.status).toBe(200);
    expect(draft.json.version).toBeNull();
    expect(draft.json.unpublished).toBe(1);
    expect(draft.json.source.items.restaurants.rows).toEqual(fixture.items.restaurants.rows);
    expect(draft.json.source.days.map((d: { name: string }) => d.name)).toEqual(fixture.days.map((d) => d.name));
    const log = await changes();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ tbl: "plan", row_id: "*", by_id: h.id("Alex"), version: null });
  });

  it("is for the owner (or the triage token): a traveler is refused and nothing is stored", async () => {
    const r = await h.call("PUT", "/api/plan/source", fixture, BLAIR);
    expect(r.status).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM plan_items")).toBe(0);
    expect((await h.call("PUT", "/api/triage/plan/source", fixture, TRIAGE)).status).toBe(200);
    expect((await changes())[0].by_id).toBe("triage");
  });

  it("refuses a plan the tables cannot hold, naming the row, and keeps what was there", async () => {
    await seed();
    const broken = structuredClone(fixture);
    broken.items.restaurants.rows.push({ ...broken.items.restaurants.rows[0] });
    const r = await h.call("PUT", "/api/plan/source", broken, ALEX);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("is also at");
    expect(await count("SELECT COUNT(*) AS n FROM plan_items")).toBe(fixture.items.restaurants.rows.length + fixture.items.hotels.rows.length + fixture.items.experiences.rows.length + fixture.items.destinations.rows.length + fixture.items.transport.rows.length + fixture.items.shopping.rows.length + fixture.items.places.rows.length);
  });
});

describe("a write is checked by the schema before anything is stored", () => {
  beforeEach(() => seed());

  it("a traveler's valid item write is stored, and logged with the row before and after", async () => {
    const row: Record<string, string> = { ...restaurant(), name_en: "Renamed Fish Shack" };
    const r = await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: row }, BLAIR);
    expect(r.status, r.text).toBe(200);
    expect(r.json.changed).toBe(true);
    const stored = await h.tripDb.prepare("SELECT data, updated_by_id FROM plan_items WHERE id=?").bind(row.id).first<{ data: string; updated_by_id: string }>();
    expect(JSON.parse(stored!.data).name_en).toBe("Renamed Fish Shack");
    expect(stored!.updated_by_id).toBe(h.id("Blair"));
    const log = (await changes()).filter((l) => l.tbl === "plan_items");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ row_id: row.id, action: "change", by_id: h.id("Blair"), version: null });
    expect(JSON.parse(log[0].before!).data.name_en).toBe(restaurant().name_en);
    expect(JSON.parse(log[0].after!).data.name_en).toBe("Renamed Fish Shack");
  });

  it("a write that changes nothing writes nothing", async () => {
    const before = await changes();
    const r = await h.call("PUT", `/api/plan/items/${restaurant().id}`, { kind: "restaurant", data: restaurant() }, BLAIR);
    expect(r.json.changed).toBe(false);
    expect(await changes()).toEqual(before);
  });

  it.each([
    ["a bad date", (row: Record<string, string>) => ({ ...row, date: "2027-13-45" }), "date:"],
    ["an unknown key", (row: Record<string, string>) => ({ ...row, nmae: "typo" }), "nmae: isn't in the schema"],
    ["a rejection with no reason", (row: Record<string, string>) => ({ ...row, status: "rejected", reason: "" }), "rejected rows need a reason"],
    ["an id that is not the address's", (row: Record<string, string>) => ({ ...row, id: "someone-else" }), 'id: must be "'],
    ["a flag where text goes", (row: Record<string, string>) => ({ ...row, lat: true as unknown as string }), "lat: must be text or a finite number"],
  ])("refuses %s, names the field and stores nothing", async (_n, make, message) => {
    const row = restaurant();
    const before = await changes();
    const r = await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: make(row) }, BLAIR);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain(message);
    expect(await changes()).toEqual(before);
    expect(JSON.parse((await h.tripDb.prepare("SELECT data FROM plan_items WHERE id=?").bind(row.id).first<{ data: string }>())!.data)).toEqual(row);
  });

  it("takes a finite number for a text field and stores the text a CSV would hold", async () => {
    const row = { ...restaurant(), id: "numeric-fields" };
    const r = await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: { ...row, lat: -37.8, lng: 144.95 } }, BLAIR);
    expect(r.status).toBe(201);
    const stored = JSON.parse((await h.tripDb.prepare("SELECT data FROM plan_items WHERE id=?").bind(row.id).first<{ data: string }>())!.data);
    expect(stored).toMatchObject({ lat: "-37.8", lng: "144.95" });
  });

  it("an item's kind cannot change", async () => {
    const row = restaurant();
    const r = await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "shop", data: row }, BLAIR);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("kind cannot change");
    expect((await h.tripDb.prepare("SELECT kind FROM plan_items WHERE id=?").bind(row.id).first<{ kind: string }>())!.kind).toBe("restaurant");
  });

  it("a decided-against option is rejected with a reason, not deleted", async () => {
    const row: Record<string, string> = { ...restaurant(), status: "rejected", reason: "Closed on our day", decided_on: "2026-11-27" };
    const r = await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: row }, BLAIR);
    expect(r.status, r.text).toBe(200);
    expect((await h.tripDb.prepare("SELECT status FROM plan_items WHERE id=?").bind(row.id).first<{ status: string }>())!.status).toBe("rejected");
  });

  it("a new item goes to the end of its kind, and the order can be set", async () => {
    const row: Record<string, string> = { ...restaurant(), id: "ht-new-place", name_en: "A New Place", status: "suggested" };
    const added = await h.call("PUT", "/api/plan/items/ht-new-place", { kind: "restaurant", data: row }, BLAIR);
    expect(added.status, added.text).toBe(201);
    const ids = ((await h.call("GET", "/api/plan/draft", undefined, BLAIR)).json.source.items.restaurants.rows as { id: string }[]).map((r) => r.id);
    expect(ids.at(-1)).toBe("ht-new-place");
    const reversed = [...ids].reverse();
    expect((await h.call("PUT", "/api/plan/order/restaurants", { ids: reversed }, BLAIR)).json.changed).toBe(true);
    expect(((await h.call("GET", "/api/plan/draft", undefined, BLAIR)).json.source.items.restaurants.rows as { id: string }[]).map((r) => r.id)).toEqual(reversed);
    const short = await h.call("PUT", "/api/plan/order/restaurants", { ids: ids.slice(1) }, BLAIR);
    expect(short.status).toBe(400);
    expect(short.json.error).toContain("missing from the list");
  });

  it("days: the front matter is checked, the date is the address, stops cannot carry unknown keys", async () => {
    const day = fixture.days[0];
    const date = day.name.slice(0, 10);
    const ok = await h.call("PUT", `/api/plan/days/${date}`, { data: { ...day.data, title: "A new title" }, body: day.body }, BLAIR);
    expect(ok.status, ok.text).toBe(200);
    const wrongDate = await h.call("PUT", `/api/plan/days/${date}`, { data: { ...day.data, date: "2027-02-13" }, body: day.body }, BLAIR);
    expect(wrongDate.status).toBe(400);
    expect(wrongDate.json.error).toContain("date:");
    const stops = [...((day.data.stops as unknown[]) ?? []), { title: "Extra", colour: "red" }];
    const unknown = await h.call("PUT", `/api/plan/days/${date}`, { data: { ...day.data, stops }, body: day.body }, BLAIR);
    expect(unknown.status).toBe(400);
    expect(unknown.json.error).toContain("colour: isn't in the schema");
  });

  it("pages: only a path the builder can route, only the front matter it reads", async () => {
    const good = await h.call("PUT", "/api/plan/pages/logistics/new-guide.md", { data: { title: "A guide" }, body: "# A guide\n\nSome text.\n" }, BLAIR);
    expect(good.status, good.text).toBe(201);
    expect((await h.call("PUT", "/api/plan/pages/elsewhere/guide.md", { data: {}, body: "x" }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/plan/pages/trip/../private/x.md", { data: {}, body: "x" }, BLAIR)).status).toBe(400);
    const keys = await h.call("PUT", "/api/plan/pages/logistics/new-guide.md", { data: { title: "A guide", colour: "red" }, body: "x" }, BLAIR);
    expect(keys.status).toBe(400);
    expect(keys.json.error).toContain("colour: isn't read by the builder");
  });

  it("a budget row is added by POST, with its counter returned, and deleted by it", async () => {
    const added = await h.call("POST", "/api/plan/budget", { data: { category: "Food", item: "Extra lunch", est_local: "40" } }, BLAIR);
    expect(added.status, added.text).toBe(201);
    expect(added.json.id).toMatch(/^\d+$/);
    expect((await changes()).at(-1)).toMatchObject({ tbl: "plan_budget_rows", row_id: added.json.id, action: "add" });
    expect((await h.call("DELETE", `/api/plan/budget/${added.json.id}`, undefined, BLAIR)).status).toBe(200);
    expect((await changes()).at(-1)).toMatchObject({ action: "remove" });
  });

  it("a retired fact's pattern may hold slashes and spaces in the address", async () => {
    const pattern = "/Wed 27 – Fri 29 Jan/";
    const r = await h.call("PUT", `/api/plan/retired-facts/${encodeURIComponent(pattern)}`, { data: { pattern, reason: "Old dates" } }, BLAIR);
    expect(r.status, r.text).toBe(201);
    expect(await count(`SELECT COUNT(*) AS n FROM plan_retired_facts WHERE pattern='${pattern}'`)).toBe(1);
  });
});

describe("what is never deleted", () => {
  beforeEach(() => seed());

  it("has no delete route for a row with a status, and the row stays", async () => {
    const id = restaurant().id;
    const r = await h.call("DELETE", `/api/plan/items/${id}`, undefined, BLAIR);
    expect(r.status).toBe(405);
    expect(r.json.error).toContain("rejected");
    expect(await count(`SELECT COUNT(*) AS n FROM plan_items WHERE id='${id}'`)).toBe(1);
    const task = fixture.prepTasks.rows[0].id;
    expect((await h.call("DELETE", `/api/plan/prep-tasks/${task}`, undefined, BLAIR)).status).toBe(404);
    expect((await h.call("DELETE", `/api/plan/prep-tips/${fixture.prepTips.rows[0].id}`, undefined, BLAIR)).status).toBe(404);
    expect(await count(`SELECT COUNT(*) AS n FROM plan_prep_tasks WHERE id='${task}'`)).toBe(1);
  });

  it("lets a place go, and logs it", async () => {
    const place = fixture.items.places.rows[0].id;
    expect((await h.call("DELETE", `/api/plan/items/${place}`, undefined, BLAIR)).status).toBe(200);
    expect(await count(`SELECT COUNT(*) AS n FROM plan_items WHERE id='${place}'`)).toBe(0);
    expect((await changes()).at(-1)).toMatchObject({ tbl: "plan_items", row_id: place, action: "remove" });
    expect((await h.call("DELETE", `/api/plan/items/${place}`, undefined, BLAIR)).status).toBe(404);
  });

  it("keeps a place once it was rejected: that is a decision (#131)", async () => {
    const place = fixture.items.places.rows[0].id;
    await h.tripDb.prepare("UPDATE plan_items SET data=json_set(data,'$.status','rejected','$.reason','The event was dropped') WHERE id=?").bind(place).run();
    const r = await h.call("DELETE", `/api/plan/items/${place}`, undefined, BLAIR);
    expect(r.status).toBe(405);
    expect(await count(`SELECT COUNT(*) AS n FROM plan_items WHERE id='${place}'`)).toBe(1);
  });
});

describe("the order of photo records, aliases and retired facts (roadmap 3.14)", () => {
  const photo = (id: string): Record<string, string> => ({ id, file: "aaaaaaaaaaaa", permission: "unresolved", evidence: "waiting for the owner", checked_on: "2026-11-24" });
  const withLists: PlanSource = {
    ...fixture,
    images: { ...fixture.images, present: true, rows: [photo("si-coast-tour"), photo("lx-fish-grill"), photo("ht-new-place")] },
    aliases: { ...fixture.aliases, present: true, rows: [{ id: "si-coast-tour", alias: "Coast tour" }, { id: "si-coast-tour", alias: "The long/short way" }, { id: "lx-fish-grill", alias: "Fish place" }] },
    retiredFacts: { ...fixture.retiredFacts, present: true, rows: [{ pattern: "A/B", reason: "one" }, { pattern: "C D", reason: "two" }, { pattern: "E", reason: "three" }] },
  };
  const order = async (sql: string) => ((await h.tripDb.prepare(sql).all<Record<string, string>>()).results ?? []).map((r) => Object.values(r).join("/"));
  const IMAGES = "SELECT item_id FROM plan_images ORDER BY position";
  const ALIASES = "SELECT item_id, alias FROM plan_aliases ORDER BY position";
  const FACTS = "SELECT pattern FROM plan_retired_facts ORDER BY position";
  beforeEach(async () => {
    await seed();
    h.env.PHOTO_RULE = "credited"; // withLists holds credited photos: the whole-plan door takes them only under this setting
    expect((await h.call("PUT", "/api/plan/source", withLists, ALEX)).status).toBe(200);
  });

  it("each can be put in another order, and the draft reads back in it", async () => {
    const before = (await changes()).length;
    const photos = (await order(IMAGES)).reverse();
    const aliasIds = (await order(ALIASES)).reverse();
    const facts = (await order(FACTS)).reverse();
    expect(aliasIds).toContain("si-coast-tour/The long/short way");
    for (const [name, ids] of [["images", photos], ["aliases", aliasIds], ["retired-facts", facts]] as const) {
      const r = await h.call("PUT", `/api/plan/order/${name}`, { ids }, BLAIR);
      expect(r.status, r.text).toBe(200);
      expect(r.json.changed).toBe(true);
    }
    expect(await order(IMAGES)).toEqual(photos);
    expect(await order(ALIASES)).toEqual(aliasIds);
    expect(await order(FACTS)).toEqual(facts);
    const draft = (await h.call("GET", "/api/plan/draft", undefined, BLAIR)).json.source;
    expect(draft.images.rows.map((r: { id: string }) => r.id)).toEqual(photos);
    expect(draft.retiredFacts.rows.map((r: { pattern: string }) => r.pattern)).toEqual(facts);
    // One change-log row each, the same shape as an item kind's order.
    const log = (await changes()).slice(before);
    expect(log.map((c) => [c.tbl, c.row_id, c.action])).toEqual([["plan_images", "order", "change"], ["plan_aliases", "order", "change"], ["plan_retired_facts", "order", "change"]]);
    expect(JSON.parse(log[1].after as string)).toEqual(aliasIds);
  });

  it("the same rules as the others: every id once, none unknown, nothing changed when the order is the same", async () => {
    const ids = await order(FACTS);
    expect((await h.call("PUT", "/api/plan/order/retired-facts", { ids }, BLAIR)).json.changed).toBe(false);
    const short = await h.call("PUT", "/api/plan/order/retired-facts", { ids: ids.slice(1) }, BLAIR);
    expect(short.status).toBe(400);
    expect(short.json.error).toContain("missing from the list");
    const twice = await h.call("PUT", "/api/plan/order/aliases", { ids: [...(await order(ALIASES)).slice(1), "si-coast-tour/Nope"] }, BLAIR);
    expect(twice.status).toBe(400);
    expect(twice.json.error).toContain("not in aliases");
    expect((await h.call("PUT", "/api/plan/order/images", { ids: ["lx-fish-grill"] }, MUM)).status).toBe(403);
    expect((await h.call("PUT", "/api/plan/order/nothing", { ids: [] }, BLAIR)).status).toBe(404);
    expect((await h.call("PUT", "/api/plan/order/constructor", { ids: [] }, BLAIR)).status).toBe(404);
  });
});

describe("who may reach the plan routes", () => {
  const ROUTES: [string, string, unknown?][] = [
    ["GET", "/api/plan/draft"],
    ["PUT", "/api/plan/source", {}],
    ["PUT", "/api/plan/items/lx-fish-grill", { kind: "restaurant", data: {} }],
    ["POST", "/api/plan/budget", { data: {} }],
    ["PUT", "/api/plan/order/restaurants", { ids: [] }],
    ["POST", "/api/plan/check", {}],
    ["POST", "/api/plan/publish", {}],
    ["GET", "/api/plan/versions"],
  ];
  beforeEach(() => seed());

  it("refuses a follower and a signed-in stranger on every route, and shows them nothing", async () => {
    for (const who of [MUM, STRANGER]) {
      for (const [m, p, body] of ROUTES) {
        const r = await h.call(m, p, body, who);
        expect(r.status, `${who.as} ${m} ${p}`).toBe(403);
        expect(r.text, `${m} ${p}`).not.toContain("Fish Shack");
      }
    }
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(0);
  });

  it("refuses a request with no sign-in and no token", async () => {
    expect((await h.call("GET", "/api/plan/draft", undefined, { headers: { "x-dev-user": "nobody@example.com" } })).status).toBe(401);
    expect((await h.call("GET", "/api/triage/plan/draft")).status).toBe(401);
  });

  it("lets the triage token reach the same handlers, and records the writer as `triage`", async () => {
    expect((await h.call("GET", "/api/triage/plan/draft", undefined, TRIAGE)).status).toBe(200);
    const row: Record<string, string> = { ...restaurant(), name_en: "Changed by triage" };
    const r = await h.call("PUT", `/api/triage/plan/items/${row.id}`, { kind: "restaurant", data: row }, TRIAGE);
    expect(r.status, r.text).toBe(200);
    expect((await h.tripDb.prepare("SELECT updated_by_id FROM plan_items WHERE id=?").bind(row.id).first<{ updated_by_id: string }>())!.updated_by_id).toBe("triage");
    expect((await changes()).at(-1)!.by_id).toBe("triage");
    const bad = await h.call("PUT", `/api/triage/plan/items/${row.id}`, { kind: "restaurant", data: { ...row, nmae: "x" } }, TRIAGE);
    expect(bad.status).toBe(400);
    const published = await h.call("POST", "/api/triage/plan/publish", { summary: "From triage" }, TRIAGE);
    expect(published.status, published.text).toBe(200);
    const versions = await h.call("GET", "/api/plan/versions", undefined, BLAIR);
    expect(versions.json.versions[0]).toMatchObject({ version: 1, by: "triage", summary: "From triage" });
  });
});

describe("check and publish", () => {
  beforeEach(() => seed());

  it("check reports without saving anything", async () => {
    const r = await h.call("POST", "/api/plan/check", {}, BLAIR);
    expect(r.json).toMatchObject({ ok: true, errors: [] });
    expect(r.json.counts.days).toBe(fixture.days.length);
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(0);
    expect(await storedFiles()).toEqual([]);
  });

  it("a cross-check failure lists the error and stores nothing", async () => {
    const day = fixture.days[0];
    const stops = [...((day.data.stops as unknown[]) ?? []), { time: "21:00", title: "A stop on nothing", ref: "no-such-id" }];
    expect((await h.call("PUT", `/api/plan/days/${day.name.slice(0, 10)}`, { data: { ...day.data, stops }, body: day.body }, BLAIR)).status).toBe(200);
    const check = await h.call("POST", "/api/plan/check", {}, BLAIR);
    expect(check.json.ok).toBe(false);
    const r = await h.call("POST", "/api/plan/publish", { summary: "Should not happen" }, BLAIR);
    expect(r.status).toBe(422);
    expect(r.json.errors.join("\n")).toContain('refs unknown id "no-such-id"');
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(0);
    expect(await storedFiles()).toEqual([]);
    expect((await changes()).every((l) => l.version === null)).toBe(true);
  });

  it("a date check that reads rows and prose together blocks a publish too", async () => {
    const row: Record<string, string> = { ...restaurant(), date: "2027-02-13" }; // outside every city's stay
    expect((await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: row }, BLAIR)).status, "the write alone is fine").toBe(200);
    const r = await h.call("POST", "/api/plan/publish", {}, BLAIR);
    expect(r.status).toBe(422);
    expect(r.json.errors.join("\n")).toMatch(/outside|has date|2027-02-13/);
  });

  it("/api/state says when the current version was published, so an open page can tell its copy is older", async () => {
    expect((await h.call("GET", "/api/state", undefined, BLAIR)).json.plan_published_at, "nothing published yet").toBeNull();
    expect((await h.call("PUT", `/api/plan/items/${restaurant().id}`, { kind: "restaurant", data: { ...restaurant(), name_en: "Fresh" } }, BLAIR)).status).toBe(200);
    expect((await h.call("POST", "/api/plan/publish", { summary: "v1" }, BLAIR)).status).toBe(200);
    const row = await h.tripDb.prepare("SELECT published_at FROM plan_versions WHERE version=1").first<{ published_at: string }>();
    expect((await h.call("GET", "/api/state", undefined, ALEX)).json.plan_published_at).toBe(row!.published_at);
  });

  it("stores the four files under the trip's prefix, then the version, and stamps the changes", async () => {
    const edit = await h.call("PUT", `/api/plan/items/${restaurant().id}`, { kind: "restaurant", data: { ...restaurant(), name_en: "Stamped" } }, BLAIR);
    expect(edit.status).toBe(200);
    const r = await h.call("POST", "/api/plan/publish", { summary: "First version" }, BLAIR);
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ version: 1, changes: 2 });
    expect(await storedFiles()).toEqual(await versionFiles(1));
    const keys = await listedKeys(1);
    expect(keys).not.toHaveLength(0);
    for (const k of keys) expect(k).toMatch(/^trips\/fixture\/plan\/v1\/a-[0-9a-f-]{36}\/(content|pages|private|family|source)\.json$/);
    const row = await h.tripDb.prepare("SELECT * FROM plan_versions").first<Record<string, string | number>>();
    expect(row).toMatchObject({ version: 1, published_by_id: h.id("Blair"), summary: "First version" });
    expect(Object.keys(JSON.parse(row!.files as string)).sort()).toEqual(["content", "family", "pages", "private", "source"]);
    expect(JSON.parse(row!.counts as string).days).toBe(fixture.days.length);
    expect((await changes()).map((l) => l.version)).toEqual(["1", "1"].map(Number));
    expect((await h.call("GET", "/api/plan/draft", undefined, BLAIR)).json).toMatchObject({ version: 1, unpublished: 0 });
  });

  it("refuses a second publish with nothing new, and says so", async () => {
    expect((await h.call("POST", "/api/plan/publish", {}, BLAIR)).status).toBe(200);
    const again = await h.call("POST", "/api/plan/publish", {}, BLAIR);
    expect(again.status).toBe(409);
    expect(again.json.error).toContain("Nothing to publish");
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(1);
  });

  it("answers 503 when file storage is not bound, and stores nothing", async () => {
    const files = h.env.FILES;
    h.env.FILES = undefined;
    try {
      const r = await h.call("POST", "/api/plan/publish", {}, BLAIR);
      expect(r.status).toBe(503);
    } finally {
      h.env.FILES = files;
    }
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(0);
  });

  it("two publishes at once get distinct numbers or one is refused: never two files for one number", async () => {
    const [a, b] = await Promise.all([h.call("POST", "/api/plan/publish", {}, BLAIR), h.call("POST", "/api/plan/publish", {}, ALEX)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(1);
    expect(await storedFiles()).toEqual(await versionFiles(1));
  });

  it("a failure while recording leaves no version row, and no file a row could point at", async () => {
    h.failD1(/INSERT INTO plan_versions/);
    await expect(h.call("POST", "/api/plan/publish", {}, BLAIR)).resolves.toMatchObject({ status: 500 });
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(0);
    // The attempt's files were its own (roadmap H.8) and no row lists them: removed.
    expect(await storedFiles()).toEqual([]);
    expect((await changes()).every((l) => l.version === null), "the changes are not stamped").toBe(true);
    // The failed publish's lease says it is over, so the retry goes at once (worker/plan/publish-retry.test.ts has the rest).
    expect((await h.call("POST", "/api/plan/publish", {}, BLAIR)).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(1);
  });
});

describe("a stale base is a 409 with the current row", () => {
  beforeEach(() => seed());

  it("refuses an edit made from an out-of-date read", async () => {
    const id = restaurant().id;
    const read = (await h.call("GET", "/api/plan/draft", undefined, BLAIR)).json;
    expect(read.source.items.restaurants.rows.some((r: { id: string }) => r.id === id)).toBe(true);
    const base = (await h.tripDb.prepare("SELECT updated_at FROM plan_items WHERE id=?").bind(id).first<{ updated_at: string }>())!.updated_at;
    expect((await h.call("PUT", `/api/plan/items/${id}`, { kind: "restaurant", data: { ...restaurant(), name_en: "First" }, base }, BLAIR)).status).toBe(200);
    const stale = await h.call("PUT", `/api/plan/items/${id}`, { kind: "restaurant", data: { ...restaurant(), name_en: "Second" }, base }, ALEX);
    expect(stale.status).toBe(409);
    expect(stale.json.current.data.name_en).toBe("First");
    expect(JSON.parse((await h.tripDb.prepare("SELECT data FROM plan_items WHERE id=?").bind(id).first<{ data: string }>())!.data).name_en).toBe("First");
  });
});

describe("the done-when: published versions are what people read, with no redeploy", () => {
  const get = (path: string, who: Record<string, unknown>, host?: string) => h.call("GET", path, undefined, { ...who, ...(host ? { host } : {}) });
  const nameOf = (content: { restaurants: { id: string; name_en: string }[] }, id: string) => content.restaurants.find((r) => r.id === id)?.name_en;

  it("serves version 1, keeps serving it through an edit, and serves version 2 everywhere once it is published", async () => {
    const id = restaurant().id;
    const original = restaurant().name_en;
    await seed();

    // No published version: the deployment's files, as ever.
    expect((await get("/content/content.json", BLAIR)).json).toEqual(CONTENT);

    expect((await h.call("POST", "/api/plan/publish", { summary: "v1" }, ALEX)).json.version).toBe(1);
    const v1 = await get("/content/content.json", BLAIR);
    expect(v1.status).toBe(200);
    expect(nameOf(v1.json, id)).toBe(original);
    expect(v1.headers.get("x-plan-version")).toBe("1");
    expect(v1.headers.get("cache-control")).toBe("private, no-cache");
    const etag = v1.headers.get("etag")!;
    expect(etag).toBeTruthy();
    // A reader who holds it revalidates for nothing.
    const held = await h.call("GET", "/content/content.json", undefined, { ...BLAIR, headers: { "if-none-match": etag } });
    expect(held.status).toBe(304);

    // The traveler's part comes from the same version.
    const priv1 = await get("/api/plan/private", BLAIR);
    expect(priv1.status).toBe(200);
    expect(priv1.json.generatedAt).toBe(v1.json.generatedAt);
    expect(priv1.json).not.toEqual(PRIVATE);

    // The target catalogue is version 1's: a new item's id is unknown until it is published.
    const added: Record<string, string> = { ...restaurant(), id: "ht-brand-new", name_en: "Brand New", status: "suggested" };
    expect((await h.call("PUT", `/api/plan/items/${added.id}`, { kind: "restaurant", data: added }, BLAIR)).status).toBe(201);
    expect((await h.call("PUT", `/api/plan/items/${id}`, { kind: "restaurant", data: { ...restaurant(), name_en: "Renamed In V2" } }, BLAIR)).status).toBe(200);
    expect((await h.call("POST", "/api/comments", { target_id: added.id, body: "Looks good" }, BLAIR)).status).toBe(400);
    expect(nameOf((await get("/content/content.json", BLAIR)).json, id), "an edit is not published").toBe(original);

    // Version 2.
    const v2 = (await h.call("POST", "/api/plan/publish", { summary: "v2" }, ALEX)).json;
    expect(v2.version).toBe(2);
    const content2 = await get("/content/content.json", BLAIR);
    expect(nameOf(content2.json, id)).toBe("Renamed In V2");
    expect(content2.headers.get("etag")).not.toBe(etag);
    expect(content2.json.generatedAt).not.toBe(v1.json.generatedAt);
    expect((await get("/api/plan/private", BLAIR)).json.generatedAt).toBe(content2.json.generatedAt);
    expect(content2.json.generatedAt).toBe((await get("/content/pages.json", BLAIR)).json && content2.json.generatedAt);
    // The follower's family file is version 2's too, never the full plan or the draft.
    const family = await get("/content/content.json", MUM);
    expect(family.status).toBe(200);
    expect(family.json.generatedAt).toBe(content2.json.generatedAt);
    expect(JSON.stringify(family.json)).toContain("Renamed In V2");
    expect(family.text).not.toContain("est_local_night");
    expect((await get("/content/pages.json", MUM)).json).toEqual([]);
    // The catalogue: the new id is a known target, with no deploy.
    expect((await h.call("POST", "/api/comments", { target_id: added.id, body: "Looks good" }, BLAIR)).status).toBe(201);

    // private.json is never a file, to anyone, and no other spelling reaches the deployment's own copy.
    for (const path of ["/content/private.json", "/content/es-MX/private.json"]) {
      expect((await get(path, BLAIR)).status, path).toBe(404);
      expect((await get(path, MUM)).status, path).toBe(404);
    }
    for (const path of ["/content/CONTENT.json", "/content/es-MX/other.json", "/content/other.json"]) expect((await get(path, BLAIR)).status, path).toBe(404);
    // A translation belongs to the deployment's plan: a published trip is served the English file at the Spanish address.
    expect((await get("/content/es-MX/content.json", BLAIR)).json.generatedAt).toBe(content2.json.generatedAt);
    expect((await get("/api/plan/private?lang=es-MX", BLAIR)).json.translated).toBeUndefined();

    expect((await get("/api/plan/versions", BLAIR)).json.versions.map((v: { version: number; by: string }) => [v.version, v.by])).toEqual([[2, "Alex"], [1, "Alex"]]);
  });

  it("never serves another plan when the published file cannot be read", async () => {
    await seed();
    await h.call("POST", "/api/plan/publish", {}, ALEX);
    for (const k of (await listedKeys(1)).filter((x) => /\/(content|family)\.json$/.test(x))) await h.files.delete(k);
    const r = await get("/content/content.json", BLAIR);
    expect(r.status).toBe(503);
    expect(r.text).not.toContain("h-1");
    expect((await get("/content/content.json", MUM)).status).toBe(503);
  });

  it("a trip with no published version keeps the deployment's files, whatever another trip publishes", async () => {
    await h.addTrip("trip-b", "b.trip.test", readTripSettings());
    await seed();
    await h.call("POST", "/api/plan/publish", {}, ALEX);
    expect((await get("/content/content.json", BLAIR)).json).not.toEqual(CONTENT);
    const b = await get("/content/content.json", BLAIR, "b.trip.test");
    expect(b.json).toEqual(CONTENT);
    expect((await get("/api/plan/private", BLAIR, "b.trip.test")).json).toEqual(PRIVATE);
    // Trip B's own plan, published, is its own: A's files are not visible there.
    expect((await h.call("PUT", "/api/plan/source", fixture, { ...ALEX, host: "b.trip.test" })).status).toBe(200);
    expect((await h.call("POST", "/api/plan/publish", {}, { ...ALEX, host: "b.trip.test" })).json.version).toBe(1);
    expect(await storedFiles("trip-b")).toHaveLength(10);
    expect(await storedFiles("fixture")).toEqual(await versionFiles(1));
    expect((await get("/content/content.json", BLAIR, "b.trip.test")).headers.get("x-plan-version")).toBe("1");
  });
});

describe("a draft row linked to the shared catalogue (roadmap 3.5)", () => {
  const PLACE = { kind: "restaurant", name_en: "Catalogue Quay Kitchen", lat: 38.5988, lng: -8.2988 };

  it("is published with the catalogue's name, and a link to a place that is not there refuses the publish", async () => {
    await seed();
    const made = await h.call("POST", "/api/catalogue/places", PLACE, ALEX);
    expect(made.status, made.text).toBe(201);
    const row = restaurant();
    const linked = await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: { ...row, catalog_id: made.json.place.id } }, BLAIR);
    expect(linked.status, linked.text).toBe(200);
    expect((await h.call("POST", "/api/plan/publish", {}, BLAIR)).status).toBe(200);
    const content = await h.call("GET", "/content/content.json", undefined, BLAIR);
    expect(content.json.restaurants.find((r: { id: string }) => r.id === row.id).name_en).toBe(PLACE.name_en);

    const gone = await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: { ...row, catalog_id: "cp-0000000000" } }, BLAIR);
    expect(gone.status, gone.text).toBe(200);
    const check = await h.call("POST", "/api/plan/check", {}, BLAIR);
    expect(check.json.ok).toBe(false);
    expect(check.json.errors.join("\n")).toContain("cp-0000000000");
    expect((await h.call("POST", "/api/plan/publish", {}, BLAIR)).status).toBe(422);
  });
});

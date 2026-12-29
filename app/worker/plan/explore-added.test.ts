/**
 * An Explore option added by hand reaches every traveler at once, before any publish (worker/plan/explore-added.ts): /api/state serves
 * the draft row beside the published plan. Nothing else of the draft leaves it, a draft that fails its checks is no obstacle, a follower
 * gets nothing new, and the routine fills the row in afterwards and says so, which clears the "details coming" mark.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readPlanFolder } from "../../scripts/plan-folder";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import type { ExploreAdded } from "../../src/shared/explore-added";
import type { PlanSource } from "../../src/shared/plan/source";
import { createHarness, type Harness } from "../test-harness";
import { exploreAddedState } from "./explore-added";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const MUM = { as: "mum@example.com" };
const TRIAGE = { triage: true };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
  const seeded = await h.call("PUT", "/api/plan/source", fixture, ALEX);
  expect(seeded.status, seeded.text).toBe(200);
  const published = await h.call("POST", "/api/plan/publish", {}, ALEX);
  expect(published.status, published.text).toBe(200);
});

const city = fixture.items.destinations.rows[0].id.replace(/^dest-/, "");
const noodles = (over: Record<string, string> = {}) => ({ id: "corner-noodles", status: "suggested", city, name_en: "Corner Noodles", tier: "local", lat: "41.4037", lng: "2.1745", source_type: "idea", source_url: "https://maps.app.goo.gl/abc", ...over });
const add = (id = "corner-noodles", data: Record<string, string> = noodles({ id }), key = `key-${id}`, kind = "restaurant") =>
  h.call("PUT", `/api/plan/items/${id}`, { kind, quick_add: true, data: { ...data, suggested_by: h.id("Blair") } }, { ...BLAIR, headers: { "x-idempotency-key": key } });
const addedFor = async (who = ALEX) => ((await h.call("GET", "/api/state", undefined, who)).json.explore_added ?? []) as ExploreAdded[];
const versions = async () => (await h.tripDb.prepare("SELECT COUNT(*) AS n FROM plan_versions").first<{ n: number }>())!.n;
const publishedIds = async (who = ALEX) => ((await h.call("GET", "/content/content.json", undefined, who)).json.restaurants as { id: string; name_en: string }[]).map((r) => r.id);
interface Status {
  generation: string;
  quickAdds: string[];
  quickAddChanges: Record<string, number>;
  unpublishedQuickAdds: number;
  otherUnpublished: number;
}
const triageStatus = async () => (await h.call("GET", "/api/triage/plan/draft/triage-status", undefined, TRIAGE)).json as Status;
const revisionOf = async (id: string) => (await h.tripDb.prepare("SELECT revision FROM plan_items WHERE id=?").bind(id).first<{ revision: number }>())!.revision;
/** The routine's word on one option: by default as a run that read the status and the row just now would send it. */
const filled = async (id: string, over: { change?: number; revision?: number } = {}) =>
  h.call("POST", "/api/triage/plan/quick-adds/filled", { items: [{ id, change: over.change ?? (await triageStatus()).quickAddChanges[id] ?? 1, revision: over.revision ?? (await revisionOf(id)) }] }, TRIAGE);
const fillIn = (id: string, more: Record<string, string>) => h.call("PUT", `/api/triage/plan/items/${id}`, { kind: "restaurant", data: noodles({ id, ...more, suggested_by: h.id("Blair") }) }, TRIAGE);

describe("a hand-added Explore option is shown at once", () => {
  it("is served to another traveler without a publish, as the schema reads the row, marked as waiting for its details", async () => {
    expect((await add()).status).toBe(201);
    expect(await versions()).toBe(1);
    expect(await publishedIds()).not.toContain("corner-noodles");
    const list = await addedFor(ALEX);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "corner-noodles", kind: "restaurant", details_coming: true, item: { id: "corner-noodles", name_en: "Corner Noodles", status: "suggested", city, tier: "local", lat: 41.4037, lng: 2.1745, suggested_by: h.id("Blair") } });
  });

  it("without coordinates it is served all the same, with none", async () => {
    expect((await add("no-pin-cafe", { id: "no-pin-cafe", status: "suggested", city, name_en: "No Pin Cafe", tier: "local" })).status).toBe(201);
    const [entry] = await addedFor();
    expect(entry.item).toMatchObject({ id: "no-pin-cafe" });
    expect(entry.item?.lat).toBeUndefined();
  });

  it("a hotel, an experience and a shop are served under their own kinds", async () => {
    expect((await add("new-inn", { id: "new-inn", status: "suggested", city, name_en: "New Inn" }, undefined, "hotel")).status).toBe(201);
    expect((await add("new-walk", { id: "new-walk", status: "suggested", city, name_en: "New Walk", kind: "activity" }, undefined, "experience")).status).toBe(201);
    expect((await add("new-market", { id: "new-market", status: "suggested", city, name_en: "New Market", kind: "market" }, undefined, "shop")).status).toBe(201);
    expect((await addedFor()).map((e) => [e.id, e.kind])).toEqual([
      ["new-inn", "hotel"],
      ["new-walk", "experience"],
      ["new-market", "shop"],
    ]);
  });

  it("people can react to it and discuss it before a publish lists it; an id nobody added is still unknown", async () => {
    expect((await add()).status).toBe(201);
    expect((await h.call("PUT", "/api/votes/corner-noodles", { value: 2 }, ALEX)).status).toBe(200);
    expect((await h.call("PUT", "/api/votes/never-added", { value: 2 }, ALEX)).status).toBe(400);
  });

  it("an unrelated draft edit stays in the draft: neither served nor published", async () => {
    const other = structuredClone(fixture.items.restaurants.rows[0]);
    expect((await h.call("PUT", `/api/plan/items/${other.id}`, { kind: "restaurant", data: { ...other, name_en: "Renamed In The Draft" } }, ALEX)).status).toBe(200);
    // An option the routine or Edit plan added the ordinary way is a draft edit like any other.
    expect((await h.call("PUT", "/api/plan/items/plain-add", { kind: "restaurant", data: noodles({ id: "plain-add", name_en: "Plain Add" }) }, ALEX)).status).toBe(201);
    expect((await add()).status).toBe(201);
    const list = await addedFor(BLAIR);
    expect(list.map((e) => e.id)).toEqual(["corner-noodles"]);
    expect(JSON.stringify(list)).not.toContain("Renamed In The Draft");
    const content = (await h.call("GET", "/content/content.json", undefined, BLAIR)).json.restaurants as { id: string; name_en: string }[];
    expect(content.find((r) => r.id === other.id)?.name_en).toBe(other.name_en);
    expect(content.map((r) => r.id)).not.toContain("plain-add");
    expect(await versions()).toBe(1);
  });

  it("a draft that fails its checks does not block the add or hide it", async () => {
    // A row the write path would refuse, as an old import could have left it: the whole draft now fails its checks.
    await h.tripDb.prepare("UPDATE plan_items SET status='chosen', data=json_set(data,'$.status','chosen','$.check_in','','$.check_out','') WHERE id=(SELECT id FROM plan_items WHERE kind='hotel' ORDER BY position LIMIT 1)").run();
    const check = await h.call("POST", "/api/plan/check", {}, ALEX);
    expect(check.json.ok, JSON.stringify(check.json.errors)).toBe(false);
    expect((await add()).status).toBe(201);
    expect((await addedFor()).map((e) => e.id)).toEqual(["corner-noodles"]);
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(422);
    expect((await addedFor()).map((e) => e.id)).toEqual(["corner-noodles"]);
  });

  it("a follower is served none of it: no people layer, and the plan they read is the published one", async () => {
    expect((await add()).status).toBe(201);
    expect((await h.call("GET", "/api/state", undefined, MUM)).status).toBe(403);
    const family = await h.call("GET", "/content/content.json", undefined, MUM);
    expect(family.status).toBe(200);
    expect(family.text).not.toContain("corner-noodles");
    expect((await h.call("GET", "/content/family.json", undefined, MUM)).text).not.toContain("corner-noodles");
  });

  it("sending the queued add again is answered as the first time, and it is listed once", async () => {
    const first = await add();
    const again = await add();
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.json).toEqual(first.json);
    expect(await addedFor()).toHaveLength(1);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM plan_changes WHERE row_id='corner-noodles'").first<{ n: number }>())!.n).toBe(1);
  });

  it("the adder's own edit shows at once; turned down, it leaves Explore and the routine's list, and is never deleted", async () => {
    expect((await add()).status).toBe(201);
    expect((await h.call("PUT", "/api/plan/items/corner-noodles", { kind: "restaurant", data: noodles({ name_en: "Corner Noodle Bar", suggested_by: h.id("Blair") }) }, BLAIR)).status).toBe(200);
    expect((await addedFor())[0].item?.name_en).toBe("Corner Noodle Bar");
    expect((await h.call("DELETE", "/api/plan/items/corner-noodles", undefined, BLAIR)).status).toBe(405);
    expect((await h.call("PUT", "/api/plan/items/corner-noodles", { kind: "restaurant", data: noodles({ status: "rejected", reason: "Added twice", suggested_by: h.id("Blair") }) }, BLAIR)).status).toBe(200);
    expect(await addedFor()).toEqual([]);
    expect((await triageStatus()).quickAdds).toEqual([]);
    expect((await h.call("PUT", "/api/votes/corner-noodles", { value: 2 }, ALEX)).status).toBe(400);
    expect(await h.tripDb.prepare("SELECT status FROM plan_items WHERE id='corner-noodles'").first()).toEqual({ status: "rejected" });
  });
});

describe("the routine fills a hand-added option in afterwards", () => {
  it("lists it until it says the details are filled in; the mark then clears, and a publish folds the row into the plan", async () => {
    expect((await add()).status).toBe(201);
    const status = await triageStatus();
    expect(status).toMatchObject({ quickAdds: ["corner-noodles"], unpublishedQuickAdds: 1, otherUnpublished: 0 });
    const change = status.quickAddChanges["corner-noodles"];
    expect(change).toBeGreaterThan(0);
    // The routine's own edit of the row is served too: the row is the draft's, not a copy.
    const edit = await fillIn("corner-noodles", { cuisine: "Noodles", notes: "Opening hours not found." });
    expect(edit.status).toBe(200);
    const done = await filled("corner-noodles", { change, revision: edit.json.revision });
    expect(done.status, done.text).toBe(200);
    expect(done.json).toEqual({ filled: ["corner-noodles"], stale: [], unknown: [] });
    // Saying it again changes nothing.
    expect((await filled("corner-noodles", { change, revision: edit.json.revision })).status).toBe(200);
    expect(await addedFor()).toMatchObject([{ id: "corner-noodles", details_coming: false, item: { cuisine: "Noodles", notes: "Opening hours not found." } }]);
    expect(await triageStatus()).toMatchObject({ quickAdds: [], quickAddChanges: {}, unpublishedQuickAdds: 1 });
    expect((await h.call("POST", "/api/triage/plan/publish", { triage_since: status.generation }, TRIAGE)).status).toBe(409); // the unclaimed edit above is not this run's
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
    expect(await addedFor()).toEqual([]);
    expect(await publishedIds()).toContain("corner-noodles");
  });

  it("published by a person before the routine ran, it keeps its mark (with no second copy of the row) and stays on the routine's list", async () => {
    expect((await add()).status).toBe(201);
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
    expect(await addedFor()).toEqual([{ id: "corner-noodles", kind: "restaurant", details_coming: true }]);
    expect(await triageStatus()).toMatchObject({ quickAdds: ["corner-noodles"], unpublishedQuickAdds: 0 });
    // Nothing found, nothing written: there are no details for a publish to carry, so the mark clears with the routine's word.
    expect((await filled("corner-noodles")).status).toBe(200);
    expect(await addedFor()).toEqual([]);
  });

  it("published sparse, then filled in: the mark stays until a publish carries the details people are not yet shown", async () => {
    expect((await add()).status).toBe(201);
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
    expect((await fillIn("corner-noodles", { cuisine: "Noodles" })).status).toBe(200);
    expect((await filled("corner-noodles")).status).toBe(200);
    // People still read the row as published, without the cuisine: it is still "details coming" for them, and no longer the routine's work.
    expect(await addedFor()).toEqual([{ id: "corner-noodles", kind: "restaurant", details_coming: true }]);
    expect((await triageStatus()).quickAdds).toEqual([]);
    // A draft that cannot be published keeps it so.
    const hotel = (await h.tripDb.prepare("SELECT id, status, data FROM plan_items WHERE kind='hotel' ORDER BY position LIMIT 1").first<{ id: string; status: string; data: string }>())!;
    await h.tripDb.prepare("UPDATE plan_items SET status='chosen', data=json_set(data,'$.status','chosen','$.check_in','','$.check_out','') WHERE id=?").bind(hotel.id).run();
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(422);
    expect(await addedFor()).toEqual([{ id: "corner-noodles", kind: "restaurant", details_coming: true }]);
    await h.tripDb.prepare("UPDATE plan_items SET status=?, data=? WHERE id=?").bind(hotel.status, hotel.data, hotel.id).run();
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
    expect(await addedFor()).toEqual([]);
    // A person's later edit of the row is an ordinary draft edit: the mark does not come back.
    expect((await h.call("PUT", "/api/plan/items/corner-noodles", { kind: "restaurant", data: noodles({ cuisine: "Noodles", notes: "Cash only", suggested_by: h.id("Blair") }) }, BLAIR)).status).toBe(200);
    expect(await addedFor()).toEqual([]);
  });

  it("its word is about the row it read: a person's edit meanwhile is a conflict, the mark stays and the option stays on its list", async () => {
    expect((await add()).status).toBe(201);
    const read = await revisionOf("corner-noodles");
    expect((await h.call("PUT", "/api/plan/items/corner-noodles", { kind: "restaurant", data: noodles({ notes: "Closed on Mondays", suggested_by: h.id("Blair") }) }, BLAIR)).status).toBe(200);
    const late = await filled("corner-noodles", { revision: read });
    expect(late.status).toBe(409);
    expect(late.json).toMatchObject({ filled: [], stale: ["corner-noodles"], unknown: [] });
    expect((await addedFor())[0].details_coming).toBe(true);
    expect((await triageStatus()).quickAdds).toEqual(["corner-noodles"]);
    // Read again, it is marked.
    expect((await filled("corner-noodles")).status).toBe(200);
    expect((await addedFor())[0].details_coming).toBe(false);
  });

  it("only the routine may say so, and only of a hand-added option by its own Quick Add line", async () => {
    expect((await add()).status).toBe(201);
    const item = { id: "corner-noodles", change: (await triageStatus()).quickAddChanges["corner-noodles"], revision: await revisionOf("corner-noodles") };
    // The triage routes take the triage token alone: a traveler, an owner, a follower and nobody at all are refused, on either path.
    for (const who of [BLAIR, ALEX, MUM, {}]) {
      expect([401, 403], JSON.stringify(who)).toContain((await h.call("POST", "/api/triage/plan/quick-adds/filled", { items: [item] }, who)).status);
      expect([401, 403, 404], JSON.stringify(who)).toContain((await h.call("POST", "/api/plan/quick-adds/filled", { items: [item] }, who)).status);
    }
    expect((await addedFor())[0].details_coming).toBe(true);
    // The old body (ids alone) is refused: a word with no line and no revision could mark anything.
    expect((await h.call("POST", "/api/triage/plan/quick-adds/filled", { ids: ["corner-noodles"] }, TRIAGE)).status).toBe(400);
    const other = fixture.items.restaurants.rows[0].id;
    const r = await filled(other, { change: item.change });
    expect(r.status).toBe(404);
    expect(r.json.unknown).toEqual([other]);
    // Another line's number is not this option's.
    expect((await add("second-cafe", noodles({ id: "second-cafe", name_en: "Second Cafe" }))).status).toBe(201);
    const wrong = await filled("corner-noodles", { change: (await triageStatus()).quickAddChanges["second-cafe"] });
    expect(wrong.status).toBe(404);
    expect((await addedFor()).map((e) => e.details_coming)).toEqual([true, true]);
  });
});

describe("an id used again is another option: a Quick Add line speaks only for the row it made", () => {
  const plainAdd = (id: string) => h.call("PUT", `/api/plan/items/${id}`, { kind: "restaurant", data: noodles({ id, name_en: "Not Added By Hand" }) }, ALEX);

  it("a hand-added option discarded by a reset marks nothing when its id comes back the ordinary way, and a delayed word of the routine is refused", async () => {
    expect((await add()).status).toBe(201);
    const before = await triageStatus();
    const read = await revisionOf("corner-noodles");
    expect((await h.call("POST", "/api/plan/draft/reset", {}, ALEX)).status).toBe(200);
    expect(await h.tripDb.prepare("SELECT version FROM plan_changes WHERE row_id='corner-noodles' AND quick_add=1").first()).toEqual({ version: 0 });
    expect(await addedFor()).toEqual([]);
    expect((await plainAdd("corner-noodles")).status).toBe(201);
    // An ordinary draft edit: not served, not open to reactions, not the routine's to fill in.
    expect(await addedFor()).toEqual([]);
    expect((await h.call("PUT", "/api/votes/corner-noodles", { value: 2 }, ALEX)).status).toBe(400);
    expect(await triageStatus()).toMatchObject({ quickAdds: [], quickAddChanges: {}, unpublishedQuickAdds: 0 });
    // The run that began before the reset still holds the old line and revision.
    for (const revision of [read, await revisionOf("corner-noodles")]) {
      const late = await filled("corner-noodles", { change: before.quickAddChanges["corner-noodles"], revision });
      expect(late.status).toBe(404);
      expect(late.json.unknown).toEqual(["corner-noodles"]);
    }
    expect(await h.tripDb.prepare("SELECT details_at FROM plan_changes WHERE row_id='corner-noodles' AND quick_add=1").first()).toEqual({ details_at: null });
  });

  it("added by hand again after a reset, it is listed once, by the new line", async () => {
    expect((await add()).status).toBe(201);
    const old = (await triageStatus()).quickAddChanges["corner-noodles"];
    expect((await h.call("POST", "/api/plan/draft/reset", {}, ALEX)).status).toBe(200);
    expect((await add("corner-noodles", noodles(), "key-second-time")).status).toBe(201);
    expect((await addedFor()).map((e) => e.id)).toEqual(["corner-noodles"]);
    const now = await triageStatus();
    expect(now.quickAdds).toEqual(["corner-noodles"]);
    expect(now.quickAddChanges["corner-noodles"]).toBeGreaterThan(old);
    expect((await filled("corner-noodles", { change: old })).status).toBe(404);
    expect((await addedFor())[0].details_coming).toBe(true);
  });

  it("published, then rolled back out of the plan: the published line does not mark an ordinary row that takes its id", async () => {
    expect((await add()).status).toBe(201);
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
    expect((await h.call("POST", "/api/plan/versions/1/restore", {}, ALEX)).status).toBe(200);
    expect(await addedFor()).toEqual([]);
    expect((await plainAdd("corner-noodles")).status).toBe(201);
    expect(await addedFor()).toEqual([]);
    expect((await triageStatus()).quickAdds).toEqual([]);
    expect((await h.call("PUT", "/api/votes/corner-noodles", { value: 2 }, ALEX)).status).toBe(400);
  });
});

describe("/api/state reads the options and the publish time together", () => {
  it("one batch gives both, so a publish cannot fall between them; the state serves that pair", async () => {
    expect((await add()).status).toBe(201);
    // A database that counts how it is read: `batch` is one snapshot, a statement run by itself is another.
    const calls = { batch: 0, alone: 0 };
    const real = h.tripDb;
    const counted = {
      prepare: (sql: string) => {
        const st = real.prepare(sql);
        return new Proxy(st, {
          get(t, p) {
            if (p === "all" || p === "first" || p === "run" || p === "raw") calls.alone++;
            const f = Reflect.get(t, p) as unknown;
            return typeof f === "function" ? (f as (...a: unknown[]) => unknown).bind(t) : f;
          },
        });
      },
      batch: (statements: D1PreparedStatement[]) => {
        calls.batch++;
        return real.batch(statements);
      },
    } as unknown as D1Database;
    const read = await exploreAddedState(counted);
    expect(calls).toEqual({ batch: 1, alone: 0 });
    const publishedAt = (await h.tripDb.prepare("SELECT published_at FROM plan_versions ORDER BY version DESC LIMIT 1").first<{ published_at: string }>())!.published_at;
    expect(read.plan_published_at).toBe(publishedAt);
    expect(read.explore_added.map((e) => e.id)).toEqual(["corner-noodles"]);
    expect((await h.call("GET", "/api/state", undefined, ALEX)).json.plan_published_at).toBe(publishedAt);
    // After a publish both move together: the option is the plan's, and the time says to read the plan again.
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
    const after = (await h.call("GET", "/api/state", undefined, ALEX)).json;
    expect(after.plan_published_at > publishedAt).toBe(true);
    expect(after.explore_added).toEqual([{ id: "corner-noodles", kind: "restaurant", details_coming: true }]);
  });
});

describe("migration 0099 on a database that already holds hand-added options", () => {
  const sql = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0099_plan_quick_add_details.sql"), "utf8")
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((x) => x.trim())
    .filter(Boolean);
  const marks = async () =>
    Object.fromEntries(((await h.tripDb.prepare("SELECT row_id, details_at FROM plan_changes WHERE quick_add = 1 ORDER BY id").all<{ row_id: string; details_at: string | null }>()).results ?? []).map((r) => [r.row_id, r.details_at]));
  const handled = async () => Object.fromEntries(Object.entries(await marks()).map(([id, at]) => [id, at !== null]));

  it("only options the routine is known to have handled lose the mark; the rest stay pending, and running the backfill again changes nothing", async () => {
    // Version 2: a person publishes an option no run has seen. Version 3: a person publishes another, which the routine then edits.
    // Version 4: the routine publishes one itself, as it did under the old rules. Then one thrown away by a reset, and one still in the draft.
    expect((await add("person-published")).status).toBe(201);
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
    expect((await add("routine-edited")).status).toBe(201);
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
    expect((await fillIn("routine-edited", { cuisine: "Noodles" })).status).toBe(200);
    expect((await add("routine-published")).status).toBe(201);
    expect((await h.call("POST", "/api/triage/plan/publish", {}, TRIAGE)).status).toBe(200);
    expect((await add("thrown-away")).status).toBe(201);
    expect((await h.call("POST", "/api/plan/draft/reset", {}, ALEX)).status).toBe(200);
    expect((await add("still-in-draft")).status).toBe(201);

    // The database as it was before 0099, then the migration as written.
    await h.tripDb.batch([h.tripDb.prepare("ALTER TABLE plan_changes DROP COLUMN details_at"), h.tripDb.prepare("ALTER TABLE plan_changes DROP COLUMN details_change")]);
    await h.tripDb.batch(sql.map((x) => h.tripDb.prepare(x)));
    const expected = { "person-published": false, "routine-edited": true, "routine-published": true, "thrown-away": false, "still-in-draft": false };
    expect(await handled()).toEqual(expected);
    // The backfill alone, again (the ALTERs run once): nothing moves.
    const first = await marks();
    await h.tripDb.prepare(sql.at(-1)!).run();
    expect(await marks()).toEqual(first);

    // What people and the routine then see: the published option no run handled is marked and on the routine's list; the handled ones are not.
    expect(await addedFor()).toMatchObject([
      { id: "person-published", details_coming: true },
      { id: "still-in-draft", details_coming: true, item: { id: "still-in-draft" } },
    ]);
    expect((await triageStatus()).quickAdds).toEqual(["person-published", "still-in-draft"]);
  });
});

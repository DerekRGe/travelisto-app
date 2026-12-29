/**
 * Roadmap H.8: what a plan write may not overwrite.
 *  - A8: a whole-draft replacement (reset, restore, the importer's PUT /plan/source) checks the draft's generation in the same batch, and
 *    refuses rather than erase an edit that landed while it was getting ready (the reset's read of the version's source from R2).
 *  - Publish fencing: a publisher whose lease expired and was taken over writes only to keys of its own attempt, and its version row is
 *    recorded only if it still holds the lease, so it cannot overwrite its successor's files or manifest.
 *  - Revisions: a plan row carries a number that only goes up. A stale write is refused even when the write before it reused the row's
 *    `updated_at` (two writes in one millisecond), whether the writer sends `base` (the stamp) or `base_revision`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import { readPlanFolder } from "../../scripts/plan-folder";
import type { PlanSource } from "../../src/shared/plan/source";
import { createHarness, type Harness } from "../test-harness";
import { items } from "./collections";
import { backfillFixedCopies } from "./publish";
import { versionFileKey } from "./published";
import { nextStamp, putRow, readRow } from "./write";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
  expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
});

const row = (): Record<string, string> => structuredClone(fixture.items.restaurants.rows[0]);
const rename = (name: string, who = BLAIR, extra: Record<string, unknown> = {}) => h.call("PUT", `/api/plan/items/${row().id}`, { kind: "restaurant", data: { ...row(), name_en: name }, ...extra }, who);
const publish = (who = ALEX) => h.call("POST", "/api/plan/publish", {}, who);
const triageStatus = async () => (await h.call("GET", "/api/triage/plan/draft/triage-status", undefined, { triage: true })).json;
const triagePublish = (generation: string) => h.call("POST", "/api/triage/plan/publish", { triage_since: generation }, { triage: true });
const addHotel = () =>
  h.call(
    "PUT",
    "/api/plan/items/new-hotel",
    { kind: "hotel", quick_add: true, data: { id: "new-hotel", name_en: "New Hotel", city: "lisbon", status: "suggested" } },
    { ...BLAIR, headers: { "x-idempotency-key": "quick-add-hotel" } },
  );
const draft = async () => (await h.call("GET", "/api/plan/draft", undefined, ALEX)).json;
const count = async (sql: string) => (await h.tripDb.prepare(sql).first<{ n: number }>())!.n;
const fileText = async (key: string) => (await h.files.get(key))!.text();
/** The key a version's row records for one of its files (what every reader follows). */
const recordedKey = async (v: number, name: string) => {
  const r = await h.tripDb.prepare("SELECT files FROM plan_versions WHERE version=?").bind(v).first<{ files: string }>();
  return `trips/fixture/${(JSON.parse(r!.files) as Record<string, { key: string }>)[name].key}`;
};

/** The bucket as the Worker sees it, with the first call of `method` whose key matches `re` held until `release()`. */
function pauseR2(method: "get" | "put", re: RegExp) {
  const real = h.env.FILES!;
  let reached!: () => void;
  const reachedP = new Promise<void>((r) => (reached = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let used = false;
  h.env.FILES = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === method)
        return async (...a: unknown[]) => {
          if (!used && re.test(String(a[0]))) {
            used = true;
            reached();
            await gate;
          }
          return (target[method] as (...x: unknown[]) => unknown).apply(target, a);
        };
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return {
    reached: reachedP,
    release: () => {
      release();
    },
    restore: () => {
      h.env.FILES = real;
    },
  };
}

describe("Quick Add and routine publication", () => {
  it("keeps a stale ID create-only and schedules a hotel-only draft with no coordinates", async () => {
    expect((await publish()).status).toBe(200);
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_dirty_at'").run();
    const stale = await h.call("PUT", `/api/plan/items/${row().id}`, { kind: "restaurant", quick_add: true, data: { ...row(), status: "suggested", name_en: "New option" } }, BLAIR);
    expect(stale.status).toBe(409);
    expect(stale.json.current.data.name_en).toBe(row().name_en);
    const added = await addHotel();
    expect(added.status, added.text).toBe(201);
    expect((await addHotel()).json).toEqual(added.json);
    expect(await count("SELECT COUNT(*) AS n FROM meta WHERE key='triage_dirty_at'")).toBe(1);
    const status = await triageStatus();
    expect(status).toMatchObject({ quickAdds: ["new-hotel"], unpublishedQuickAdds: 1, otherUnpublished: 0 });
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(1);
    expect((await triagePublish(status.generation)).status).toBe(200);
    // Published, and still on the routine's list until it says the details are filled in (worker/plan/explore-added.test.ts).
    expect(await triageStatus()).toMatchObject({ quickAdds: ["new-hotel"], unpublishedQuickAdds: 0, otherUnpublished: 0 });
  });

  it("refuses a mixed draft and releases the publish lease when an edit lands during a publish", async () => {
    expect((await publish()).status).toBe(200);
    expect((await addHotel()).status).toBe(201);
    const { generation } = await triageStatus();
    const pause = pauseR2("put", /\/a-[^/]+\//);
    const attempt = triagePublish(generation);
    try {
      await pause.reached;
      expect((await rename("Human Edit")).status).toBe(200);
    } finally {
      pause.release();
    }
    expect((await attempt).status).toBe(409);
    pause.restore();
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(1);
    expect(await triageStatus()).toMatchObject({ quickAdds: ["new-hotel"], unpublishedQuickAdds: 1, otherUnpublished: 1 });
    expect((await triagePublish(generation)).status).toBe(409);
    expect((await publish()).status).toBe(200);
  });
});

describe("A8: a whole-draft replacement refuses rather than erase a concurrent edit", () => {
  it("reset: an edit accepted during the reset's read of the version's source is kept, and the reset is refused", async () => {
    expect((await publish()).status).toBe(200);
    expect((await rename("Before The Reset")).status).toBe(200);
    const pause = pauseR2("get", /\/source\.json$/);
    let reset: Promise<Awaited<ReturnType<Harness["call"]>>>;
    try {
      reset = h.call("POST", "/api/plan/draft/reset", {}, ALEX);
      await pause.reached;
      // The edit lands while the reset waits for R2.
      const edit = await rename("During The Reset", BLAIR);
      expect(edit.status, edit.text).toBe(200);
      pause.release();
      const r = await reset;
      expect(r.status, r.text).toBe(409);
      expect(r.json.code).toBe("draft_changed");
    } finally {
      pause.restore();
    }
    // Nothing was erased or marked discarded: the edit is in the draft and still counts as unpublished.
    const d = await draft();
    expect(JSON.stringify(d.source)).toContain("During The Reset");
    expect(d.unpublished).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE version=0")).toBe(0);
    // Asked again, with nothing landing in between, the reset goes through.
    const again = await h.call("POST", "/api/plan/draft/reset", {}, ALEX);
    expect(again.status, again.text).toBe(200);
    expect(again.json).toMatchObject({ reset: true, discarded: 2, unpublished: 0 });
  });

  it("restore: an edit that lands between the draft's read and the replacement is kept, and the restore is refused", async () => {
    expect((await publish()).status).toBe(200);
    expect((await rename("Second")).status).toBe(200);
    expect((await publish()).status).toBe(200);
    expect((await rename("Unpublished")).status).toBe(200);
    // The replacement's batch starts by emptying the plan's tables: hold it there and edit.
    const hold = h.hold(/^DELETE FROM plan_items$/);
    const restore = h.call("POST", "/api/plan/versions/1/restore", { discard: true }, ALEX);
    await hold.reached;
    const edit = await rename("During The Restore", BLAIR);
    expect(edit.status, edit.text).toBe(200);
    hold.release();
    const r = await restore;
    expect(r.status, r.text).toBe(409);
    expect(r.json.code).toBe("draft_changed");
    expect(JSON.stringify((await draft()).source)).toContain("During The Restore");
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE version=0")).toBe(0);
  });

  it("the whole-draft PUT honours the generation it was read at, and still works without one", async () => {
    const { generation } = await draft();
    expect(typeof generation).toBe("string");
    expect((await rename("Edited Since")).status).toBe(200);
    const stale = await h.call("PUT", "/api/plan/source", { ...fixture, generation }, ALEX);
    expect(stale.status, stale.text).toBe(409);
    expect(stale.json.code).toBe("draft_changed");
    expect(JSON.stringify((await draft()).source)).toContain("Edited Since");
    const fresh = await h.call("PUT", "/api/plan/source", { ...fixture, generation: (await draft()).generation }, ALEX);
    expect(fresh.status, fresh.text).toBe(200);
    expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
  });

  it("a reset sent with the generation the owner saw is refused once the draft moved", async () => {
    expect((await publish()).status).toBe(200);
    expect((await rename("Seen")).status).toBe(200);
    const { generation } = await draft();
    expect((await rename("Not Seen")).status).toBe(200);
    const r = await h.call("POST", "/api/plan/draft/reset", { generation }, ALEX);
    expect(r.status, r.text).toBe(409);
    expect(JSON.stringify((await draft()).source)).toContain("Not Seen");
  });
});

describe("publish fencing: an expired publisher finishing late", () => {
  it("cannot overwrite its successor's files or manifest", async () => {
    expect((await rename("Published By The Late One")).status).toBe(200);
    // A takes the lease and stops at its first file.
    const pause = pauseR2("put", /\/plan\/v1\//);
    let a: Promise<Awaited<ReturnType<Harness["call"]>>>;
    try {
      a = publish(ALEX);
      await pause.reached;
      // A's lease runs out (an isolate that stalled for over two minutes).
      await h.tripDb.prepare("UPDATE meta SET updated_at=? WHERE key='plan:publish_lease'").bind(new Date(Date.now() - 3 * 60_000).toISOString()).run();
      expect((await rename("Published By The Successor", ALEX)).status).toBe(200);
      // B takes the lease over, writes its files, and stops just before recording its version.
      const hold = h.hold(/INSERT INTO plan_versions/);
      const b = publish(BLAIR);
      await hold.reached;
      // Now A wakes up and finishes everything it still wanted to do.
      pause.release();
      const late = await a;
      expect(late.status, late.text).toBe(409);
      hold.release();
      const done = await b;
      expect(done.status, done.text).toBe(200);
      expect(done.json.version).toBe(1);
    } finally {
      pause.restore();
    }
    // One version, B's, and every file its row points at is B's.
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(1);
    expect((await h.tripDb.prepare("SELECT published_by_id FROM plan_versions").first<{ published_by_id: string }>())!.published_by_id).toBe(h.id("Blair"));
    for (const name of ["content", "source"]) {
      const text = await fileText(await recordedKey(1, name));
      expect(text, name).toContain("Published By The Successor");
      expect(text, name).not.toContain("Published By The Late One");
    }
    // What readers are served is B's too.
    const served = await h.call("GET", "/content/content.json", undefined, ALEX);
    expect(served.status, served.text).toBe(200);
    expect(served.text).toContain("Published By The Successor");
    expect(await count("SELECT COUNT(*) AS n FROM meta WHERE key='plan:publish_lease'")).toBe(0);
  });
});

describe("the R2 layout stays readable both ways", () => {
  it("a version published before H.8 (its row lists the fixed keys, or none) is still served and restorable from the fixed keys", async () => {
    expect((await rename("Old Layout")).status).toBe(200);
    expect((await publish()).status).toBe(200);
    // Make version 1 look like one published before attempt keys: its row lists the fixed keys (or nothing), and only those files exist.
    for (const k of (await h.files.list({ prefix: "trips/fixture/plan/v1/a-" })).objects) await h.files.delete(k.key);
    const fixed = Object.fromEntries(["content", "pages", "private", "family", "source"].map((n) => [n, { key: `plan/v1/${n}.json`, bytes: 1 }]));
    await h.tripDb.prepare("UPDATE plan_versions SET files=? WHERE version=1").bind(JSON.stringify(fixed)).run();
    const served = await h.call("GET", "/content/content.json", undefined, ALEX);
    expect(served.status, served.text).toBe(200);
    expect(served.text).toContain("Old Layout");
    expect((await h.call("GET", "/api/plan/versions/1/files/source", undefined, ALEX)).text).toContain("Old Layout");
    expect((await rename("Since")).status).toBe(200);
    expect((await h.call("POST", "/api/plan/draft/reset", {}, ALEX)).status).toBe(200);
    // A row that lists no keys at all (the oldest rows) falls back to the fixed keys as well.
    await h.tripDb.prepare("UPDATE plan_versions SET files=? WHERE version=1").bind(JSON.stringify({ content: { bytes: 1 }, source: { bytes: 1 } })).run();
    expect((await h.call("GET", "/api/plan/versions/1/files/content", undefined, ALEX)).text).toContain("Old Layout");
  });

  it("a key a row lists is followed only inside that version's folder and for that file", () => {
    const files = { content: { key: "plan/v3/a-x/content.json" }, pages: { key: "plan/v2/a-x/pages.json" }, family: { key: "plan/v3/a-x/content.json" } };
    expect(versionFileKey(3, JSON.stringify(files), "content")).toBe("plan/v3/a-x/content.json");
    expect(versionFileKey(3, files, "pages")).toBe("plan/v3/pages.json");
    expect(versionFileKey(3, files, "family")).toBe("plan/v3/family.json");
    expect(versionFileKey(3, "not json", "private")).toBe("plan/v3/private.json");
    expect(versionFileKey(3, null, "source")).toBe("plan/v3/source.json");
  });

  it("a Worker from before H.8, rolled back to, finds every new version at the fixed keys", async () => {
    expect((await rename("New Layout")).status).toBe(200);
    expect((await publish()).status).toBe(200);
    for (const name of ["content", "pages", "private", "family", "source"]) expect(await fileText(`trips/fixture/plan/v1/${name}.json`), name).toBe(await fileText(await recordedKey(1, name)));
  });

  it("a fixed copy the publish could not make is made by the next tick (the copy is best effort, the backfill is not)", async () => {
    expect((await rename("Copy Failed")).status).toBe(200);
    expect((await publish()).status).toBe(200);
    // As if copyToFixedKeys had failed part-way: two of the five fixed copies are missing.
    for (const name of ["pages", "source"]) await h.files.delete(`trips/fixture/plan/v1/${name}.json`);
    expect(await h.files.head("trips/fixture/plan/v1/pages.json")).toBeNull();
    expect(await h.inTrip(() => backfillFixedCopies(h.env))).toBe(2);
    for (const name of ["content", "pages", "private", "family", "source"]) expect(await fileText(`trips/fixture/plan/v1/${name}.json`), name).toBe(await fileText(await recordedKey(1, name)));
    // Noted as complete: the next tick copies nothing and does not look again.
    await h.files.delete("trips/fixture/plan/v1/pages.json");
    expect(await h.inTrip(() => backfillFixedCopies(h.env))).toBe(0);
    // A newer version is looked at afresh, from the tick itself.
    expect((await rename("Second Version")).status).toBe(200);
    expect((await publish()).status).toBe(200);
    await h.files.delete("trips/fixture/plan/v2/content.json");
    await h.scheduled();
    expect(await fileText("trips/fixture/plan/v2/content.json")).toBe(await fileText(await recordedKey(2, "content")));
  });
});

describe("revisions: a stale write is refused even when the timestamp was reused", () => {
  const T = "2030-01-01T10:00:00.000Z";
  const T2 = "2030-01-01T10:00:05.000Z";
  const input = (name: string) => ({ kind: "restaurant", data: { ...row(), name_en: name } });

  it("a row's stamp only goes up: the same millisecond, or a clock behind, is stamped one millisecond later", () => {
    expect(nextStamp(null, T)).toBe(T);
    expect(nextStamp(T, T2)).toBe(T2);
    expect(nextStamp(T, T)).toBe("2030-01-01T10:00:00.001Z");
    expect(nextStamp(T2, T)).toBe("2030-01-01T10:00:05.001Z");
  });

  it("with `base`: a write in the same millisecond moves the stamp on, so the late write is a conflict", async () => {
    const db = h.tripDb;
    expect((await putRow(db, items, [row().id], input("At T"), undefined, "account-a", T)).status).toBe(200);
    const seen = await readRow(db, items, [row().id]);
    expect(seen!.updated_at).toBe(T);
    // Another write in the same millisecond (a controlled `now`): it changes the row.
    const other = await putRow(db, items, [row().id], input("Other Writer"), seen!.updated_at, "account-b", T);
    expect(other.status).toBe(200);
    // The first writer, still holding the stamp it read, writes later: refused, and the other writer's row is kept.
    const stale = await putRow(db, items, [row().id], input("Stale Writer"), seen!.updated_at, "account-a", T2);
    expect(stale.status).toBe(409);
    expect((await readRow(db, items, [row().id]))!.view.data!.name_en).toBe("Other Writer");
  });

  it("with `base_revision`: refused, and the revision only goes up", async () => {
    const db = h.tripDb;
    expect((await putRow(db, items, [row().id], input("At T"), undefined, "account-a", T)).status).toBe(200);
    const seen = (await readRow(db, items, [row().id]))!;
    const other = await putRow(db, items, [row().id], input("Other Writer"), undefined, "account-b", T, undefined, seen.revision);
    expect(other.status).toBe(200);
    const after = (await readRow(db, items, [row().id]))!;
    expect(after.revision).toBeGreaterThan(seen.revision);
    const stale = await putRow(db, items, [row().id], input("Stale Writer"), undefined, "account-a", T, undefined, seen.revision);
    expect(stale.status).toBe(409);
    expect((await readRow(db, items, [row().id]))!.view.data!.name_en).toBe("Other Writer");
  });

  it("a row deleted and added again, or a draft replaced whole, never gets back a revision a writer saw", async () => {
    const place = fixture.items.places.rows[0];
    const before = (await draft()).revisions.items[place.id] as number;
    expect((await h.call("DELETE", `/api/plan/items/${place.id}`, undefined, BLAIR)).status).toBe(200);
    const added = await h.call("PUT", `/api/plan/items/${place.id}`, { kind: "place", data: place }, BLAIR);
    expect(added.status, added.text).toBe(201);
    expect(added.json.revision).toBeGreaterThan(before);
    const stale = await h.call("PUT", `/api/plan/items/${place.id}`, { kind: "place", data: { ...place, name_en: "Stale" }, base_revision: before }, BLAIR);
    expect(stale.status).toBe(409);
    expect(stale.json.current.revision).toBe(added.json.revision);

    const seen = (await draft()).revisions.items[row().id] as number;
    expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
    expect((await draft()).revisions.items[row().id]).toBeGreaterThan(seen);
    expect((await rename("Stale After Replace", BLAIR, { base_revision: seen })).status).toBe(409);
  });

  it("the routes return the revision and accept `base` and `base_revision` together; a change of order alone keeps it", async () => {
    const d = await draft();
    const id = row().id;
    const ok = await rename("Both Sent", BLAIR, { base: d.stamps.items[id], base_revision: d.revisions.items[id] });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.json.revision).toBeGreaterThan(d.revisions.items[id]);
    expect((await draft()).revisions.items[id]).toBe(ok.json.revision);
    // One right and one wrong is a conflict.
    expect((await rename("Mixed", BLAIR, { base: ok.json.updated_at, base_revision: d.revisions.items[id] })).status).toBe(409);
    // Reordering a collection does not move a row's revision (it is not a change of the row).
    const ids = fixture.items.restaurants.rows.map((r) => r.id);
    expect((await h.call("PUT", "/api/plan/order/restaurants", { ids: [...ids].reverse() }, BLAIR)).status).toBe(200);
    expect((await draft()).revisions.items[id]).toBe(ok.json.revision);
    expect((await rename("After Order", BLAIR, { base_revision: ok.json.revision })).status).toBe(200);
  });
});

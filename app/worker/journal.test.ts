/** The journal: travelers post, family read only what isn't marked travelers-only. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sweepJournalUploads } from "./journal";
import { tripPrefix } from "./files";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";

let h: Harness;
const FAMILY = "mum@example.com";
const post = (id: string, extra = {}) => ({ id, trip_date: "2026-11-10", body: "Great duck", ...extra });

beforeAll(async () => {
  h = await createHarness();
  workerFiles = h.env.FILES!;
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

/** Put back the real R2 after a test swapped it. */
let workerFiles: R2Bucket;
const h_restore = () => {
  h.env.FILES = workerFiles;
};
const photo = (postId: string, id: string, as = "blair@example.com") =>
  h.call("PUT", `/api/journal/${postId}/photos/${id}`, undefined, { as, headers: { "content-type": "image/jpeg" }, raw: new Uint8Array([1, 2, 3]) });

describe("journal", () => {
  describe("the post's owner must be who is signed in", () => {
    const owner = (email: string) => ({ headers: { "x-journal-owner": email } });

    it("refuses another account's post, with a code the phone can recognise, and writes nothing", async () => {
      const res = await h.call("POST", "/api/journal", post("post-1001"), { as: "blair@example.com", ...owner("casey@example.com") });
      expect(res.status).toBe(409);
      expect(res.json.code).toBe("journal_owner_mismatch");
      expect((await h.call("GET", "/api/journal", undefined, { as: "blair@example.com" })).json.posts).toHaveLength(0);
    });

    it("refuses another account's photo", async () => {
      await h.call("POST", "/api/journal", post("post-1002"), { as: "blair@example.com" });
      const res = await h.call("PUT", "/api/journal/post-1002/photos/photo-1002", undefined, { as: "blair@example.com", headers: { "content-type": "image/jpeg", "x-journal-owner": "casey@example.com" }, raw: new Uint8Array([1]) });
      expect(res.status).toBe(409);
      expect(res.json.code).toBe("journal_owner_mismatch");
    });

    it("accepts the right owner in any case, and old clients that send nothing", async () => {
      expect((await h.call("POST", "/api/journal", post("post-1003"), { as: "blair@example.com", ...owner("BLAIR@example.com") })).status).toBe(201);
      expect((await h.call("POST", "/api/journal", post("post-1004"), { as: "blair@example.com" })).status).toBe(201);
    });
  });

  it("a resent post lands once", async () => {
    for (let i = 0; i < 2; i++) expect((await h.call("POST", "/api/journal", post("post-0001"), { as: "blair@example.com" })).status).toBe(201);
    expect((await h.call("GET", "/api/journal", undefined, { as: "blair@example.com" })).json.posts).toHaveLength(1);
  });

  it("keeps what a post is about, for family too", async () => {
    const item = { id: "bj-1949-duck", kind: "restaurant", name: "1949 Duck", name_local: "全鸭季" };
    await h.call("POST", "/api/journal", post("post-0009", { kind: "food", item }), { as: "blair@example.com" });
    const res = await h.call("GET", "/api/journal", undefined, { as: FAMILY });
    expect(res.json.posts[0].item).toEqual(item);
  });

  it("refuses a link to something that isn't an item", async () => {
    const res = await h.call("POST", "/api/journal", post("post-0010", { item: { id: "x", kind: "budget", name: "Spend" } }), { as: "blair@example.com" });
    expect(res.status).toBe(400);
  });

  it("family can read but never write", async () => {
    await h.call("POST", "/api/journal", post("post-0001"), { as: "blair@example.com" });
    const seen = await h.call("GET", "/api/journal", undefined, { as: FAMILY });
    expect(seen.status).toBe(200);
    expect(seen.json.posts[0].body).toBe("Great duck");
    expect(seen.text).not.toContain("blair@example.com");
    expect((await h.call("POST", "/api/journal", post("post-0002"), { as: FAMILY })).status).toBe(403);
    expect((await photo("post-0001", "photo-0001", FAMILY)).status).toBe(403);
    expect((await h.call("DELETE", "/api/journal/post-0001", undefined, { as: FAMILY })).status).toBe(403);
  });

  it("keeps travelers-only posts and their photos from family", async () => {
    await h.call("POST", "/api/journal", post("post-0001", { travelers_only: true }), { as: "blair@example.com" });
    expect((await photo("post-0001", "photo-0001")).status).toBe(201);
    expect((await h.call("GET", "/api/journal", undefined, { as: FAMILY })).json.posts).toEqual([]);
    expect((await h.call("GET", "/api/journal?as=family", undefined, { as: "blair@example.com" })).json.posts).toEqual([]);
    expect((await h.call("GET", "/api/journal/photos/photo-0001", undefined, { as: FAMILY })).status).toBe(404);
    expect((await h.call("GET", "/api/journal/photos/photo-0001", undefined, { as: "casey@example.com" })).status).toBe(200);
  });

  it("only the author or admin deletes", async () => {
    await h.call("POST", "/api/journal", post("post-0001"), { as: "blair@example.com" });
    expect((await h.call("DELETE", "/api/journal/post-0001", undefined, { as: "casey@example.com" })).status).toBe(403);
    expect((await h.call("DELETE", "/api/journal/post-0001", undefined, { as: "blair@example.com" })).status).toBe(200);
  });

  describe("move to comments", () => {
    const item = { id: "bj-1949-duck", kind: "restaurant", name: "1949 Duck" };
    const comments = async () => (await h.tripDb.prepare("SELECT id,target_id,user_id,body FROM comments ORDER BY created_at").all<{ id: string; target_id: string; user_id: string; body: string }>()).results;
    const posts = async () => (await h.tripDb.prepare("SELECT id FROM journal_posts").all<{ id: string }>()).results;
    const move = (id: string, as: string) => h.call("POST", `/api/journal/${id}/to-comment`, undefined, { as });
    beforeEach(async () => {
      await h.tripDb.prepare("DELETE FROM comments").run();
    });

    it("turns the author's item post into a comment on that item, under the author's name, and removes the post", async () => {
      await h.call("POST", "/api/journal", post("post-5001", { item, body: "Should we book 19:00 instead?" }), { as: "blair@example.com" });
      const res = await move("post-5001", "blair@example.com");
      expect(res.status).toBe(201);
      expect(res.json).toMatchObject({ target_id: "bj-1949-duck", user: "Blair", body: "Should we book 19:00 instead?" });
      expect(res.json.id).toMatch(/^c/);
      expect(await comments()).toEqual([{ id: res.json.id, target_id: "bj-1949-duck", user_id: h.id("Blair"), body: "Should we book 19:00 instead?" }]);
      expect(await posts()).toEqual([]);
    });

    it("lets the admin move someone else's post, keeping the author's name; other travelers can't", async () => {
      await h.call("POST", "/api/journal", post("post-5002", { item }), { as: "blair@example.com" });
      expect((await move("post-5002", "casey@example.com")).status).toBe(403);
      const res = await move("post-5002", "alex@example.com");
      expect(res.status).toBe(201);
      expect(res.json.user).toBe("Blair");
    });

    it("family get 403 and nothing changes", async () => {
      await h.call("POST", "/api/journal", post("post-5003", { item }), { as: "blair@example.com" });
      expect((await move("post-5003", FAMILY)).status).toBe(403);
      expect(await posts()).toHaveLength(1);
      expect(await comments()).toEqual([]);
    });

    it("refuses a post with photos or without an item, and a missing post", async () => {
      await h.call("POST", "/api/journal", post("post-5004", { item }), { as: "blair@example.com" });
      expect((await photo("post-5004", "photo-5004")).status).toBe(201);
      expect((await move("post-5004", "blair@example.com")).status).toBe(409);
      await h.call("POST", "/api/journal", post("post-5005"), { as: "blair@example.com" });
      expect((await move("post-5005", "blair@example.com")).status).toBe(409);
      expect((await move("post-5999", "blair@example.com")).status).toBe(404);
      expect(await posts()).toHaveLength(2);
      expect(await comments()).toEqual([]);
    });

    it("refuses a post about several items, and moves one sent the new way with one item", async () => {
      const show = { id: "xa-tang-show", kind: "experience", name: "Tang Dynasty Show" };
      await h.call("POST", "/api/journal", post("post-5006", { items: [item, show] }), { as: "blair@example.com" });
      expect((await move("post-5006", "blair@example.com")).status).toBe(409);
      expect(await posts()).toHaveLength(1);
      await h.call("POST", "/api/journal", post("post-5007", { items: [show] }), { as: "blair@example.com" });
      const res = await move("post-5007", "blair@example.com");
      expect(res.status).toBe(201);
      expect(res.json.target_id).toBe("xa-tang-show");
      expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM journal_post_items WHERE post_id='post-5007'").first<{ n: number }>())?.n).toBe(0);
    });
  });
});

describe("several items on one post", () => {
  const duck = { id: "bj-1949-duck", kind: "restaurant", name: "1949 Duck", name_local: "全鸭季" };
  const show = { id: "bj-chaoyang-acrobats", kind: "experience", name: "Chaoyang Acrobatics" };
  const AS = { as: "blair@example.com" };
  const links = async () => (await h.tripDb.prepare("SELECT post_id,item_id,position FROM journal_post_items ORDER BY post_id,position").all<{ post_id: string; item_id: string; position: number }>()).results;

  it("keeps every item in order, with the first as `item` for older apps, and family read them all", async () => {
    expect((await h.call("POST", "/api/journal", post("post-6001", { items: [duck, show] }), AS)).status).toBe(201);
    for (const as of ["casey@example.com", FAMILY]) {
      const [p] = (await h.call("GET", "/api/journal", undefined, { as })).json.posts;
      expect(p.items).toEqual([duck, show]);
      expect(p.item).toEqual(duck);
    }
  });

  it("a resend lands once, and a repeated item is linked once", async () => {
    for (let i = 0; i < 2; i++) expect((await h.call("POST", "/api/journal", post("post-6002", { items: [duck, show, duck] }), AS)).status).toBe(201);
    expect(await links()).toEqual([
      { post_id: "post-6002", item_id: "bj-1949-duck", position: 0 },
      { post_id: "post-6002", item_id: "bj-chaoyang-acrobats", position: 1 },
    ]);
  });

  it("still takes one `item` from a post queued by an older app, and no items at all", async () => {
    await h.call("POST", "/api/journal", post("post-6003", { item: duck }), AS);
    await h.call("POST", "/api/journal", post("post-6004"), AS);
    const posts = (await h.call("GET", "/api/journal", undefined, AS)).json.posts as { id: string; items: unknown[]; item: unknown }[];
    expect(posts.find((p) => p.id === "post-6003")).toMatchObject({ items: [duck], item: duck });
    expect(posts.find((p) => p.id === "post-6004")).toMatchObject({ items: [], item: null });
  });

  it("refuses too many items or one that isn't a plan item", async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ...show, id: `x-${i}` }));
    expect((await h.call("POST", "/api/journal", post("post-6005", { items: many }), AS)).status).toBe(400);
    expect((await h.call("POST", "/api/journal", post("post-6006", { items: [{ id: "x", kind: "budget", name: "Spend" }] }), AS)).status).toBe(400);
    expect(await links()).toEqual([]);
  });

  it("never adds links to someone else's post that shares the id", async () => {
    await h.call("POST", "/api/journal", post("post-6007", { items: [duck] }), AS);
    expect((await h.call("POST", "/api/journal", post("post-6007", { items: [show] }), { as: "casey@example.com" })).status).toBe(409);
    expect(await links()).toEqual([{ post_id: "post-6007", item_id: "bj-1949-duck", position: 0 }]);
  });

  it("keeps travelers-only posts' items from family", async () => {
    await h.call("POST", "/api/journal", post("post-6008", { items: [duck, show], travelers_only: true }), AS);
    const res = await h.call("GET", "/api/journal", undefined, { as: FAMILY });
    expect(res.json.posts).toEqual([]);
    expect(res.text).not.toContain("Chaoyang");
  });

  it("deleting a post removes its links", async () => {
    await h.call("POST", "/api/journal", post("post-6009", { items: [duck, show] }), AS);
    expect((await h.call("DELETE", "/api/journal/post-6009", undefined, AS)).status).toBe(200);
    expect(await links()).toEqual([]);
  });

  it("the migration's backfill links posts that only had the old columns, once", async () => {
    // As an older Worker wrote it: the item in journal_posts, no link row.
    await h.tripDb
      .prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,kind,item_id,item_kind,item_name,item_name_local,body,travelers_only,created_at) VALUES ('post-6010','Blair','seed-blair','2026-11-10','food','bj-1949-duck','restaurant','1949 Duck','全鸭季','Old post',0,'2026-11-10T12:00:00Z')")
      .run();
    await h.tripDb.prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,travelers_only,created_at) VALUES ('post-6011','Blair','seed-blair','2026-11-10','No link',0,'2026-11-10T12:00:00Z')").run();
    // Read before the backfill: the columns stand in.
    const before = (await h.call("GET", "/api/journal", undefined, { as: FAMILY })).json.posts.find((p: { id: string }) => p.id === "post-6010");
    expect(before.items).toEqual([duck]);
    const sql = readFileSync(join(import.meta.dirname, "..", "migrations", "0027_journal_post_items.sql"), "utf8");
    const backfill = sql.slice(sql.indexOf("INSERT OR IGNORE INTO journal_post_items")).replace(/;\s*$/, "");
    for (let i = 0; i < 2; i++) await h.tripDb.prepare(backfill).run();
    expect(await links()).toEqual([{ post_id: "post-6010", item_id: "bj-1949-duck", position: 0 }]);
    const after = (await h.call("GET", "/api/journal", undefined, { as: FAMILY })).json.posts.find((p: { id: string }) => p.id === "post-6010");
    expect(after).toMatchObject({ items: [duck], item: duck });
  });
});

describe("durable photos (F11)", () => {
  const AS = { as: "blair@example.com" };
  const realFiles = () => workerFiles;
  const objects = async () => (await h.files.list({ prefix: `${tripPrefix(FIXTURE_TRIP.id)}journal/` })).objects.map((o) => o.key.slice(tripPrefix(FIXTURE_TRIP.id).length));
  const rows = async () => (await h.tripDb.prepare("SELECT id,post_id,status,r2_key FROM journal_photos ORDER BY id").all<{ id: string; post_id: string; status: string; r2_key: string }>()).results;
  const queuedDeletes = async () => (await h.tripDb.prepare("SELECT r2_key FROM pending_r2_deletions").all<{ r2_key: string }>()).results.map((r) => r.r2_key);
  const feedPhotos = async () => (await h.call("GET", "/api/journal", undefined, AS)).json.posts[0].photos;
  /** Older than any upload still in progress, as the sweep sees it. */
  const age = () => h.tripDb.prepare("UPDATE journal_photos SET created_at='2026-01-01T00:00:00.000Z' WHERE status='pending'").run();
  /** R2 in the worker's hands, with `put` replaced for one test. */
  const withPut = (put: (real: R2Bucket, key: string, body: never, o: never) => Promise<unknown>) => {
    const real = realFiles();
    h.env.FILES = new Proxy(real, { get: (t, p) => (p === "put" ? (k: string, b: never, o: never) => put(real, k, b, o) : typeof Reflect.get(t, p) === "function" ? Reflect.get(t, p).bind(t) : Reflect.get(t, p)) });
  };
  const restore = h_restore;

  beforeEach(async () => {
    restore();
    for (const o of (await h.files.list({ prefix: `${tripPrefix(FIXTURE_TRIP.id)}journal/` })).objects) await h.files.delete(o.key);
    await h.tripDb.prepare("DELETE FROM pending_r2_deletions").run();
    await h.call("POST", "/api/journal", post("post-2001"), AS);
  });
  afterEach(() => restore());

  it("a failed R2 put frees the slot, and the retry lands once", async () => {
    withPut(() => Promise.reject(new Error("r2 down")));
    expect((await photo("post-2001", "photo-2001")).status).toBe(500);
    expect(await rows()).toEqual([]);
    restore();
    expect((await photo("post-2001", "photo-2001")).status).toBe(201);
    expect(await objects()).toHaveLength(1);
    expect(await feedPhotos()).toEqual(["photo-2001"]);
  });

  it("D1 failing after the object is stored leaves nothing behind, and the retry lands once", async () => {
    h.failD1(/UPDATE journal_photos SET status/);
    expect((await photo("post-2001", "photo-2002")).status).toBe(500);
    await h.scheduled();
    expect(await objects()).toEqual([]);
    expect((await photo("post-2001", "photo-2002")).status).toBe(201);
    await h.scheduled();
    expect(await objects()).toHaveLength(1);
    expect(await feedPhotos()).toEqual(["photo-2002"]);
  });

  it("when the compensation fails too, the upload stays hidden and the sweep cleans it up", async () => {
    h.failD1(/UPDATE journal_photos SET status/);
    h.failD1(/INSERT INTO pending_r2_deletions/);
    expect((await photo("post-2001", "photo-2003")).status).toBe(500);
    expect((await rows())[0].status).toBe("pending");
    expect(await feedPhotos()).toEqual([]);
    expect((await h.call("GET", "/api/journal/photos/photo-2003", undefined, AS)).status).toBe(404);
    await h.scheduled();
    expect(await objects()).toHaveLength(1); // not stale yet: a retry could still finish it
    await age();
    await h.scheduled();
    await h.scheduled();
    expect(await rows()).toEqual([]);
    expect(await objects()).toEqual([]);
    expect(await queuedDeletes()).toEqual([]);
  });

  it("interrupted after the object is stored, a retry finishes the same reservation", async () => {
    h.failD1(/UPDATE journal_photos SET status/);
    h.failD1(/INSERT INTO pending_r2_deletions/);
    await photo("post-2001", "photo-2004");
    expect((await photo("post-2001", "photo-2004")).status).toBe(201);
    expect(await rows()).toMatchObject([{ id: "photo-2004", status: "ready" }]);
    expect(await objects()).toHaveLength(1);
  });

  it("a sweep that fails is tried again", async () => {
    h.failD1(/UPDATE journal_photos SET status/);
    h.failD1(/INSERT INTO pending_r2_deletions/);
    await photo("post-2001", "photo-2005");
    await age();
    h.failR2Delete(1);
    await h.scheduled();
    expect(await rows()).toEqual([]);
    expect(await objects()).toHaveLength(1);
    expect(await queuedDeletes()).toHaveLength(1);
    await h.scheduled();
    expect(await objects()).toEqual([]);
    expect(await queuedDeletes()).toEqual([]);
  });

  it("deleting a post removes access at once and retries R2 until the photos are gone", async () => {
    await photo("post-2001", "photo-2006");
    h.failR2Delete(1);
    expect((await h.call("DELETE", "/api/journal/post-2001", undefined, AS)).status).toBe(200);
    expect(await rows()).toEqual([]);
    expect(await objects()).toHaveLength(1);
    expect(await queuedDeletes()).toHaveLength(1);
    await h.scheduled();
    expect(await objects()).toEqual([]);
    expect(await queuedDeletes()).toEqual([]);
  });

  it("a D1 failure while deleting changes nothing, so the delete can be repeated", async () => {
    await photo("post-2001", "photo-2007");
    h.failD1(/DELETE FROM journal_posts/);
    expect((await h.call("DELETE", "/api/journal/post-2001", undefined, AS)).status).toBe(500);
    expect(await rows()).toHaveLength(1);
    expect(await objects()).toHaveLength(1);
    expect((await h.call("DELETE", "/api/journal/post-2001", undefined, AS)).status).toBe(200);
    expect(await objects()).toEqual([]);
  });

  it("a post deleted while its photo uploads leaves no object", async () => {
    let release!: () => void;
    const stored = new Promise<void>((r) => (release = r));
    withPut(async (real, k, b, o) => {
      await real.put(k, b, o);
      release();
    });
    const upload = photo("post-2001", "photo-2008");
    await stored;
    await h.call("DELETE", "/api/journal/post-2001", undefined, AS);
    await upload;
    restore();
    await h.scheduled();
    expect(await objects()).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  /** A retry finished while this upload was failing: the row is ready and shares this upload's object. */
  it("a failed upload never deletes the object a finished retry is using", async () => {
    let first = true;
    withPut(async (real, k, b, o) => {
      if (!first) return real.put(k, b, o);
      first = false;
      await real.put(k, b, o);
      await h.tripDb.prepare("UPDATE journal_photos SET status='ready' WHERE id='photo-2011'").run();
      throw new Error("r2 down");
    });
    expect((await photo("post-2001", "photo-2011")).status).toBe(500);
    restore();
    expect(await queuedDeletes()).toEqual([]);
    await h.scheduled();
    expect(await objects()).toHaveLength(1);
    expect(await feedPhotos()).toEqual(["photo-2011"]);
    expect((await h.call("GET", "/api/journal/photos/photo-2011", undefined, AS)).status).toBe(200);
  });

  it("a retry that finishes just as the release runs keeps the object", async () => {
    withPut(async (real, k, b, o) => {
      await real.put(k, b, o);
      h.beforeNextBatch(async () => {
        await h.tripDb.prepare("UPDATE journal_photos SET status='ready' WHERE id='photo-2014'").run();
      });
      throw new Error("r2 down");
    });
    expect((await photo("post-2001", "photo-2014")).status).toBe(500);
    restore();
    expect(await queuedDeletes()).toEqual([]);
    expect(await objects()).toHaveLength(1);
    expect((await h.call("GET", "/api/journal/photos/photo-2014", undefined, AS)).status).toBe(200);
  });

  it("an update that commits but reports failure keeps the photo", async () => {
    // The photo's own database commits the update, then the answer is lost on the way back.
    const real = h.env.TRIP_DB;
    let thrown = false;
    h.env.TRIP_DB = {
      idFromName: (n: string) => real.idFromName(n),
      get: (id: never) => {
        const stub = real.get(id) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
        return new Proxy(stub, {
          get(t, p) {
            if (p === "stmtAll")
              return async (w: { sql: string }) => {
                const r = await t.stmtAll(w);
                if (thrown || !w.sql.startsWith("UPDATE journal_photos SET status")) return r;
                thrown = true;
                return { ok: false, error: "lost the answer" };
              };
            const v = Reflect.get(t, p);
            return typeof v === "function" ? v.bind(t) : v;
          },
        });
      },
    } as never;
    try {
      expect((await photo("post-2001", "photo-2012")).status).toBe(500);
    } finally {
      h.env.TRIP_DB = real;
    }
    expect(await queuedDeletes()).toEqual([]);
    expect(await objects()).toHaveLength(1);
    expect((await photo("post-2001", "photo-2012")).status).toBe(200);
    expect((await h.call("GET", "/api/journal/photos/photo-2012", undefined, AS)).status).toBe(200);
  });

  it("the sweep leaves an upload that finished after it looked", async () => {
    h.failD1(/UPDATE journal_photos SET status/);
    h.failD1(/INSERT INTO pending_r2_deletions/);
    await photo("post-2001", "photo-2013");
    await age();
    h.beforeNextBatch(async () => {
      await h.tripDb.prepare("UPDATE journal_photos SET status='ready' WHERE id='photo-2013'").run();
    });
    await h.inTrip(() => sweepJournalUploads(h.env));
    expect(await queuedDeletes()).toEqual([]);
    expect(await rows()).toMatchObject([{ id: "photo-2013", status: "ready" }]);
  });

  it("concurrent uploads can't pass the per-person photo cap", async () => {
    const results = await Promise.all(Array.from({ length: 14 }, (_, i) => photo("post-2001", `photo-30${String(i).padStart(2, "0")}`)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(10);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect(await rows()).toHaveLength(10);
    expect(await objects()).toHaveLength(10);
  });

  it("a retry of a photo on its own post succeeds without a second object", async () => {
    expect((await photo("post-2001", "photo-2009")).status).toBe(201);
    expect((await photo("post-2001", "photo-2009")).status).toBe(200);
    expect(await objects()).toHaveLength(1);
  });

  it("a photo id already used on another post fails", async () => {
    await h.call("POST", "/api/journal", post("post-2002"), AS);
    expect((await photo("post-2001", "photo-2010")).status).toBe(201);
    const res = await photo("post-2002", "photo-2010");
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("journal_photo_id_used");
    expect(await rows()).toMatchObject([{ id: "photo-2010", post_id: "post-2001" }]);
  });

  it("a post id someone else used fails instead of reporting success", async () => {
    const res = await h.call("POST", "/api/journal", post("post-2001", { body: "not mine" }), { as: "casey@example.com" });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("journal_post_id_used");
    expect((await h.call("GET", "/api/journal", undefined, AS)).json.posts[0].body).toBe("Great duck");
  });

  it("a rate-limited upload says when to come back", async () => {
    for (let i = 0; i < 30; i++) await photo("post-2001", `photo-4${String(i).padStart(4, "0")}`).then(() => h.tripDb.prepare("DELETE FROM journal_photos").run());
    const res = await photo("post-2001", "photo-49999");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
  }, 20_000); // 31 real uploads through the worker
});

describe("photo captions (F20)", () => {
  const up = (id: string, caption?: string) =>
    h.call("PUT", `/api/journal/post-3001/photos/${id}`, undefined, { as: "blair@example.com", headers: { "content-type": "image/jpeg", ...(caption === undefined ? {} : { "x-journal-caption": encodeURIComponent(caption) }) }, raw: new Uint8Array([1, 2, 3]) });
  beforeEach(() => h.call("POST", "/api/journal", post("post-3001"), { as: "blair@example.com" }));

  it("keeps a caption, in any language, for family too; photos without one stay valid", async () => {
    await up("photo-3001", "兵马俑 at dusk");
    await up("photo-3002");
    const [p] = (await h.call("GET", "/api/journal", undefined, { as: FAMILY })).json.posts;
    expect(p.photos).toEqual(["photo-3001", "photo-3002"]);
    expect(p.captions).toEqual({ "photo-3001": "兵马俑 at dusk" });
  });

  it("strips control characters from a caption", async () => {
    await up("photo-3005", "line\u0000one\ntwo\u009f");
    const [p] = (await h.call("GET", "/api/journal", undefined, { as: FAMILY })).json.posts;
    expect(p.captions["photo-3005"]).toBe("line one two");
  });

  it("refuses a caption that's too long or malformed", async () => {
    expect((await up("photo-3003", "x".repeat(301))).status).toBe(400);
    const res = await h.call("PUT", "/api/journal/post-3001/photos/photo-3004", undefined, { as: "blair@example.com", headers: { "content-type": "image/jpeg", "x-journal-caption": "%E4%" }, raw: new Uint8Array([1]) });
    expect(res.status).toBe(400);
  });
});

describe("the family plan file", () => {
  it("family get the family file at content.json; travelers keep the full one", async () => {
    const family = await h.call("GET", "/content/content.json", undefined, { as: FAMILY });
    expect(family.json.family).toBe(true);
    expect((await h.call("GET", "/content/content.json", undefined, { as: "blair@example.com" })).json.family).toBeUndefined();
    expect((await h.call("GET", "//CONTENT//content.JSON", undefined, { as: FAMILY })).json?.days?.[0]?.notes).toBeUndefined();
    expect((await h.call("GET", "/content/pages.json", undefined, { as: FAMILY })).json).toEqual([]);
    expect((await h.call("GET", "/content/es-MX/content.json", undefined, { as: FAMILY })).json.family).toBe(true);
  });
});

/** The second copy of every file: what is copied, how long an old copy stays, what an accident cannot take, and putting files back. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setLogSink } from "../src/shared/log-core";
import { metered } from "./d1-budget";
import { COPY_KEEP_DAYS, FILES_PER_TICK, fileCopyTick, tooManyGone } from "./file-copies";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";

let h: Harness;
const T = FIXTURE_TRIP.id;
const ADMIN = { as: "alex@example.com" };
beforeAll(async () => void (h = await createHarness()), 60_000);
afterAll(() => h.dispose());

const lines: { event: string; level: string; fields: Record<string, unknown> }[] = [];
const keysOf = async (b: R2Bucket) => {
  const out: string[] = [];
  for (let cursor: string | undefined; ; ) {
    const page = await b.list({ cursor });
    out.push(...page.objects.map((o) => o.key));
    if (!page.truncated) return out.sort();
    cursor = page.cursor;
  }
};
/** What the copies are of, without the version in each name. */
const copied = async () => (await keysOf(h.copies)).map((k) => k.slice(0, k.lastIndexOf("@")));
const put = (key: string, text = key) => h.files.put(key, text, { httpMetadata: { contentType: "text/plain" } });
const at = (day: number, hour = 10) => new Date(Date.UTC(2027, 2, 1 + day, hour));
/** Ticks until nothing is left to do that day. */
const runDay = async (day: number) => {
  let n = 0;
  for (let i = 0; i < 12; i++) n += await fileCopyTick(h.env, at(day));
  return n;
};
/** The copy bucket, with one of its methods failing. */
const failing = (method: string) => new Proxy(h.copies, { get: (t, p) => (p === method ? async () => Promise.reject(new Error("injected")) : Reflect.get(t, p)) });
const events = (name: string) => lines.filter((l) => l.event === name);

beforeEach(async () => {
  await h.reset();
  for (const b of [h.files, h.copies]) {
    const keys = await keysOf(b);
    if (keys.length) await b.delete(keys);
  }
  h.env.FILES_COPY = h.copies;
  h.env.BACKUPS = undefined;
  lines.length = 0;
  setLogSink((l) => lines.push(l as never));
});
afterEach(() => {
  setLogSink(null);
  h.env.FILES_COPY = undefined;
  h.env.BACKUPS = "off";
});

describe("the daily copy", () => {
  it("copies a trip's files, its database backups and the shared files, each once, with its type", async () => {
    const all = [`backups/${T}/2027-03-01.sql.gz`, "shared/look/a.png", `trips/${T}/journal/p1/photo`, `trips/${T}/uploads/i/ticket (1).pdf`];
    for (const k of all) await put(k);
    await put(`archive/${T}/g1/manifest.json`); // a deleted trip's export is meant to go: never copied
    expect(await runDay(0)).toBe(4);
    expect(await copied()).toEqual(all);
    const [first] = await keysOf(h.copies);
    const copy = (await h.copies.get(first))!;
    expect(await copy.text()).toBe(all[0]);
    expect(copy.httpMetadata?.contentType).toBe("text/plain");
    expect(await runDay(1)).toBe(0);
    await put(`trips/${T}/new`);
    expect(await runDay(1)).toBe(0); // checked today already
    expect(await runDay(2)).toBe(1);
  });

  it("takes a few at a time and goes on next tick, marking the day done only when every file has its copy", async () => {
    for (let i = 0; i < FILES_PER_TICK + 2; i++) await put(`trips/${T}/f${i}`);
    h.env.D1_QUERY_LIMIT = "1000";
    try {
      const done = () => h.db.prepare("SELECT checked_on, files FROM file_copy_runs WHERE owner=?").bind(T).first();
      // The shared files sort first, and there are none.
      expect(await fileCopyTick(metered(h.env), at(0))).toBe(0);
      expect(await fileCopyTick(metered(h.env), at(0))).toBe(FILES_PER_TICK);
      expect(await done()).toBeNull();
      expect(await fileCopyTick(metered(h.env), at(0))).toBe(2);
      expect(await done()).toEqual({ checked_on: "2027-03-01", files: FILES_PER_TICK + 2 });
    } finally {
      h.env.D1_QUERY_LIMIT = undefined;
    }
  });

  it("waits for the day's database backup, until 03:00 UTC", async () => {
    await put(`trips/${T}/a`);
    await h.db.prepare("UPDATE trips SET last_backup_at='2027-02-28T00:10:00.000Z'").run();
    for (let i = 0; i < 3; i++) await fileCopyTick(h.env, at(0, 1));
    expect(await copied()).toEqual([]);
    await h.db.prepare("UPDATE trips SET last_backup_at='2027-03-01T01:10:00.000Z'").run();
    await fileCopyTick(h.env, at(0, 1));
    expect(await copied()).toEqual([`trips/${T}/a`]);
    await h.db.prepare("UPDATE trips SET last_backup_at='2027-03-01T01:10:00.000Z'").run();
    await put(`trips/${T}/b`);
    await fileCopyTick(h.env, at(1, 3));
    await fileCopyTick(h.env, at(1, 3));
    expect(await copied()).toHaveLength(2);
  });

  it.each([
    ["no second bucket", () => void (h.env.FILES_COPY = undefined)],
    ["backups off", () => void (h.env.BACKUPS = "off")],
  ])("does nothing with %s", async (_why, off) => {
    await put(`trips/${T}/a`);
    off();
    expect(await runDay(0)).toBe(0);
    expect(await keysOf(h.copies)).toEqual([]);
  });

  it("a file that cannot be copied is logged without its name, and tried again after an hour", async () => {
    await put(`trips/${T}/secret-name`);
    h.env.FILES_COPY = failing("put");
    await runDay(0);
    expect(events("backup.files_failed")).toEqual([expect.objectContaining({ level: "error", fields: { trip: T } })]);
    expect(JSON.stringify(lines)).not.toContain("secret-name");
    h.env.FILES_COPY = h.copies;
    expect(await fileCopyTick(h.env, at(0))).toBe(0);
    expect(await fileCopyTick(h.env, at(0, 12))).toBe(1);
  });

  it("leaves nothing of a trip whose delete overtook the copying", async () => {
    await put(`trips/${T}/a`);
    h.env.FILES_COPY = new Proxy(h.copies, {
      get: (t, p) => (p === "put" ? async (...a: unknown[]) => (await h.db.prepare("UPDATE trips SET life='deleting' WHERE id=?").bind(T).run(), (Reflect.get(t, p) as (...x: unknown[]) => unknown)(...a)) : Reflect.get(t, p)),
    });
    try {
      await runDay(0);
      expect(await keysOf(h.copies)).toEqual([]);
    } finally {
      await h.db.prepare("UPDATE trips SET life='active' WHERE id=?").bind(T).run();
    }
  });
});

describe("the timer", () => {
  it("copies a file and the day's database backup on the scheduled tick", async () => {
    await put(`trips/${T}/a`);
    await h.db.prepare("UPDATE trips SET last_backup_at=NULL, backup_attempt_at=NULL").run();
    for (let i = 0; i < 3; i++) await h.scheduled();
    expect(await copied()).toEqual([expect.stringMatching(`^backups/${T}/`), `trips/${T}/a`]);
  });
});

describe("the same bucket bound twice", () => {
  it("copies nothing and removes nothing, however long it stays so", async () => {
    await put(`trips/${T}/only`);
    h.env.FILES_COPY = h.files;
    for (const day of [0, 1, 40, 80]) await runDay(day);
    expect(await keysOf(h.files)).toEqual([`trips/${T}/only`]);
    expect(events("backup.files_failed").length).toBeGreaterThan(0);
  });
});

describe("files that change while they are copied", () => {
  it("one deleted before it was read is not counted, and the day is done only after another look", async () => {
    await put(`trips/${T}/stays`);
    await put(`trips/${T}/vanishes`);
    await fileCopyTick(h.env, at(0)); // the shared files: none
    const real = h.env.FILES!;
    h.env.FILES = new Proxy(real, { get: (t, p) => (p === "get" ? async (k: string) => (k.endsWith("/vanishes") ? (await real.delete(k), null) : real.get(k)) : Reflect.get(t, p)) });
    try {
      expect(await fileCopyTick(h.env, at(0))).toBe(1);
      const row = () => h.db.prepare("SELECT checked_on, files FROM file_copy_runs WHERE owner=?").bind(T).first();
      expect(await row()).toBeNull();
      expect(await fileCopyTick(h.env, at(0))).toBe(0);
      expect(await row()).toEqual({ checked_on: "2027-03-01", files: 1 });
    } finally {
      h.env.FILES = real;
    }
  });

  it("notes thousands of missing files over several ticks within the query budget, and then holds them", async () => {
    await put(`trips/${T}/left`);
    await runDay(0);
    const real = (await h.copies.list({ prefix: `trips/${T}/` })).objects;
    const many = Array.from({ length: 9500 }, (_, i) => ({ key: `trips/${T}/m${i}@${"0".repeat(32)}`, size: 1, etag: "e", uploaded: new Date() }));
    h.env.FILES_COPY = new Proxy(h.copies, { get: (t, p) => (p === "list" ? async (o: { prefix: string }) => ({ objects: o.prefix.startsWith("trips/") ? [...real, ...many] : [], truncated: false }) : Reflect.get(t, p)) });
    await fileCopyTick(h.env, at(1)); // the shared files
    const noted = async () => (await h.db.prepare("SELECT COUNT(*) AS n FROM file_copy_gone").first<{ n: number }>())?.n;
    const seen: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      await fileCopyTick(h.env, at(1));
      seen.push(await noted());
    }
    expect(seen).toEqual([4000, 8000, 9500]);
    expect(events("backup.files_held")).toHaveLength(1);
  });
});

describe("old copies", () => {
  it("leaves alone what it did not put in the copy bucket", async () => {
    await h.copies.put(`trips/${T}/by-hand`, "x");
    for (const day of [0, 1, 40]) await runDay(day);
    expect(await keysOf(h.copies)).toEqual([`trips/${T}/by-hand`]);
  });


  it("a replaced file keeps both versions and a deleted one its copy, for 30 days from when it was seen gone", async () => {
    await put(`trips/${T}/kept`);
    await put(`trips/${T}/replaced`, "one");
    await put(`trips/${T}/deleted`);
    await runDay(0);
    await put(`trips/${T}/replaced`, "two");
    await h.files.delete(`trips/${T}/deleted`);
    await runDay(1);
    expect(await copied()).toEqual([`trips/${T}/deleted`, `trips/${T}/kept`, `trips/${T}/replaced`, `trips/${T}/replaced`]);
    await runDay(1 + COPY_KEEP_DAYS);
    expect(await copied()).toHaveLength(4);
    await runDay(2 + COPY_KEEP_DAYS);
    expect(await copied()).toEqual([`trips/${T}/kept`, `trips/${T}/replaced`]);
    expect(await (await h.copies.get((await keysOf(h.copies))[1]))!.text()).toBe("two");
  });

  it("a file that came back starts again: its copy is not removed on the old date", async () => {
    await put(`trips/${T}/a`);
    await put(`trips/${T}/b`);
    await runDay(0);
    await h.files.delete(`trips/${T}/a`);
    await runDay(1);
    await put(`trips/${T}/a`);
    await runDay(2);
    await h.files.delete(`trips/${T}/a`);
    await runDay(20);
    await runDay(40);
    expect(await copied()).toContain(`trips/${T}/a`);
  });

  it("a list that cannot be read never counts as files gone", async () => {
    await put(`trips/${T}/a`);
    await runDay(0);
    const real = h.env.FILES!;
    h.env.FILES = new Proxy(real, { get: (t, p) => (p === "list" ? async () => Promise.reject(new Error("injected")) : Reflect.get(t, p)) });
    try {
      await runDay(1);
    } finally {
      h.env.FILES = real;
    }
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM file_copy_gone").first<{ n: number }>())?.n).toBe(0);
  });

  it("most files gone at once: no copy is removed, each day says so, and an operator can say it was meant", async () => {
    for (let i = 0; i < 8; i++) await put(`trips/${T}/f${i}`);
    await runDay(0);
    await h.files.delete([0, 1, 2, 3, 4, 5].map((i) => `trips/${T}/f${i}`));
    await runDay(1);
    await runDay(40);
    expect(await copied()).toHaveLength(8);
    expect(events("backup.files_held").map((l) => [l.level, l.fields])).toEqual([1, 40].map(() => ["error", { trip: T, count: 6 }]));
    const release = (confirm: string) => h.call("POST", `/api/admin/trips/${T}/file-copies/release`, { confirm }, ADMIN);
    expect((await h.call("GET", `/api/admin/trips/${T}/file-copies`, undefined, ADMIN)).json).toMatchObject({ checked_on: "2027-04-10", files: 2, old: 6, held: true });
    expect((await release("other")).status).toBe(400);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(at(40, 12));
      // A release that cannot read the lists changes nothing: the hold stays.
      h.env.FILES_COPY = failing("list");
      expect((await release(T)).status).toBe(500);
      h.env.FILES_COPY = failing("delete"); // nor one that cannot remove what is due
      expect((await release(T)).status).toBe(500);
      h.env.FILES_COPY = h.copies;
      await runDay(41);
      expect(await copied()).toHaveLength(8);
      expect(events("backup.files_held")).toHaveLength(3);
      vi.setSystemTime(at(41, 12));
      expect((await release(T)).json).toEqual({ removed: 6 });
    } finally {
      vi.useRealTimers();
    }
    lines.length = 0;
    await runDay(42);
    expect(events("backup.files_held")).toEqual([]);
    expect(await copied()).toEqual([`trips/${T}/f6`, `trips/${T}/f7`]);
  });

  it("counts files, not versions or database backups, as gone", () => {
    const old = (...keys: string[]) => keys.map((key) => ({ key: `${key}@e` }));
    const five = ["a", "b", "c", "d", "e"];
    expect(tooManyGone(old(...five), new Set(["x", "y", "z", "w"]))).toBe(true);
    expect(tooManyGone(old(...five), new Set(["v", "x", "y", "z", "w"]))).toBe(false); // half
    expect(tooManyGone(old("a", "b", "c", "d"), new Set())).toBe(false); // four
    expect(tooManyGone(old(...five), new Set(five))).toBe(false); // replaced, all still there
    expect(tooManyGone(old(...five.map((k) => `backups/t/${k}`)), new Set())).toBe(false);
  });
});

describe("putting files back", () => {
  const restore = (body: object, who: object = ADMIN) => h.call("POST", `/api/admin/trips/${T}/file-copies/restore`, body, who);

  it("counts first, then brings back what went missing since that day, and touches nothing that is there", async () => {
    for (const k of ["early", "lost", "replaced", "kept"]) await put(`trips/${T}/${k}`, `${k} 1`);
    await put("shared/look.png");
    await runDay(0);
    await h.files.delete(`trips/${T}/early`);
    await runDay(1);
    await put(`trips/${T}/lost`, "lost 2");
    await put(`trips/${T}/replaced`, "replaced 2");
    await runDay(2);
    await h.files.delete([`trips/${T}/lost`, "shared/look.png"]);
    await runDay(5);
    expect((await restore({ since: "2027-03-05" })).json).toMatchObject({ missing: 2, restored: 0, left: 2 });
    expect(await h.files.head(`trips/${T}/lost`)).toBeNull();
    expect((await restore({ since: "2027-03-05", confirm: T })).json).toMatchObject({ missing: 2, restored: 2, left: 0 });
    const text = async (k: string) => (await h.files.get(k))?.text();
    expect(await text(`trips/${T}/lost`)).toBe("lost 2"); // the newest copy, not the one before it
    expect(await text("shared/look.png")).toBe("shared/look.png");
    expect(await text(`trips/${T}/replaced`)).toBe("replaced 2");
    expect(await h.files.head(`trips/${T}/early`)).toBeNull(); // deleted before that day, on purpose
    expect((await h.files.head(`trips/${T}/lost`))?.httpMetadata?.contentType).toBe("text/plain");
    expect((await restore({ since: "2027-03-05" })).json.missing).toBe(0);
  });

  it("brings back a file deleted today, before any check has seen it gone", async () => {
    await put(`trips/${T}/a`);
    await runDay(0);
    await h.files.delete(`trips/${T}/a`);
    expect((await restore({ since: "2027-03-01", confirm: T })).json.restored).toBe(1);
  });

  it("uses what the file last held when it had gone back to an earlier version", async () => {
    for (const [day, text] of ["A", "B", "A"].entries()) {
      await put(`trips/${T}/f`, text);
      await runDay(day);
    }
    await h.files.delete(`trips/${T}/f`);
    expect((await restore({ since: "2027-03-01", confirm: T })).json.restored).toBe(1);
    expect(await (await h.files.get(`trips/${T}/f`))?.text()).toBe("A");
  });

  it("leaves out database backups past their own 30 days", async () => {
    for (const day of ["2020-01-01", "2099-01-01"]) await put(`backups/${T}/${day}.sql.gz`);
    await runDay(0);
    await h.files.delete(["2020-01-01", "2099-01-01"].map((d) => `backups/${T}/${d}.sql.gz`));
    expect((await restore({ since: "2027-03-01" })).json.missing).toBe(1);
  });

  it("but not the only backup of a trip that has not changed for longer", async () => {
    await put(`backups/${T}/2020-01-01.sql.gz`);
    await runDay(0);
    await h.files.delete(`backups/${T}/2020-01-01.sql.gz`);
    expect((await restore({ since: "2027-03-01", confirm: T })).json.restored).toBe(1);
  });

  it("counts only what it wrote: a file put there meanwhile stays, and a copy that is gone is said to be lost", async () => {
    for (const k of ["back", "gone", "plain"]) await put(`trips/${T}/${k}`);
    await runDay(0);
    await h.files.delete(["back", "gone", "plain"].map((k) => `trips/${T}/${k}`));
    h.env.FILES_COPY = new Proxy(h.copies, {
      get: (t, p) =>
        p === "get"
          ? async (key: string) => {
              if (key.startsWith(`trips/${T}/back@`)) await put(`trips/${T}/back`, "theirs");
              return key.startsWith(`trips/${T}/gone@`) ? null : t.get(key);
            }
          : Reflect.get(t, p),
    });
    expect((await restore({ since: "2027-03-01", confirm: T })).json).toMatchObject({ missing: 3, restored: 1, lost: 1, left: 0 });
    expect(await (await h.files.get(`trips/${T}/back`))?.text()).toBe("theirs");
  });

  it("holds no more than about 40 MB of files at once", async () => {
    const MB = 1024 * 1024;
    let now = 0;
    let most = 0;
    const list = [1, 2, 3].map((n) => ({ key: `trips/${T}/big${n}@${String(n).repeat(32)}`, size: 25 * MB, etag: "e", uploaded: new Date() }));
    h.env.FILES_COPY = new Proxy(h.copies, {
      get: (t, p) => {
        if (p === "list") return async (o: { prefix: string }) => ({ objects: list.filter((x) => x.key.startsWith(o.prefix)), truncated: false });
        if (p !== "get") return Reflect.get(t, p);
        return async () => {
          most = Math.max(most, ++now);
          await new Promise((r) => setTimeout(r, 20));
          now--;
          return { arrayBuffer: async () => new ArrayBuffer(8) };
        };
      },
    });
    expect((await restore({ since: "2027-03-01", confirm: T })).json).toMatchObject({ missing: 3, restored: 2, left: 1 });
    expect(most).toBe(1);
  });

  it("is an operator's, needs a real day and the trip's own id, and says when no second bucket is set up", async () => {
    expect((await restore({ since: "2027-03-01" }, { as: "blair@example.com" })).status).toBe(403);
    expect((await restore({ since: "yesterday" })).status).toBe(400);
    expect((await restore({ since: "2027-03-01", confirm: "other" })).status).toBe(400);
    h.env.FILES_COPY = undefined;
    expect((await restore({ since: "2027-03-01" })).status).toBe(503);
    expect((await h.call("GET", `/api/admin/trips/${T}/file-copies`, undefined, ADMIN)).status).toBe(503);
  });
});

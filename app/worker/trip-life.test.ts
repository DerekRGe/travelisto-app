/**
 * A trip's life after it ends (roadmap U.5c), through the real Worker in the Node harness: the timer archives a trip a set number of
 * days after its last date; an archived trip still serves reads and refuses every write (one guard); an admin archives, restores and
 * changes the days; deleting needs an archived trip and its name, writes a checked export under archive/<id>/ first, then removes the
 * trip's database, files, hostname and memberships; a failure midway leaves the trip or a complete export and the next call carries
 * on; and the timer removes the export 30 days later (a fake clock).
 */
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { createHarness, TRIAGE_TOKEN, type Harness } from "./test-harness";
import { archiveDue, ARCHIVE_AFTER_DAYS_DEFAULT } from "./trip-life";
import { backupTick } from "./backup";
import { countStorageTick } from "./usage";

let h: Harness;
const PORTAL = "portal.test";
const ADMIN = "alex@example.com";
const base = readTripSettings();
/** A trip that ended long ago (archived at the next tick), and one that ends next year. */
const past = { ...base, dates: { start: "2020-01-01", end: "2020-01-10", windowStart: "2020-01-01", windowEnd: "2020-01-10" } };
const future = { ...base, dates: { start: "2099-01-01", end: "2099-01-10", windowStart: "2099-01-01", windowEnd: "2099-01-10" } };
let n = 0;
/** A new trip for each test (a deleted one does not come back). */
async function newTrip(settings: typeof base, name = "Old Trip") {
  n++;
  const id = `life-${n}`;
  await h.addTrip(id, `${id}.test`, { ...settings, name });
  return { id, host: `${id}.test` };
}
const admin = (method: string, path: string, body?: unknown) => h.call(method, `/api/admin${path}`, body, { as: ADMIN, host: PORTAL });
const life = async (id: string) => (await h.db.prepare("SELECT life FROM trips WHERE id=?").bind(id).first<{ life: string }>())?.life ?? null;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h?.dispose());
beforeEach(async () => {
  await h.reset();
  h.env.PORTAL_HOST = PORTAL;
  await h.db.prepare("UPDATE trips SET life='active', archived_at=NULL, restored_at=NULL, archive_after_days=NULL").run();
});
afterEach(() => vi.useRealTimers());

describe("archiving", () => {
  it("the day a trip is archived: 90 days after its last date by default, or after a restore", () => {
    expect(ARCHIVE_AFTER_DAYS_DEFAULT).toBe(90);
    expect(archiveDue("2027-02-14", null, null)).toBe("2027-05-15");
    expect(archiveDue("2027-02-14", 7, null)).toBe("2027-02-21");
    expect(archiveDue("2027-02-14", 7, "2027-06-01T10:00:00.000Z")).toBe("2027-06-08");
  });

  it("a trip archived by the timer refuses a write and still serves a read", async () => {
    const old = await newTrip(past);
    const soon = await newTrip(future, "Next Trip");
    await h.scheduled();
    expect(await life(old.id)).toBe("archived");
    expect(await life(soon.id)).toBe("active");
    // Reads: the members still read it.
    for (const p of ["/api/trip/settings", "/api/journal", "/api/plan/draft", "/api/me"]) expect((await h.call("GET", p, undefined, { as: ADMIN, host: old.host })).status, p).toBe(200);
    // Writes: refused in one place, whatever the route, whoever asks (a member, an owner, the triage token).
    for (const [m, p, b] of [
      ["POST", "/api/journal", { text: "x" }],
      ["PATCH", "/api/trip/settings", { shortName: "x" }],
      ["PUT", "/api/journal/seen", {}],
      ["POST", "/api/backlog", { title: "x" }],
    ] as const) {
      const r = await h.call(m, p, b, { as: ADMIN, host: old.host });
      expect(r.status, `${m} ${p}`).toBe(409);
      expect(r.json.code).toBe("trip_archived");
    }
    expect((await h.call("POST", "/api/triage/plan/publish", {}, { host: old.host, headers: { authorization: `Bearer ${TRIAGE_TOKEN}` } })).status).toBe(409);
    // Still open: the person's own settings ("You" in Settings), and feedback about the app (roadmap U.7): the guard lets it through to its own route, which answers this incomplete report itself.
    expect((await h.call("PUT", "/api/me/prefs", { lang: "en" }, { as: ADMIN, host: old.host })).status).toBe(200);
    expect((await h.call("POST", "/api/feedback", { kind: "problem", text: "x" }, { as: ADMIN, host: old.host })).status).toBe(400);
    // The app is told, so it can show the trip read-only; an active trip is not.
    expect((await h.call("GET", "/api/me", undefined, { as: ADMIN, host: old.host })).json.archived).toBe(true);
    expect((await h.call("GET", "/api/me", undefined, { as: ADMIN, host: soon.host })).json.archived).toBeUndefined();
    // The trip that has not ended takes writes as before.
    expect((await h.call("PATCH", "/api/trip/settings", { shortName: "Next" }, { as: ADMIN, host: soon.host })).status).toBe(200);
  });

  it("a booking email to an archived trip is refused", async () => {
    const old = await newTrip(past);
    await h.call("POST", `/api/admin/trips/${old.id}/archive`, {}, { as: ADMIN, host: PORTAL });
    const r = await h.email("alex@example.com", "From: alex@example.com\r\nSubject: x\r\n\r\nhello", { to: await h.bookingAddress(old.id) });
    expect(r.rejected).toMatch(/archived/);
  });

  it("an admin archives at once, restores, and changes the days per trip; the timer then counts from the restore", async () => {
    const t = await newTrip(future);
    expect((await admin("POST", `/trips/${t.id}/archive`)).status).toBe(200);
    expect(await life(t.id)).toBe("archived");
    expect((await h.call("POST", "/api/journal", { text: "x" }, { as: ADMIN, host: t.host })).status).toBe(409);
    expect((await admin("POST", `/trips/${t.id}/restore`)).status).toBe(200);
    expect(await life(t.id)).toBe("active");

    const old = await newTrip(past);
    await admin("POST", `/trips/${old.id}/archive`);
    await admin("POST", `/trips/${old.id}/restore`);
    await h.scheduled(); // ended in 2020, but restored today: not archived again for 90 days
    expect(await life(old.id)).toBe("active");
    expect((await admin("PUT", `/trips/${old.id}/archive-after`, { days: 0 })).status).toBe(200);
    await h.scheduled();
    expect(await life(old.id)).toBe("archived");

    const kept = await newTrip(past);
    expect((await admin("PUT", `/trips/${kept.id}/archive-after`, { days: 3650 })).status).toBe(200);
    await h.scheduled();
    expect(await life(kept.id)).toBe("active");
    expect((await admin("PUT", `/trips/${kept.id}/archive-after`, { days: -1 })).status).toBe(400);
    expect((await h.db.prepare("SELECT action FROM admin_changes WHERE trip_id=? ORDER BY at").bind(t.id).all<{ action: string }>()).results.map((r) => r.action)).toEqual(["trip_archived", "trip_restored"]);
    for (const as of ["blair@example.com", "mum@example.com"]) expect((await h.call("POST", `/api/admin/trips/${t.id}/archive`, {}, { as, host: PORTAL })).status).toBe(403);
  });
});

describe("deleting", () => {
  async function seeded() {
    const t = await newTrip(past, "Gone Trip");
    await h.tripDbFor(t.id).prepare("INSERT INTO meta (key,value,updated_at) VALUES ('kept','yes','t')").run();
    await h.files.put(`trips/${t.id}/uploads/item-1/ticket.pdf`, "a ticket");
    await h.files.put(`trips/${t.id}/journal/p-1.jpg`, new Uint8Array([1, 2, 3, 4, 5]));
    return t;
  }
  const keys = async (prefix: string) => (await h.files.list({ prefix })).objects.map((o) => o.key).sort();
  /** Archive at once, then let the settle time pass (Q.2): every server's trip cache knows by then that it is archived. */
  async function archiveSettled(id: string) {
    await admin("POST", `/trips/${id}/archive`);
    await h.db.prepare("UPDATE trips SET archived_at='2020-02-01T00:00:00.000Z' WHERE id=?").bind(id).run();
  }

  it("needs an archived trip, archived at least a minute ago, and its name typed exactly, and removes nothing until then", async () => {
    const t = await seeded();
    expect((await admin("POST", `/trips/${t.id}/delete`, { confirm_name: "Gone Trip" })).status).toBe(409); // not archived
    await admin("POST", `/trips/${t.id}/archive`);
    const soon = await admin("POST", `/trips/${t.id}/delete`, { confirm_name: "Gone Trip" });
    expect(soon.status).toBe(409); // archived just now: a server may still hold it as active
    expect(soon.json.code).toBe("archive_settling");
    await archiveSettled(t.id);
    for (const name of ["gone trip", "Gone", "", undefined]) expect((await admin("POST", `/trips/${t.id}/delete`, { confirm_name: name })).status, String(name)).toBe(400);
    expect((await h.call("POST", `/api/admin/trips/${t.id}/delete`, { confirm_name: "Gone Trip" }, { as: "blair@example.com", host: PORTAL })).status).toBe(403);
    expect(await keys(`trips/${t.id}/`)).toHaveLength(2);
    expect(await keys(`archive/${t.id}/`)).toEqual([]);
    expect(await life(t.id)).toBe("archived");
  });

  it("leaves a checked export, removes the trip's database, files, hostname and memberships, and the export is gone after 30 days", async () => {
    const t = await seeded();
    await archiveSettled(t.id);
    const looked = [`${t.id} https://example.org/a`, `${t.id}-2 https://example.org/a`];
    await h.db.batch(looked.map((url) => h.db.prepare("INSERT INTO link_previews (url,ok,title,fetched_at) VALUES (?,1,'Private',?)").bind(url, Date.now())));
    const r = await admin("POST", `/trips/${t.id}/delete`, { confirm_name: "  Gone Trip " });
    expect(r.status, r.text).toBe(200);
    expect(r.json.stage).toBe("done");
    // What its people looked up goes too, so a new trip given the same id never answers from it; another trip's stays.
    expect((await h.db.prepare("SELECT url FROM link_previews").all()).results).toEqual([{ url: looked[1] }]);
    // The export: this generation's folder, the database and manifest the delete selected (each attempt writes its own).
    const row = (await h.db.prepare("SELECT generation, export_prefix, db_key, manifest_key, lease_owner, lease_until FROM trip_deletions WHERE trip_id=?").bind(t.id).first<Record<string, string | number | null>>())!;
    const g = `archive/${t.id}/g1/`;
    expect(row).toMatchObject({ generation: 1, export_prefix: g, lease_owner: null, lease_until: null });
    expect(row.db_key).toMatch(new RegExp(`^${g}database-[0-9a-f-]{36}\\.sql\\.gz$`));
    expect(row.manifest_key).toMatch(new RegExp(`^${g}manifest-[0-9a-f-]{36}\\.json$`));
    expect(await keys(`archive/${t.id}/`)).toEqual([row.db_key, `${g}files/journal/p-1.jpg`, `${g}files/uploads/item-1/ticket.pdf`, row.manifest_key].sort());
    const sql = gunzipSync(new Uint8Array(await (await h.files.get(String(row.db_key)))!.arrayBuffer())).toString("utf8");
    expect(sql).toMatch(/INSERT INTO "?meta"?.*'kept'/);
    expect(sql).toMatch(/-- roster: .*"name":"Alex"/);
    expect(sql.trimEnd()).toMatch(/-- end: rows=\d+$/);
    expect(await (await h.files.get(`${g}files/uploads/item-1/ticket.pdf`))!.text()).toBe("a ticket");
    const manifest = JSON.parse(await (await h.files.get(String(row.manifest_key)))!.text());
    expect(manifest.files).toMatchObject({ prefix: `${g}files/`, count: 2, bytes: 13 });
    expect(manifest.database.key).toBe(row.db_key);
    expect(manifest.settings.name).toBe("Gone Trip");
    // The trip is gone: files, database, index row (its hostname answers nothing), memberships.
    expect(await keys(`trips/${t.id}/`)).toEqual([]);
    expect(await h.db.prepare("SELECT id FROM trips WHERE id=?").bind(t.id).first()).toBeNull();
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trip_members WHERE trip_id=?").bind(t.id).first<{ n: number }>())?.n).toBe(0);
    expect((await h.call("GET", "/api/trip/settings", undefined, { as: ADMIN, host: t.host })).status).toBe(404);
    expect((await h.tripDbFor(t.id).prepare("SELECT COUNT(*) AS n FROM meta WHERE key='kept'").first<{ n: number }>())?.n).toBe(0);
    expect((await admin("GET", "/deletions")).json.deletions).toEqual([expect.objectContaining({ trip_id: t.id, name: "Gone Trip", stage: "done" })]);

    // The timer keeps the export 30 days, then removes it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 29 * 86_400_000);
    await h.scheduled();
    expect(await keys(`archive/${t.id}/`)).toHaveLength(4);
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    await h.scheduled();
    expect(await keys(`archive/${t.id}/`)).toEqual([]);
    expect((await h.db.prepare("SELECT stage FROM trip_deletions WHERE trip_id=?").bind(t.id).first<{ stage: string }>())?.stage).toBe("purged");
  });

  it("a failure before the export is complete leaves the trip as it was; the next call carries on and finishes", async () => {
    const t = await seeded();
    await archiveSettled(t.id);
    const real = h.env.FILES!;
    // The manifest cannot be written: the export is not complete, so nothing may be removed.
    h.env.FILES = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === "put") return (key: string, ...rest: unknown[]) => (/manifest[^/]*\.json$/.test(key) ? Promise.reject(new Error("injected R2 failure")) : (target.put as (...a: unknown[]) => unknown)(key, ...rest));
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    try {
      const r = await admin("POST", `/trips/${t.id}/delete`, { confirm_name: "Gone Trip" });
      expect(r.status).toBe(202);
      expect(r.json).toMatchObject({ stage: "export_manifest", last_error: "export_failed" });
    } finally {
      h.env.FILES = real;
    }
    expect(await life(t.id)).toBe("archived");
    expect(await keys(`trips/${t.id}/`)).toHaveLength(2);
    expect((await h.call("GET", "/api/trip/settings", undefined, { as: ADMIN, host: t.host })).status).toBe(200); // still served, read-only

    // A failure after the export: a file cannot be removed. The export is complete; the trip has left service.
    h.failR2Delete(1);
    const mid = await admin("POST", `/trips/${t.id}/delete`, { confirm_name: "Gone Trip" });
    expect(mid.json).toMatchObject({ stage: "remove_files", last_error: "remove_failed" });
    expect((await keys(`archive/${t.id}/g1/`)).some((k) => /manifest-.*\.json$/.test(k))).toBe(true);
    expect((await h.call("GET", "/api/trip/settings", undefined, { as: ADMIN, host: t.host })).status).toBe(404);

    // The timer carries on with it.
    await h.scheduled();
    expect((await h.db.prepare("SELECT stage FROM trip_deletions WHERE trip_id=?").bind(t.id).first<{ stage: string }>())?.stage).toBe("done");
    expect(await keys(`trips/${t.id}/`)).toEqual([]);
    expect(await h.db.prepare("SELECT id FROM trips WHERE id=?").bind(t.id).first()).toBeNull();
  });

  it("removes the second copies of the trip's files and backups too, and no other trip's", async () => {
    const t = await seeded();
    const mine = [`trips/${t.id}/uploads/a@1`, `backups/${t.id}/2026-01-01.sql.gz@1`];
    const other = `trips/${t.id}-2/uploads/a@1`;
    for (const k of [...mine, other]) await h.copies.put(k, "x");
    await h.db.prepare("INSERT INTO file_copy_runs (owner, checked_on) VALUES (?,'2026-01-01')").bind(t.id).run();
    await h.db.prepare("INSERT INTO file_copy_gone (copy_key, owner, gone_at) VALUES (?,?,'t')").bind(mine[0], t.id).run();
    h.env.FILES_COPY = h.copies;
    try {
      await archiveSettled(t.id);
      expect((await admin("POST", `/trips/${t.id}/delete`, { confirm_name: "Gone Trip" })).json).toMatchObject({ stage: "done" });
      for (const k of mine) expect(await h.copies.head(k), k).toBeNull();
      expect(await h.copies.head(other)).not.toBeNull();
      for (const table of ["file_copy_runs", "file_copy_gone"]) expect(await h.db.prepare(`SELECT owner FROM ${table} WHERE owner=?`).bind(t.id).first(), table).toBeNull();
    } finally {
      h.env.FILES_COPY = undefined;
      await h.copies.delete(other);
    }
  });
});

/**
 * Roadmap Q.2 (findings N2, N3, N6, N7; docs/evidence/Q.2/protocol.md): one fenced protocol for a delete. Each test pauses real I/O
 * with a deferred promise or a statement hold and moves the clock with a fake Date; none sleeps. Each was run against the code
 * before the fix and failed (docs/evidence/Q.2/before.txt).
 */
describe("the deletion fence (Q.2)", () => {
  type Deferred = { key: string; reached: Promise<void>; release: () => void; fail: (e: Error) => void };
  /** FILES, with every `put` whose key matches `re` held until the test lets it go (or fails it). */
  function holdPuts(re: RegExp) {
    const real = h.env.FILES!;
    const held: Deferred[] = [];
    const waiting: { n: number; resolve: (d: Deferred) => void }[] = [];
    h.env.FILES = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === "put")
          return (key: string, ...rest: unknown[]) => {
            if (!re.test(key)) return (target.put as (...a: unknown[]) => unknown)(key, ...rest);
            let release!: () => void;
            let fail!: (e: Error) => void;
            let reached!: () => void;
            const gate = new Promise<void>((ok, no) => ((release = ok), (fail = no)));
            const d: Deferred = { key, reached: new Promise<void>((r) => (reached = r)), release, fail };
            held.push(d);
            reached();
            for (const w of waiting.filter((x) => x.n < held.length)) {
              waiting.splice(waiting.indexOf(w), 1);
              w.resolve(held[w.n]);
            }
            return gate.then(() => (target.put as (...a: unknown[]) => unknown)(key, ...rest));
          };
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    return {
      /** The n-th held put (0-based), once it has been reached. */
      nth: (n: number) => (held[n] ? Promise.resolve(held[n]) : new Promise<Deferred>((resolve) => waiting.push({ n, resolve }))),
      /** FILES as it was, and every held put let go (so a failed test does not leave a request waiting). */
      restore: () => {
        h.env.FILES = real;
        for (const d of held) d.release();
      },
    };
  }
  /** FILES with the manifest's `put` failing: the export is never complete. */
  function failManifest() {
    const real = h.env.FILES!;
    h.env.FILES = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === "put") return (key: string, ...rest: unknown[]) => (/manifest[^/]*\.json$/.test(key) ? Promise.reject(new Error("injected R2 failure")) : (target.put as (...a: unknown[]) => unknown)(key, ...rest));
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    return () => {
      h.env.FILES = real;
    };
  }
  async function seeded() {
    const t = await newTrip(past, "Gone Trip");
    await h.files.put(`trips/${t.id}/uploads/item-1/ticket.pdf`, "a ticket");
    return t;
  }
  /** Archived, and long enough ago that no server can still hold it as active (the settle time). */
  async function archived(t: { id: string }) {
    expect((await admin("POST", `/trips/${t.id}/archive`)).status).toBe(200);
    await h.db.prepare("UPDATE trips SET archived_at='2020-02-01T00:00:00.000Z' WHERE id=?").bind(t.id).run();
  }
  const del = (t: { id: string }) => admin("POST", `/trips/${t.id}/delete`, { confirm_name: "Gone Trip" });
  const deletion = (id: string) => h.db.prepare("SELECT * FROM trip_deletions WHERE trip_id=?").bind(id).first<Record<string, string | number | null>>();
  const keys = async (prefix: string) => (await h.files.list({ prefix })).objects.map((o) => o.key).sort();
  /** The database export the delete selected (before 0088 there was one fixed key). */
  async function selectedExport(id: string): Promise<string> {
    const row = await deletion(id);
    const key = (row?.db_key as string | undefined) ?? `archive/${id}/database.sql.gz`;
    const obj = await h.files.get(key);
    return obj ? gunzipSync(new Uint8Array(await obj.arrayBuffer())).toString("utf8") : "";
  }
  const journalPost = (id: string) => ({ id, trip_date: "2020-01-05", body: "Written after the restore" });

  it("N2: after the database export, a restore is refused while the delete is open, so no acknowledged write is deleted unexported", async () => {
    const t = await seeded();
    await archived(t);
    const put = failManifest();
    try {
      expect((await del(t)).json).toMatchObject({ stage: "export_manifest", last_error: "export_failed" });
    } finally {
      put();
    }
    // A person's own settings are in the trip's database: open on an archived trip, refused once its delete is open.
    const prefs = await h.call("PUT", "/api/me/prefs", { lang: "en" }, { as: ADMIN, host: t.host });
    const restore = await admin("POST", `/trips/${t.id}/restore`);
    // A traveler writes, if the trip took the restore.
    const write = await h.call("POST", "/api/journal", journalPost("post-9001"), { as: ADMIN, host: t.host });
    await h.scheduled(); // the timer carries on with the delete
    const gone = (await h.db.prepare("SELECT id FROM trips WHERE id=?").bind(t.id).first()) === null;
    const lost = write.status < 300 && gone && !(await selectedExport(t.id)).includes("post-9001");
    expect(lost, "an acknowledged write was deleted without being exported").toBe(false);
    expect(restore.status).toBe(409);
    expect(restore.json.code).toBe("trip_deleting");
    expect(write.status).toBe(409);
    expect(prefs.status).toBe(409);
    expect(prefs.json.code).toBe("trip_deleting");
    expect((await deletion(t.id))?.stage).toBe("done");
  });

  it("N2: a restore while the export's manifest is still being written is refused, and the delete finishes", async () => {
    const t = await seeded();
    await archived(t);
    const puts = holdPuts(/manifest[^/]*\.json$/);
    let running: Promise<unknown> | undefined;
    try {
      running = del(t);
      const m = await puts.nth(0);
      const restore = await admin("POST", `/trips/${t.id}/restore`);
      m.release();
      await running;
      const nowLife = await life(t.id);
      expect(restore.status === 200 && nowLife !== "active", "the restore was taken, then the old delete took the trip out of service").toBe(false);
      expect(restore.status).toBe(409);
    } finally {
      puts.restore();
      await running;
    }
    expect((await deletion(t.id))?.stage).toBe("done");
  });

  it("N2: the timer and a delete request never carry on an old delete of a trip that was restored (a delete begun before 0088)", async () => {
    const t = await seeded();
    // A row left by the earlier engine: the export stages under way, then the trip restored and active again.
    await h.db
      .prepare("INSERT INTO trip_deletions (trip_id,name,hostname,stage,requested_by,requested_at,updated_at,db_rows,db_bytes) VALUES (?1,'Gone Trip',?2,'export_manifest','x','2020-03-01T00:00:00.000Z','2020-03-01T00:00:00.000Z',1,1)")
      .bind(t.id, t.host)
      .run();
    await h.db.prepare("UPDATE trips SET life='active', restored_at=? WHERE id=?").bind(new Date().toISOString(), t.id).run();
    await h.scheduled();
    expect(await life(t.id)).toBe("active");
    expect(await keys(`trips/${t.id}/`)).toHaveLength(1);
    const again = await del(t);
    expect(again.status).toBe(409);
    expect(await life(t.id)).toBe("active");
    expect(await keys(`trips/${t.id}/`)).toHaveLength(1);
    const row = await deletion(t.id);
    expect(row?.stage).toBe("done");
    expect(row?.cancelled_at).toBeTruthy();
  });

  it("a delete begun before 0088 (no generation folder, no selected keys) carries on to the end with its export at the old keys", async () => {
    const t = await seeded();
    await archived(t);
    // The earlier engine had exported the database to its one fixed key and was copying files when the new Worker arrived.
    await h.files.put(`archive/${t.id}/database.sql.gz`, new Uint8Array([1]));
    await h.db
      .prepare("INSERT INTO trip_deletions (trip_id,name,hostname,stage,requested_by,requested_at,updated_at,db_rows,db_bytes,lease_until) VALUES (?1,'Gone Trip',?2,'export_files','x',?3,?3,1,1,'2020-01-01T00:00:00.000Z')")
      .bind(t.id, t.host, new Date().toISOString())
      .run();
    await h.scheduled();
    const row = await deletion(t.id);
    expect(row).toMatchObject({ stage: "done", generation: 1, export_prefix: null, db_key: null });
    expect(row?.manifest_key).toMatch(new RegExp(`^archive/${t.id}/manifest-[0-9a-f-]{36}\\.json$`));
    const manifest = JSON.parse(await (await h.files.get(String(row?.manifest_key)))!.text());
    expect(manifest.database.key).toBe(`archive/${t.id}/database.sql.gz`);
    expect(manifest.files.prefix).toBe(`archive/${t.id}/files/`);
    expect(await keys(`archive/${t.id}/files/`)).toEqual([`archive/${t.id}/files/uploads/item-1/ticket.pdf`]);
  });

  it("a trip id deleted, purged and used again is deleted as generation 2, in its own folder; never by an incidental reset", async () => {
    const t = await seeded();
    await archived(t);
    await h.db.prepare("INSERT INTO trip_switches (trip_id,name,turned_on_at,turned_on_by) VALUES (?,?,?,?)").bind(t.id, "a-switch", new Date().toISOString(), "x").run();
    expect((await del(t)).status).toBe(200);
    await h.db.prepare("UPDATE trip_deletions SET stage='purged', purged_at=updated_at WHERE trip_id=?").bind(t.id).run();
    await h.addTrip(t.id, t.host, { ...past, name: "Gone Trip" });
    // The new trip with the old id inherits no early switch.
    expect(await h.db.prepare("SELECT COUNT(*) AS n FROM trip_switches WHERE trip_id=?").bind(t.id).first<{ n: number }>()).toEqual({ n: 0 });
    await h.files.put(`trips/${t.id}/uploads/item-2/new.pdf`, "new");
    await archived(t);
    expect((await del(t)).status).toBe(200);
    const row = await deletion(t.id);
    expect(row).toMatchObject({ stage: "done", generation: 2, export_prefix: `archive/${t.id}/g2/`, cancelled_at: null });
    expect(await keys(`archive/${t.id}/g2/files/`)).toEqual([`archive/${t.id}/g2/files/uploads/item-2/new.pdf`]);
    // A delete that is done (its export kept) is never begun again over it.
    await h.addTrip(t.id, t.host, { ...past, name: "Gone Trip" });
    await archived(t);
    expect((await del(t)).json.code).toBe("export_kept");
    expect((await deletion(t.id))?.generation).toBe(2);
  });

  it("rolling back past 0088: the previous Worker's delete statements run on the new schema, and the new Worker carries on what it began", async () => {
    // worker/trip-life.ts at 41b5754 (before Q.2), verbatim: its upsert, lease, stage move and release.
    const OLD_UPSERT = `INSERT INTO trip_deletions (trip_id,name,hostname,stage,requested_by,requested_at,updated_at) VALUES (?1,?2,?3,'export_db',?4,?5,?5)
     ON CONFLICT(trip_id) DO UPDATE SET name=excluded.name, hostname=excluded.hostname, stage='export_db', requested_by=excluded.requested_by, requested_at=excluded.requested_at,
       cursor=NULL, files=0, bytes=0, db_rows=NULL, db_bytes=NULL, exported_at=NULL, deleted_at=NULL, export_expires_at=NULL, purged_at=NULL, attempts=0, last_error=NULL, lease_until=NULL, updated_at=excluded.updated_at`;
    const OLD_LEASE = "UPDATE trip_deletions SET lease_until=?1 WHERE trip_id=?2 AND (lease_until IS NULL OR lease_until < ?3)";
    const OLD_MOVE = "UPDATE trip_deletions SET stage=?1, cursor=NULL, updated_at=?2, db_rows=?4, db_bytes=?5, files=0, bytes=0 WHERE trip_id=?3";
    const OLD_RELEASE = "UPDATE trip_deletions SET lease_until=NULL WHERE trip_id=?";
    const t = await seeded();
    await archived(t);
    const at = new Date().toISOString();
    expect((await h.db.prepare(OLD_UPSERT).bind(t.id, "Gone Trip", t.host, "x", at).run()).meta.changes).toBe(1);
    expect((await h.db.prepare(OLD_LEASE).bind(new Date(Date.now() + 60_000).toISOString(), t.id, at).run()).meta.changes).toBe(1);
    await h.files.put(`archive/${t.id}/database.sql.gz`, new Uint8Array([1])); // what the previous Worker's export_db wrote
    expect((await h.db.prepare(OLD_MOVE).bind("export_files", at, t.id, 1, 1).run()).meta.changes).toBe(1);
    expect((await h.db.prepare(OLD_RELEASE).bind(t.id).run()).meta.changes).toBe(1);
    // The new columns keep their defaults: to the new Worker this is a delete begun before 0088 (old keys, nothing selected).
    expect(await deletion(t.id)).toMatchObject({ generation: 1, lease_owner: null, export_prefix: null, db_key: null });
    // Rolled forward: the new Worker carries it on with the export where the previous one put it, and the restore stays refused.
    expect((await admin("POST", `/trips/${t.id}/restore`)).status).toBe(409);
    expect((await del(t)).status).toBe(200);
    const row = await deletion(t.id);
    const manifest = JSON.parse(await (await h.files.get(String(row?.manifest_key)))!.text());
    expect(manifest.database.key).toBe(`archive/${t.id}/database.sql.gz`);
  });

  it("N3: a portal upload to an archived or deleting trip is refused with no row and no file; an onboarding trip still takes one", async () => {
    const send = (id: string) => h.call("POST", `/api/portal/trips/${id}/resources?filename=plan.csv`, undefined, { as: ADMIN, host: PORTAL, raw: "day,place\n1,Lisbon\n", headers: { "content-type": "text/csv" } });
    const nothingStored = async (id: string) => {
      expect((await h.tripDbFor(id).prepare("SELECT COUNT(*) AS n FROM resources").first<{ n: number }>())?.n).toBe(0);
      expect((await h.tripDbFor(id).prepare("SELECT COUNT(*) AS n FROM pending_r2_deletions").first<{ n: number }>())?.n).toBe(0);
      expect(await keys(`trips/${id}/resources/`)).toEqual([]);
    };
    const old = await seeded();
    await archived(old);
    const a = await send(old.id);
    expect(a.status).toBe(409);
    expect(a.json.code).toBe("trip_archived");
    await nothingStored(old.id);

    const going = await seeded();
    await archived(going);
    const put = failManifest();
    try {
      await del(going); // stops at the manifest: the export is under way
    } finally {
      put();
    }
    const b = await send(going.id);
    expect(b.status).toBe(409);
    expect(b.json.code).toBe("trip_deleting");
    await nothingStored(going.id);

    const fresh = await newTrip(future, "New Trip");
    await h.db.prepare("UPDATE trips SET status='pending_address' WHERE id=?").bind(fresh.id).run();
    const c = await send(fresh.id);
    expect(c.status, c.text).toBe(201);
    expect(await keys(`trips/${fresh.id}/resources/`)).toHaveLength(1);
  });

  it("N3: an upload paused across the archive and the start of the delete is refused and leaves nothing, or is in the export", async () => {
    const t = await seeded();
    const held = h.hold(/INSERT INTO resources/);
    const upload = h.call("POST", `/api/portal/trips/${t.id}/resources?filename=plan.csv`, undefined, { as: ADMIN, host: PORTAL, raw: "day,place\n1,Lisbon\n", headers: { "content-type": "text/csv" } });
    await held.reached;
    await archived(t);
    const put = failManifest();
    try {
      expect((await del(t)).json).toMatchObject({ stage: "export_manifest" });
    } finally {
      put();
    }
    held.release();
    const r = await upload;
    const rows = (await h.tripDbFor(t.id).prepare("SELECT id FROM resources").all<{ id: string }>()).results;
    expect(r.status).toBe(409);
    expect(rows).toEqual([]);
    expect(await keys(`trips/${t.id}/resources/`)).toEqual([]);
  });

  it("N6: two deletes started at once keep one generation; the second never rewinds the first's stage or clears its lease", async () => {
    const t = await seeded();
    await archived(t);
    const first = h.hold(/^INSERT INTO trip_deletions/);
    const p1 = del(t);
    await first.reached;
    const second = h.hold(/^INSERT INTO trip_deletions/);
    const p2 = del(t);
    await second.reached; // both have read "no delete yet"
    // The first creates the delete, takes the lease and finishes the database export; it waits at its next stage.
    const exported = h.hold(/^UPDATE trip_deletions SET stage=/);
    first.release();
    await exported.reached;
    const next = h.hold(/^UPDATE trip_deletions SET stage=/);
    exported.release();
    await next.reached;
    const during = await deletion(t.id);
    expect(during?.stage).toBe("export_files");
    // The second now initializes, and is held where it would take the lease.
    const leaseTry = h.hold(/^UPDATE trip_deletions SET lease_until=/);
    second.release();
    await leaseTry.reached;
    const after = await deletion(t.id);
    expect(after?.stage, "the second start rewound the first's progress").toBe("export_files");
    expect(after?.lease_until, "the second start cleared the first's lease").toBe(during?.lease_until);
    expect(after?.generation ?? 1).toBe(during?.generation ?? 1);
    leaseTry.release();
    expect((await p2).status).toBe(202); // the lease is the first's
    next.release();
    expect((await p1).status).toBe(200);
    expect(await keys(`archive/${t.id}/`)).toEqual(expect.arrayContaining([expect.stringMatching(/manifest[^/]*\.json$/)]));
    expect((await keys(`archive/${t.id}/`)).filter((k) => /database[^/]*\.sql\.gz$/.test(k))).toHaveLength(1); // one worker exported
  });

  it("N7: a worker whose lease expired during an R2 write cannot select its export, advance the stage or release its successor's lease", async () => {
    const t = await seeded();
    await archived(t);
    vi.useFakeTimers({ toFake: ["Date"] });
    const puts = holdPuts(/database[^/]*\.sql\.gz$/);
    let a: Promise<{ status: number }> | undefined;
    let b: Promise<{ status: number }> | undefined;
    try {
      a = del(t);
      const aPut = await puts.nth(0);
      vi.setSystemTime(Date.now() + 61_000); // past the lease
      b = del(t);
      const bPut = await puts.nth(1);
      const successor = await deletion(t.id);
      aPut.release();
      await a;
      const now = await deletion(t.id);
      expect(now?.stage, "the expired worker advanced the stage").toBe("export_db");
      expect(now?.lease_until, "the expired worker released its successor's lease").toBe(successor?.lease_until);
      expect(now?.lease_until).not.toBeNull();
      expect(now?.db_key ?? null).toBeNull();
      bPut.release();
      expect((await b).status).toBe(200);
      const done = await deletion(t.id);
      expect(done?.db_key, "the expired worker's export was selected").toBe(bPut.key);
      expect(aPut.key).not.toBe(bPut.key);
      const manifestKey = (await keys(`archive/${t.id}/`)).find((k) => k === done?.manifest_key);
      const manifest = JSON.parse(await (await h.files.get(manifestKey ?? `archive/${t.id}/manifest.json`))!.text());
      expect(manifest.database.key).toBe(bPut.key);
    } finally {
      puts.restore();
      await Promise.allSettled([a, b]);
    }
  });

  // ---------- the residual paths the independent review found (Q.17): long uploads, the timer, backups and joining ----------

  /**
   * A request body that sends `first`, then waits for the test's `finish()` to send `rest` and end: a phone on a poor connection.
   * `waiting` resolves once the route has read `first` and is waiting for more (so it is past the archive guard).
   */
  function slowBody(first: string, rest: string) {
    const enc = new TextEncoder();
    let n = 0;
    let finish!: () => void;
    let reading!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const waiting = new Promise<void>((r) => (reading = r));
    const stream = new ReadableStream<Uint8Array>(
      {
        async pull(ctrl) {
          if (n++ === 0) return ctrl.enqueue(enc.encode(first));
          reading();
          await gate;
          ctrl.enqueue(enc.encode(rest));
          ctrl.close();
        },
      },
      { highWaterMark: 0 },
    );
    return { stream, waiting, finish };
  }
  const uploadCsv = (t: { host: string }, raw: BodyInit) => h.call("POST", "/api/trip/resources?filename=plan.csv", undefined, { as: ADMIN, host: t.host, raw, headers: { "content-type": "text/csv" } });

  it("Q.17 R-a: a trip-host upload whose body arrives after the trip was archived and deleted is refused, leaves no file and does not bring its database back", async () => {
    const t = await seeded();
    const body = slowBody("day,place\n", "1,Lisbon\n");
    const upload = uploadCsv(t, body.stream);
    await body.waiting; // past the archive guard while the trip was active; the phone is still sending
    await archived(t);
    expect((await del(t)).json.stage).toBe("done");
    expect(h.tripDbTables(t.id)).toBe(0);
    body.finish();
    const r = await upload;
    expect(r.status, "a deleted trip took the upload").toBe(409);
    expect(r.json.code).toBe("trip_deleting");
    expect(await keys(`trips/${t.id}/`), "a deleted trip's file was left in the bucket").toEqual([]);
    expect(h.tripDbTables(t.id), "the deleted trip's database was brought back").toBe(0);
  });

  it("Q.17 R-a: a trip-host upload whose write lands after the delete's export is refused, and one that lands after its removal is cleared away", async () => {
    // The write lands after the database export (the delete stopped at its manifest): refused, so nothing acknowledged is unexported.
    const t = await seeded();
    const held = h.hold(/INSERT INTO resources/);
    const upload = uploadCsv(t, "day,place\n1,Lisbon\n");
    await held.reached;
    await archived(t);
    const put = failManifest();
    try {
      expect((await del(t)).json).toMatchObject({ stage: "export_manifest" });
    } finally {
      put();
    }
    held.release();
    const r = await upload;
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("trip_deleting");
    expect((await del(t)).json.stage).toBe("done"); // the delete finishes: what the refused upload left goes with the trip
    expect(await keys(`trips/${t.id}/`)).toEqual([]);

    // The write lands after the whole delete (its files listed and removed, its database destroyed): refused, its file removed, and
    // the database its write brought back destroyed again.
    const u = await seeded();
    const late = h.hold(/INSERT INTO resources/);
    const second = uploadCsv(u, "day,place\n1,Lisbon\n");
    await late.reached;
    await archived(u);
    expect((await del(u)).json.stage).toBe("done");
    late.release();
    const r2 = await second;
    expect(r2.status, "a deleted trip took the upload").toBe(409);
    expect(await keys(`trips/${u.id}/`), "a deleted trip's file was left in the bucket").toEqual([]);
    expect(h.tripDbTables(u.id), "the deleted trip's database was left re-created").toBe(0);
  });

  it("Q.17 R-a: a JSON write whose body took longer than the settle margin asks the fence again, and is refused once the trip's delete is open", async () => {
    const t = await seeded();
    vi.useFakeTimers({ toFake: ["Date"] });
    const body = slowBody('{"type":"idea",', '"title":"Written while the trip was being deleted"}');
    const write = h.call("POST", "/api/backlog", undefined, { as: ADMIN, host: t.host, raw: body.stream, headers: { "content-type": "application/json" } });
    await body.waiting;
    vi.setSystemTime(Date.now() + 61_000); // the body takes a minute: the trip is archived and its delete takes the export meanwhile
    await archived(t);
    const put = failManifest();
    try {
      expect((await del(t)).json).toMatchObject({ stage: "export_manifest" });
    } finally {
      put();
    }
    body.finish();
    const r = await write;
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("trip_deleting");
    // A body that comes in at once is not asked about again (the guard's answer still holds): an active trip takes it as before.
    const fresh = await newTrip(future, "New Trip");
    expect((await h.call("POST", "/api/backlog", { type: "idea", title: "x" }, { as: ADMIN, host: fresh.host })).status).toBe(201);
  });

  it("Q.17 R-b: a trip archived, or deleted, after the timer loaded its list of trips gets no tick, and its database is not opened again", async () => {
    const gone = await newTrip(future, "Gone Trip");
    const shut = await newTrip(future, "Shut Trip");
    await h.files.put(`trips/${gone.id}/uploads/item-1/ticket.pdf`, "a ticket");
    const held = h.hold(/FROM pending_r2_deletions/); // in the first trip's tick: the list of trips is loaded
    const tick = h.scheduled();
    await held.reached;
    await archived(shut);
    await archived(gone);
    expect((await del(gone)).json.stage).toBe("done");
    const from = h.tripDbsTouched().length;
    held.release();
    await tick;
    const touched = h.tripDbsTouched().slice(from);
    expect(touched, "a trip archived after the timer loaded its list was ticked").not.toContain(shut.id);
    expect(touched, "a trip deleted after the timer loaded its list was ticked").not.toContain(gone.id);
    expect(h.tripDbTables(gone.id), "the deleted trip's database was re-created").toBe(0);
    // The storage count works from the same list: a trip deleted since is not counted (its database is not opened again).
    expect(await countStorageTick(h.env, [{ id: gone.id, storageCountedOn: null }])).toBe(0);
    expect(h.tripDbTables(gone.id), "the storage count re-created the deleted trip's database").toBe(0);
  });

  it("Q.17 R-c: a backup that ends after the trip's files were removed leaves none behind; none is begun, daily or by the operator, while a delete is open", async () => {
    h.env.BACKUPS = undefined;
    const onlyDue = (id: string) => h.db.prepare("UPDATE trips SET last_backup_at=?, backup_attempt_at=NULL WHERE id<>?").bind(new Date().toISOString(), id).run();
    try {
      const t = await seeded();
      await h.tripDbFor(t.id).prepare("INSERT INTO meta (key,value,updated_at) VALUES ('kept','yes','t')").run();
      await onlyDue(t.id);
      const puts = holdPuts(/^backups\//);
      let running: Promise<number> | undefined;
      try {
        running = backupTick(h.env);
        const put = await puts.nth(0);
        await archived(t);
        expect((await del(t)).json.stage).toBe("done");
        put.release();
        await running;
      } finally {
        puts.restore();
        await Promise.allSettled([running]);
      }
      expect(await keys(`backups/${t.id}/`), "a deleted trip's database export was left in the bucket").toEqual([]);
      expect(h.tripDbTables(t.id), "the deleted trip's database was left re-created").toBe(0);

      // A delete is open (its export taken, stopped at the manifest): the operator's backup is refused, and the daily one passes it by.
      const u = await seeded();
      await archived(u);
      const put = failManifest();
      try {
        expect((await del(u)).json).toMatchObject({ stage: "export_manifest" });
      } finally {
        put();
      }
      const now = await h.call("POST", `/api/admin/trips/${u.id}/backups`, {}, { as: ADMIN }); // the operator's routes on a trip database answer on a trip's hostname
      expect(now.status, "a backup was taken of a trip being deleted").toBe(409);
      expect(now.json.code).toBe("trip_deleting");
      await onlyDue(u.id);
      await backupTick(h.env);
      expect(await keys(`backups/${u.id}/`)).toEqual([]);
    } finally {
      h.env.BACKUPS = "off";
    }
  });

  it("files put back from their second copies while the trip is deleted are refused, and none is left", async () => {
    const t = await seeded();
    const key = `trips/${t.id}/uploads/lost`;
    const copy = `${key}@${"0".repeat(32)}`;
    const others = [`trips/${t.id}-2/a@${"0".repeat(32)}`, `backups/${t.id}-2/2026-01-01.sql.gz@${"0".repeat(32)}`];
    for (const k of [copy, `trips/${t.id}/uploads/fails@${"1".repeat(32)}`, ...others]) await h.copies.put(k, "x");
    // Another file of the same few cannot be read: the restore fails, and must still wait for the one on its way.
    h.env.FILES_COPY = new Proxy(h.copies, { get: (b, p) => (p === "get" ? async (k: string) => (k.includes("/fails@") ? Promise.reject(new Error("injected")) : b.get(k)) : Reflect.get(b, p)) });
    await archived(t);
    const puts = holdPuts(/uploads\/lost$/);
    let running: ReturnType<typeof h.call> | undefined;
    try {
      running = h.call("POST", `/api/admin/trips/${t.id}/file-copies/restore`, { since: "2020-01-01", confirm: t.id }, { as: ADMIN });
      const put = await puts.nth(0);
      expect((await del(t)).json.stage).toBe("done");
      put.release();
      expect((await running).json.code).toBe("trip_deleting");
    } finally {
      puts.restore();
      await Promise.allSettled([running]);
      h.env.FILES_COPY = undefined;
    }
    expect(await keys(`trips/${t.id}/`)).toEqual([]);
    expect(await h.copies.head(copy)).toBeNull();
    for (const k of others) expect(await h.copies.head(k), k).not.toBeNull();
    await h.copies.delete(others);
  });

  it("Q.17 R-d: an invitation to a trip whose delete is open cannot be accepted; one to an archived trip still can, without writing its database", async () => {
    for (const email of ["someone@example.com", "stranger@example.com"])
      await h.db.prepare(`INSERT OR IGNORE INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,'t','t')`).bind(`u-${email}`, email.split("@")[0], email).run();
    const invite = async (t: { host: string }, email: string, name: string) => {
      const r = await h.call("POST", "/api/trip/invitations", { email, role: "traveler", name }, { as: ADMIN, host: t.host });
      expect(r.status, r.text).toBeLessThan(300);
    };
    const member = async (tripId: string, email: string) =>
      (await h.db.prepare(`SELECT COUNT(*) AS n FROM trip_members m JOIN "user" u ON u.id=m.user_id WHERE m.trip_id=? AND u.email=? AND m.left_at IS NULL`).bind(tripId, email).first<{ n: number }>())?.n ?? 0;
    const pendingId = async (email: string, tripName: string) =>
      ((await h.call("GET", "/api/portal/invitations", undefined, { as: email, host: PORTAL })).json.invitations as { id: string; trip_name: string }[]).find((i) => i.trip_name === tripName)?.id;

    // A delete is open: both ways in refuse, with a plain answer, and no membership is made.
    const t = await seeded();
    await invite(t, "someone@example.com", "Sam");
    await invite(t, "stranger@example.com", "Stan");
    const token = h.mail.link("stranger@example.com")?.token;
    await archived(t);
    const put = failManifest();
    try {
      expect((await del(t)).json).toMatchObject({ stage: "export_manifest" });
    } finally {
      put();
    }
    const byPortal = await h.call("POST", `/api/portal/invitations/${await pendingId("someone@example.com", "Gone Trip")}/accept`, {}, { as: "someone@example.com", host: PORTAL });
    expect(byPortal.status, "a trip being deleted was joined from the portal").toBe(409);
    expect(byPortal.json.code).toBe("trip_deleting");
    const byLink = await h.call("POST", `/api/invitations/${token}/accept`, {}, { as: "stranger@example.com", host: PORTAL });
    expect(byLink.status, "a trip being deleted was joined by its link").toBe(409);
    expect(byLink.json.code).toBe("trip_deleting");
    expect(await member(t.id, "someone@example.com")).toBe(0);
    expect(await member(t.id, "stranger@example.com")).toBe(0);

    // Archived, no delete: joining is allowed (members read an archived trip), and the trip's database is not written.
    const kept = await newTrip(past, "Kept Trip");
    await invite(kept, "someone@example.com", "Sam");
    await archived(kept);
    const from = h.tripDbsTouched().length;
    const joined = await h.call("POST", `/api/portal/invitations/${await pendingId("someone@example.com", "Kept Trip")}/accept`, {}, { as: "someone@example.com", host: PORTAL });
    expect(joined.status, joined.text).toBe(200);
    expect(await member(kept.id, "someone@example.com")).toBe(1);
    expect(h.tripDbsTouched().slice(from), "joining an archived trip wrote to its database").not.toContain(kept.id);
  });
});

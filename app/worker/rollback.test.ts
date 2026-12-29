/**
 * Roadmap H.15 (audit C10): the rollback docs/development/architecture.md §10 supports, shown working. Batch phase-h-2 added three migrations
 * (0074 plan revisions, 0075 logs per trip, 0076 receipt fingerprints); each only adds. Rolling the Worker back to the version before
 * them leaves those migrations applied, so the previous Worker runs against the NEW schema, next to rows the new Worker wrote.
 *
 * Here the previous Worker is its own statements, copied verbatim from `main` at 2839393 (the commit before the batch): the plan row
 * UPDATE and INSERT of worker/plan/write.ts, the receipt INSERT, SELECT and request hash of worker/idempotency.ts, and the log line
 * INSERT and roll-up upsert of worker/log.ts. Each runs against the current schema (the harness applies every migration), and what it
 * writes is read back by the current Worker through its real routes, which is the roll-forward again.
 *
 * What this proves: the SQL the previous Worker sends to the tables these migrations changed still succeeds, rows it writes stay
 * readable and writable by the new Worker, and rows the new Worker wrote are still found and replayed by the previous Worker's receipt
 * check. What it does not prove: every statement of the previous Worker (only those on the changed tables), the files in R2 (H.8 keeps a
 * copy of each new version at the fixed keys the previous Worker reads; that is worker/plan/fencing.test.ts), the client app, or a
 * rollback past a migration that renamed or rebuilt a table: the last test shows such a statement FAILS on the current schema.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import type { PlanSource } from "../src/shared/plan/source";
import { items } from "./plan/collections";
import { readRow } from "./plan/write";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = "alex@example.com";
const BLAIR = "blair@example.com";

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM comments").run();
  await h.tripDb.prepare("DELETE FROM write_receipts").run();
  await h.db.prepare("DELETE FROM log_lines").run();
  await h.db.prepare("DELETE FROM log_rollup").run();
  await h.db.prepare("DELETE FROM log_rollup_trip").run();
});

// ---- the previous Worker (2839393), verbatim ----

/** worker/plan/write.ts putRow, an existing item: `set` is items' columns less the fixed `kind`, then data and the stamp. */
const OLD_ITEM_UPDATE = "UPDATE plan_items SET status=?, data=?, updated_at=?, updated_by_id=? WHERE id=? AND updated_at=?";
/** worker/plan/write.ts putRow, a new item (keys, columns, data, stamp, then the next position in its kind). */
const OLD_ITEM_INSERT = "INSERT INTO plan_items (id, kind, status, data, updated_at, updated_by_id, position) VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position) + 1, 0) FROM plan_items WHERE kind=?))";
/** worker/idempotency.ts writeIdempotency. */
const OLD_RECEIPT_SELECT = "SELECT method, path, status, body, req_hash FROM write_receipts WHERE user_id=? AND key=?";
const OLD_RECEIPT_INSERT = "INSERT OR IGNORE INTO write_receipts (user_id,key,method,path,status,body,created_at,req_hash) VALUES (?,?,?,?,?,?,?,?)";
/** worker/idempotency.ts requestHash: SHA-256 (hex) of method, path and body. */
async function oldRequestHash(method: string, path: string, body: string): Promise<string> {
  const bytes = new TextEncoder().encode(body);
  const head = new TextEncoder().encode(`${method} ${path}\n`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", all));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** worker/log.ts persistScope. */
const LINE_COLS = "ts,day,level,service,event,outcome,request_id,trace,route,method,status,duration_ms,role,actor,version,phase,fields,error";
const OLD_LINE_INSERT = `INSERT INTO log_lines (${LINE_COLS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
const OLD_ROLLUP_UPSERT = `INSERT INTO log_rollup (day,service,event,outcome,route,step,role,status_class,n,dur_n,dur_sum,dur_max,b0,b1,b2,b3,b4) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(day,service,event,outcome,route,step,role,status_class) DO UPDATE SET n=n+excluded.n, dur_n=dur_n+excluded.dur_n, dur_sum=dur_sum+excluded.dur_sum,
               dur_max=MAX(dur_max,excluded.dur_max), b0=b0+excluded.b0, b1=b1+excluded.b1, b2=b2+excluded.b2, b3=b3+excluded.b3, b4=b4+excluded.b4`;

describe("rolling the Worker back past 0074-0076 (supported: they only add)", () => {
  it("0074: the previous Worker's plan UPDATE and INSERT run without `revision`; the new Worker reads both rows and writes them again", async () => {
    expect((await h.call("PUT", "/api/plan/source", fixture, { as: ALEX })).status).toBe(200);
    const row = structuredClone(fixture.items.restaurants.rows[0]) as Record<string, string>;
    const before = await readRow(h.tripDb, items, [row.id]);
    expect(before).not.toBeNull();
    const revisionBefore = before!.revision;

    // The previous Worker edits the row (it checks only the stamp) and adds one.
    const stamp = new Date(Date.parse(before!.updated_at) + 1000).toISOString();
    const by = h.id("Blair");
    const edited = { ...(before!.view.data as Record<string, unknown>), name_en: "Renamed by the previous Worker" };
    const status = (await h.tripDb.prepare("SELECT status FROM plan_items WHERE id=?").bind(row.id).first<{ status: string | null }>())!.status;
    const upd = await h.tripDb.prepare(OLD_ITEM_UPDATE).bind(status, JSON.stringify(edited), stamp, by, row.id, before!.updated_at).run();
    expect(upd.meta.changes).toBe(1);
    const addedId = `${row.id}-rolled-back`;
    const ins = await h.tripDb.prepare(OLD_ITEM_INSERT).bind(addedId, "restaurant", null, JSON.stringify({ ...(before!.view.data as Record<string, unknown>), id: addedId, name_en: "Added by the previous Worker" }), stamp, by, "restaurant").run();
    expect(ins.meta.changes).toBe(1);

    // The new Worker reads them: the edit kept the row's revision (an old write does not take a number), the added row has 0 (the default).
    const afterEdit = await readRow(h.tripDb, items, [row.id]);
    expect(afterEdit).toMatchObject({ updated_at: stamp, revision: revisionBefore, view: { data: { name_en: "Renamed by the previous Worker" } } });
    expect(await readRow(h.tripDb, items, [addedId])).toMatchObject({ updated_at: stamp, revision: 0 });

    // Rolled forward again: the new Worker writes both through its route, fencing on the stamp the previous Worker left.
    const again = await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: { ...row, name_en: "Back on the new Worker" }, base: stamp }, { as: BLAIR });
    expect(again.status).toBe(200);
    expect(again.json.revision).toBeGreaterThan(revisionBefore);
    const added = await h.call("PUT", `/api/plan/items/${addedId}`, { kind: "restaurant", data: { ...row, id: addedId, name_en: "Added, then edited" }, base: stamp, base_revision: 0 }, { as: BLAIR });
    expect(added.status).toBe(200);
    expect(added.json.revision).toBeGreaterThan(0);
  });

  it("0076: a receipt the previous Worker writes (no fingerprint) is replayed by the new Worker, and one the new Worker writes is found and matched by the previous Worker", async () => {
    const blair = h.id("Blair");
    const path = "/api/comments";
    const body = JSON.stringify({ target_id: "h-1", body: "Written before the rollback" });

    // The previous Worker answered a keyed comment and kept its receipt the way it did.
    const stored = JSON.stringify({ id: "cm-from-previous-worker" });
    const ins = await h.tripDb.prepare(OLD_RECEIPT_INSERT).bind(blair, "w-rollback-0001", "POST", path, 201, stored, new Date().toISOString(), await oldRequestHash("POST", path, body)).run();
    expect(ins.meta.changes).toBe(1);
    // The same request retried on the new Worker gets that answer back, and the route does not run again.
    const retried = await h.call("POST", path, undefined, { as: BLAIR, raw: body, headers: { "content-type": "application/json", "x-idempotency-key": "w-rollback-0001" } });
    expect(retried.status).toBe(201);
    expect(retried.headers.get("x-idempotent-replay")).toBe("1");
    expect(retried.text).toBe(stored);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM comments").first<{ n: number }>())!.n).toBe(0);

    // The new Worker answers a keyed comment; after a rollback the previous Worker's check finds the receipt and calls it the same request.
    const fresh = await h.call("POST", path, undefined, { as: BLAIR, raw: body, headers: { "content-type": "application/json", "x-idempotency-key": "w-rollback-0002" } });
    expect(fresh.status).toBe(201);
    const seen = await h.tripDb.prepare(OLD_RECEIPT_SELECT).bind(blair, "w-rollback-0002").first<{ method: string; path: string; status: number; body: string; req_hash: string | null }>();
    expect(seen).toMatchObject({ method: "POST", path, status: 201 });
    expect(seen!.req_hash).toBe(await oldRequestHash("POST", path, body)); // so the previous Worker replays it instead of refusing it
    expect(JSON.parse(seen!.body)).toEqual(fresh.json);
  });

  it("0075: the previous Worker's log line (no trip) and roll-up upsert succeed; the new Worker lists the line as the platform's and the counts as unattributed", async () => {
    const ts = new Date().toISOString();
    const day = ts.slice(0, 10);
    const line = await h.db
      .prepare(OLD_LINE_INSERT)
      .bind(ts, day, "warn", "api", "api.request", "error", "rq-rollback", null, "/api/x", "GET", 500, 12, "traveler", null, "v-previous", null, null, null)
      .run();
    expect(line.meta.changes).toBe(1);
    const roll = [day, "api", "api.request", "ok", "/api/health", "", "", "2xx", 1, 1, 3, 3, 1, 0, 0, 0, 0];
    await h.db.prepare(OLD_ROLLUP_UPSERT).bind(...roll).run();
    await h.db.prepare(OLD_ROLLUP_UPSERT).bind(...roll).run(); // the second takes the ON CONFLICT path

    const platform = (await h.call("GET", "/api/triage/logs?platform=1", undefined, { triage: true })).json.lines as { request_id: string; trip_id: string | null }[];
    expect(platform.filter((l) => l.request_id === "rq-rollback").map((l) => l.trip_id)).toEqual([null]);
    const rows = (await h.call("GET", "/api/triage/logs/rollup?sum=1", undefined, { triage: true })).json.rows as { route: string; trip_id: string | null; n: number }[];
    expect(rows.filter((r) => r.route === "/api/health")).toEqual([expect.objectContaining({ trip_id: "unattributed", n: 2 })]);
  });
});

describe("rolling the Worker back past a migration that renamed or rebuilt a table (not supported: roll forward)", () => {
  it("statements of a Worker from before 0055-0061 fail on the current schema", async () => {
    // Before 0055: a vote's person column was `user` and held a display name.
    await expect(h.tripDb.prepare("INSERT INTO votes (target_id,user,value,updated_at) VALUES ('h-1','Blair',1,'t')").run()).rejects.toThrow(/user/);
    // Before 0056: a spend's payer was `paid_by`.
    await expect(h.tripDb.prepare("SELECT paid_by FROM expenses").all()).rejects.toThrow(/paid_by/);
    // Before 0061 (rebuilt): a follower record's address was `email`, its adder `added_by_email`.
    await expect(h.tripDb.prepare("SELECT email, added_by_email FROM family_members").all()).rejects.toThrow(/email/);
  });
});

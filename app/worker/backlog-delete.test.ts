/**
 * Roadmap Q.14 (audit R10): DELETE /api/backlog/:id checks the allowed state (the creator's own item, status 'new') in the DELETE itself.
 * The route's earlier read is only for the refusal's wording; a record that became protected between that read and the delete survives.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = "blair@example.com";
const key = (k: string) => ({ "x-idempotency-key": k });

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

const count = async (sql: string, ...binds: unknown[]) => Number((await h.tripDb.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0);
const idea = async (title = "A swim") => (await h.call("POST", "/api/backlog", { type: "idea", title }, { as: BLAIR })).json.id as string;
const remove = (id: string, k?: string) => h.call("DELETE", `/api/backlog/${id}`, undefined, { as: BLAIR, headers: k ? key(k) : {} });
const receipts = (k: string) => count("SELECT COUNT(*) AS n FROM write_receipts WHERE key=?", k);

/** The delete is held at its batch (the route has already read the row as 'new'); `during` runs, then the delete goes on. */
async function raced(id: string, k: string, during: () => Promise<unknown>) {
  const held = h.hold(/DELETE FROM backlog/);
  const pending = remove(id, k);
  await held.reached;
  await during();
  held.release();
  return pending;
}

describe("a backlog delete checks the state in the DELETE (Q.14)", () => {
  it("an item that became protected between the check and the delete survives, the route says conflict, and no receipt claims success", async () => {
    const id = await idea();
    const res = await raced(id, "w-q14-del-0001", () => h.tripDb.prepare("UPDATE backlog SET status='accepted' WHERE id=?").bind(id).run());
    expect(res.status).toBe(409);
    expect(res.json.error).toMatch(/status 'new'/);
    expect(await count("SELECT COUNT(*) AS n FROM backlog WHERE id=? AND status='accepted'", id)).toBe(1);
    expect(await receipts("w-q14-del-0001")).toBe(0);
    // The retry, with the same key, is judged afresh and is still refused.
    expect((await remove(id, "w-q14-del-0001")).status).toBe(409);
  });

  it("an item that went away between the check and the delete is 404, with no receipt", async () => {
    const id = await idea();
    const res = await raced(id, "w-q14-del-0002", () => h.tripDb.prepare("DELETE FROM backlog WHERE id=?").bind(id).run());
    expect(res.status).toBe(404);
    expect(await receipts("w-q14-del-0002")).toBe(0);
  });

  it("an item handed to someone else between the check and the delete survives (403)", async () => {
    const id = await idea();
    const res = await raced(id, "w-q14-del-0003", () => h.tripDb.prepare("UPDATE backlog SET created_by_id='someone-else' WHERE id=?").bind(id).run());
    expect(res.status).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM backlog WHERE id=?", id)).toBe(1);
    expect(await receipts("w-q14-del-0003")).toBe(0);
  });

  it("a permitted delete still works, is recorded once, and its replay still succeeds", async () => {
    const id = await idea();
    const first = await remove(id, "w-q14-del-0004");
    expect(first.status).toBe(200);
    expect(first.json).toEqual({ ok: true });
    expect(await count("SELECT COUNT(*) AS n FROM backlog WHERE id=?", id)).toBe(0);
    expect(await receipts("w-q14-del-0004")).toBe(1);
    const again = await remove(id, "w-q14-del-0004");
    expect(again.status).toBe(200);
    expect(again.headers.get("x-idempotent-replay")).toBe("1");
    // Without a key the same request is a plain 404 now.
    expect((await remove(id)).status).toBe(404);
  });

  it("two simultaneous deletes with one key: one deletion, both answered with success", async () => {
    const id = await idea();
    const one = h.hold(/DELETE FROM backlog/);
    const two = h.hold(/DELETE FROM backlog/);
    const a = remove(id, "w-q14-del-0005");
    await one.reached;
    const b = remove(id, "w-q14-del-0005");
    await two.reached;
    one.release();
    two.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status]).toEqual([200, 200]);
    expect([ra, rb].filter((r) => r.headers.get("x-idempotent-replay") === "1")).toHaveLength(1);
    expect(await receipts("w-q14-del-0005")).toBe(1);
  });
});

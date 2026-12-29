/** Idempotent retries for the app's write queue (worker/idempotency.ts, migration 0041). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = "blair@example.com";
const CASEY = "casey@example.com";
const key = (k: string) => ({ "x-idempotency-key": k });

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM comments").run();
  await h.tripDb.prepare("DELETE FROM approvals").run();
});

const comments = async () => (await h.call("GET", "/api/state", undefined, { as: BLAIR })).json.comments as { id: string; body: string }[];

describe("write idempotency", () => {
  it("a retried comment with the same key is saved once and gets the first answer back", async () => {
    const a = await h.call("POST", "/api/comments", { target_id: "h-1", body: "Looks great" }, { as: BLAIR, headers: key("w-retry-0001") });
    expect(a.status).toBe(201);
    const b = await h.call("POST", "/api/comments", { target_id: "h-1", body: "Looks great" }, { as: BLAIR, headers: key("w-retry-0001") });
    expect(b.status).toBe(201);
    expect(b.json.id).toBe(a.json.id);
    expect(b.headers.get("x-idempotent-replay")).toBe("1");
    expect((await comments()).filter((c) => c.body === "Looks great")).toHaveLength(1);
  });

  it("without a key, or with a new key, each request runs", async () => {
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "One" }, { as: BLAIR });
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "One" }, { as: BLAIR });
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "One" }, { as: BLAIR, headers: key("w-first-0001") });
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "One" }, { as: BLAIR, headers: key("w-second-001") });
    expect((await comments()).filter((c) => c.body === "One")).toHaveLength(4);
  });

  it("a key counts per account, and is refused for a different request", async () => {
    const a = await h.call("POST", "/api/comments", { target_id: "h-1", body: "Mine" }, { as: BLAIR, headers: key("w-shared-0001") });
    const b = await h.call("POST", "/api/comments", { target_id: "h-1", body: "Mine" }, { as: CASEY, headers: key("w-shared-0001") });
    expect(b.json.id).not.toBe(a.json.id);
    const other = await h.call("DELETE", `/api/comments/${a.json.id}`, undefined, { as: BLAIR, headers: key("w-shared-0001") });
    expect(other.status).toBe(409);
    expect((await h.call("POST", "/api/comments", { target_id: "h-1", body: "x" }, { as: BLAIR, headers: key("bad key!") })).status).toBe(400);
  });

  it("a key reused on the same route with a different body is refused, never replayed (R10a)", async () => {
    const a = await h.call("POST", "/api/comments", { target_id: "h-1", body: "First" }, { as: BLAIR, headers: key("w-body-00001") });
    expect(a.status).toBe(201);
    const b = await h.call("POST", "/api/comments", { target_id: "h-1", body: "Second" }, { as: BLAIR, headers: key("w-body-00001") });
    expect(b.status).toBe(409);
    expect(b.headers.get("x-idempotent-replay")).toBeNull();
    expect((await comments()).filter((c) => c.body === "Second")).toHaveLength(0);
  });

  it("a receipt from before the body hash (NULL) still replays for the same method and path", async () => {
    const a = await h.call("POST", "/api/comments", { target_id: "h-1", body: "Old" }, { as: BLAIR, headers: key("w-old-000001") });
    // As written before migration 0043: no hash at all (and no fingerprint, which came with H.6).
    await h.tripDb.prepare("UPDATE write_receipts SET req_hash=NULL, fingerprint=NULL WHERE key='w-old-000001'").run();
    const b = await h.call("POST", "/api/comments", { target_id: "h-1", body: "Old" }, { as: BLAIR, headers: key("w-old-000001") });
    expect(b.json.id).toBe(a.json.id);
  });

  it("a retried delete answers as the first did, and a refusal isn't kept", async () => {
    const c = await h.call("POST", "/api/comments", { target_id: "h-1", body: "Bye" }, { as: BLAIR });
    const first = await h.call("DELETE", `/api/comments/${c.json.id}`, undefined, { as: BLAIR, headers: key("w-delete-0001") });
    expect(first.status).toBe(200);
    const again = await h.call("DELETE", `/api/comments/${c.json.id}`, undefined, { as: BLAIR, headers: key("w-delete-0001") });
    expect(again.status).toBe(200);
    expect(again.json).toEqual({ ok: true });
    // A 404 isn't stored: the same key on the same path runs again (and is still a 404).
    const missing = await h.call("DELETE", "/api/comments/c-nope", undefined, { as: BLAIR, headers: key("w-missing-001") });
    expect(missing.status).toBe(404);
    const stored = await h.tripDb.prepare("SELECT COUNT(*) AS n FROM write_receipts WHERE key='w-missing-001'").first<{ n: number }>();
    expect(stored?.n).toBe(0);
  });

  it("an approval can be taken back (Undo)", async () => {
    await h.call("PUT", "/api/approvals/2026-10-01-01", { decision: "approve" }, { as: BLAIR });
    const del = await h.call("DELETE", "/api/approvals/2026-10-01-01", undefined, { as: BLAIR, headers: key("w-withdraw-01") });
    expect(del.status).toBe(200);
    const approvals = (await h.call("GET", "/api/state", undefined, { as: BLAIR })).json.approvals as unknown[];
    expect(approvals).toEqual([]);
    expect((await h.call("DELETE", "/api/approvals/2026-10-01-01", undefined, { as: "mum@example.com" })).status).toBe(403);
  });
});

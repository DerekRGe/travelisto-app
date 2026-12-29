/**
 * Replay of keyed plan writes (roadmap H.9 audit A7; Q.13 audits R6; Q.17 review of Q.13).
 * First: a PUT whose answer was lost is answered from its receipt when it is sent again, not refused for the `base` it already moved.
 * Second: two simultaneous requests with one key (a conditional PUT or a DELETE): the loser's own write stores no receipt, so it must
 * answer with the winner's recorded success, and only a genuinely stale edit, a missing row, or other content under the key is a refusal.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readPlanFolder } from "../../scripts/plan-folder";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import type { PlanSource } from "../../src/shared/plan/source";
import { createHarness, type Harness } from "../test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = "alex@example.com";
const BLAIR = "blair@example.com";
const key = (k: string) => ({ "x-idempotency-key": k, "x-action-at": "2026-11-27T09:00:00.000Z" });

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  expect((await h.call("PUT", "/api/plan/source", fixture, { as: ALEX })).status).toBe(200);
});

const restaurant = (): Record<string, string> => structuredClone(fixture.items.restaurants.rows[0]);
const id = () => restaurant().id;
const stored = async () => (await h.tripDb.prepare("SELECT data, updated_at, revision FROM plan_items WHERE id=?").bind(id()).first<{ data: string; updated_at: string; revision: number }>())!;
const nameNow = async () => JSON.parse((await stored()).data).name_en as string;
const logLines = async () => Number((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM plan_changes WHERE tbl='plan_items' AND row_id=?").bind(id()).first<{ n: number }>())!.n);
const put = (name: string, base: string, k?: string, as = BLAIR) =>
  h.call("PUT", `/api/plan/items/${id()}`, { kind: "restaurant", data: { ...restaurant(), name_en: name }, base }, { as, headers: k ? key(k) : {} });

describe("a lost answer is not a conflict (A7)", () => {
  it("the same PUT sent again after its answer was lost gets the first success back, not a 409, and changes nothing more", async () => {
    const base = (await stored()).updated_at;
    // The first attempt is stored; its answer never reaches the phone.
    const first = await put("Renamed offline", base, "w-h9-lost-000001");
    expect(first.status, first.text).toBe(200);
    const after = await stored();
    expect(first.json).toEqual({ changed: true, updated_at: after.updated_at, revision: after.revision });
    // The queue sends it again, exactly as before: same key, same base (which the first attempt moved).
    const again = await put("Renamed offline", base, "w-h9-lost-000001");
    expect(again.status, again.text).toBe(200);
    expect(again.headers.get("x-idempotent-replay")).toBe("1");
    expect(again.text).toBe(first.text);
    expect(await stored()).toEqual(after);
    expect(await logLines()).toBe(1);
  });

  it("without a key, the same retry is still refused for its stale base: the replay comes from the key, not from ignoring bases", async () => {
    const base = (await stored()).updated_at;
    expect((await put("Renamed offline", base)).status).toBe(200);
    const again = await put("Renamed offline", base);
    expect(again.status).toBe(409);
  });

  it("changed content under the same key is refused, and the row keeps the first content", async () => {
    const base = (await stored()).updated_at;
    expect((await put("First content", base, "w-h9-reuse-00001")).status).toBe(200);
    const other = await put("Other content", base, "w-h9-reuse-00001");
    expect(other.status).toBe(409);
    expect(other.json.error).toMatch(/used for another request/);
    expect(other.headers.get("x-idempotent-replay")).toBeNull();
    expect(await nameNow()).toBe("First content");
  });

  it("an edit made in another session still conflicts: a 409 with the row as it is now, and nothing stored for the key", async () => {
    const base = (await stored()).updated_at;
    // Alex edits the row from another session (no key: a direct write).
    expect((await put("Alex's edit", base, undefined, ALEX)).status).toBe(200);
    // Blair's queued edit, read before Alex's, arrives with its own key.
    const mine = await put("Blair's edit", base, "w-h9-other-00001");
    expect(mine.status).toBe(409);
    expect(mine.json.current.data.name_en).toBe("Alex's edit");
    expect(await nameNow()).toBe("Alex's edit");
    // A refusal stores no receipt: sent again, it is worked out again (and conflicts again).
    expect(Number((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM write_receipts WHERE key=?").bind("w-h9-other-00001").first<{ n: number }>())!.n)).toBe(0);
    expect((await put("Blair's edit", base, "w-h9-other-00001")).status).toBe(409);
  });

  it("server sanity check: a second edit whose base is the first's answer lands, each with its own key (the chaining itself: plan-draft.offline.test.tsx and the plan-edit journey)", async () => {
    const base = (await stored()).updated_at;
    const first = await put("First edit", base, "w-h9-chain-00001");
    expect(first.status).toBe(200);
    const second = await put("Second edit", first.json.updated_at, "w-h9-chain-00002");
    expect(second.status, second.text).toBe(200);
    expect(second.json.revision).toBeGreaterThan(first.json.revision);
    expect(await nameNow()).toBe("Second edit");
    expect(await logLines()).toBe(2);
  });

  it("a key on a PUT a day, a page and a note takes is honoured too, and the triage token's PUT ignores keys", async () => {
    const day = fixture.days[0];
    const date = day.name.replace(/\.md$/, "");
    const dayBase = (await h.tripDb.prepare("SELECT updated_at FROM plan_days WHERE date=?").bind(date).first<{ updated_at: string }>())!.updated_at;
    const body = { data: day.data, body: `${day.body}\n\nOne more line.`, base: dayBase };
    const a = await h.call("PUT", `/api/plan/days/${date}`, body, { as: BLAIR, headers: key("w-h9-day-000001") });
    expect(a.status, a.text).toBe(200);
    const b = await h.call("PUT", `/api/plan/days/${date}`, body, { as: BLAIR, headers: key("w-h9-day-000001") });
    expect(b.status).toBe(200);
    expect(b.headers.get("x-idempotent-replay")).toBe("1");
    // The triage path takes no key: its retry is checked as it always was.
    const t = await h.call("PUT", `/api/triage/plan/days/${date}`, body, { triage: true, headers: key("w-h9-day-000002") });
    expect(t.status).toBe(409);
  });
});

// ---------- Q.13: simultaneous requests with one key ----------

const rowBody = (name: string, extra: Record<string, unknown> = {}) => ({ kind: "restaurant", data: { ...restaurant(), name_en: name }, ...extra });
const revision = async () => Number((await h.tripDb.prepare("SELECT revision FROM plan_items WHERE id=?").bind(id()).first<{ revision: number }>())?.revision);
const count = async (sql: string, ...binds: unknown[]) => Number((await h.tripDb.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0);
const dayDate = (i: number) => fixture.days[i].name.replace(/\.md$/, "");
const dayStamp = async (date: string) => (await h.tripDb.prepare("SELECT updated_at FROM plan_days WHERE date=?").bind(date).first<{ updated_at: string }>())!.updated_at;
const receipts = (k: string) => count("SELECT COUNT(*) AS n FROM write_receipts WHERE key=?", k);

/** Two requests, both past their receipt lookup and held at the batch, then released together. */
async function race(first: { body: unknown; key: string }, second: { body: unknown; key: string }) {
  const one = h.hold(/UPDATE plan_items/);
  const two = h.hold(/UPDATE plan_items/);
  const send = (r: { body: unknown; key: string }) => h.call("PUT", `/api/plan/items/${id()}`, r.body, { as: BLAIR, headers: key(r.key) });
  const a = send(first);
  await one.reached;
  const b = send(second);
  await two.reached;
  one.release();
  two.release();
  return Promise.all([a, b]);
}

describe("a conditional PUT's loser is answered from the winner's receipt", () => {
  it("simultaneous same-key same-body PUTs return the original success with one mutation", async () => {
    const before = await revision();
    const put = { body: rowBody("Raced", { base_revision: before }), key: "w-q13-put-0001" };
    const [ra, rb] = await race(put, put);
    expect([ra.status, rb.status]).toEqual([200, 200]);
    expect(rb.json).toEqual(ra.json);
    expect([ra, rb].filter((r) => r.headers.get("x-idempotent-replay") === "1")).toHaveLength(1);
    expect(await revision()).toBe(before + 1);
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE row_id=?", id())).toBe(1);
    expect(await receipts("w-q13-put-0001")).toBe(1);
  });

  it("another body under the key still conflicts, and so does a genuinely stale edit", async () => {
    const before = await revision();
    const [ra, rb] = await race({ body: rowBody("Raced", { base_revision: before }), key: "w-q13-put-0002" }, { body: rowBody("Other content", { base_revision: before }), key: "w-q13-put-0002" });
    expect([ra.status, rb.status]).toEqual([200, 409]);
    expect(rb.json.error).toMatch(/idempotency key/);
    expect(await nameNow()).toBe("Raced");
    // A stale edit under a fresh key: no receipt exists for it, so the conflict is genuine.
    const stale = await h.call("PUT", `/api/plan/items/${id()}`, rowBody("Stale", { base_revision: before }), { as: BLAIR, headers: key("w-q13-put-0003") });
    expect(stale.status).toBe(409);
    expect(stale.json.error).toMatch(/changed/);
    expect(stale.json.error).not.toMatch(/idempotency/);
    expect(await receipts("w-q13-put-0003")).toBe(0);
  });

  it("two different keys racing: one wins, the other is a genuine conflict", async () => {
    const before = await revision();
    const [ra, rb] = await race({ body: rowBody("Raced", { base_revision: before }), key: "w-q13-put-0004" }, { body: rowBody("Raced too", { base_revision: before }), key: "w-q13-put-0005" });
    expect([ra.status, rb.status]).toEqual([200, 409]);
  });

  it("a PUT whose loser reads the row only after the winner committed is answered from the receipt (Q.17)", async () => {
    const before = await revision();
    const sent = rowBody("Late read", { base_revision: before });
    const read = h.hold(/^SELECT \* FROM plan_items WHERE/);
    const loser = h.call("PUT", `/api/plan/items/${id()}`, sent, { as: BLAIR, headers: key("w-q17-put-0001") });
    await read.reached;
    const winner = await h.call("PUT", `/api/plan/items/${id()}`, sent, { as: BLAIR, headers: key("w-q17-put-0001") });
    expect(winner.status).toBe(200);
    read.release();
    const late = await loser;
    expect(late.status, late.text).toBe(200);
    expect(late.headers.get("x-idempotent-replay")).toBe("1");
    expect(late.json).toEqual(winner.json);
    expect(await revision()).toBe(before + 1);
    expect(await receipts("w-q17-put-0001")).toBe(1);
  });

  it("a PUT with a base of a day that has gone is a genuine conflict and stores no receipt (Q.17)", async () => {
    const day = fixture.days[0];
    const date = dayDate(0);
    const base = await dayStamp(date);
    expect((await h.call("DELETE", `/api/plan/days/${date}`, undefined, { as: ALEX })).status).toBe(200);
    const r = await h.call("PUT", `/api/plan/days/${date}`, { data: day.data, body: day.body, base }, { as: BLAIR, headers: key("w-q17-put-0002") });
    expect(r.status).toBe(409);
    expect(r.json.error).not.toMatch(/idempotency/);
    expect(await receipts("w-q17-put-0002")).toBe(0);
  });
});

describe("a keyed DELETE whose row is already gone is answered from the winner's receipt (Q.17)", () => {
  const date = () => dayDate(0);
  const del = (k?: string, d = date()) => h.call("DELETE", `/api/plan/days/${d}`, undefined, { as: BLAIR, headers: k ? key(k) : {} });
  const dayRows = (d: string) => count("SELECT COUNT(*) AS n FROM plan_days WHERE date=?", d);

  it("the loser reads the row only after the winner committed: both 200, one deletion, one receipt", async () => {
    const read = h.hold(/^SELECT \* FROM plan_days WHERE/);
    const loser = del("w-q17-del-0001");
    await read.reached;
    const winner = await del("w-q17-del-0001");
    expect(winner.status, winner.text).toBe(200);
    read.release();
    const late = await loser;
    expect(late.status, late.text).toBe(200);
    expect(late.headers.get("x-idempotent-replay")).toBe("1");
    expect(late.json).toEqual(winner.json);
    expect(await dayRows(date())).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE tbl='plan_days' AND row_id=? AND action='remove'", date())).toBe(1);
    expect(await receipts("w-q17-del-0001")).toBe(1);
  });

  it("a keyless or fresh-key DELETE of a missing row is a 404 and stores no receipt", async () => {
    expect((await del()).status).toBe(200);
    expect((await del()).status).toBe(404);
    const fresh = await del("w-q17-del-0002");
    expect(fresh.status).toBe(404);
    expect(fresh.json.error).toBe("No such row");
    expect(await receipts("w-q17-del-0002")).toBe(0);
  });

  it("the key reused for another day's DELETE after this one was removed is refused as a key conflict", async () => {
    expect((await del("w-q17-del-0003")).status).toBe(200);
    const r = await del("w-q17-del-0003", dayDate(1));
    expect(r.status).toBe(409);
    expect(r.json.error).toMatch(/used for another request/);
    expect(await dayRows(dayDate(1))).toBe(1);
  });
});

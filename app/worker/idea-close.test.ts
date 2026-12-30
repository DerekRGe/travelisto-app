/** Roadmap G.10: a close by hand never writes over a newer decision, and its undo restores the earlier note under its own author. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";

const OWNER = "alex@example.com";
const BLAIR = "blair@example.com";

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());
beforeEach(() => h.reset());

const row = (id: string) => h.tripDb.prepare("SELECT status,resolution_note,resolution_note_by_id,updated_at FROM backlog WHERE id=?").bind(id).first<Record<string, string | null>>();
const patch = (id: string, body: unknown, as = OWNER, k?: string) => h.call("PATCH", `/api/backlog/${id}`, body, { as, ...(k ? { headers: { "x-idempotency-key": k } } : {}) });
const newIdea = async () => (await h.call("POST", "/api/backlog", { type: "idea", title: "Night market" }, { as: BLAIR })).json.id as string;
const SEEN_NEW = { status: "new", resolution_note: "" };
/** A question somebody else asked: its note's author is not the one who will close and undo. */
const question = async () => {
  const id = await newIdea();
  await h.tripDb.prepare("UPDATE backlog SET status='question', resolution_note='Which night?', resolution_note_by_id=?, updated_at='2026-12-01T00:00:00.000Z' WHERE id=?").bind(h.id("Casey"), id).run();
  return id;
};

describe("closing an idea by hand", () => {
  it.each(["done", "declined"])("refuses a stale %s once someone else has decided, and leaves their decision, reason and name", async (status) => {
    const id = await newIdea();
    expect((await patch(id, { status: "declined", resolution_note: "Closed that week", seen: SEEN_NEW })).status).toBe(200);
    const newer = await row(id);
    const stale = await patch(id, { status, resolution_note: "", seen: SEEN_NEW }, BLAIR, `w-stale-close-${status}`);
    expect([stale.status, stale.json.code]).toEqual([409, "changed_meanwhile"]);
    expect(await row(id)).toEqual(newer);
    expect(newer).toMatchObject({ status: "declined", resolution_note: "Closed that week", resolution_note_by_id: h.id("Alex") });
  });

  it("refuses it when only the note has moved on", async () => {
    const id = await question();
    await patch(id, { resolution_note: "Which week?" });
    expect((await patch(id, { status: "done", resolution_note: "", seen: { status: "question", resolution_note: "Which night?" } })).status).toBe(409);
  });

  it("goes through after a comment and a reaction, and without `seen` as before", async () => {
    const id = await newIdea();
    await h.call("POST", "/api/comments", { target_id: id, body: "Yes please" }, { as: BLAIR });
    await h.call("PUT", `/api/votes/${id}`, { value: 1 }, { as: BLAIR });
    expect((await patch(id, { status: "done", seen: SEEN_NEW })).status).toBe(200);
    expect((await patch(id, { status: "declined", resolution_note: "Too far" })).status).toBe(200);
  });
});

describe("undoing a close by hand", () => {
  const close = { status: "declined", resolution_note: "Too far", seen: { status: "question", resolution_note: "Which night?" } };
  const reopen = { reopen: true, seen: { status: "declined", resolution_note: "Too far" } };

  it("puts back the status, the note and who wrote it", async () => {
    const id = await question();
    const before = await row(id);
    expect((await patch(id, close, OWNER, "w-close-0001")).status).toBe(200);
    const r = await patch(id, reopen, OWNER, "w-reopen-001");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: "question", resolution_note: "Which night?", resolution_note_by_id: h.id("Casey") });
    expect(await row(id)).toEqual(before);
    expect((await patch(id, reopen, OWNER, "w-reopen-001")).json).toEqual(r.json);
  });

  it("is refused for another person's close, once the idea has moved on, and for a close nothing was kept of", async () => {
    const id = await question();
    await patch(id, close);
    expect((await patch(id, reopen, BLAIR)).status).toBe(409); // Blair added the idea, but did not close it
    await patch(id, { resolution_note: "Booked up" });
    expect((await patch(id, reopen)).status).toBe(409);
    expect(await row(id)).toMatchObject({ status: "declined", resolution_note: "Booked up" });
    const other = await newIdea();
    await patch(other, { status: "done" });
    expect((await patch(other, { reopen: true, seen: { status: "done", resolution_note: "" } })).status).toBe(409);
  });

  it("takes nothing but the closed idea as it was seen", async () => {
    const id = await question();
    await patch(id, close);
    for (const body of [{ reopen: true }, { ...reopen, status: "new" }, { ...reopen, resolution_note: "x" }, { reopen: true, seen: { status: "new", resolution_note: "" } }]) expect((await patch(id, body)).status).toBe(400);
    expect((await row(id))?.status).toBe("declined");
  });
});

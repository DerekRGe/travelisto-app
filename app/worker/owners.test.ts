/** G2 owners of to-book items, and G1 a booking made from a ticket file alone and an email linked to its booking. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };
const MUM = { as: "mum@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

const owners = async (as = BLAIR) => (await h.call("GET", "/api/state", undefined, as)).json.item_owners as { item_id: string; owner: string; set_by: string }[];

describe("item owners", () => {
  it("claims, hands over and releases an item for the whole group", async () => {
    const claim = await h.call("PUT", "/api/bookings/owner", { item_id: "h-1", owner: "Blair" }, BLAIR);
    expect(claim.status).toBe(200);
    expect(claim.json).toMatchObject({ item_id: "h-1", owner: "Blair", set_by: "Blair" });
    // Casey hands it to himself (no vote); one row per item.
    await h.call("PUT", "/api/bookings/owner", { item_id: "h-1", owner: "casey" }, CASEY);
    expect(await owners(CASEY)).toMatchObject([{ item_id: "h-1", owner: "Casey", set_by: "Casey" }]);
    expect((await h.call("PUT", "/api/bookings/owner", { item_id: "h-1", owner: null }, BLAIR)).json).toEqual({ ok: true });
    expect(await owners()).toEqual([]);
  });

  it("refuses unknown items, non-travelers and family", async () => {
    expect((await h.call("PUT", "/api/bookings/owner", { item_id: "no-such", owner: "Blair" }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/bookings/owner", { item_id: "h-1", owner: "Mum" }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/bookings/owner", { item_id: "h-1", owner: "Blair" }, MUM)).status).toBe(403);
    expect((await h.call("GET", "/api/state", undefined, MUM)).status).toBe(403);
  });

  it("is idempotent: the same claim twice leaves one row", async () => {
    await h.call("PUT", "/api/bookings/owner", { item_id: "h-1", owner: "Blair" }, BLAIR);
    await h.call("PUT", "/api/bookings/owner", { item_id: "h-1", owner: "Blair" }, BLAIR);
    expect(await owners()).toHaveLength(1);
  });
});

describe("a booking from a ticket file alone", () => {
  const upload = (query = "", as = BLAIR) =>
    h.call("POST", `/api/attachments?target_id=h-1&filename=ticket.pdf&new_booking=1${query}`, undefined, { ...as, raw: new Uint8Array([37, 80, 68, 70]), headers: { "content-type": "application/pdf" } });

  it("creates a 'details to come' booking with the file attached", async () => {
    const r = await upload("&client_key=ck-file-0001");
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ target_id: "h-1", filename: "ticket.pdf", booking: { provider: "Details to come", user: "Blair", target_id: "h-1", confirmation_ref: null } });
    const state = (await h.call("GET", "/api/state", undefined, BLAIR)).json;
    expect(state.bookings).toHaveLength(1);
    expect(state.attachments.some((a: { filename: string }) => a.filename === "ticket.pdf")).toBe(true);
  });

  it("a retry with the same key makes neither a second booking nor a second file", async () => {
    const files = async () => ((await h.call("GET", "/api/state", undefined, BLAIR)).json.attachments as unknown[]).length;
    const before = await files();
    await upload("&client_key=ck-file-0002");
    const again = await upload("&client_key=ck-file-0002");
    expect(again.status).toBe(200);
    expect(((await h.call("GET", "/api/state", undefined, BLAIR)).json.bookings as unknown[]).length).toBe(1);
    expect(await files()).toBe(before + 1);
  });

  it("can say who it covers", async () => {
    const r = await upload("&travelers=Casey&client_key=ck-file-0003");
    expect(r.json.booking.travelers).toBe("Casey");
  });
});

describe("a forwarded email links to its booking", () => {
  it("keeps the item the email became a booking for", async () => {
    await h.tripDb.prepare("INSERT INTO inbound_emails (id,user_id,subject,body,attachments,received_at) VALUES ('em-link1','seed-blair','Your booking','x','[]','2026-11-01T00:00:00.000Z')").run();
    const ack = { emails_synced: [{ id: "em-link1", result: "Logged", target_id: "h-1", booking: { provider: "Trip.com", confirmation_ref: "E9" } }] };
    expect((await h.call("POST", "/api/triage/ack", ack, { triage: true })).status).toBe(200);
    const emails = (await h.call("GET", "/api/state", undefined, BLAIR)).json.emails as { id: string; target_id?: string }[];
    expect(emails.find((e) => e.id === "em-link1")?.target_id).toBe("h-1");
  });
});

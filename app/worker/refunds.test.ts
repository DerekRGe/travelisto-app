/** Refunds on cancelled bookings (F08): the payment stays until money actually comes back. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
beforeAll(async () => { h = await createHarness(); }, 60_000);
afterAll(async () => { await h?.dispose(); });
beforeEach(async () => {
  await h.reset();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ amount: 1, base: "EUR", date: "2026-09-29", rates: { AUD: 0.25, USD: 0.14, CAD: 0.2 } }));
});

const book = async (cost = 400, currency = "AUD") => (await h.call("POST", "/api/bookings", { target_id: "h-1", provider: "Trip.com", confirmation_ref: "R1", cost, currency, paid_on: "2026-10-01" })).json as { id: string; cost_local: number };
const cancel = (id: string) => h.call("POST", `/api/bookings/${id}/cancel`, {});
const state = async (as = "alex@example.com") => (await h.call("GET", "/api/state", undefined, { as })).json as { bookings: { id: string }[]; closed_bookings: { id: string; status: string }[]; refunds: { amount_local: number; status: string }[] };

describe("cancelled bookings keep their payment", () => {
  it("/api/state gives travelers the cancelled booking and a migration-free, refund-less row", async () => {
    const b = await book();
    expect((await cancel(b.id)).status).toBe(200);
    const s = await state();
    expect(s.bookings).toEqual([]);
    expect(s.closed_bookings).toEqual([expect.objectContaining({ id: b.id, status: "cancelled" })]);
    expect(s.refunds).toEqual([]);
  });

  it("never gives a family member cancelled bookings or refunds", async () => {
    const b = await book();
    await cancel(b.id);
    await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "received", amount: 100, currency: "AUD" });
    const res = await h.call("GET", "/api/state", undefined, { as: "mum@example.com" });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.json)).not.toMatch(/closed_bookings|refund|bk-/i);
    expect((await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "received", amount: 1, currency: "AUD" }, { as: "mum@example.com" })).status).toBe(403);
  });

  it("locks a refund to the booking's own rate, so a full refund nets to zero", async () => {
    const b = await book(400, "AUD");
    await cancel(b.id);
    const res = await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "received", amount: 400, currency: "AUD" });
    expect(res.status).toBe(201);
    expect(res.json.amount_local).toBe(b.cost_local);
  });

  it("refuses more than was paid, across several refunds", async () => {
    const b = await book(400, "AUD");
    await cancel(b.id);
    expect((await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "pending", amount: 300, currency: "AUD" })).status).toBe(201);
    expect((await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "received", amount: 200, currency: "AUD" })).status).toBe(400);
    expect((await state()).refunds).toHaveLength(1);
  });

  it("a retried refund with the same key is recorded once", async () => {
    const b = await book();
    await cancel(b.id);
    const body = { status: "received", amount: 100, currency: "AUD", client_key: "ck-refund-1" };
    expect((await h.call("POST", `/api/bookings/${b.id}/refunds`, body)).status).toBe(201);
    expect((await h.call("POST", `/api/bookings/${b.id}/refunds`, body)).status).toBe(200);
    expect((await state()).refunds).toHaveLength(1);
  });

  it("active reservations take partial refunds, only from someone who may change the report", async () => {
    const b = await book();
    expect((await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "received", amount: 1, currency: "AUD" })).status).toBe(201);
    const named = (await h.call("POST", "/api/bookings", { target_id: "h-1", provider: "X", confirmation_ref: "Q", cost: 10, currency: "EUR", travelers: "Alex" })).json as { id: string };
    await cancel(named.id);
    expect((await h.call("POST", `/api/bookings/${named.id}/refunds`, { status: "received", amount: 1, currency: "EUR" }, { as: "blair@example.com" })).status).toBe(403);
  });

  it("marks a pending refund received, removes one, and audits both", async () => {
    const b = await book();
    await cancel(b.id);
    const r = (await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "pending", amount: 100, currency: "AUD" })).json as { id: string };
    expect((await h.call("PATCH", `/api/bookings/${b.id}/refunds/${r.id}`, { status: "received", refunded_on: "2026-11-01" })).json.status).toBe("received");
    expect((await h.call("DELETE", `/api/bookings/${b.id}/refunds/${r.id}`)).status).toBe(200);
    expect((await state()).refunds).toEqual([]);
    const events = await h.tripDb.prepare("SELECT action FROM booking_events WHERE booking_id=? ORDER BY at").bind(b.id).all<{ action: string }>();
    expect(events.results.map((e) => e.action)).toEqual(expect.arrayContaining(["refund_recorded", "refund_changed", "refund_removed"]));
  });

  it("caps refunds across a payment, not per report", async () => {
    const report = (target: string, key: string) => h.call("POST", "/api/bookings", { target_id: target, provider: "Trip.com", confirmation_ref: "SHARED", cost: 900, currency: "EUR", paid_on: "2026-10-01", travelers: "all", client_key: key });
    const a = (await report("h-1", "ck-share-1")).json as { id: string };
    const b = (await report("h-2", "ck-share-2")).json as { id: string };
    await cancel(a.id);
    await cancel(b.id);
    expect((await h.call("POST", `/api/bookings/${a.id}/refunds`, { status: "received", amount: 600, currency: "EUR" })).status).toBe(201);
    const second = await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "received", amount: 600, currency: "EUR" });
    expect(second.status).toBe(400);
    expect((await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "received", amount: 300, currency: "EUR" })).status).toBe(201);
  });

  it("a cancelled duplicate takes a partial refund while another report stays active", async () => {
    const report = (key: string) => h.call("POST", "/api/bookings", { target_id: "h-1", provider: "Trip.com", confirmation_ref: "TWIN", cost: 500, currency: "EUR", paid_on: "2026-10-01", travelers: "all", client_key: key });
    const a = (await report("ck-twin-1")).json as { id: string };
    await report("ck-twin-2");
    await cancel(a.id);
    expect((await h.call("POST", `/api/bookings/${a.id}/refunds`, { status: "received", amount: 100, currency: "EUR" })).status).toBe(201);
  });

  it("refunds a cancelled seat inside a wider active payment at original FX, with a shared cap and safe retry", async () => {
    const report = (travelers: string, cost: number) => h.call("POST", "/api/bookings", { target_id: "h-1", provider: "Trip.com", confirmation_ref: "SEATS", cost, currency: "AUD", paid_on: "2026-10-01", travelers });
    const group = (await report("all", 900)).json as { id: string; cost_local: number };
    const seat = (await report("Blair", 300)).json as { id: string };
    await cancel(seat.id);
    const body = { status: "received", amount: 300, currency: "AUD", client_key: "ck-seat-refund" };
    const first = await h.call("POST", `/api/bookings/${seat.id}/refunds`, body);
    expect(first.status).toBe(201);
    expect(first.json.amount_local).toBeCloseTo(group.cost_local / 3, 2);
    expect((await h.call("POST", `/api/bookings/${seat.id}/refunds`, body)).status).toBe(200);
    expect((await h.call("POST", `/api/bookings/${group.id}/refunds`, { status: "pending", amount: 600, currency: "AUD" })).status).toBe(201);
    expect((await h.call("POST", `/api/bookings/${seat.id}/refunds`, { status: "received", amount: 0.01, currency: "EUR" })).status).toBe(400);
    expect((await state()).bookings).toEqual([expect.objectContaining({ id: group.id })]);
    expect((await state()).refunds).toHaveLength(2);
  });

  it("explicit legacy links retain old refunds and cap every linked report", async () => {
    const legacy = await book(400, "AUD");
    await h.call("POST", `/api/bookings/${legacy.id}/refunds`, { status: "received", amount: 100, currency: "AUD" });
    const linked = await h.call("POST", "/api/bookings", { target_id: "h-2", provider: "Trip.com", confirmation_ref: "R1", cost: 400, currency: "AUD", paid_on: "2026-10-02", payment_id: `bk:${legacy.id}`, client_key: "ck-link-retry" });
    expect(linked.status).toBe(201);
    const url = `/api/bookings/${linked.json.id}/refunds`;
    expect((await h.call("POST", url, { status: "received", amount: 301, currency: "AUD" })).status).toBe(400);
    expect((await h.call("POST", url, { status: "received", amount: 300, currency: "AUD" })).status).toBe(201);
    expect((await state()).refunds.map((r) => r.amount_local).reduce((a, b) => a + b)).toBe(legacy.cost_local);
  });

  it("rejects unknown anchors and mismatched existing-payment amounts without writing", async () => {
    const legacy = await book(400, "AUD");
    const input = { target_id: "h-2", provider: "Trip.com", confirmation_ref: "R1", cost: 300, currency: "AUD" };
    expect((await h.call("POST", "/api/bookings", { ...input, payment_id: `bk:${legacy.id}` })).status).toBe(409);
    expect((await h.call("POST", "/api/bookings", { ...input, payment_id: "bk:missing" })).status).toBe(400);
    expect((await state()).bookings).toHaveLength(1);
  });

  it("preserves active refund history when reservation details change and blocks moving its money", async () => {
    const b = await book();
    await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "received", amount: 100, currency: "AUD" });
    const body = { target_id: "h-1", provider: "Trip.com", confirmation_ref: "R1", cost: 400, currency: "AUD", paid_on: "2026-10-01" };
    // Even if the stored past reference rate is corrected later, a notes edit keeps the original lock.
    await h.tripDb.prepare("UPDATE fx_days SET rates=json_set(rates, '$.AUD', 99) WHERE date='2026-10-01'").run();
    const edited = await h.call("PATCH", `/api/bookings/${b.id}`, { ...body, notes: "Seat changed" });
    expect(edited.status).toBe(200);
    expect(edited.json.cost_local).toBe(b.cost_local);
    expect((await h.call("PATCH", `/api/bookings/${b.id}`, { ...body, cost: 300 })).status).toBe(409);
    expect((await h.call("PATCH", `/api/bookings/${b.id}`, { ...body, payment_id: "separate-payment" })).status).toBe(409);
    expect((await h.call("PATCH", `/api/bookings/${b.id}`, { target_id: "h-1", provider: "Trip.com", confirmation_ref: "R1" })).status).toBe(409);
    expect((await h.call("PATCH", `/api/bookings/${b.id}`, { ...body, confirmation_ref: "DIFFERENT" })).status).toBe(409);
    expect((await h.call("PATCH", `/api/bookings/${b.id}`, { ...body, travelers: "Blair" })).status).toBe(409);
    expect((await state()).refunds).toHaveLength(1);
  });

  it("rejects a refunded same-payment supersede correction but preserves refunds on a separate replacement", async () => {
    const body = { target_id: "h-1", provider: "Trip.com", confirmation_ref: "R1", cost: 900, currency: "EUR", payment_id: "original-payment" };
    const a = (await h.call("POST", "/api/bookings", body)).json as { id: string };
    await h.call("POST", `/api/bookings/${a.id}/refunds`, { status: "received", amount: 500, currency: "EUR" });
    expect((await h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: { ...body, cost: 200 } })).status).toBe(409);
    expect((await h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: { ...body, cost: 200, payment_id: "separate-replacement" } })).status).toBe(201);
    expect((await state()).refunds).toHaveLength(1);
  });

  it("an unrefunded explicit correction atomically supersedes the old report", async () => {
    const body = { target_id: "h-1", provider: "Trip.com", confirmation_ref: "CORRECT", cost: 900, currency: "EUR", payment_id: "unrefunded-correction" };
    const a = (await h.call("POST", "/api/bookings", body)).json as { id: string };
    const replacement = await h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: { ...body, cost: 200 } });
    expect(replacement.status).toBe(201);
    const s = await state();
    expect(s.bookings).toEqual([expect.objectContaining({ id: replacement.json.id })]);
    expect(s.closed_bookings).toEqual([expect.objectContaining({ id: a.id, status: "superseded" })]);
  });

  it("an active unrefunded legacy row can be explicitly separated from an equal historical payment", async () => {
    const body = { target_id: "h-1", provider: "Trip.com", confirmation_ref: "REPAIR", cost: 300, currency: "EUR", paid_on: "2026-10-01" };
    const a = (await h.call("POST", "/api/bookings", body)).json as { id: string };
    const b = (await h.call("POST", "/api/bookings", body)).json as { id: string };
    expect((await h.call("PATCH", `/api/bookings/${b.id}`, { ...body, payment_id: "repaired-separate-payment" })).status).toBe(200);
    expect((await h.call("POST", `/api/bookings/${a.id}/refunds`, { status: "received", amount: 300, currency: "EUR" })).status).toBe(201);
    expect((await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "received", amount: 300, currency: "EUR" })).status).toBe(201);
  });

  it("rejects a stale refund when another linked report and its refund land after the payment read", async () => {
    const body = { target_id: "h-1", provider: "Trip.com", confirmation_ref: "RACE-LINK", cost: 900, currency: "EUR", paid_on: "2026-10-01" };
    const a = (await h.call("POST", "/api/bookings", body)).json as { id: string };
    h.beforeNextBatch(async () => {
      const linked = await h.call("POST", "/api/bookings", { ...body, target_id: "h-2", payment_id: `bk:${a.id}` });
      expect(linked.status).toBe(201);
      expect((await h.call("POST", `/api/bookings/${linked.json.id}/refunds`, { status: "received", amount: 900, currency: "EUR" })).status).toBe(201);
    });
    const stale = await h.call("POST", `/api/bookings/${a.id}/refunds`, { status: "received", amount: 900, currency: "EUR", client_key: "ck-membership-race" });
    expect(stale.status).toBe(409);
    expect((await state()).refunds).toHaveLength(1);
    expect((await h.call("POST", `/api/bookings/${a.id}/refunds`, { status: "received", amount: 900, currency: "EUR", client_key: "ck-membership-race" })).status).toBe(400);
  });

  it("refuses a Keep-current price edit on a duplicate report instead of silently ignoring it", async () => {
    const body = { target_id: "h-1", provider: "Trip.com", confirmation_ref: "KEEP-LINK", cost: 300, currency: "EUR", paid_on: "2026-10-01", payment_id: "keep-linked-payment" };
    const original = (await h.call("POST", "/api/bookings", body)).json as { id: string };
    const duplicate = (await h.call("POST", "/api/bookings", body)).json as { id: string };
    // Omitting payment_id on edit means Keep current payment.
    const { payment_id: _id, ...edit } = body;
    expect((await h.call("PATCH", `/api/bookings/${duplicate.id}`, { ...edit, cost: 600 })).status).toBe(409);
    expect((await h.call("PATCH", `/api/bookings/${original.id}`, { ...edit, cost: 600 })).status).toBe(200);
  });

  it("refuses one-report price changes that would split an inferred legacy payment", async () => {
    const body = { target_id: "h-1", provider: "Trip.com", confirmation_ref: "KEEP-LEGACY", cost: 300, currency: "EUR", paid_on: "2026-10-01" };
    const a = (await h.call("POST", "/api/bookings", body)).json as { id: string };
    const b = (await h.call("POST", "/api/bookings", body)).json as { id: string };
    expect((await h.call("PATCH", `/api/bookings/${a.id}`, { ...body, cost: 600 })).status).toBe(409);
    expect((await h.call("PATCH", `/api/bookings/${b.id}`, { ...body, cost: 600 })).status).toBe(409);
    expect((await h.call("PATCH", `/api/bookings/${b.id}`, { ...body, notes: "Still the same payment" })).status).toBe(200);
    expect((await h.call("PATCH", `/api/bookings/${b.id}`, { ...body, cost: 600, payment_id: "actual-additional-money" })).status).toBe(200);
  });

  it("Keep-current legacy edits cannot split payment membership through ticket, coverage or deposit keys", async () => {
    const body = { target_id: "h-1", provider: "Trip.com", confirmation_ref: "KEEP-KEYS", cost: 300, currency: "EUR", paid_on: "2026-10-01" };
    const a = (await h.call("POST", "/api/bookings", body)).json as { id: string };
    await h.call("POST", "/api/bookings", body);
    for (const change of [{ confirmation_ref: "OTHER" }, { provider: "Other provider" }, { travelers: "all" }, { travelers: "Blair" }, { is_deposit: true }, { target_id: "h-2" }]) {
      expect((await h.call("PATCH", `/api/bookings/${a.id}`, { ...body, ...change })).status).toBe(409);
    }
    const notes = await h.call("PATCH", `/api/bookings/${a.id}`, { ...body, notes: "Original keys preserved" });
    expect(notes.status).toBe(200);
    expect(notes.json.travelers).toBeNull();
    // It still has only ¥300 to refund across both reports, rather than two separate payments.
    expect((await h.call("POST", `/api/bookings/${a.id}/refunds`, { status: "received", amount: 301, currency: "EUR" })).status).toBe(400);
    expect((await h.call("PATCH", `/api/bookings/${a.id}`, { ...body, confirmation_ref: "ACTUALLY-SEPARATE", payment_id: "explicit-regroup" })).status).toBe(200);
  });

  it("a PATCH or DELETE that lost a race does nothing and writes no audit row", async () => {
    const b = await book();
    await cancel(b.id);
    const r = (await h.call("POST", `/api/bookings/${b.id}/refunds`, { status: "pending", amount: 100, currency: "AUD" })).json as { id: string };
    const url = `/api/bookings/${b.id}/refunds/${r.id}`;
    const removed = () => h.tripDb.prepare("SELECT count(*) AS n FROM booking_events WHERE action='refund_removed'").first<{ n: number }>();
    // Both read the row, then one deletes it first. The loser must not answer 200 or leave an audit row.
    const [one, two] = await Promise.all([h.call("DELETE", url), h.call("DELETE", url)]);
    expect([one.status, two.status].sort()).toEqual([200, 404]);
    expect((await removed())?.n).toBe(1);
    expect((await h.call("PATCH", url, { status: "received" })).status).toBe(404);
    expect((await h.call("DELETE", url)).status).toBe(404);
  });
});

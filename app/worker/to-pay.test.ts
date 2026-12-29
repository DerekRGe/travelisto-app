/**
 * Pay later (src/shared/to-pay.ts): a booking paid on arrival is saved with its expected total and nothing paid,
 * never counts as money spent, and "Paid" turns it into a real payment at the rate locked that day, by whoever paid.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";
import { tripSettings } from "../src/shared/trip-settings";
import { canonicalPayments } from "../src/shared/payments";
import { stillToPay } from "../src/shared/to-pay";
import type { BookingReport } from "../src/shared/api";

let h: Harness;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.frankfurter.dev/")) {
      const date = url.match(/v1\/(\d{4}-\d{2}-\d{2})/)?.[1] ?? "2026-09-30";
      return Response.json({ amount: 1, base: tripSettings().money.localCurrency, date, rates: { AUD: 0.8, USD: 0.6, CAD: 0.8 } });
    }
    return realFetch(input, init);
  });
});

const ALEX = "alex@example.com";
const BLAIR = "blair@example.com";
const MUM = "mum@example.com";
const payLater = (over: Record<string, unknown> = {}) => ({ target_id: "h-1", provider: "Booking.com", confirmation_ref: "6291798973", cost: 0, is_deposit: true, total_cost: 790, currency: "EUR", travelers: "all", ...over });
const state = async (as = ALEX) => (await h.call("GET", "/api/state", undefined, { as })).json as { bookings: BookingReport[] };
const everyone = ["Alex", "Blair", "Casey"];

describe("pay later: expected, not spent", () => {
  it("saves the expected total with nothing paid and the expected payer; it is to pay, never a payment", async () => {
    const r = await h.call("POST", "/api/bookings", payLater({ paid_by: "Blair" }), { as: ALEX });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ cost: 0, cost_local: 0, is_deposit: true, total_cost: 790, currency: "EUR", paid_by: "Blair" });
    const rows = (await state()).bookings;
    expect(stillToPay(rows)).toMatchObject([{ amount: 790, currency: "EUR", payLater: true, payer: "Blair" }]);
    // Nothing was paid: no money anywhere Spend or settle up reads.
    expect(canonicalPayments(rows, [], { everyone }).every((p) => !p.amount)).toBe(true);
  });

  it("a refund can't be recorded against money that was never paid", async () => {
    const a = (await h.call("POST", "/api/bookings", payLater(), { as: ALEX })).json;
    expect((await h.call("POST", `/api/bookings/${a.id}/refunds`, { status: "received", amount: 10, currency: "EUR" }, { as: ALEX })).status).toBe(400);
  });

  it("the forwarded-email path records a pay-at-the-property confirmation the same way", async () => {
    await h.tripDb.prepare("INSERT INTO inbound_emails (id,user_id,subject,body,attachments,received_at) VALUES ('em-pl','seed-alex','Your stay','Pay at the property','[]','2026-11-03T00:00:00.000Z')").run();
    const ack = await h.call("POST", "/api/triage/ack", { emails_synced: [{ id: "em-pl", result: "Logged The Rest, pay at the property", target_id: "h-1", booking: { provider: "Booking.com", confirmation_ref: "PL1", cost: 0, is_deposit: true, total_cost: 790, currency: "EUR", travelers: "all" } }] }, { triage: true });
    expect(ack.status).toBe(200);
    const row = await h.tripDb.prepare("SELECT cost, is_deposit, total_cost, currency, user_id FROM booking_reports WHERE confirmation_ref='PL1'").first();
    expect(row).toMatchObject({ cost: 0, is_deposit: 1, total_cost: 790, currency: "EUR", user_id: "seed-alex" });
    const t = await h.call("POST", "/api/triage/bookings", { booking: payLater({ confirmation_ref: "PL2", client_key: "log-h-1-pl2" }), user: "Alex" }, { triage: true });
    expect(t.json).toMatchObject({ cost: 0, is_deposit: true, total_cost: 790 });
  });
});

describe("Paid: what was to pay becomes a real payment", () => {
  it("in place, at the amount actually paid, locked at that day's rate, by whoever paid", async () => {
    const a = (await h.call("POST", "/api/bookings", payLater({ currency: "AUD", total_cost: 700 }), { as: ALEX })).json;
    const r = await h.call("POST", `/api/bookings/${a.id}/paid`, { amount: 712.5, currency: "AUD", paid_by: "Casey", paid_on: "2027-02-02", expected_version: 0 }, { as: BLAIR });
    expect(r.status).toBe(200);
    // 712.50 AUD at 0.8 AUD per EUR: €890.63, locked to 2 Feb.
    expect(r.json).toMatchObject({ id: a.id, cost: 712.5, currency: "AUD", cost_local: 890.63, paid_on: "2027-02-02", paid_by: "Casey", is_deposit: false, total_cost: null, version: 1, updated_by: "Blair" });
    // Locked for the day it was paid (a future day takes the newest rate: worker/fx.ts).
    expect(r.json.fx).toMatchObject({ date: "2027-02-02" });
    const rows = (await state()).bookings;
    expect(stillToPay(rows)).toEqual([]);
    const [p] = canonicalPayments(rows, [], { everyone });
    expect(p).toMatchObject({ payer: "Casey", amount: 712.5, local: 890.63 });
    const ev = await h.tripDb.prepare("SELECT action, detail FROM booking_events WHERE booking_id=?").bind(a.id).first<{ action: string; detail: string }>();
    expect(ev).toMatchObject({ action: "edited", detail: "paid 712.5 AUD (expected 700 AUD)" });
  });

  it("defaults to the expected payer and today; a retried tap returns the same payment", async () => {
    const a = (await h.call("POST", "/api/bookings", payLater({ paid_by: "Blair" }), { as: ALEX })).json;
    const body = { amount: 790, currency: "EUR", expected_version: 0 };
    const r = await h.call("POST", `/api/bookings/${a.id}/paid`, body, { as: ALEX });
    expect(r.json).toMatchObject({ cost: 790, cost_local: 790, paid_by: "Blair" });
    const again = await h.call("POST", `/api/bookings/${a.id}/paid`, body, { as: ALEX });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ id: a.id, version: 1 });
    // Nothing left to pay now.
    expect((await h.call("POST", `/api/bookings/${a.id}/paid`, { amount: 790, currency: "EUR" }, { as: ALEX })).status).toBe(409);
  });

  it("a deposit's balance is its own payment on the same ticket, and nothing is left whatever its amount", async () => {
    const dep = (await h.call("POST", "/api/bookings", payLater({ cost: 200, total_cost: 790, paid_on: "2026-11-01" }), { as: ALEX })).json;
    expect(stillToPay((await state()).bookings)).toMatchObject([{ amount: 590, paid: 200, payLater: false }]);
    const r = await h.call("POST", `/api/bookings/${dep.id}/paid`, { amount: 600, currency: "EUR", paid_by: "Blair", client_key: "ck-balance-01" }, { as: ALEX });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ target_id: "h-1", confirmation_ref: "6291798973", cost: 600, is_deposit: false, paid_by: "Blair" });
    const rows = (await state()).bookings;
    expect(stillToPay(rows)).toEqual([]);
    expect(canonicalPayments(rows, [], { everyone }).map((p) => p.amount).sort()).toEqual([200, 600]);
  });

  it("checks the payer and the amount; any traveler may mark it paid, even one it doesn't name, before it's due; family members can't", async () => {
    const a = (await h.call("POST", "/api/bookings", payLater({ travelers: "Alex" }), { as: ALEX })).json;
    expect((await h.call("POST", `/api/bookings/${a.id}/paid`, { amount: 790, currency: "EUR", paid_by: "Stranger" }, { as: ALEX })).status).toBe(400);
    expect((await h.call("POST", `/api/bookings/${a.id}/paid`, { amount: 0, currency: "EUR" }, { as: ALEX })).status).toBe(400);
    expect((await h.call("POST", `/api/bookings/${a.id}/paid`, { amount: 790, currency: "EUR" }, { as: MUM })).status).toBe(403);
    const r = await h.call("POST", `/api/bookings/${a.id}/paid`, { amount: 790, currency: "EUR", paid_by: "Blair" }, { as: BLAIR });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ cost: 790, paid_by: "Blair", updated_by: "Blair" });
    // Family never get bookings, so no expected amount reaches them.
    expect((await h.call("GET", "/api/state", undefined, { as: MUM })).status).toBe(403);
  });

  it("a stale screen is refused", async () => {
    const a = (await h.call("POST", "/api/bookings", payLater(), { as: ALEX })).json;
    await h.call("PATCH", `/api/bookings/${a.id}`, payLater({ notes: "late check-in" }), { as: ALEX });
    expect((await h.call("POST", `/api/bookings/${a.id}/paid`, { amount: 790, currency: "EUR", expected_version: 0 }, { as: ALEX })).status).toBe(409);
  });
});

describe("due_on: when it's charged, if not the item's day", () => {
  it("is kept on a pay-later booking, checked against the item's day, and cleared once paid", async () => {
    const a = await h.call("POST", "/api/bookings", payLater({ target_id: "h-2", due_on: "2027-02-07" }), { as: ALEX });
    expect(a.status).toBe(201);
    expect(a.json.due_on).toBe("2027-02-07");
    expect(stillToPay((await state()).bookings)).toMatchObject([{ due_on: "2027-02-07" }]);
    // At most a day after the stay starts (billed at check-out), at most a year before it, and a real date.
    expect((await h.call("POST", "/api/bookings", payLater({ target_id: "h-2", confirmation_ref: "X2", due_on: "2027-02-12" }), { as: ALEX })).status).toBe(400);
    expect((await h.call("POST", "/api/bookings", payLater({ target_id: "h-2", confirmation_ref: "X3", due_on: "2025-12-01" }), { as: ALEX })).status).toBe(400);
    expect((await h.call("POST", "/api/bookings", payLater({ target_id: "h-2", confirmation_ref: "X4", due_on: "2027-02-30" }), { as: ALEX })).status).toBe(400);
    // An edit that leaves it out keeps it; null puts it back on the item's day.
    expect((await h.call("PATCH", `/api/bookings/${a.json.id}`, payLater({ target_id: "h-2", notes: "x" }), { as: ALEX })).json.due_on).toBe("2027-02-07");
    expect((await h.call("PATCH", `/api/bookings/${a.json.id}`, payLater({ target_id: "h-2", due_on: null }), { as: ALEX })).json.due_on).toBeNull();
    await h.call("PATCH", `/api/bookings/${a.json.id}`, payLater({ target_id: "h-2", due_on: "2027-02-07" }), { as: ALEX });
    const paid = await h.call("POST", `/api/bookings/${a.json.id}/paid`, { amount: 790, currency: "EUR" }, { as: ALEX });
    expect(paid.json.due_on).toBeNull();
  });

  it("is dropped on a booking with nothing left to pay, and accepted from triage and forwarded emails", async () => {
    const paid = await h.call("POST", "/api/bookings", { target_id: "h-2", provider: "Booking.com", confirmation_ref: "P1", cost: 790, currency: "EUR", due_on: "2027-02-07" }, { as: ALEX });
    expect(paid.json.due_on).toBeNull();
    const t = await h.call("POST", "/api/triage/bookings", { booking: payLater({ target_id: "h-2", confirmation_ref: "T1", due_on: "2027-02-07" }), user: "Alex" }, { triage: true });
    expect(t.json.due_on).toBe("2027-02-07");
    await h.tripDb.prepare("INSERT INTO inbound_emails (id,user_id,subject,body,attachments,received_at) VALUES ('em-due','seed-alex','Your stay','Charged 7 Feb','[]','2026-11-03T00:00:00.000Z')").run();
    const bad = await h.call("POST", "/api/triage/ack", { emails_synced: [{ id: "em-due", result: "x", target_id: "h-2", booking: { provider: "Booking.com", confirmation_ref: "E1", cost: 0, is_deposit: true, total_cost: 790, currency: "EUR", due_on: "2027-03-30" } }] }, { triage: true });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/due_on/);
    const ok = await h.call("POST", "/api/triage/ack", { emails_synced: [{ id: "em-due", result: "x", target_id: "h-2", booking: { provider: "Booking.com", confirmation_ref: "E1", cost: 0, is_deposit: true, total_cost: 790, currency: "EUR", due_on: "2027-02-07" } }] }, { triage: true });
    expect(ok.status).toBe(200);
    expect(await h.tripDb.prepare("SELECT due_on FROM booking_reports WHERE confirmation_ref='E1'").first()).toMatchObject({ due_on: "2027-02-07" });
  });
});


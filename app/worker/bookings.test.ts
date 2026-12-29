/**
 * M1: bookings can be corrected, cancelled and replaced with their history kept, a retried
 * create can't duplicate a booking, and everything that counts bookings sees active rows only.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";
import { tripSettings } from "../src/shared/trip-settings";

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
      return Response.json({ amount: 1, base: tripSettings().money.localCurrency, date, rates: { AUD: 0.2, USD: 0.14, CAD: 0.2 } });
    }
    return realFetch(input, init);
  });
});

const BLAIR = "blair@example.com";
const CASEY = "casey@example.com";
const booking = (over: Record<string, unknown> = {}) => ({ target_id: "h-1", provider: "Trip.com", confirmation_ref: "E1", cost: 100, currency: "AUD", paid_on: "2026-09-29", ...over });
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const stateBookings = async (as?: string) => (await h.call("GET", "/api/state", undefined, as ? { as } : {})).json.bookings as { id: string }[];

describe("M1: idempotent create", () => {
  it("returns the same booking when the app retries with the same key", async () => {
    const a = await h.call("POST", "/api/bookings", booking({ client_key: "ck-retry-0001" }), { as: BLAIR });
    expect(a.status).toBe(201);
    const b = await h.call("POST", "/api/bookings", booking({ client_key: "ck-retry-0001" }), { as: BLAIR });
    expect(b.status).toBe(200);
    expect(b.json.id).toBe(a.json.id);
    expect(ids(await stateBookings())).toEqual([a.json.id]);
  });

  it("keys are per person, and a key reused for another item is refused", async () => {
    const a = await h.call("POST", "/api/bookings", booking({ client_key: "ck-shared-0001" }), { as: BLAIR });
    const b = await h.call("POST", "/api/bookings", booking({ client_key: "ck-shared-0001" }), { as: CASEY });
    expect(b.status).toBe(201);
    expect(b.json.id).not.toBe(a.json.id);
    const c = await h.call("POST", "/api/bookings", booking({ client_key: "ck-shared-0001", target_id: "x-1" }), { as: BLAIR });
    expect(c.status).toBe(409);
  });

  it("triage's /log-booking is idempotent too", async () => {
    const body = { booking: booking({ client_key: "log-booking-E1" }), user: "Alex" };
    const a = await h.call("POST", "/api/triage/bookings", body, { triage: true });
    const b = await h.call("POST", "/api/triage/bookings", body, { triage: true });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.json.id).toBe(a.json.id);
  });
});

describe("M1: edit, cancel, replace", () => {
  it("edits a booking in place, re-locks the rate, keeps the old version and hands it back to triage", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    await h.call("POST", "/api/triage/ack", { bookings_synced: [a.id] }, { triage: true });
    const r = await h.call("PATCH", `/api/bookings/${a.id}`, booking({ cost: 200, confirmation_ref: "E2" }), { as: BLAIR });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: a.id, user: "Blair", cost: 200, cost_local: 1000, confirmation_ref: "E2", status: "active", updated_by: "Blair" });
    const ev = await h.tripDb.prepare("SELECT action, by_user_id, before FROM booking_events WHERE booking_id=?").bind(a.id).all<{ action: string; by_user_id: string; before: string }>();
    expect(ev.results).toHaveLength(1);
    expect(ev.results[0]).toMatchObject({ action: "edited", by_user_id: h.id("Blair") });
    expect(JSON.parse(ev.results[0].before)).toMatchObject({ cost: 100, confirmation_ref: "E1" });
    expect(ids((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.bookings)).toEqual([a.id]);
  });

  it("cancels a booking: it leaves the app's bookings, stays in history and tells triage", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    await h.call("POST", "/api/triage/ack", { bookings_synced: [a.id] }, { triage: true });
    const r = await h.call("POST", `/api/bookings/${a.id}/cancel`, { note: "Plans changed" }, { as: BLAIR });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: a.id, status: "cancelled", status_note: "Plans changed", updated_by: "Blair" });
    expect(await stateBookings()).toEqual([]);
    expect((await h.call("GET", "/api/triage/bookings", undefined, { triage: true })).json.bookings).toEqual([]);
    const history = (await h.call("GET", "/api/triage/bookings?all=1", undefined, { triage: true })).json.bookings;
    expect(history).toMatchObject([{ id: a.id, status: "cancelled" }]);
    const pending = (await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json;
    expect(pending.bookings).toEqual([]);
    expect(ids(pending.cancelled_bookings)).toEqual([a.id]);
    // Can't cancel or edit it again.
    expect((await h.call("POST", `/api/bookings/${a.id}/cancel`, {}, { as: BLAIR })).status).toBe(409);
    expect((await h.call("PATCH", `/api/bookings/${a.id}`, booking(), { as: BLAIR })).status).toBe(409);
  });

  it("replaces a booking with a new one that points back at it", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    const r = await h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: booking({ confirmation_ref: "NEW9", client_key: "ck-replace-001" }), note: "Rebooked" }, { as: BLAIR });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ supersedes: a.id, confirmation_ref: "NEW9", status: "active", user: "Blair" });
    const old = await h.tripDb.prepare("SELECT status, status_note FROM booking_reports WHERE id=?").bind(a.id).first();
    expect(old).toMatchObject({ status: "superseded", status_note: "Rebooked" });
    expect(ids(await stateBookings())).toEqual([r.json.id]);
    // A retried replace returns the same new booking.
    const again = await h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: booking({ confirmation_ref: "NEW9", client_key: "ck-replace-001" }) }, { as: BLAIR });
    expect(again.status).toBe(200);
    expect(again.json.id).toBe(r.json.id);
  });

  it("only the person who reported it, or someone it covers, can change it", async () => {
    const mine = (await h.call("POST", "/api/bookings", booking({ travelers: "Blair" }), { as: BLAIR })).json;
    expect((await h.call("POST", `/api/bookings/${mine.id}/cancel`, {}, { as: CASEY })).status).toBe(403);
    expect((await h.call("PATCH", `/api/bookings/${mine.id}`, booking(), { as: CASEY })).status).toBe(403);
    expect((await h.call("POST", `/api/bookings/${mine.id}/supersede`, { booking: booking() }, { as: CASEY })).status).toBe(403);
    expect((await h.call("POST", `/api/bookings/${mine.id}/cancel`, {}, { as: "mum@example.com" })).status).toBe(403);
    // A booking for everyone covers Casey too.
    const group = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    expect((await h.call("POST", `/api/bookings/${group.id}/cancel`, {}, { as: CASEY })).status).toBe(200);
    expect((await h.call("POST", "/api/bookings/bk-nosuchthing/cancel", {}, { as: BLAIR })).status).toBe(404);
  });

  it("triage can cancel for a traveler (a forwarded cancellation email)", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    // The cancellation email's confirmation number has to match the booking's.
    expect((await h.call("POST", `/api/triage/bookings/${a.id}/cancel`, { user: "Blair" }, { triage: true })).status).toBe(400);
    const wrong = await h.call("POST", `/api/triage/bookings/${a.id}/cancel`, { user: "Blair", confirmation_ref: "OTHER" }, { triage: true });
    expect(wrong.status).toBe(409);
    expect((await h.call("POST", `/api/triage/bookings/${a.id}/supersede`, { user: "Blair", confirmation_ref: "OTHER", booking: booking() }, { triage: true })).status).toBe(409);
    const r = await h.call("POST", `/api/triage/bookings/${a.id}/cancel`, { user: "Blair", confirmation_ref: "e1", note: "Cancellation email" }, { triage: true });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: "cancelled", updated_by: "Blair" });
  });

  it("rows written by older code (no status) count as active", async () => {
    await h.tripDb
      .prepare("INSERT INTO booking_reports (id,target_id,user_id,provider,created_at) VALUES ('bk-old0001','h-1','seed-alex','Klook','2026-10-01T00:00:00Z')")
      .run();
    expect(await stateBookings()).toMatchObject([{ id: "bk-old0001", status: "active" }]);
  });
});

describe("M10: cancellation cutoff with time and zone", () => {
  it("stores the exact cutoff as an instant plus its zone", async () => {
    const r = await h.call("POST", "/api/bookings", booking({ cancel_by: "2026-11-07", cancel_time: "18:00", cancel_tz: "Asia/Singapore" }), { as: BLAIR });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ cancel_by: "2026-11-07", cancel_at: "2026-11-07T10:00:00.000Z", cancel_tz: "Asia/Singapore" });
    expect((await stateBookings())[0]).toMatchObject({ cancel_at: "2026-11-07T10:00:00.000Z", cancel_tz: "Asia/Singapore" });
  });

  it("keeps a date-only deadline without inventing a time", async () => {
    const r = await h.call("POST", "/api/bookings", booking({ cancel_by: "2026-11-07" }), { as: BLAIR });
    expect(r.json).toMatchObject({ cancel_by: "2026-11-07", cancel_at: null, cancel_tz: null });
  });

  it("refuses a time without a date or zone, a bad zone or a bad time", async () => {
    expect((await h.call("POST", "/api/bookings", booking({ cancel_time: "18:00", cancel_tz: "Asia/Singapore" }))).status).toBe(400);
    expect((await h.call("POST", "/api/bookings", booking({ cancel_by: "2026-11-07", cancel_time: "18:00" }))).status).toBe(400);
    expect((await h.call("POST", "/api/bookings", booking({ cancel_by: "2026-11-07", cancel_time: "18:00", cancel_tz: "Mars/Olympus" }))).status).toBe(400);
    expect((await h.call("POST", "/api/bookings", booking({ cancel_by: "2026-11-07", cancel_time: "24:30", cancel_tz: "Asia/Singapore" }))).status).toBe(400);
  });

  it("an edit can add or drop the time", async () => {
    const a = (await h.call("POST", "/api/bookings", booking({ cancel_by: "2026-11-07" }), { as: BLAIR })).json;
    const timed = await h.call("PATCH", `/api/bookings/${a.id}`, booking({ cancel_by: "2026-11-07", cancel_time: "12:00", cancel_tz: "Europe/London" }), { as: BLAIR });
    expect(timed.json).toMatchObject({ cancel_at: "2026-11-07T12:00:00.000Z", cancel_tz: "Europe/London" });
    const plain = await h.call("PATCH", `/api/bookings/${a.id}`, booking({ cancel_by: "2026-11-06" }), { as: BLAIR });
    expect(plain.json).toMatchObject({ cancel_by: "2026-11-06", cancel_at: null, cancel_tz: null });
  });
});

describe("review: races and changed retries", () => {
  it("two replaces racing: one wins, the other is refused and leaves nothing behind", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    const [x, y] = await Promise.all([
      h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: booking({ confirmation_ref: "X1", client_key: "ck-race-x-001" }) }, { as: BLAIR }),
      h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: booking({ confirmation_ref: "Y1", client_key: "ck-race-y-001" }) }, { as: BLAIR }),
    ]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    const active = await stateBookings();
    expect(active).toHaveLength(1);
    const ev = await h.tripDb.prepare("SELECT action FROM booking_events WHERE booking_id=?").bind(a.id).all();
    expect(ev.results).toHaveLength(1);
  });

  it("an edit racing a cancel: one wins, one audit row", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    // Make the race real instead of leaving it to timing: the edit has read the booking and is stopped at its write
    // while the cancel runs to the end; released, the edit's write finds the booking changed and is refused.
    const hold = h.hold(/UPDATE booking_reports/);
    const edit = h.call("PATCH", `/api/bookings/${a.id}`, booking({ cost: 300 }), { as: BLAIR });
    await hold.reached;
    const c = await h.call("POST", `/api/bookings/${a.id}/cancel`, {}, { as: BLAIR });
    hold.release();
    const e = await edit;
    expect([e.status, c.status]).toEqual([409, 200]);
    const ev = await h.tripDb.prepare("SELECT action FROM booking_events WHERE booking_id=?").bind(a.id).all();
    expect(ev.results).toHaveLength(1);
  });

  it("a stale edit (expected_version no longer current) is refused", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    expect(a.version).toBe(0);
    const first = await h.call("PATCH", `/api/bookings/${a.id}`, { ...booking({ cost: 150 }), expected_version: 0 }, { as: BLAIR });
    expect(first.status).toBe(200);
    expect(first.json.version).toBe(1);
    const stale = await h.call("PATCH", `/api/bookings/${a.id}`, { ...booking({ cost: 175 }), expected_version: 0 }, { as: BLAIR });
    expect(stale.status).toBe(409);
    const fresh = await h.call("PATCH", `/api/bookings/${a.id}`, { ...booking({ cost: 175 }), expected_version: 1 }, { as: BLAIR });
    expect(fresh.status).toBe(200);
    expect(fresh.json.version).toBe(2);
  });

  it("a retried replace with the same key but different details is a conflict", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    const r = await h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: booking({ confirmation_ref: "N1", client_key: "ck-sup-diff-01" }) }, { as: BLAIR });
    expect(r.status).toBe(201);
    const same = await h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: booking({ confirmation_ref: "N1", client_key: "ck-sup-diff-01" }) }, { as: BLAIR });
    expect(same.status).toBe(200);
    const diff = await h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: booking({ confirmation_ref: "N2", client_key: "ck-sup-diff-01" }) }, { as: BLAIR });
    expect(diff.status).toBe(409);
  });

  it("a retry with the same key but different details is a conflict, not the old booking", async () => {
    const a = await h.call("POST", "/api/bookings", booking({ client_key: "ck-changed-001" }), { as: BLAIR });
    expect(a.status).toBe(201);
    const same = await h.call("POST", "/api/bookings", booking({ client_key: "ck-changed-001" }), { as: BLAIR });
    expect(same.status).toBe(200);
    const changed = await h.call("POST", "/api/bookings", booking({ client_key: "ck-changed-001", cost: 250 }), { as: BLAIR });
    expect(changed.status).toBe(409);
    expect(changed.json.error).toMatch(/different details/);
  });
});

describe("review: deposits, corrections and versioned triage", () => {
  it("stores paid cash separately from the full price and preserves a policy on other edits", async () => {
    const created = await h.call("POST", "/api/bookings", booking({ cost: 600, currency: tripSettings().money.localCurrency, is_deposit: true, total_cost: 6000, cancel_policy: "Free until 7 Nov" }), { as: BLAIR });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ cost: 600, cost_local: 600, is_deposit: true, total_cost: 6000, cancel_policy: "Free until 7 Nov" });
    const edited = await h.call("PATCH", `/api/bookings/${created.json.id}`, booking({ cost: 600, currency: tripSettings().money.localCurrency, is_deposit: true, total_cost: 6000, notes: "Room 2" }), { as: BLAIR });
    expect(edited.json).toMatchObject({ notes: "Room 2", is_deposit: true, total_cost: 6000, cancel_policy: "Free until 7 Nov" });
    const cleared = await h.call("PATCH", `/api/bookings/${created.json.id}`, booking({ cost: 600, currency: tripSettings().money.localCurrency, is_deposit: true, total_cost: 6000, cancel_policy: "" }), { as: BLAIR });
    expect(cleared.json.cancel_policy).toBeNull();
    const paid = await h.call("PATCH", `/api/bookings/${created.json.id}`, booking({ cost: 6000, currency: tripSettings().money.localCurrency, is_deposit: false }), { as: BLAIR });
    expect(paid.json).toMatchObject({ is_deposit: false, total_cost: null, cost: 6000 });
  });

  it("an edit from an older app version (no is_deposit) keeps the deposit and its total", async () => {
    const created = await h.call("POST", "/api/bookings", booking({ cost: 600, currency: tripSettings().money.localCurrency, is_deposit: true, total_cost: 6000 }), { as: BLAIR });
    const edited = await h.call("PATCH", `/api/bookings/${created.json.id}`, booking({ cost: 600, currency: tripSettings().money.localCurrency, notes: "Late check-in" }), { as: BLAIR });
    expect(edited.status).toBe(200);
    expect(edited.json).toMatchObject({ notes: "Late check-in", is_deposit: true, total_cost: 6000, cost: 600 });
    // An old edit that now pays more than the stored total can't keep a total below what's paid.
    const more = await h.call("PATCH", `/api/bookings/${created.json.id}`, booking({ cost: 7000, currency: tripSettings().money.localCurrency }), { as: BLAIR });
    expect(more.json).toMatchObject({ is_deposit: true, total_cost: null, cost: 7000 });
    // An old edit that drops the cost can't leave a deposit with no amount.
    const free = await h.call("PATCH", `/api/bookings/${created.json.id}`, booking({ cost: undefined, currency: undefined }), { as: BLAIR });
    expect(free.json).toMatchObject({ is_deposit: false, total_cost: null, cost: null });
  });

  it("rejects an invalid deposit total", async () => {
    expect((await h.call("POST", "/api/bookings", booking({ cost: 600, is_deposit: true, total_cost: 500 }))).status).toBe(400);
    expect((await h.call("POST", "/api/bookings", booking({ cost: 600, total_cost: 6000 }))).status).toBe(400);
    expect((await h.call("POST", "/api/bookings", booking({ cost: undefined, currency: undefined, is_deposit: true }))).status).toBe(400);
  });

  it("lists acks that matched no booking version, so triage can re-read and re-ack", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    await h.call("PATCH", `/api/bookings/${a.id}`, booking({ notes: "New time" }), { as: BLAIR });
    const stale = await h.call("POST", "/api/triage/ack", { bookings_synced: [{ id: a.id, version: 0 }, "bk-missing", { id: a.id, version: 1 }] }, { triage: true });
    expect(stale.status).toBe(200);
    expect(stale.json.bookings_unmatched).toEqual([{ id: a.id, version: 0 }, { id: "bk-missing", version: 0 }]);
    const fine = await h.call("POST", "/api/triage/ack", { backlog: [] }, { triage: true });
    expect(fine.json.bookings_unmatched).toEqual([]);
  });

  it("a stale or legacy ack cannot hide a later edit or cancellation", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: BLAIR })).json;
    const edit = await h.call("PATCH", `/api/bookings/${a.id}`, booking({ notes: "New time" }), { as: BLAIR });
    expect(edit.json.version).toBe(1);
    await h.call("POST", "/api/triage/ack", { bookings_synced: [a.id, { id: a.id, version: 0 }] }, { triage: true });
    expect(ids((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.bookings)).toContain(a.id);
    await h.call("POST", "/api/triage/ack", { bookings_synced: [{ id: a.id, version: 1 }] }, { triage: true });
    expect(ids((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.bookings)).not.toContain(a.id);
    await h.call("POST", `/api/bookings/${a.id}/cancel`, {}, { as: BLAIR });
    await h.call("POST", "/api/triage/ack", { bookings_synced: [{ id: a.id, version: 1 }] }, { triage: true });
    expect(ids((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.cancelled_bookings)).toContain(a.id);
    await h.call("POST", "/api/triage/ack", { bookings_synced: [{ id: a.id, version: 2 }] }, { triage: true });
    expect(ids((await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.cancelled_bookings)).not.toContain(a.id);
  });
});

describe("paid_by: who booked it is not always who paid", () => {
  const ALEX = "alex@example.com";
  const row = (id: string) => h.tripDb.prepare("SELECT paid_by_id, version, user_id FROM booking_reports WHERE id=?").bind(id).first<{ paid_by_id: string | null; version: number; user_id: string }>();

  it("defaults to the reporter (stored as NULL), canonicalises a traveler's name and refuses anyone else", async () => {
    const a = await h.call("POST", "/api/bookings", booking(), { as: BLAIR });
    expect(a.json.paid_by).toBeNull();
    const own = await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E2", paid_by: "blair" }), { as: BLAIR });
    expect(own.json.paid_by).toBeNull();
    const other = await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E3", paid_by: "casey" }), { as: BLAIR });
    expect(other.json).toMatchObject({ user: "Blair", paid_by: "Casey" });
    expect((await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E4", paid_by: "Mum" }), { as: BLAIR })).status).toBe(400);
    expect((await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E5", paid_by: "Nobody" }), { as: BLAIR })).status).toBe(400);
  });

  it("an edit that only changes who paid is saved, audited and handed back to triage; omitting it keeps it", async () => {
    const a = (await h.call("POST", "/api/bookings", booking(), { as: ALEX })).json;
    await h.call("POST", "/api/triage/ack", { bookings_synced: [a.id] }, { triage: true });
    const r = await h.call("PATCH", `/api/bookings/${a.id}`, booking({ paid_by: "Blair", expected_version: 0 }), { as: ALEX });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ user: "Alex", paid_by: "Blair", version: 1, synced_at: null });
    const ev = await h.tripDb.prepare("SELECT before FROM booking_events WHERE booking_id=?").bind(a.id).first<{ before: string }>();
    expect(JSON.parse(ev!.before)).toMatchObject({ paid_by_id: null });
    // Another edit that leaves paid_by out keeps Blair; naming the reporter clears it.
    expect((await h.call("PATCH", `/api/bookings/${a.id}`, booking({ notes: "Seat 12A" }), { as: ALEX })).json.paid_by).toBe("Blair");
    expect((await h.call("PATCH", `/api/bookings/${a.id}`, booking({ paid_by: "Alex" }), { as: ALEX })).json.paid_by).toBeNull();
    expect((await h.call("PATCH", `/api/bookings/${a.id}`, booking({ paid_by: "Stranger" }), { as: ALEX })).status).toBe(400);
  });

  it("a payer who didn't report it, and isn't covered by it, may change it; others still may not", async () => {
    const a = (await h.call("POST", "/api/bookings", booking({ travelers: "Alex", paid_by: "Blair" }), { as: ALEX })).json;
    expect((await h.call("PATCH", `/api/bookings/${a.id}`, booking({ travelers: "Alex", paid_by: "Blair", notes: "her card" }), { as: CASEY })).status).toBe(403);
    const r = await h.call("PATCH", `/api/bookings/${a.id}`, booking({ travelers: "Alex", paid_by: "Blair", notes: "her card" }), { as: BLAIR });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ user: "Alex", paid_by: "Blair", updated_by: "Blair" });
  });

  it("a retried create whose only change is who paid is a conflict, not the first booking", async () => {
    expect((await h.call("POST", "/api/bookings", booking({ client_key: "ck-payer-0001" }), { as: ALEX })).status).toBe(201);
    expect((await h.call("POST", "/api/bookings", booking({ client_key: "ck-payer-0001", paid_by: "Blair" }), { as: ALEX })).status).toBe(409);
  });

  it("changing who paid on one report changes every report of that payment, so it stays one payment", async () => {
    const pay = { payment_id: "new:ck-leg-0001" };
    const out = (await h.call("POST", "/api/bookings", booking(pay), { as: ALEX })).json;
    const back = (await h.call("POST", "/api/bookings", booking({ ...pay, target_id: "x-1" }), { as: ALEX })).json;
    const r = await h.call("PATCH", `/api/bookings/${out.id}`, booking({ ...pay, paid_by: "Blair" }), { as: ALEX });
    expect(r.status).toBe(200);
    expect(await row(back.id)).toMatchObject({ paid_by_id: h.id("Blair"), version: 1 });
    const ev = await h.tripDb.prepare("SELECT detail, before FROM booking_events WHERE booking_id=?").bind(back.id).first<{ detail: string; before: string }>();
    expect(ev?.detail).toBe(`paid_by follows ${out.id}`);
    expect(JSON.parse(ev!.before)).toMatchObject({ paid_by_id: null });
  });

  it("a replacement keeps the replaced booking's payer unless it names one", async () => {
    const a = (await h.call("POST", "/api/bookings", booking({ paid_by: "Blair" }), { as: ALEX })).json;
    const r = await h.call("POST", `/api/bookings/${a.id}/supersede`, { booking: booking({ client_key: "ck-repl-payer1" }) }, { as: ALEX });
    expect(r.json).toMatchObject({ user: "Alex", paid_by: "Blair" });
    const b = (await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E9", paid_by: "Blair" }), { as: ALEX })).json;
    const s = await h.call("POST", `/api/bookings/${b.id}/supersede`, { booking: booking({ confirmation_ref: "E9", paid_by: "Alex" }) }, { as: ALEX });
    expect(s.json.paid_by).toBeNull();
  });

  it("a report linked to an existing payment can't name a different payer", async () => {
    const a = (await h.call("POST", "/api/bookings", booking({ payment_id: "new:ck-link-0001", paid_by: "Blair" }), { as: ALEX })).json;
    expect(a.paid_by).toBe("Blair");
    const bad = await h.call("POST", "/api/bookings", booking({ target_id: "x-1", payment_id: "new:ck-link-0001", paid_by: "Casey" }), { as: CASEY });
    expect(bad.status).toBe(409);
    expect((await h.call("POST", "/api/bookings", booking({ target_id: "x-1", payment_id: "new:ck-link-0001", paid_by: "Blair" }), { as: CASEY })).status).toBe(201);
  });

  it("triage records who paid for a traveler, from /log-booking and from a forwarded email, and checks the name", async () => {
    const r = await h.call("POST", "/api/triage/bookings", { booking: booking({ paid_by: "Blair" }), user: "Alex" }, { triage: true });
    expect(r.json).toMatchObject({ user: "Alex", paid_by: "Blair" });
    expect((await h.call("POST", "/api/triage/bookings", { booking: booking({ confirmation_ref: "T2", paid_by: "Mum" }), user: "Alex" }, { triage: true })).status).toBe(400);
    const list = (await h.call("GET", "/api/triage/bookings", undefined, { triage: true })).json.bookings as { id: string; paid_by: string | null }[];
    expect(list.find((b) => b.id === r.json.id)?.paid_by).toBe("Blair");    const email = await h.call("POST", "/api/triage/ack", { emails_synced: [{ id: "em-x", result: "logged", target_id: "h-1", booking: { provider: "Trip.com", confirmation_ref: "T3", paid_by: "Nobody" } }] }, { triage: true });
    expect(email.status).toBe(400);
    expect(email.json.error).toMatch(/paid_by/);
  });
});

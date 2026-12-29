/**
 * Bookings are people-by-id (roadmap 2.2, group "bookings"), proved through the real routes: the rows hold account ids, a rename shows
 * on bookings, refunds, item owners, tickets and emails, a member who left keeps their bookings, an email is attributed to the member
 * whose ADDRESS sent it, and "paid by" / "covers" take ids (and, for one release, names).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM inbound_email_ingests").run();
});

const booking = (over: Record<string, unknown> = {}) => ({ target_id: "h-1", provider: "Trip.com", confirmation_ref: "E1", cost: 100, currency: "EUR", paid_on: "2026-09-29", ...over });
const state = async (as = ALEX) => (await h.call("GET", "/api/state", undefined, as)).json;
const rename = (who: string, display_name: string) => h.call("PATCH", `/api/trip/members/${h.id(who)}`, { display_name }, ALEX);
const row = (id: string) => h.tripDb.prepare("SELECT * FROM booking_reports WHERE id=?").bind(id).first<Record<string, unknown>>();

const CF = "mx.cloudflare.net";
const pass = `${CF}; dkim=pass header.d=example.com; dmarc=pass header.from=example.com policy.dir=none; spf=pass smtp.mailfrom=x@example.com`;
const mail = (from: string) =>
  [
    `Received: from mail-sor-f41.google.com (mail-sor-f41.google.com [209.85.220.41]) by mx.cloudflare.net (Postfix) with ESMTPS id 4ab; Mon, 12 Oct 2026 01:02:03 +0000`,
    `Authentication-Results: ${pass}`,
    `From: ${from}`,
    "Subject: Booking confirmed",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Your booking ref ABC123",
    "",
  ].join("\r\n");

describe("what a booking holds", () => {
  it("is account ids: the reporter, the payer, who it covers and who edited it; the answers show names with the ids beside them", async () => {
    const a = (await h.call("POST", "/api/bookings", booking({ paid_by: "Casey", travelers: "Alex, Blair" }), BLAIR)).json;
    expect(await row(a.id)).toMatchObject({ user_id: h.id("Blair"), paid_by_id: h.id("Casey"), traveler_ids: JSON.stringify([h.id("Alex"), h.id("Blair")]), updated_by_id: null });
    expect(a).toMatchObject({ user: "Blair", user_id: h.id("Blair"), paid_by: "Casey", paid_by_id: h.id("Casey"), travelers: "Alex, Blair", traveler_ids: [h.id("Alex"), h.id("Blair")] });
    await h.call("PATCH", `/api/bookings/${a.id}`, booking({ paid_by: "Casey", travelers: "Alex, Blair", notes: "n" }), BLAIR);
    expect(await row(a.id)).toMatchObject({ updated_by_id: h.id("Blair") });
    const s = await state();
    expect(s.bookings[0]).toMatchObject({ user: "Blair", paid_by: "Casey", updated_by: "Blair", updated_by_id: h.id("Blair") });
  });

  it("takes ids, or (for one release) names, for who paid and who it covers; the sentinel `all` stays; a name nobody has is kept as a placeholder", async () => {
    const byId = (await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E2", paid_by: h.id("Casey"), traveler_ids: [h.id("Alex")] }), BLAIR)).json;
    expect(byId).toMatchObject({ paid_by: "Casey", travelers: "Alex" });
    const byName = (await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E3", paid_by: "casey", travelers: "alex" }), BLAIR)).json;
    expect(byName).toMatchObject({ paid_by: "Casey", travelers: "Alex", traveler_ids: [h.id("Alex")] });
    const all = (await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E4", travelers: "all" }), BLAIR)).json;
    expect(all).toMatchObject({ travelers: "all", traveler_ids: ["all"] });
    const ghost = (await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E5", travelers: "Alex, Dana" }), BLAIR)).json;
    expect(ghost).toMatchObject({ travelers: "Alex, Dana", traveler_ids: [h.id("Alex"), "ghost:Dana"] });
    // who paid must be a traveler of this trip, never a follower, a stranger or an unknown id
    for (const paid_by of [h.id("Mum"), "Mum", "Nobody", h.id("Stranger"), "ghost:Dana"]) expect((await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E9", paid_by }), BLAIR)).status).toBe(400);
  });

  it("who may change it is judged by id: the reporter, the payer, anyone it covers, or anyone when it names nobody", async () => {
    const a = (await h.call("POST", "/api/bookings", booking({ travelers: "Alex", paid_by: "Alex" }), BLAIR)).json;
    expect((await h.call("PATCH", `/api/bookings/${a.id}`, booking({ travelers: "Alex", paid_by: "Alex", notes: "x" }), CASEY)).status).toBe(403);
    // Casey takes Blair's old name: it is a different person, and still not allowed
    await rename("Blair", "Bea");
    await rename("Casey", "Blair");
    expect((await h.call("PATCH", `/api/bookings/${a.id}`, booking({ travelers: "Alex", paid_by: "Alex", notes: "x" }), CASEY)).status).toBe(403);
    expect((await h.call("PATCH", `/api/bookings/${a.id}`, booking({ travelers: "Alex", paid_by: "Alex", notes: "x" }), BLAIR)).status).toBe(200);
  });
});

describe("renaming a member", () => {
  it("shows the new name on bookings, refunds, item owners, tickets and emails, with the same ids", async () => {
    const a = (await h.call("POST", "/api/bookings", booking({ paid_by: "Casey", travelers: "Blair, Casey" }), BLAIR)).json;
    await h.call("POST", `/api/bookings/${a.id}/cancel`, {}, BLAIR);
    expect((await h.call("POST", `/api/bookings/${a.id}/refunds`, { status: "pending", amount: 40, currency: "EUR" }, BLAIR)).status).toBe(201);
    expect((await h.call("PUT", "/api/bookings/owner", { item_id: "x-1", owner: "Blair" }, ALEX)).status).toBe(200);
    const up = await h.call("POST", "/api/attachments?target_id=h-1&filename=ticket.pdf", undefined, { ...BLAIR, raw: new Uint8Array([37, 80, 68, 70]), headers: { "content-type": "application/pdf" } });
    expect(up.status).toBe(201);
    await h.tripDb.prepare("INSERT INTO inbound_emails (id,user_id,subject,body,attachments,received_at) VALUES ('em-r1',?,'Your booking','x','[]','2026-11-01T00:00:00.000Z')").bind(h.id("Blair")).run();

    expect((await rename("Blair", "Bea")).status).toBe(200);
    expect((await rename("Casey", "Cass")).status).toBe(200);
    const s = await state();
    const closed = s.closed_bookings[0];
    expect(closed).toMatchObject({ user: "Bea", user_id: h.id("Blair"), paid_by: "Cass", paid_by_id: h.id("Casey"), travelers: "Bea, Cass", updated_by: "Bea" });
    expect(s.refunds[0]).toMatchObject({ user: "Bea", user_id: h.id("Blair") });
    expect(s.item_owners[0]).toMatchObject({ item_id: "x-1", owner: "Bea", owner_id: h.id("Blair"), set_by: "Alex", set_by_id: h.id("Alex") });
    expect(s.attachments[0]).toMatchObject({ user: "Bea", user_id: h.id("Blair") });
    expect(s.emails.find((e: { id: string }) => e.id === "em-r1")).toMatchObject({ user: "Bea", user_id: h.id("Blair") });
    expect((await h.call("GET", "/api/triage/bookings?all=1", undefined, { triage: true })).json.bookings[0]).toMatchObject({ user: "Bea", paid_by: "Cass", travelers: "Bea, Cass" });
    // the rows were not touched by the rename
    expect(await row(a.id)).toMatchObject({ user_id: h.id("Blair"), paid_by_id: h.id("Casey") });
  });

  it("is what triage and an old app build can still name: by the current name, or by id", async () => {
    await rename("Blair", "Bea");
    const made = await h.call("POST", "/api/triage/bookings", { booking: booking({ client_key: "log-h-1-a" }), user: "Bea" }, { triage: true });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ user: "Bea", user_id: h.id("Blair") });
    const byId = await h.call("POST", "/api/triage/bookings", { booking: booking({ confirmation_ref: "E7", client_key: "log-h-1-b" }), user: h.id("Casey") }, { triage: true });
    expect(byId.json).toMatchObject({ user: "Casey" });
    expect((await h.call("POST", "/api/triage/bookings", { booking: booking({ confirmation_ref: "E8", client_key: "log-h-1-c" }), user: "Blair" }, { triage: true })).status).toBe(400); // Blair is Bea now
  });
});

describe("a member who left", () => {
  it("keeps their bookings, refunds and tickets, shown under the name they had, and cannot be named as a payer any more", async () => {
    const a = (await h.call("POST", "/api/bookings", booking({ paid_by: "Casey", travelers: "Blair, Casey" }), BLAIR)).json;
    await h.call("POST", `/api/bookings/${a.id}/cancel`, {}, BLAIR);
    await h.call("POST", `/api/bookings/${a.id}/refunds`, { status: "pending", amount: 40, currency: "EUR" }, BLAIR);
    await h.call("PUT", "/api/bookings/owner", { item_id: "x-1", owner: "Casey" }, ALEX);
    expect((await h.call("DELETE", `/api/trip/members/${h.id("Casey")}`, undefined, ALEX)).status).toBe(200);
    const s = await state();
    expect(s.closed_bookings[0]).toMatchObject({ user: "Blair", paid_by: "Casey", travelers: "Blair, Casey" });
    expect(s.item_owners[0]).toMatchObject({ owner: "Casey", owner_id: h.id("Casey") });
    expect(s.people[h.id("Casey")]).toMatchObject({ name: "Casey", role: "former" });
    expect((await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E6", paid_by: "Casey" }), BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/bookings/owner", { item_id: "x-1", owner: "Casey" }, ALEX)).status).toBe(400);
    // and a booking Blair reported still renders when he is the one who left
    const b = (await h.call("POST", "/api/bookings", booking({ confirmation_ref: "E10" }), BLAIR)).json;
    expect((await h.call("DELETE", `/api/trip/members/${h.id("Blair")}`, undefined, ALEX)).status).toBe(200);
    expect((await state()).bookings.find((x: { id: string }) => x.id === b.id)).toMatchObject({ user: "Blair", user_id: h.id("Blair") });
  });
});

describe("a forwarded email", () => {
  it("is attributed to the member whose ADDRESS sent it, whatever they are called now; an address that is not a traveler's is bounced", async () => {
    await rename("Blair", "Bea");
    const ok = await h.email("blair@example.com", mail("Blair <blair@example.com>"));
    expect(ok.rejected).toBeNull();
    expect(await h.tripDb.prepare("SELECT user_id FROM inbound_emails").all<{ user_id: string }>()).toMatchObject({ results: [{ user_id: h.id("Blair") }] });
    expect((await h.tripDb.prepare("SELECT user_id FROM inbound_email_ingests").first<{ user_id: string }>())!.user_id).toBe(h.id("Blair"));
    expect((await state()).emails[0]).toMatchObject({ user: "Bea", user_id: h.id("Blair") });
    // a follower's address and a stranger's are not a traveler's
    expect((await h.email("mum@example.com", mail("Mum <mum@example.com>"))).rejected).not.toBeNull();
    expect((await h.email("stranger@example.com", mail("S <stranger@example.com>"))).rejected).not.toBeNull();
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM inbound_emails").first<{ n: number }>())!.n).toBe(1);
  });

  it("an email from a member who has since left is bounced like any non-member's", async () => {
    await h.call("DELETE", `/api/trip/members/${h.id("Casey")}`, undefined, ALEX);
    expect((await h.email("casey@example.com", mail("Casey <casey@example.com>"))).rejected).not.toBeNull();
  });

  it("the booking triage logs from it is the sender's, by id", async () => {
    await h.email("blair@example.com", mail("Blair <blair@example.com>"));
    const em = (await h.tripDb.prepare("SELECT id FROM inbound_emails").first<{ id: string }>())!.id;
    const ack = await h.call("POST", "/api/triage/ack", { emails_synced: [{ id: em, result: "Logged", target_id: "h-1", booking: { provider: "Booking.com", confirmation_ref: "TR1", cost: 10, currency: "AUD" } }] }, { triage: true });
    expect(ack.status).toBe(200);
    expect(await h.tripDb.prepare("SELECT user_id FROM booking_reports WHERE confirmation_ref='TR1'").first()).toEqual({ user_id: h.id("Blair") });
  });
});

describe("tickets", () => {
  it("are removable by the member who added them by id, even after a rename; another member who takes the old name is not them", async () => {
    const up = await h.call("POST", "/api/attachments?target_id=h-1&filename=ticket.pdf", undefined, { ...BLAIR, raw: new Uint8Array([37, 80, 68, 70]), headers: { "content-type": "application/pdf" } });
    await rename("Blair", "Bea");
    await rename("Casey", "Blair");
    expect((await h.call("DELETE", `/api/attachments/${up.json.id}`, undefined, CASEY)).status).toBe(403); // Casey is "Blair" now: still not the uploader
    expect((await h.call("DELETE", `/api/attachments/${up.json.id}`, undefined, BLAIR)).status).toBe(200);
  });
});

/** Issue #76: who a to-book item is meant to cover, saved before booking, and how triage checks a forwarded confirmation against it. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = { as: "blair@example.com" };
const MUM = { as: "mum@example.com" };
const ALEX = { as: "alex@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

const parties = async () => (await h.call("GET", "/api/state", undefined, BLAIR)).json.booking_parties as { item_id: string; traveler_ids: string[]; set_by_id: string }[];
const setParty = (ids: string[] | null, as = BLAIR, item_id = "h-1") => h.call("PUT", "/api/bookings/party", { item_id, traveler_ids: ids }, as);

describe("saving who is going", () => {
  it("has nothing stored for an item nobody changed: the default party", async () => {
    expect(await parties()).toEqual([]);
  });

  it("saves a subset by account id for the whole group, and resets it", async () => {
    const r = await setParty([h.id("Casey"), h.id("Blair")]);
    expect(r.status).toBe(200);
    // Stored in roster order, as ids, with who set it.
    expect(r.json).toMatchObject({ item_id: "h-1", traveler_ids: [h.id("Blair"), h.id("Casey")], set_by_id: h.id("Blair") });
    expect(await parties()).toMatchObject([{ item_id: "h-1", traveler_ids: [h.id("Blair"), h.id("Casey")] }]);
    // Saving again replaces it: one row per item.
    await setParty([h.id("Alex")]);
    expect(await parties()).toMatchObject([{ item_id: "h-1", traveler_ids: [h.id("Alex")] }]);
    expect((await setParty(null)).json).toEqual({ ok: true });
    expect(await parties()).toEqual([]);
  });

  it("refuses an unknown item, an empty party, names, followers and anyone not on this trip's roster", async () => {
    expect((await setParty([h.id("Blair")], BLAIR, "no-such")).status).toBe(400);
    expect((await setParty([])).status).toBe(400);
    expect((await setParty(["Blair"])).status).toBe(400); // a display name is not an id
    expect((await setParty([h.id("Mum")])).status).toBe(400); // a follower is not on a booking
    expect((await setParty([h.id("Blair"), "acct-of-another-trip"])).status).toBe(400);
    expect(await parties()).toEqual([]);
  });

  it("is for travelers only: a follower cannot write it", async () => {
    expect((await setParty([h.id("Blair")], MUM)).status).toBe(403);
  });
});

describe("triage checks a forwarded confirmation against the expected party", () => {
  const email = async () => {
    await h.tripDb.prepare("INSERT INTO inbound_emails (id,user_id,subject,body,attachments,received_at) VALUES ('em-p1',?,'Your booking','x','[]','2026-11-01T00:00:00.000Z')").bind(h.id("Blair")).run();
    return "em-p1";
  };
  const ack = async (extra: Record<string, unknown>, booking: Record<string, unknown> = {}) =>
    h.call("POST", "/api/triage/ack", { emails_synced: [{ id: await email(), result: "Logged", target_id: "h-1", booking: { provider: "Test Stays", confirmation_ref: "TP1", ...booking }, ...extra }] }, { triage: true });
  const stored = async () => (await h.tripDb.prepare("SELECT traveler_ids FROM booking_reports WHERE confirmation_ref='TP1'").first<{ traveler_ids: string | null }>())?.traveler_ids;
  const pendingParties = async () => (await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.booking_parties;
  const removeCasey = () => h.call("DELETE", `/api/trip/members/${h.id("Casey")}`, undefined, ALEX);

  it("a confirmation for exactly the saved subset covers that subset, written as ids onto the booking", async () => {
    await setParty([h.id("Blair"), h.id("Casey")]);
    const r = await ack({ ticket_count: 2 });
    expect(r.status).toBe(200);
    expect(JSON.parse((await stored())!)).toEqual([h.id("Blair"), h.id("Casey")]);
  });

  it("triage sees and books only the current travelers in a saved party", async () => {
    await setParty([h.id("Blair"), h.id("Casey")]);
    expect((await removeCasey()).status).toBe(200);
    expect(await pendingParties()).toMatchObject([{ item_id: "h-1", traveler_ids: [h.id("Blair")], travelers: "Blair" }]);
    expect((await ack({ ticket_count: 1 })).status).toBe(200);
    expect(JSON.parse((await stored())!)).toEqual([h.id("Blair")]);
  });

  it("triage omits a saved party with no current travelers and uses the item's default", async () => {
    await setParty([h.id("Casey")]);
    expect((await removeCasey()).status).toBe(200);
    expect(await pendingParties()).toEqual([]);
    expect((await ack({ ticket_count: 2 })).status).toBe(200);
    expect(await stored()).toBeNull();
  });

  it("a ticket count short of the party, with no names, is refused: a count never picks the people", async () => {
    const r = await ack({ ticket_count: 2 }); // three travelers, nothing saved
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/2 ticket\(s\) for a party of 3/);
    expect(await stored()).toBeUndefined();
  });

  it("names on the confirmation that cover part of the party are kept, and the rest stay to book", async () => {
    const r = await ack({ ticket_count: 1 }, { travelers: "Blair" });
    expect(r.status).toBe(200);
    expect(JSON.parse((await stored())!)).toEqual([h.id("Blair")]);
  });

  it("a ticket count that does not match the names given is refused", async () => {
    expect((await ack({ ticket_count: 3 }, { travelers: "Blair" })).status).toBe(400);
  });

  it.each(["travelers", "traveler_ids"])("refuses 'all' mixed with a named traveler in %s", async (field) => {
    const value = field === "travelers" ? "ALL, Blair" : ["all", h.id("Blair")];
    const r = await ack({ ticket_count: 1 }, { [field]: value });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/"all" by itself/);
    expect(await stored()).toBeUndefined();
  });

  it("with nothing saved and no count, a booking that names nobody still covers everyone (unchanged)", async () => {
    expect((await ack({})).status).toBe(200);
    expect(await stored()).toBeNull();
  });

  it("log-booking on a computer writes the saved party onto a booking that names nobody", async () => {
    await setParty([h.id("Casey")]);
    const r = await h.call("POST", "/api/triage/bookings", { user: "Casey", booking: { target_id: "h-1", provider: "Test Stays", confirmation_ref: "TP1" } }, { triage: true });
    expect(r.status).toBe(201);
    expect(JSON.parse((await stored())!)).toEqual([h.id("Casey")]);
  });
});

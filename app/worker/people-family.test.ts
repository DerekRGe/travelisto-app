/**
 * The follower record holds account ids (roadmap 2.2, group "family"), proved through the real routes: until a follower has an account
 * the record holds the invitation data (address, name, language); once they have joined it points at their account and the roster
 * owns the name and the address; who added, approved and did what are ids; removal and renaming go by account.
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
});

const record = (id: string) => h.tripDb.prepare("SELECT * FROM family_members WHERE id=?").bind(id).first<Record<string, unknown>>();
const family = async () => (await h.call("GET", "/api/family", undefined, BLAIR)).json;

async function addAndApprove(lang?: string) {
  const added = await h.call("POST", "/api/family", { email: "gran@example.com", name: "Gran", ...(lang ? { lang } : {}) }, BLAIR);
  expect(added.status).toBe(200);
  expect((await h.call("POST", `/api/family/${added.json.id}/approve`, undefined, CASEY)).status).toBe(200);
  return added.json.id as string;
}

describe("before the person has an account", () => {
  it("the record holds the invitation data and the ids of who added and approved; names are resolved when shown", async () => {
    const id = await addAndApprove("es-MX");
    expect(await record(id)).toMatchObject({
      user_id: null,
      invitee_email: "gran@example.com",
      invitee_name: "Gran",
      invitee_lang: "es-MX",
      status: "active",
      added_by_id: h.id("Blair"),
      approved_by_id: h.id("Casey"),
    });
    const f = await family();
    expect(f.members[0]).toMatchObject({ id, email: "gran@example.com", name: "Gran", status: "active", added_by: "Blair", added_by_id: h.id("Blair"), approved_by: "Casey", approved_by_id: h.id("Casey"), user_id: null });
    expect(f.events.map((e: { action: string; by_user: string; by_user_id: string }) => [e.action, e.by_user, e.by_user_id])).toEqual(expect.arrayContaining([["added", "Blair", h.id("Blair")], ["approved", "Casey", h.id("Casey")]]));
    expect(await h.tripDb.prepare("SELECT by_user_id, subject_id, invitee_email FROM family_events WHERE action='added'").first()).toEqual({ by_user_id: h.id("Blair"), subject_id: null, invitee_email: "gran@example.com" });
  });

  it("the language they chose is on the record, not a `ghost:<address>` row of preferences", async () => {
    await addAndApprove("es-MX");
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM user_prefs WHERE user_id LIKE 'ghost:%'").first<{ n: number }>())!.n).toBe(0);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM user_prefs").first<{ n: number }>())!.n).toBe(0);
  });

  it("a request still waiting for approval is not an invitation, and who may approve is judged by id", async () => {
    const added = await h.call("POST", "/api/family", { email: "tia@example.com", name: "Tia" }, BLAIR);
    expect(added.json).toMatchObject({ status: "pending", approved_by: null, approved_by_id: null });
    await h.call("PATCH", `/api/trip/members/${h.id("Blair")}`, { display_name: "Bea" }, ALEX);
    await h.call("PATCH", `/api/trip/members/${h.id("Casey")}`, { display_name: "Blair" }, ALEX); // Casey now has Blair's old name
    expect((await h.call("POST", `/api/family/${added.json.id}/approve`, undefined, BLAIR)).status).toBe(403); // the adder, whatever they are called
    const ok = await h.call("POST", `/api/family/${added.json.id}/approve`, undefined, CASEY);
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ approved_by: "Blair", approved_by_id: h.id("Casey"), added_by: "Bea", added_by_id: h.id("Blair") });
  });
});

describe("once the person has joined", () => {
  it("the record is their account: no address, name or language is kept on it, and the roster's name and address are what the list shows", async () => {
    const id = await addAndApprove("es-MX");
    expect((await h.joinAs("gran@example.com")).status).toBe(200);
    const f = await family(); // listing settles the record
    const gran = f.members[0];
    expect(gran).toMatchObject({ id, name: "Gran", email: "gran@example.com", status: "active", user_id: expect.any(String) });
    expect(await record(id)).toMatchObject({ user_id: gran.user_id, invitee_email: null, invitee_name: null, invitee_lang: null });
    expect(await h.tripDb.prepare("SELECT subject_id, invitee_email, invitee_name FROM family_events WHERE member_id=? ORDER BY at LIMIT 1").bind(id).first()).toEqual({ subject_id: gran.user_id, invitee_email: null, invitee_name: null });
    // the language moved to their preferences, and is theirs at sign-in
    expect(await h.tripDb.prepare("SELECT lang FROM user_prefs WHERE user_id=?").bind(gran.user_id).first()).toEqual({ lang: "es-MX" });
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).json).toMatchObject({ lang: "es-MX", role: "family" });
  });

  it("their first request settles their language even before anyone lists the family", async () => {
    const id = await addAndApprove("es-MX");
    await h.joinAs("gran@example.com");
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).json.lang).toBe("es-MX");
    expect(await record(id)).toMatchObject({ invitee_email: null, invitee_lang: null });
  });

  it("a rename is the roster's: it shows on the list with no write to the record, from the follower or an owner", async () => {
    const id = await addAndApprove();
    await h.joinAs("gran@example.com");
    const gran = (await family()).members[0].user_id as string;
    expect((await h.call("PATCH", `/api/trip/members/${gran}`, { display_name: "Nana" }, ALEX)).status).toBe(200);
    expect((await family()).members[0]).toMatchObject({ name: "Nana" });
    expect((await h.call("PATCH", `/api/family/${id}`, { name: "Granny" }, BLAIR)).json).toMatchObject({ name: "Granny" }); // the list's own edit renames the account too
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).json.name).toBe("Granny");
    expect(await record(id)).toMatchObject({ invitee_name: null, invitee_email: null });
    // an event about them shows their current name
    expect((await family()).events.filter((e: { subject_id: string }) => e.subject_id === gran).every((e: { name: string }) => e.name === "Granny")).toBe(true);
  });

  it("a new address ends the account's access and starts a new pending invitee; the history stays on the old account", async () => {
    const id = await addAndApprove();
    await h.joinAs("gran@example.com");
    const gran = (await family()).members[0].user_id as string;
    const moved = await h.call("PATCH", `/api/family/${id}`, { email: "nana@example.com" }, BLAIR);
    expect(moved.json).toMatchObject({ email: "nana@example.com", name: "Gran", status: "pending", user_id: null });
    expect(await record(id)).toMatchObject({ user_id: null, invitee_email: "nana@example.com", invitee_name: "Gran" });
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).status).toBe(403);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM family_events WHERE subject_id=?").bind(gran).first<{ n: number }>())!.n).toBeGreaterThan(0);
  });

  it("removing them goes by account: their membership ends, the event names who they were, and an owner removing the member takes them off the list too", async () => {
    const id = await addAndApprove();
    await h.joinAs("gran@example.com");
    const gran = (await family()).members[0].user_id as string;
    expect((await h.call("DELETE", `/api/family/${id}`, undefined, BLAIR)).status).toBe(200);
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).status).toBe(403);
    expect(await record(id)).toBeNull();
    const removed = (await family()).events.find((e: { action: string }) => e.action === "removed");
    expect(removed).toMatchObject({ name: "Gran", email: "gran@example.com", subject_id: gran, by_user: "Blair" });
    // a follower removed from the People page (the members API) leaves the list too
    const id2 = (await h.call("POST", "/api/family", { email: "tio@example.com", name: "Tio" }, ALEX)).json.id as string;
    await h.joinAs("tio@example.com");
    const tio = (await family()).members.find((m: { id: string }) => m.id === id2).user_id as string;
    expect((await h.call("DELETE", `/api/trip/members/${tio}`, undefined, ALEX)).status).toBe(200);
    expect(await record(id2)).toBeNull();
  });
});

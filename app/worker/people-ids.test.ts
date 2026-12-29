/**
 * People are account ids inside trip data (roadmap 2.2), proved through the real routes: a rename shows everywhere and leaves the
 * words people wrote alone; someone who left keeps their history and loses access at once; coming back under another name is the
 * same person; an app build from before ids (which sends names) still works; only travelers can be named in a split; the group is
 * counted from the roster.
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

const expense = (over: Record<string, unknown> = {}) => ({ kind: "expense", paid_by: h.id("Blair"), amount: 30, currency: "EUR", description: "Dinner for Blair and friends", category: "food", date: "2027-02-10", split: [h.id("Alex"), h.id("Blair"), h.id("Casey")], ...over });
const state = async (as = ALEX) => (await h.call("GET", "/api/state", undefined, as)).json;
const members = async () => (await h.call("GET", "/api/trip/members", undefined, ALEX)).json.members as { user_id: string; name: string; role: string }[];

/** Blair has written a comment, voted, and paid for a shared dinner: three tables that hold her. */
async function blairActs() {
  expect((await h.call("POST", "/api/comments", { target_id: "h-1", body: "Blair says the hotel is too far" }, BLAIR)).status).toBe(201);
  expect((await h.call("PUT", "/api/votes/h-1", { value: 2 }, BLAIR)).status).toBe(200);
  expect((await h.call("PUT", "/api/expenses/ex-dinner01", expense(), BLAIR)).status).toBe(200);
}

describe("what trip data holds", () => {
  it("is the account id: the rows hold ids, the answers show names", async () => {
    await blairActs();
    expect((await h.tripDb.prepare("SELECT user_id FROM comments").first<{ user_id: string }>())!.user_id).toBe(h.id("Blair"));
    expect((await h.tripDb.prepare("SELECT user_id FROM votes").first<{ user_id: string }>())!.user_id).toBe(h.id("Blair"));
    const row = await h.tripDb.prepare("SELECT paid_by_id, created_by_id, split_ids FROM expenses").first<{ paid_by_id: string; created_by_id: string; split_ids: string }>();
    expect(row).toEqual({ paid_by_id: h.id("Blair"), created_by_id: h.id("Blair"), split_ids: JSON.stringify([h.id("Alex"), h.id("Blair"), h.id("Casey")]) });
    const s = await state();
    expect(s.comments[0]).toMatchObject({ user: "Blair" });
    expect(s.votes[0]).toMatchObject({ user: "Blair", value: 2 });
    expect(s.expenses[0]).toMatchObject({ paid_by: "Blair", created_by: "Blair", split: ["Alex", "Blair", "Casey"] });
    expect(s.me).toMatchObject({ id: h.id("Alex"), name: "Alex" });
    expect(s.people[h.id("Blair")]).toEqual({ name: "Blair", role: "traveler" });
    expect(s.people[h.id("Mum")]).toEqual({ name: "Mum", role: "family" });
  });
});

describe("renaming a member", () => {
  it("shows the new name on every surface, and leaves what people wrote as it was", async () => {
    await blairActs();
    const res = await h.call("PATCH", `/api/trip/members/${h.id("Blair")}`, { display_name: "Bea" }, ALEX);
    expect(res.status).toBe(200);
    const s = await state();
    expect(s.comments[0]).toMatchObject({ user: "Bea", body: "Blair says the hotel is too far" }); // the author is the person; their words are theirs
    expect(s.votes[0]).toMatchObject({ user: "Bea" });
    expect(s.expenses[0]).toMatchObject({ paid_by: "Bea", created_by: "Bea", split: ["Alex", "Bea", "Casey"], description: "Dinner for Blair and friends" });
    expect(s.me.travelers).toEqual(["Alex", "Bea", "Casey"]);
    expect((await h.call("GET", "/api/me", undefined, BLAIR)).json).toMatchObject({ id: h.id("Blair"), name: "Bea" });
    expect((await members()).find((m) => m.user_id === h.id("Blair"))!.name).toBe("Bea");
    expect((await h.call("GET", "/api/triage/votes", undefined, { triage: true })).json.votes[0].user).toBe("Bea");
    // a new write after the rename carries the new name too
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "again" }, BLAIR);
    expect((await state()).comments.map((c: { user: string }) => c.user)).toEqual(["Bea", "Bea"]);
  });

  it("is allowed for the member themself or an owner, not for another traveler", async () => {
    expect((await h.call("PATCH", `/api/trip/members/${h.id("Blair")}`, { display_name: "Bea" }, CASEY)).status).toBe(403);
    expect((await h.call("PATCH", `/api/trip/members/${h.id("Blair")}`, { display_name: "Bea" }, BLAIR)).status).toBe(200);
    expect((await h.call("PATCH", `/api/trip/members/${h.id("Casey")}`, { display_name: "Cass" }, ALEX)).status).toBe(200);
    expect((await h.call("PATCH", `/api/trip/members/${h.id("Casey")}`, { role: "owner" }, CASEY)).status).toBe(403); // a role stays an owner's
  });

  it("refuses a name that is taken (any case), empty, too long, or has markup; and a member who is not on the trip", async () => {
    const rename = (id: string, display_name: string, as = ALEX) => h.call("PATCH", `/api/trip/members/${id}`, { display_name }, as);
    expect((await rename(h.id("Casey"), "blair")).status).toBe(409);
    expect((await rename(h.id("Casey"), "BLAIR ")).status).toBe(409);
    expect((await rename(h.id("Casey"), "  ")).status).toBe(400);
    expect((await rename(h.id("Casey"), "x".repeat(61))).status).toBe(400);
    expect((await rename(h.id("Casey"), "<b>Cass</b>")).status).toBe(400);
    expect((await rename("nobody", "Nobody")).status).toBe(404);
    expect((await members()).find((m) => m.user_id === h.id("Casey"))!.name).toBe("Casey");
    // keeping your own name (or changing only its case) is fine
    expect((await rename(h.id("Casey"), "CASEY")).status).toBe(200);
  });

  it("cannot take the name of a pending invitation, and an invitation cannot take a member's name in another case", async () => {
    expect((await h.call("POST", "/api/trip/invitations", { email: "dana@example.com", role: "traveler", name: "Dana" }, ALEX)).status).toBe(200);
    expect((await h.call("PATCH", `/api/trip/members/${h.id("Casey")}`, { display_name: "dana" }, ALEX)).status).toBe(409);
    expect((await h.call("POST", "/api/trip/invitations", { email: "eve@example.com", role: "traveler", name: "BLAIR" }, ALEX)).status).toBe(409);
  });
});

describe("a member who leaves", () => {
  it("loses access on their very next request, and keeps their history under the name they had", async () => {
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "Casey was here" }, CASEY);
    await h.call("PUT", "/api/expenses/ex-dinner02", expense({ paid_by: h.id("Casey") }), CASEY);
    expect((await h.call("GET", "/api/state", undefined, CASEY)).status).toBe(200);
    const gone = await h.call("DELETE", `/api/trip/members/${h.id("Casey")}`, undefined, ALEX);
    expect(gone.status).toBe(200);
    // access ends at once, on every route
    expect((await h.call("GET", "/api/state", undefined, CASEY)).status).toBe(403);
    expect((await h.call("GET", "/api/me", undefined, CASEY)).status).toBe(403);
    expect((await h.call("POST", "/api/comments", { target_id: "h-1", body: "still here?" }, CASEY)).status).toBe(403);
    // the row is kept, marked as left
    const row = await h.db.prepare("SELECT left_at FROM trip_members WHERE trip_id='fixture' AND user_id=?").bind(h.id("Casey")).first<{ left_at: string | null }>();
    expect(row!.left_at).not.toBeNull();
    // the others still see what they did, under their name; the group no longer counts them
    const s = await state();
    expect(s.comments[0]).toMatchObject({ user: "Casey", body: "Casey was here" });
    expect(s.expenses[0]).toMatchObject({ paid_by: "Casey" });
    expect(s.people[h.id("Casey")]).toEqual({ name: "Casey", role: "former", left: true });
    expect(s.me.travelers).toEqual(["Alex", "Blair"]);
    expect((await members()).map((m) => m.name)).toEqual(["Alex", "Blair", "Mum"]);
    // and nobody can take their name while their history shows it
    expect((await h.call("POST", "/api/trip/invitations", { email: "eve@example.com", role: "traveler", name: "Casey" }, ALEX)).status).toBe(409);
  });

  it("is the same person when invited again under another display name: their history is theirs again", async () => {
    await h.call("POST", "/api/comments", { target_id: "h-1", body: "Casey was here" }, CASEY);
    await h.call("DELETE", `/api/trip/members/${h.id("Casey")}`, undefined, ALEX);
    const invited = await h.call("POST", "/api/trip/invitations", { email: "casey@example.com", role: "traveler", name: "Cass" }, ALEX);
    expect(invited.status).toBe(200);
    const joined = await h.joinAs("casey@example.com");
    expect(joined.status).toBe(200);
    const s = await state();
    expect(s.comments[0]).toMatchObject({ user: "Cass", body: "Casey was here" });
    expect(s.people[h.id("Casey")]).toEqual({ name: "Cass", role: "traveler" });
    expect(s.me.travelers).toEqual(["Alex", "Blair", "Cass"]);
    expect((await h.call("GET", "/api/me", undefined, CASEY)).json).toMatchObject({ id: h.id("Casey"), name: "Cass" });
  });

  it("can come back under the same name too", async () => {
    await h.call("DELETE", `/api/trip/members/${h.id("Casey")}`, undefined, ALEX);
    expect((await h.call("POST", "/api/trip/invitations", { email: "casey@example.com", role: "traveler", name: "Casey" }, ALEX)).status).toBe(200);
    expect((await h.joinAs("casey@example.com")).status).toBe(200);
    expect((await h.call("GET", "/api/state", undefined, CASEY)).status).toBe(200);
  });
});

describe("naming people in a write", () => {
  it("takes an id, and (for one release, an app build from before ids and anything it queued offline) a display name", async () => {
    // REMOVE WITH the name compatibility of worker/people.ts resolvePerson, one release after the app sends ids.
    const byName = await h.call("PUT", "/api/expenses/ex-name00001", expense({ paid_by: "Blair", split: ["Alex", "blair"] }), BLAIR);
    expect(byName.status).toBe(200);
    expect(byName.json).toMatchObject({ paid_by: "Blair", split: ["Alex", "Blair"] });
    expect((await h.tripDb.prepare("SELECT paid_by_id, split_ids FROM expenses WHERE id='ex-name00001'").first<{ paid_by_id: string; split_ids: string }>())).toEqual({ paid_by_id: h.id("Blair"), split_ids: JSON.stringify([h.id("Alex"), h.id("Blair")]) });
    const byId = await h.call("PUT", "/api/expenses/ex-id0000001", expense({ split: [h.id("Alex")] }), BLAIR);
    expect(byId.status).toBe(200);
    expect(byId.json.split).toEqual(["Alex"]);
  });

  it("refuses someone who is not a traveler of this trip: a stranger, a follower, a member who left, an unknown id", async () => {
    const put = (over: Record<string, unknown>) => h.call("PUT", "/api/expenses/ex-bad0000001", expense(over), BLAIR);
    expect((await put({ split: [h.id("Alex"), "seed-stranger"] })).status).toBe(400);
    expect((await put({ split: [h.id("Alex"), h.id("Mum")] })).status).toBe(400); // a follower is not a traveler
    expect((await put({ paid_by: h.id("Mum") })).status).toBe(400);
    expect((await put({ split: [h.id("Alex"), "no-such-id"] })).status).toBe(400);
    expect((await put({ split: [h.id("Alex"), "Nobody"] })).status).toBe(400);
    await h.call("DELETE", `/api/trip/members/${h.id("Casey")}`, undefined, ALEX);
    expect((await put({ split: [h.id("Alex"), h.id("Casey")] })).status).toBe(400); // left: not on the trip now
    expect(Number((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM expenses").first<{ n: number }>())!.n)).toBe(0);
  });

  it("keeps uneven shares keyed by person: a name or an id is the same key", async () => {
    const res = await h.call("PUT", "/api/expenses/ex-shares001", expense({ split: ["Alex", h.id("Blair")], shares: { Alex: 10, [h.id("Blair")]: 20 } }), BLAIR);
    expect(res.status).toBe(200);
    expect(res.json.shares).toEqual({ Alex: 10, Blair: 20 });
    expect(JSON.parse((await h.tripDb.prepare("SELECT shares_by_id AS s FROM expenses").first<{ s: string }>())!.s)).toEqual({ [h.id("Alex")]: 10, [h.id("Blair")]: 20 });
  });
});

describe("the group is the roster", () => {
  it("counts who is on the trip now: a traveler who joins is in the group, a follower is not, someone who left is not", async () => {
    expect((await h.call("GET", "/api/me", undefined, ALEX)).json.travelers).toEqual(["Alex", "Blair", "Casey"]);
    await h.call("POST", "/api/trip/invitations", { email: "dana@example.com", role: "traveler", name: "Dana" }, ALEX);
    await h.joinAs("dana@example.com");
    expect((await h.call("GET", "/api/me", undefined, ALEX)).json.travelers).toEqual(["Alex", "Blair", "Casey", "Dana"]);
    // Dana can be named in a split straight away
    expect((await h.call("PUT", "/api/expenses/ex-dana000001", expense({ split: [h.id("Alex"), "u-dana@example.com"] }), BLAIR)).status).toBe(200);
  });
});

describe("placeholders: a person the conversion could not match", () => {
  it("shows under the name they had; an owner folds them into the member they really are; others cannot", async () => {
    // What the conversion leaves for a name that matched no member: a placeholder id carrying the name.
    await h.tripDb.prepare("INSERT INTO comments (id,target_id,user_id,body,created_at) VALUES ('c-old','h-1','ghost:Dana','From before accounts','t')").run();
    expect((await state()).comments[0]).toMatchObject({ user: "Dana", body: "From before accounts" });
    expect((await state()).people).not.toHaveProperty("ghost:Dana"); // a placeholder is not a member
    expect((await h.call("GET", "/api/trip/placeholders", undefined, BLAIR)).status).toBe(403);
    expect((await h.call("GET", "/api/trip/placeholders", undefined, ALEX)).json.placeholders).toEqual([{ id: "ghost:Dana", name: "Dana" }]);

    await h.call("POST", "/api/trip/invitations", { email: "dana@example.com", role: "traveler", name: "Danielle" }, ALEX);
    await h.joinAs("dana@example.com");
    const danaId = (await members()).find((m) => m.name === "Danielle")!.user_id;
    expect((await h.call("POST", `/api/trip/members/${danaId}/claim`, { placeholder: "ghost:Dana" }, BLAIR)).status).toBe(403);
    expect((await h.call("POST", `/api/trip/members/${danaId}/claim`, { placeholder: h.id("Blair") }, ALEX)).status).toBe(400); // only a placeholder can be folded
    expect((await h.call("POST", `/api/trip/members/nobody/claim`, { placeholder: "ghost:Dana" }, ALEX)).status).toBe(404);
    const done = await h.call("POST", `/api/trip/members/${danaId}/claim`, { placeholder: "ghost:Dana" }, ALEX);
    expect(done.json).toEqual({ ok: true, changed: 1 });
    expect((await state()).comments[0]).toMatchObject({ user: "Danielle", body: "From before accounts" });
    expect((await h.call("GET", "/api/trip/placeholders", undefined, ALEX)).json.placeholders).toEqual([]);
  });
});

/**
 * Invitations, members, grants and the portal, through the Worker's routes (the sign-in itself is worker/auth.test.ts). The
 * signed-in person is picked with the dev header, which only chooses among the seeded accounts (worker/dev.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { inviteSql, newToken } from "../scripts/account-admin";
import { readTripSettings } from "../scripts/content-root";
import { pendingInvitationsForEmail } from "./accounts";
import { resendStub, type Sent } from "./test-browser";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" }; // owner, platform admin, may create trips
const BLAIR = { as: "blair@example.com" }; // traveler
const MUM = { as: "mum@example.com" }; // follower

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(() => h.reset());

const invite = (who: { as: string }, body: Record<string, unknown>) => h.call("POST", "/api/trip/invitations", body, who);
const CASEY = { as: "casey@example.com" };
/** A follower a traveler adds: Blair puts them on the follower list, Casey approves, and the invitation goes out from Blair. */
async function followerByBlair(email: string, name: string) {
  const added = await h.call("POST", "/api/family", { email, name }, BLAIR);
  expect(added.status, added.text).toBe(200);
  return h.call("POST", `/api/family/${added.json.id}/approve`, undefined, CASEY);
}
const tokenOf = (r: { json: { link: string } }) => r.json.link.match(/\/invite\/([\w-]+)/)![1];

describe("who may invite", () => {
  it("an owner invites any role, and the email carries a link on the trip's own address", async () => {
    for (const [role, email, name] of [["traveler", "t@example.com", "Tess"], ["owner", "o@example.com", "Olly"], ["follower", "f@example.com", "Fern"]] as const) {
      const r = await invite(ALEX, { email, role, name });
      expect(r.status, r.text).toBe(200);
      expect(r.json).toMatchObject({ ok: true, emailed: true, email, role, name });
      expect(r.json.link).toMatch(/^http:\/\/trip\.test\/invite\/[\w-]{43}$/);
    }
    expect(h.mail.all().map((m) => m.to)).toEqual(["t@example.com", "o@example.com", "f@example.com"]);
    const m = h.mail.all()[0];
    expect(m.subject).toContain("Alex");
    expect(m.text).toContain("Travelisto");
    expect(m.text).toContain("Traveler");
  });

  it("a traveler invites followers only, a follower nobody", async () => {
    expect((await followerByBlair("f@example.com", "Fern")).json.emailed).toBe(true);
    expect((await invite(BLAIR, { email: "t@example.com", role: "traveler", name: "Tess" })).status).toBe(403);
    expect((await invite(BLAIR, { email: "o@example.com", role: "owner", name: "Olly" })).status).toBe(403);
    expect((await invite(MUM, { email: "x@example.com", role: "follower", name: "Xi" })).status).toBe(403);
    expect((await h.call("GET", "/api/trip/invitations", undefined, MUM)).status).toBe(403);
    expect((await h.call("GET", "/api/trip/invitations", undefined, { as: "stranger@example.com" })).status).toBe(403);
  });

  it("a traveler's follower needs the second approval on this route too, and can be sent the invitation again once approved", async () => {
    const pending = () => h.db.prepare("SELECT COUNT(*) AS n FROM invitations WHERE email='f@example.com' AND revoked_at IS NULL").first<{ n: number }>();
    expect((await invite(BLAIR, { email: "f@example.com", role: "follower", name: "Fern" })).status).toBe(403);
    const added = await h.call("POST", "/api/family", { email: "f@example.com", name: "Fern" }, BLAIR);
    expect((await invite(BLAIR, { email: "f@example.com", role: "follower", name: "Fern" })).status).toBe(403); // on the list, not approved
    expect((await pending())!.n).toBe(0);
    for (let i = 0; i < 3; i++) await invite(BLAIR, { email: "f@example.com", role: "follower", name: "Fern" }); // refusals never use up the address's allowance
    await h.call("POST", `/api/family/${added.json.id}/approve`, undefined, CASEY);
    expect((await invite(BLAIR, { email: "f@example.com", role: "follower", name: "Fern" })).status).toBe(200);
    expect((await pending())!.n).toBe(1);
  });

  it("a traveler sends again a follower's invitation an owner sent, but not once it was withdrawn", async () => {
    await invite(ALEX, { email: "g@example.com", role: "follower", name: "Gus" });
    const again = await invite(BLAIR, { email: "g@example.com", role: "follower", name: "Gus" });
    expect(again.status, again.text).toBe(200);
    expect((await h.call("DELETE", `/api/trip/invitations/${again.json.id}`, undefined, ALEX)).status).toBe(200);
    expect((await invite(BLAIR, { email: "g@example.com", role: "follower", name: "Gus" })).status).toBe(403);
  });

  /** Runs `meanwhile` while an invitation is being made: once it is written and before its approval is asked for again ("held"), or after that and before it opens ("checked"). */
  async function interleaved<T>(meanwhile: () => Promise<unknown>, run: () => Promise<T>, when: "held" | "checked" = "checked"): Promise<T> {
    const db = h.env.DB;
    let armed = false;
    let fired = false;
    const other = async () => {
      fired = true;
      h.env.DB = db;
      await meanwhile();
    };
    h.env.DB = new Proxy(db, {
      get: (t, k) => {
        if (k === "prepare")
          return (sql: string) => {
            const s = t.prepare(sql);
            if (!sql.startsWith("INSERT INTO invitations")) return s;
            armed = true;
            if (when === "checked") return s;
            return { bind: (...v: unknown[]) => ({ run: async () => [await s.bind(...v).run(), await other()][0] }) };
          };
        if (k === "batch")
          return async (s: D1PreparedStatement[]) => {
            if (armed && !fired) await other();
            return t.batch(s);
          };
        const v = Reflect.get(t, k);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    try {
      return await run();
    } finally {
      h.env.DB = db;
      expect(fired).toBe(true);
    }
  }
  const waiting = async (email: string) => (await h.db.prepare("SELECT role FROM invitations WHERE email=? AND revoked_at IS NULL AND accepted_at IS NULL").bind(email).all<{ role: string }>()).results.map((r) => r.role);

  it("an owner's invitation that lands while a traveler's is being made is the one that stays", async () => {
    await followerByBlair("f@example.com", "Fern");
    const r = await interleaved(
      () => invite(ALEX, { email: "f@example.com", role: "traveler", name: "Fern" }),
      () => invite(BLAIR, { email: "f@example.com", role: "follower", name: "Fern" }),
    );
    expect(r.status).toBe(409);
    expect(await waiting("f@example.com")).toEqual(["traveler"]);
  });

  it("a follower removed, or moved to another address, while their link is being made is left with no link that works", async () => {
    for (const change of ["DELETE", "PATCH"] as const) for (const again of ["members", "family"] as const) for (const when of ["held", "checked"] as const) {
      await h.reset();
      await followerByBlair("f@example.com", "Fern");
      const id = (await h.call("GET", "/api/family", undefined, BLAIR)).json.members.find((m: { name: string }) => m.name === "Fern").id;
      h.mail.clear();
      const r = await interleaved(
        () => h.call(change, `/api/family/${id}`, change === "PATCH" ? { email: "new@example.com" } : undefined, BLAIR),
        () => (again === "members" ? invite(BLAIR, { email: "f@example.com", role: "follower", name: "Fern" }) : h.call("POST", `/api/family/${id}/invite`, undefined, BLAIR)),
        when,
      );
      expect(r.status, `${change} ${again} ${when}`).toBe(409);
      expect(await waiting("f@example.com"), `${change} ${again} ${when}`).toEqual([]);
      expect(h.mail.all().filter((m) => m.to === "f@example.com"), `${change} ${again} ${when}`).toEqual([]);
    }
  });

  const fernId = async () => (await h.call("GET", "/api/family", undefined, BLAIR)).json.members.find((m: { name: string }) => m.name === "Fern").id as string;

  it("nobody can see or accept an invitation until its approval is confirmed", async () => {
    await followerByBlair("f@example.com", "Fern");
    const id = await fernId();
    await h.db.prepare(`INSERT OR IGNORE INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('u-f@example.com','f','f@example.com',1,'t','t')`).run();
    await h.db.prepare("UPDATE invitations SET revoked_at='2026-01-01T00:00:00.000Z' WHERE email='f@example.com'").run(); // the first link is out of the way
    const r = await interleaved(
      async () => {
        const held = await h.db.prepare("SELECT id FROM invitations WHERE email='f@example.com' AND revoked_at='held'").first<{ id: string }>();
        const listed = (await h.call("GET", "/api/trip/invitations", undefined, ALEX)).json.invitations;
        expect(listed.map((i: { id: string }) => i.id)).not.toContain(held!.id);
        expect(await pendingInvitationsForEmail(h.env, "f@example.com")).toEqual([]);
        expect((await h.call("POST", `/api/portal/invitations/${held!.id}/accept`, {}, { as: "f@example.com" })).status).toBeGreaterThanOrEqual(400);
        expect((await h.call("GET", "/api/me", undefined, { as: "f@example.com" })).status).toBe(403);
        await h.tripDb.prepare("DELETE FROM family_members WHERE id=?").bind(id).run();
      },
      () => invite(BLAIR, { email: "f@example.com", role: "follower", name: "Fern" }),
      "held",
    );
    expect(r.status).toBe(409);
    expect(await waiting("f@example.com")).toEqual([]);
    expect((await h.call("GET", "/api/me", undefined, { as: "f@example.com" })).status).toBe(403);
  });

  it("someone who joins with the link they have while a new one is being made stays on the trip", async () => {
    await followerByBlair("f@example.com", "Fern");
    const token = h.mail.link("f@example.com")!.token;
    const id = await fernId();
    await interleaved(
      async () => {
        expect((await h.joinAs("f@example.com", token)).status).toBe(200);
        expect((await h.call("GET", "/api/me", undefined, { as: "f@example.com" })).status).toBe(200);
      },
      () => h.call("POST", `/api/family/${id}/invite`, undefined, BLAIR),
      "held",
    );
    expect((await h.call("GET", "/api/me", undefined, { as: "f@example.com" })).status).toBe(200);
  });

  it("an approval that cannot be read sends nothing and leaves no link that works", async () => {
    await followerByBlair("f@example.com", "Fern");
    await h.db.prepare("UPDATE invitations SET revoked_at='2026-01-01T00:00:00.000Z' WHERE email='f@example.com'").run();
    h.mail.clear();
    try {
      const r = await interleaved(
        () => h.tripDb.prepare("ALTER TABLE family_members RENAME TO family_members_away").run(),
        () => invite(BLAIR, { email: "f@example.com", role: "follower", name: "Fern" }),
        "held",
      );
      expect(r.status).toBe(500);
    } finally {
      await h.tripDb.prepare("ALTER TABLE family_members_away RENAME TO family_members").run();
    }
    expect(await waiting("f@example.com")).toEqual([]);
    expect(h.mail.all()).toEqual([]);
  });

  it("a waiting invitation withdrawn while it is sent again is not brought back", async () => {
    const first = await invite(ALEX, { email: "g@example.com", role: "follower", name: "Gus" });
    h.mail.clear();
    const r = await interleaved(
      () => h.call("DELETE", `/api/trip/invitations/${first.json.id}`, undefined, ALEX),
      () => invite(BLAIR, { email: "g@example.com", role: "follower", name: "Gus" }),
    );
    expect(r.status).toBe(403);
    expect(await waiting("g@example.com")).toEqual([]);
    expect(h.mail.all()).toEqual([]);
  });

  it("checks what is sent: an address, a name, a role; names and members already on the trip", async () => {
    expect((await invite(ALEX, { email: "nope", role: "follower", name: "N" })).status).toBe(400);
    expect((await invite(ALEX, { email: "a@example.com", role: "emperor", name: "N" })).status).toBe(400);
    expect((await invite(ALEX, { email: "a@example.com", role: "follower", name: " " })).status).toBe(400);
    expect((await invite(ALEX, { email: "a@example.com", role: "follower", name: "N", extra: 1 })).status).toBe(400);
    expect((await invite(ALEX, { email: "BLAIR@example.com", role: "follower", name: "Another" })).status).toBe(409); // already a member
    expect((await invite(ALEX, { email: "a@example.com", role: "follower", name: "alex" })).status).toBe(409); // a member's name, any case
    expect((await invite(ALEX, { email: "a@example.com", role: "follower", name: "Ann" })).status).toBe(200);
    expect((await invite(ALEX, { email: "b@example.com", role: "follower", name: "ANN" })).status).toBe(409); // a pending invitation's name
  });

  it("limits invitations per recipient address and per inviter", async () => {
    for (let i = 0; i < 3; i++) expect((await invite(ALEX, { email: "same@example.com", role: "follower", name: `S${i}` })).status).toBe(200);
    const capped = await invite(ALEX, { email: "same@example.com", role: "follower", name: "S9" });
    expect(capped.status).toBe(429);
    expect(capped.headers.get("retry-after")).toBeTruthy();
    // 4 attempts so far count for this inviter (the capped one too); 16 more reach 20, then the next is refused.
    for (let i = 0; i < 16; i++) expect((await invite(ALEX, { email: `u${i}@example.com`, role: "follower", name: `U${i}` })).status, `invite ${i}`).toBe(200);
    expect((await invite(ALEX, { email: "late@example.com", role: "follower", name: "Late" })).status).toBe(429);
    expect((await followerByBlair("late@example.com", "Late")).json.emailed).toBe(true); // another inviter has their own allowance
  });

  it("tells the inviter when the email could not be sent, and still gives the link; the invitation exists", async () => {
    Object.assign(h.env, { RESEND_API_KEY: "re_x", SIGN_IN_FROM: "Travelisto <a@mail.example.test>" });
    const sent: Sent[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(resendStub(sent, () => new Response("down", { status: 503 })) as typeof fetch);
    try {
      const r = await invite(ALEX, { email: "f@example.com", role: "follower", name: "Fern" });
      expect(r.status).toBe(502);
      expect(r.json).toMatchObject({ code: "send_failed", emailed: false });
      expect(r.json.link).toMatch(/\/invite\//);
      expect(sent).toHaveLength(0);
      const list = await h.call("GET", "/api/trip/invitations", undefined, ALEX);
      expect(list.json.invitations).toEqual([expect.objectContaining({ email: "f@example.com", status: "pending" })]);
      expect((await h.joinAs("f@example.com", tokenOf(r))).status).toBe(200); // the link works
    } finally {
      Object.assign(h.env, { RESEND_API_KEY: undefined });
    }
  });
});

describe("accepting", () => {
  it("adds the membership with the invited role and display name, and the person then sees the trip in that role", async () => {
    const r = await invite(ALEX, { email: "t@example.com", role: "traveler", name: "Tess" });
    const joined = await h.joinAs("t@example.com", tokenOf(r));
    expect(joined.status, joined.text).toBe(200);
    expect(joined.json).toMatchObject({ ok: true, role: "traveler", name: "Tess", hostname: "trip.test" });
    const me = await h.call("GET", "/api/me", undefined, { as: "t@example.com" });
    expect(me.json).toMatchObject({ name: "Tess", role: "traveler" });
    expect((await h.call("GET", "/api/state", undefined, { as: "t@example.com" })).status).toBe(200);
    const members = await h.call("GET", "/api/trip/members", undefined, ALEX);
    expect(members.json.members.map((m: { name: string; role: string }) => `${m.name}:${m.role}`)).toEqual(expect.arrayContaining(["Tess:traveler"]));
  });

  it("an address that already has an account just gets the membership", async () => {
    await h.addTrip("second", "second.test", readTripSettings(), undefined, { members: false });
    // Stranger has an account (seeded) and no membership anywhere. An owner of the second trip needs to exist: seed Alex there.
    await h.db.prepare(`INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at) VALUES ('second','seed-alex','owner','Alex','t')`).run();
    const r = await h.call("POST", "/api/trip/invitations", { email: "stranger@example.com", role: "follower", name: "Sam" }, { ...ALEX, host: "second.test" });
    expect(r.status, r.text).toBe(200);
    const users = async () => (await h.db.prepare(`SELECT COUNT(*) AS n FROM "user" WHERE email='stranger@example.com'`).first<{ n: number }>())!.n;
    expect(await users()).toBe(1);
    expect((await h.call("POST", `/api/invitations/${tokenOf(r)}/accept`, {}, { as: "stranger@example.com", host: "second.test" })).status).toBe(200);
    expect(await users()).toBe(1);
    expect((await h.call("GET", "/api/me", undefined, { as: "stranger@example.com", host: "second.test" })).json).toMatchObject({ name: "Sam", role: "family" });
    expect((await h.call("GET", "/api/me", undefined, { as: "stranger@example.com" })).status).toBe(403); // still not on the first trip
  });

  it("refuses an expired, withdrawn, used or unknown link with one neutral answer, and a link for another account", async () => {
    const mk = async (email: string, name: string) => tokenOf(await invite(ALEX, { email, role: "follower", name }));
    const expired = await mk("e@example.com", "Eve");
    await h.db.prepare("UPDATE invitations SET expires_at=? WHERE email='e@example.com'").bind(new Date(Date.now() - 1000).toISOString()).run();
    const revoked = await mk("r@example.com", "Rae");
    const inv = (await h.call("GET", "/api/trip/invitations", undefined, ALEX)).json.invitations.find((i: { email: string }) => i.email === "r@example.com");
    expect((await h.call("DELETE", `/api/trip/invitations/${inv.id}`, undefined, ALEX)).status).toBe(200);
    const used = await mk("u@example.com", "Uma");
    expect((await h.joinAs("u@example.com", used)).status).toBe(200);
    const mine = await mk("m@example.com", "Mo");
    for (const [email, token] of [["e@example.com", expired], ["r@example.com", revoked], ["u@example.com", used], ["e@example.com", "x".repeat(43)], ["e@example.com", "short"]] as const) {
      const r = await h.joinAs(email, token);
      expect(r.status, `${email} ${token.slice(0, 6)}`).toBe(410);
      expect(r.json).toEqual({ error: "This invitation can't be used", code: "invitation_unusable" });
    }
    // Someone else's link: refused, and still usable by its owner.
    const other = await h.joinAs("stranger@example.com", mine);
    expect(other.status).toBe(403);
    expect(other.json.code).toBe("wrong_account");
    expect((await h.joinAs("m@example.com", mine)).status).toBe(200);
    // Not signed in at all.
    expect((await h.call("POST", `/api/invitations/${mine}/accept`, {}, { as: "nobody-at-all@example.com" })).status).toBe(401);
  });

  it("a link made for one trip does not work on another trip's address", async () => {
    await h.addTrip("second", "second.test", readTripSettings(), undefined, { members: false });
    const token = tokenOf(await invite(ALEX, { email: "stranger@example.com", role: "follower", name: "Sam" }));
    expect((await h.call("POST", `/api/invitations/${token}/accept`, {}, { as: "stranger@example.com", host: "second.test" })).status).toBe(410);
    expect((await h.call("POST", `/api/invitations/${token}/accept`, {}, { as: "stranger@example.com" })).status).toBe(200);
  });

  it("a display name another member has taken in the meantime is refused (nothing is written)", async () => {
    const token = tokenOf(await invite(ALEX, { email: "t@example.com", role: "follower", name: "Tess" }));
    await h.db.prepare("UPDATE trip_members SET display_name='Tess' WHERE display_name='Mum'").run();
    const r = await h.joinAs("t@example.com", token);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("name_taken");
    expect((await h.call("GET", "/api/me", undefined, { as: "t@example.com" })).status).toBe(403);
  });

  it("only an owner or the sender may withdraw an invitation", async () => {
    await followerByBlair("f@example.com", "Fern");
    const token = h.mail.link("f@example.com")!.token;
    const id = (await h.call("GET", "/api/trip/invitations", undefined, ALEX)).json.invitations[0].id as string;
    expect((await h.call("DELETE", `/api/trip/invitations/${id}`, undefined, { as: "casey@example.com" })).status).toBe(403);
    expect((await h.call("DELETE", `/api/trip/invitations/${id}`, undefined, BLAIR)).status).toBe(200);
    expect((await h.call("DELETE", `/api/trip/invitations/${id}`, undefined, ALEX)).status).toBe(404); // nothing pending any more
    expect((await h.joinAs("f@example.com", token)).status).toBe(410);
  });
});

describe("the bootstrap command", () => {
  it("writes an invitation the Worker accepts: same token hash, same 7-day rule, owner role and the given display name", async () => {
    const token = newToken();
    for (const stmt of inviteSql({ tripId: "fixture", email: "Boot@Example.com", role: "owner", name: "Boot", token }).split(";\n").filter(Boolean)) await h.db.prepare(stmt).run();
    const r = await h.joinAs("boot@example.com", token);
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ role: "owner", name: "Boot" });
    expect((await h.call("GET", "/api/trip/members", undefined, { as: "boot@example.com" })).json.members.map((m: { name: string }) => m.name)).toContain("Boot");
    expect((await h.joinAs("boot@example.com", token)).status).toBe(410); // single use
  });
});

describe("members", () => {
  it("lists them, with addresses for owners only", async () => {
    const owner = await h.call("GET", "/api/trip/members", undefined, ALEX);
    expect(owner.json.members.map((m: { name: string; role: string }) => `${m.name}:${m.role}`)).toEqual(["Alex:owner", "Blair:traveler", "Casey:traveler", "Mum:follower"]);
    expect(owner.json.members[0].email).toBe("alex@example.com");
    const traveler = await h.call("GET", "/api/trip/members", undefined, BLAIR);
    expect(traveler.status).toBe(200);
    expect(JSON.stringify(traveler.json)).not.toContain("@example.com");
    expect((await h.call("GET", "/api/trip/members", undefined, MUM)).status).toBe(403);
  });

  it("an owner changes roles and removes members; nobody else does; the last owner stays", async () => {
    const id = (email: string) => `seed-${email.split("@")[0]}`;
    expect((await h.call("PATCH", `/api/trip/members/${id("casey@")}`, { role: "owner" }, BLAIR)).status).toBe(403);
    expect((await h.call("DELETE", `/api/trip/members/${id("casey@")}`, undefined, BLAIR)).status).toBe(403);
    expect((await h.call("PATCH", `/api/trip/members/${id("blair@")}`, { role: "follower" }, ALEX)).status).toBe(200);
    expect((await h.call("GET", "/api/state", undefined, BLAIR)).status).toBe(403); // now a follower: the roster is read afresh each request
    expect((await h.call("PATCH", `/api/trip/members/${id("alex@")}`, { role: "traveler" }, ALEX)).status).toBe(409); // the last owner
    expect((await h.call("DELETE", `/api/trip/members/${id("alex@")}`, undefined, ALEX)).status).toBe(409);
    expect((await h.call("PATCH", `/api/trip/members/${id("casey@")}`, { role: "owner" }, ALEX)).status).toBe(200);
    expect((await h.call("PATCH", `/api/trip/members/${id("alex@")}`, { role: "traveler" }, ALEX)).status).toBe(200); // another owner exists now
    expect((await h.call("DELETE", `/api/trip/members/${id("mum@")}`, undefined, { as: "casey@example.com" })).status).toBe(200);
    expect((await h.call("GET", "/api/me", undefined, MUM)).status).toBe(403); // the very next request
    expect((await h.call("DELETE", `/api/trip/members/no-such`, undefined, { as: "casey@example.com" })).status).toBe(404);
    expect((await h.call("PATCH", `/api/trip/members/${id("casey@")}`, { role: "emperor" }, { as: "casey@example.com" })).status).toBe(400);
  });

  it("removing a follower also takes them off the follower list", async () => {
    await h.tripDb.prepare("INSERT INTO family_members (id,invitee_email,invitee_name,status,added_by_id,created_at,updated_at) VALUES ('fam-1','mum@example.com','Mum','active','seed-blair','t','t')").run();
    expect((await h.call("DELETE", "/api/trip/members/seed-mum", undefined, ALEX)).status).toBe(200);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM family_members").first<{ n: number }>())!.n).toBe(0);
  });
});

// Q.17 review: SQLite's NOCASE folds only A-Z, so the app compares names itself (Unicode lower case after NFC) wherever a name is set.
describe("display names are unique the way the app compares them", () => {
  const rename = (userId: string, display_name: string) => h.call("PATCH", `/api/trip/members/${userId}`, { display_name }, ALEX);

  it("refuses an invitation whose name differs from a member's only by an accented letter's case, or only by composition", async () => {
    expect((await invite(ALEX, { email: "e1@example.com", role: "follower", name: "Élodie" })).status).toBe(200);
    expect((await invite(ALEX, { email: "e2@example.com", role: "follower", name: "élodie" })).status).toBe(409); // a pending invitation's name
    expect((await invite(ALEX, { email: "e3@example.com", role: "follower", name: "Élodie" })).status).toBe(409); // the same letters, composed differently
    await h.db.prepare("UPDATE trip_members SET display_name='Zoë' WHERE user_id=?").bind(h.id("Mum")).run();
    expect((await invite(ALEX, { email: "e4@example.com", role: "follower", name: "ZOË" })).status).toBe(409); // a member's name
  });

  it("refuses a rename to another member's name in another letter case, and lets a member keep or re-case their own", async () => {
    await h.db.prepare("UPDATE trip_members SET display_name='Élodie' WHERE user_id=?").bind(h.id("Blair")).run();
    expect((await rename(h.id("Casey"), "élodie")).status).toBe(409);
    expect((await rename(h.id("Blair"), "élodie")).status).toBe(200); // their own name, new case
  });

  it("refuses the same name through the family list, for a new follower and for a rename", async () => {
    await h.db.prepare("UPDATE trip_members SET display_name='Élodie' WHERE user_id=?").bind(h.id("Mum")).run(); // a follower: the traveler-name check does not catch it, the shared one must
    expect((await h.call("POST", "/api/family", { email: "gran@example.com", name: "élodie" }, BLAIR)).status).toBe(400);
    const added = await h.call("POST", "/api/family", { email: "gran@example.com", name: "Gran" }, BLAIR);
    expect(added.status).toBe(200);
    expect((await h.call("PATCH", `/api/family/${added.json.id}`, { name: "ÉLODIE" }, BLAIR)).status).toBe(400);
  });

  it("refuses to accept an invitation when a member took the name in another case in the meantime", async () => {
    const token = tokenOf(await invite(ALEX, { email: "t@example.com", role: "follower", name: "Élodie" }));
    await h.db.prepare("UPDATE trip_members SET display_name='élodie' WHERE user_id=?").bind(h.id("Mum")).run();
    const r = await h.joinAs("t@example.com", token);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("name_taken");
  });

  it("refuses a name with an @ in it, on the invitation and the rename (it could be taken for an address)", async () => {
    expect((await invite(ALEX, { email: "a@example.com", role: "follower", name: "casey@example.com" })).status).toBe(400);
    expect((await rename(h.id("Casey"), "bob@example.com")).status).toBe(400);
    expect((await h.call("POST", "/api/family", { email: "gran@example.com", name: "@gran" }, BLAIR)).status).toBe(400);
  });
});

describe("account grants", () => {
  it("a platform admin lists accounts and grants and revokes; no one else may", async () => {
    const list = await h.call("GET", "/api/admin/accounts", undefined, ALEX);
    expect(list.status).toBe(200);
    const alex = list.json.accounts.find((a: { email: string }) => a.email === "alex@example.com");
    expect(alex).toMatchObject({ trips: 1, grants: [{ grant: "platform.admin", max_trips: null }, { grant: "trips.create", max_trips: null }] });
    for (const who of [BLAIR, MUM, { as: "stranger@example.com" }]) {
      expect((await h.call("GET", "/api/admin/accounts", undefined, who)).status).toBe(403);
      expect((await h.call("PUT", "/api/admin/accounts/seed-blair/grants", { grant: "trips.create" }, who)).status).toBe(403);
    }
    expect((await h.call("GET", "/api/admin/accounts", undefined, { as: "nobody-at-all@example.com" })).status).toBe(401);

    const put = await h.call("PUT", "/api/admin/accounts/seed-blair/grants", { grant: "trips.create", max_trips: 2 }, ALEX);
    expect(put.status, put.text).toBe(200);
    expect(put.json.grants).toEqual([expect.objectContaining({ grant: "trips.create", max_trips: 2, granted_by: "seed-alex" })]);
    expect((await h.call("GET", "/api/admin/accounts/seed-blair/grants", undefined, ALEX)).json.grants).toHaveLength(1);
    expect((await h.call("PUT", "/api/admin/accounts/seed-blair/grants", { grant: "superuser" }, ALEX)).status).toBe(400);
    expect((await h.call("PUT", "/api/admin/accounts/no-such/grants", { grant: "trips.create" }, ALEX)).status).toBe(404);
    expect((await h.call("DELETE", "/api/admin/accounts/seed-blair/grants?grant=trips.create", undefined, ALEX)).status).toBe(200);
    expect((await h.call("DELETE", "/api/admin/accounts/seed-blair/grants?grant=trips.create", undefined, ALEX)).status).toBe(404);
  });

  it("the last platform admin cannot be revoked; the command line's token still reaches the routes", async () => {
    expect((await h.call("DELETE", "/api/admin/accounts/seed-alex/grants?grant=platform.admin", undefined, ALEX)).status).toBe(409);
    expect((await h.call("PUT", "/api/admin/accounts/seed-blair/grants", { grant: "platform.admin" }, ALEX)).status).toBe(200);
    // Blair is an admin now, so Blair can use the routes, and Alex's admin grant can go.
    expect((await h.call("DELETE", "/api/admin/accounts/seed-alex/grants?grant=platform.admin", undefined, BLAIR)).status).toBe(200);
    expect((await h.call("GET", "/api/admin/accounts", undefined, ALEX)).status).toBe(403);
    const viaToken = await h.call("GET", "/api/admin/accounts", undefined, { headers: { authorization: "Bearer test-admin-token" } });
    expect(viaToken.status).toBe(200);
  });
});

describe("the portal", () => {
  it("lists the account's own trips and nothing about any other", async () => {
    await h.addTrip("hidden", "hidden.test", { ...readTripSettings(), name: "Hidden Trip" }, undefined, { members: false });
    const r = await h.call("GET", "/api/portal/trips", undefined, BLAIR);
    expect(r.status).toBe(200);
    expect(r.json.trips).toEqual([expect.objectContaining({ id: "fixture", hostname: "trip.test", role: "traveler", name: readTripSettings().name, shortName: readTripSettings().shortName })]);
    expect(r.text).not.toContain("Hidden Trip");
    expect(r.text).not.toContain("hidden.test");
    expect((await h.call("GET", "/api/portal/trips", undefined, { as: "stranger@example.com" })).json.trips).toEqual([]);
    expect((await h.call("GET", "/api/portal/trips", undefined, { as: "nobody-at-all@example.com" })).status).toBe(401);
  });

  it("an account without trips.create is refused at POST /api/portal/trips (with the grant the same call is checked as a setup form: worker/trip-create.test.ts)", async () => {
    for (const who of [BLAIR, MUM, { as: "stranger@example.com" }]) {
      const r = await h.call("POST", "/api/portal/trips", { name: "New" }, who);
      expect(r.status, who.as).toBe(403);
    }
    expect((await h.call("POST", "/api/portal/trips", { name: "New" }, { as: "nobody-at-all@example.com" })).status).toBe(401);
    // With the grant the call gets past the door: on a trip's own address it is not found, and this is not the portal host.
    expect((await h.call("POST", "/api/portal/trips", { name: "New" }, ALEX)).status).toBe(404);
    // A grant makes the difference, nothing else (not a name, not an email).
    await h.call("PUT", "/api/admin/accounts/seed-blair/grants", { grant: "trips.create" }, ALEX);
    expect((await h.call("POST", "/api/portal/trips", { name: "New" }, BLAIR)).status).toBe(404);
    await h.call("DELETE", "/api/admin/accounts/seed-blair/grants?grant=trips.create", undefined, ALEX);
    expect((await h.call("POST", "/api/portal/trips", { name: "New" }, BLAIR)).status).toBe(403);
  });

  it("the portal host is not a trip: its front page is the portal app's shell (no trip named in it), its API is only the portal's, and no trip database is touched", async () => {
    h.env.PORTAL_HOST = "travelisto.test";
    try {
      const signedOut = await h.call("GET", "/", undefined, { as: "nobody-at-all@example.com", host: "travelisto.test" });
      expect(signedOut.status).toBe(200);
      expect(signedOut.text).toContain('id="email-form"');
      const page = await h.call("GET", "/", undefined, { ...BLAIR, host: "travelisto.test" });
      expect(page.status).toBe(200);
      // The list of trips is fetched by the page from /api/portal/trips: the shell itself names no trip, whoever asks.
      expect(page.text).not.toContain(readTripSettings().name);
      expect(page.text).toContain('<div id="root">');
      expect(page.headers.get("content-security-policy")).toContain("script-src 'self' 'nonce-");
      expect((await h.call("GET", "/api/portal/trips", undefined, { ...BLAIR, host: "travelisto.test" })).json.trips).toHaveLength(1);
      expect((await h.call("GET", "/api/me", undefined, { ...BLAIR, host: "travelisto.test" })).status).toBe(404); // no trip routes here
      expect((await h.call("GET", "/content/content.json", undefined, { ...BLAIR, host: "travelisto.test" })).status).toBe(404);
      expect((await h.call("GET", "/api/health", undefined, { host: "travelisto.test" })).status).toBe(200);
      expect(h.tripDbsTouched()).toEqual([]);
    } finally {
      h.env.PORTAL_HOST = undefined;
    }
  });
});

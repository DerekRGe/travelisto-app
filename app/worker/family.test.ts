/**
 * The private part of the plan is served only to travelers, and followers ("family") are added in the app, need a second
 * traveler's approval, and are let in by an invitation they accept (worker/family.ts on top of worker/accounts.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureSettings } from "../src/test/trip-settings";
import { resendStub, type Sent } from "./test-browser";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

const emailedLink = (email: string) => h.mail.link(email);
const join = (email: string, token?: string) => h.joinAs(email, token);

async function addAndApprove(email = "gran@example.com", name = "Gran", by = "blair@example.com", approver = "casey@example.com") {
  const added = await h.call("POST", "/api/family", { email, name }, { as: by });
  expect(added.status).toBe(200);
  const ok = await h.call("POST", `/api/family/${added.json.id}/approve`, undefined, { as: approver });
  expect(ok.status).toBe(200);
  return added.json.id as string;
}

const PAGE = { headers: { "sec-fetch-mode": "navigate", accept: "text/html" } };

describe("the private part of the plan", () => {
  it("is never served as a file, whoever asks and however it's spelled", async () => {
    for (const path of ["/content/private.json", "/content//private.json", "/content/PRIVATE.JSON", "/content/private%2Ejson", "/content%2Fprivate.json"]) {
      expect((await h.call("GET", path, undefined, { as: "alex@example.com" })).status, path).toBe(404);
    }
  });

  it("goes to travelers through the API, never to family", async () => {
    const t = await h.call("GET", "/api/plan/private", undefined, { as: "blair@example.com" });
    expect(t.status).toBe(200);
    expect(t.json.fields["h-1"].est_local_night).toBe("900");
    expect(t.headers.get("cache-control")).toContain("no-store");
    const f = await h.call("GET", "/api/plan/private", undefined, { as: "mum@example.com" });
    expect(f.status).toBe(403);
    expect(f.text).not.toContain("900");
  });

  it("answers a malformed URL with the app shell for signed-in people, and still locks out strangers (M8)", async () => {
    const ok = await h.call("GET", "/destinations/%", undefined, { as: "alex@example.com" });
    expect(ok.status).toBe(200);
    // the shell, filled in with the trip's own title (worker/theme-delivery.ts)
    expect(ok.text).toContain(`<title>${fixtureSettings().shortName}</title>`);
    expect((await h.call("GET", "/destinations/%E0%A4%A", undefined, { as: "stranger@example.com" })).status).toBe(403);
    expect((await h.call("GET", "/content/private%.json", undefined, { as: "mum@example.com" })).text).not.toContain("900");
  });

  it("serves family the public plan and app files", async () => {
    expect((await h.call("GET", "/content/content.json", undefined, { as: "mum@example.com" })).status).toBe(200);
    expect((await h.call("GET", "/", undefined, { as: "mum@example.com" })).status).toBe(200);
  });

  it("shows a signed-in account that is not on the trip a neutral page that names nothing, and nothing of the plan", async () => {
    const r = await h.call("GET", "/", undefined, { as: "stranger@example.com", ...PAGE });
    expect(r.status).toBe(403);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(r.text).toContain("not on this trip");
    expect(r.text).not.toContain(fixtureSettings().name);
    expect(r.text).not.toContain("stranger@example.com"); // no address is echoed back
    expect((await h.call("GET", "/content/content.json", undefined, { as: "stranger@example.com" })).status).toBe(403);
  });

  it("shows someone not signed in the sign-in page (a navigation) or a bare 401 (anything else)", async () => {
    const page = await h.call("GET", "/", undefined, { as: "nobody-at-all@example.com", ...PAGE });
    expect(page.status).toBe(401);
    expect(page.text).toContain("Travelisto");
    expect(page.text).toContain('id="email-form"');
    expect(page.text).not.toContain(fixtureSettings().name);
    expect((await h.call("GET", "/content/content.json", undefined, { as: "nobody-at-all@example.com" })).status).toBe(401);
  });
});

describe("adding family members", () => {
  it("needs a second traveler's approval before they are invited, and an accepted invitation before they are in", async () => {
    const added = await h.call("POST", "/api/family", { email: " Gran@Example.com ", name: "Gran" }, { as: "blair@example.com" });
    expect(added.status).toBe(200);
    expect(added.json).toMatchObject({ email: "gran@example.com", status: "pending", added_by: "Blair" });
    // Pending: no invitation yet, nothing emailed, and the message says one will follow.
    expect(h.mail.all()).toHaveLength(0);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM invitations").first<{ n: number }>())!.n).toBe(0);
    expect(added.json.invite.text).toContain("approves");
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).status).toBe(401); // no account at all

    // The one who added them can't approve them.
    expect((await h.call("POST", `/api/family/${added.json.id}/approve`, undefined, { as: "blair@example.com" })).status).toBe(403);

    const ok = await h.call("POST", `/api/family/${added.json.id}/approve`, undefined, { as: "casey@example.com" });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ status: "active", approved_by: "Casey", emailed: true });
    // Approval sent the invitation by email: one mail, a link on this trip's own address.
    const sent = h.mail.all().filter((m) => m.to === "gran@example.com");
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toMatch(/http:\/\/trip\.test\/invite\/[\w-]{20,}/);
    expect(sent[0].text).toContain("Blair"); // from whoever added them, not from the second traveler who approved
    // Invited is not yet in: the account does not exist, and a signed-in non-member is refused.
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).status).toBe(401);

    // Accepting makes them a follower: read-only, no people layer, no private plan.
    const joined = await join("gran@example.com");
    expect(joined.status, joined.text).toBe(200);
    const me = await h.call("GET", "/api/me", undefined, { as: "gran@example.com" });
    expect(me.json).toMatchObject({ name: "Gran", role: "family", added_by: "Blair" });
    expect((await h.call("GET", "/", undefined, { as: "gran@example.com" })).status).toBe(200);
    for (const [m, p] of [["GET", "/api/state"], ["GET", "/api/plan/private"], ["GET", "/api/family"], ["POST", "/api/family"], ["POST", "/api/trip/invitations"]] as const)
      expect((await h.call(m, p, m === "POST" ? { email: "x@example.com", name: "X" } : undefined, { as: "gran@example.com" })).status, p).toBe(403);
    // The link is single use.
    expect((await join("gran@example.com")).status).toBe(410);
  });

  it("is invited at once when the trip owner adds, or when the trip turns the second approval off", async () => {
    const a = await h.call("POST", "/api/family", { email: "tia@example.com", name: "Tia" }, { as: "alex@example.com" });
    expect(a.json).toMatchObject({ status: "active", approved_by: "Alex" });
    expect(a.json.invite).toMatchObject({ emailed: true });
    expect(a.json.invite.text).toMatch(/\/invite\/[\w-]{20,}/);
    expect(emailedLink("tia@example.com")?.link).toBeTruthy();
    // Another trip setting: followerApproval "none" lets any traveler's addition through.
    await h.addTrip("open-trip", "open.test", { ...fixtureSettings(), followerApproval: "none" });
    const b = await h.call("POST", "/api/family", { email: "tio@example.com", name: "Tio" }, { as: "blair@example.com", host: "open.test" });
    expect(b.json).toMatchObject({ status: "active", added_by: "Blair" });
    expect(emailedLink("tio@example.com")).not.toBeNull();
  });

  it("where the trip needs no second approval a traveler invites a follower directly", async () => {
    await h.addTrip("open-invites", "open-invites.test", { ...fixtureSettings(), followerApproval: "none" });
    const r = await h.call("POST", "/api/trip/invitations", { email: "f@example.com", role: "follower", name: "Fern" }, { as: "blair@example.com", host: "open-invites.test" });
    expect(r.status, r.text).toBe(200);
  });

  it("a traveler never replaces an owner's waiting invitation with a lesser one", async () => {
    await h.addTrip("open-invites", "open-invites.test", { ...fixtureSettings(), followerApproval: "none" });
    const at = { host: "open-invites.test" };
    const made = await h.call("POST", "/api/trip/invitations", { email: "t@example.com", role: "traveler", name: "Tess" }, { as: "alex@example.com", ...at });
    expect((await h.call("POST", "/api/trip/invitations", { email: "t@example.com", role: "follower", name: "Tess" }, { as: "blair@example.com", ...at })).status).toBe(409);
    expect((await h.call("POST", "/api/family", { email: "t@example.com", name: "Tessa" }, { as: "blair@example.com", ...at })).status).toBe(409);
    const list = (await h.call("GET", "/api/trip/invitations", undefined, { as: "alex@example.com", ...at })).json.invitations;
    expect(list.map((i: { id: string; role: string }) => [i.id, i.role])).toEqual([[made.json.id, "traveler"]]);
    expect((await h.call("POST", "/api/trip/invitations", { email: "t@example.com", role: "follower", name: "Tess" }, { as: "alex@example.com", ...at })).status).toBe(200); // an owner may
  });

  it("tells the adder when the email could not be sent, and still gives them the link to pass on", async () => {
    const sent: Sent[] = [];
    Object.assign(h.env, { RESEND_API_KEY: "re_x", SIGN_IN_FROM: "Travelisto <a@mail.example.test>", DEV_USER_EMAIL: "alex@example.com" });
    vi.spyOn(globalThis, "fetch").mockImplementation(resendStub(sent, () => new Response("down", { status: 503 })) as typeof fetch);
    try {
      const id = await addAndApprove();
      expect(sent).toHaveLength(0);
      const inv = await h.call("POST", `/api/family/${id}/invite`, undefined, { as: "blair@example.com" });
      expect(inv.status).toBe(200);
      expect(inv.json.emailed).toBeUndefined(); // nothing claims a send
      expect(inv.json.text).toMatch(/\/invite\/[\w-]{20,}/);
      const token = inv.json.text.match(/\/invite\/([\w-]+)/)[1];
      expect((await join("gran@example.com", token)).status).toBe(200); // the link works
    } finally {
      Object.assign(h.env, { RESEND_API_KEY: undefined });
    }
  });

  it("refuses emails already on the trip, duplicates, travelers' names and bad emails", async () => {
    expect((await h.call("POST", "/api/family", { email: "casey@example.com", name: "J" }, { as: "blair@example.com" })).status).toBe(409);
    expect((await h.call("POST", "/api/family", { email: "mum@example.com", name: "Mum2" }, { as: "blair@example.com" })).status).toBe(409);
    expect((await h.call("POST", "/api/family", { email: "not-an-email", name: "X" }, { as: "blair@example.com" })).status).toBe(400);
    expect((await h.call("POST", "/api/family", { email: "x@example.com", name: "alex" }, { as: "blair@example.com" })).status).toBe(400);
    expect((await h.call("POST", "/api/family", { email: "x@example.com", name: "mum" }, { as: "blair@example.com" })).status).toBe(400); // a follower's name is taken too
    expect((await h.call("POST", "/api/family", { email: "x@example.com", name: "X", role: "traveler" }, { as: "blair@example.com" })).status).toBe(400);
    expect((await h.call("POST", "/api/family", { email: "a@example.com", name: "A" }, { as: "blair@example.com" })).status).toBe(200);
    expect((await h.call("POST", "/api/family", { email: "A@example.com", name: "A2" }, { as: "casey@example.com" })).status).toBe(409);
  });

  it("caps each traveler at 8 (pending ones count)", async () => {
    for (let i = 0; i < 8; i++) expect((await h.call("POST", "/api/family", { email: `p${i}@example.com`, name: `P${i}` }, { as: "casey@example.com" })).status).toBe(200);
    const ninth = await h.call("POST", "/api/family", { email: "p9@example.com", name: "P9" }, { as: "casey@example.com" });
    expect(ninth.status).toBe(409);
    expect(ninth.json.error).toContain("up to 8");
    expect((await h.call("POST", "/api/family", { email: "p9@example.com", name: "P9" }, { as: "blair@example.com" })).status).toBe(200);
  });

  it("gives the adder a message in the relative's language, with a fresh link each time (the older link stops working)", async () => {
    const res = await h.call("POST", "/api/family", { email: "abuela@example.com", name: "Abuela", lang: "es-MX" }, { as: "blair@example.com" });
    expect(res.json.invite.lang).toBe("es-MX");
    expect(res.json.invite.text).toContain("apruebe"); // pending: an email will follow
    await h.call("POST", `/api/family/${res.json.id}/approve`, undefined, { as: "casey@example.com" });
    const first = emailedLink("abuela@example.com")!;
    const links = () => h.db.prepare("SELECT id, revoked_at FROM invitations WHERE email='abuela@example.com' ORDER BY id").all();
    const before = (await links()).results;
    expect((await h.call("GET", `/api/family/${res.json.id}/invite`, undefined, { as: "blair@example.com" })).status).toBe(404); // reading never ends a link
    expect((await links()).results).toEqual(before);
    const again = await h.call("POST", `/api/family/${res.json.id}/invite`, undefined, { as: "blair@example.com" });
    expect(again.json.lang).toBe("es-MX");
    expect(again.json.text).toContain("pantalla de inicio");
    expect(again.json.text).toContain(`${h.env.HELP_URL}#es`);
    expect(again.json.text).not.toMatch(/workers\.dev/);
    const second = again.json.text.match(/\/invite\/([\w-]+)/)[1];
    expect(second).not.toBe(first.token);
    expect((await join("abuela@example.com", first.token)).status).toBe(410); // replaced
    expect((await join("abuela@example.com", second)).status).toBe(200);
    expect((await h.call("POST", `/api/family/${res.json.id}/invite`, undefined, { as: "casey@example.com" })).status).toBe(403);
  });

  it("lets only the adder (or Alex) edit; a new email goes back to pending and loses access", async () => {
    const id = await addAndApprove();
    expect((await join("gran@example.com")).status).toBe(200);
    expect((await h.call("PATCH", `/api/family/${id}`, { name: "Nana" }, { as: "casey@example.com" })).status).toBe(403);
    const renamed = await h.call("PATCH", `/api/family/${id}`, { name: "Nana" }, { as: "blair@example.com" });
    expect(renamed.json).toMatchObject({ name: "Nana", status: "active" });
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).json.name).toBe("Nana"); // the membership carries the new name

    const moved = await h.call("PATCH", `/api/family/${id}`, { email: "nana@example.com" }, { as: "blair@example.com" });
    expect(moved.json).toMatchObject({ email: "nana@example.com", status: "pending", approved_by: null });
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).status).toBe(403); // the old address is out at once
    expect((await h.call("GET", "/", undefined, { as: "gran@example.com" })).status).toBe(403);
    expect((await h.call("GET", "/api/me", undefined, { as: "nana@example.com" })).status).toBe(401); // the new one has no account or invitation yet
  });

  it("removes: the adder or Alex for approved members; anyone can decline a pending one", async () => {
    const id = await addAndApprove();
    const token = emailedLink("gran@example.com")!.token;
    expect((await h.call("DELETE", `/api/family/${id}`, undefined, { as: "casey@example.com" })).status).toBe(403);
    expect((await h.call("DELETE", `/api/family/${id}`, undefined, { as: "alex@example.com" })).status).toBe(200);
    // Not yet joined: the invitation is withdrawn, so the link is dead.
    expect((await join("gran@example.com", token)).status).toBe(410);
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).status).toBe(403);

    const pending = await h.call("POST", "/api/family", { email: "cousin@example.com", name: "Cousin" }, { as: "blair@example.com" });
    expect((await h.call("DELETE", `/api/family/${pending.json.id}`, undefined, { as: "casey@example.com" })).status).toBe(200);
    const fam = await h.call("GET", "/api/family", undefined, { as: "blair@example.com" });
    expect(fam.json.members).toEqual([]);
    expect(fam.json.events.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(["added", "approved", "removed", "declined"]));
  });

  it("a removal that began before the address changed and was approved again removes nobody", async () => {
    const id = await addAndApprove();
    const db = h.env.DB;
    let ending = false;
    const meanwhile: number[] = [];
    h.env.DB = new Proxy(db, {
      get: (t, k) => {
        if (k === "prepare") return (sql: string) => ((ending ||= sql.startsWith("UPDATE invitations SET revoked_at")), t.prepare(sql));
        if (k === "batch")
          return async (s: D1PreparedStatement[]) => {
            const r = await t.batch(s);
            if (!ending) return r;
            h.env.DB = db;
            const moved = await h.call("PATCH", `/api/family/${id}`, { email: "nana@example.com" }, { as: "blair@example.com" });
            const approved = await h.call("POST", `/api/family/${id}/approve`, undefined, { as: "casey@example.com" });
            meanwhile.push(moved.status, approved.status);
            return r;
          };
        const v = Reflect.get(t, k);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    try {
      expect((await h.call("DELETE", `/api/family/${id}`, undefined, { as: "blair@example.com" })).status).toBe(409);
    } finally {
      h.env.DB = db;
    }
    expect(meanwhile).toEqual([200, 200]);
    const fam = (await h.call("GET", "/api/family", undefined, { as: "blair@example.com" })).json;
    expect(fam.members.map((m: { email: string; status: string }) => [m.email, m.status])).toEqual([["nana@example.com", "active"]]);
    expect((await join("nana@example.com")).status).toBe(200);
  });

  it("removing a follower who has joined takes their membership away on their very next request", async () => {
    const id = await addAndApprove();
    expect((await join("gran@example.com")).status).toBe(200);
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).status).toBe(200);
    expect((await h.call("DELETE", `/api/family/${id}`, undefined, { as: "blair@example.com" })).status).toBe(200);
    expect((await h.call("GET", "/api/me", undefined, { as: "gran@example.com" })).status).toBe(403);
    expect((await h.call("GET", "/", undefined, { as: "gran@example.com", ...PAGE })).status).toBe(403);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trip_members WHERE display_name='Gran' AND left_at IS NULL").first<{ n: number }>())!.n).toBe(0);
  });

  it("lists the follower notice from whether mail can be sent at all", async () => {
    const fam = await h.call("GET", "/api/family", undefined, { as: "alex@example.com" });
    expect(fam.json.access).toMatchObject({ connected: true }); // local development captures mail
  });
});

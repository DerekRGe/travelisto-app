/** Notification triggers (D1, D2): each fires once, timing, quiet hours and deferral, the daily cap, batching, family privacy. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { byEmail, byId, byName } from "./notify";
import { dispatch, flushPending, notifyAckedIdeas, onBacklogChange, queueJournalPost, runNotifyCron } from "./notify-triggers";
import { recordProposalOutcomes } from "./proposals";
import { browserKeys, decryptPush } from "./push-test-utils";
import { zonedTimeToUtc } from "../src/shared/deadline";
import { createHarness, type Harness, personId } from "./test-harness";
import { b64url } from "./webpush";
import { documentAddQuery } from "../src/shared/trip-documents";

let h: Harness;
let pushes: { url: string; body: Uint8Array<ArrayBuffer> }[];
const devices = new Map<string, Awaited<ReturnType<typeof browserKeys>>>();
const owner = new Map<string, string>();
let content: Record<string, unknown>;
const H = 3_600_000;
const at = (iso: string) => Date.parse(iso);
const NOON = at("2027-02-10T23:00:00Z"); // 12:00 on the trip's clock, a trip day
const NIGHT = at("2027-02-11T10:30:00Z"); // 23:30 on the trip's clock

async function subscribe(as: string, device: string) {
  const keys = await browserKeys();
  const endpoint = `https://fcm.googleapis.com/fcm/send/${device}`;
  devices.set(endpoint, keys);
  owner.set(endpoint, as);
  const res = await h.call("PUT", "/api/notify/subscription", { endpoint, keys: { p256dh: keys.p256dh, auth: keys.authB64 }, label: "Phone", tz: "Pacific/Apia" }, { as });
  expect(res.status).toBe(200);
  expect((await h.call("PUT", "/api/notify/prefs", { enabled: true }, { as })).status).toBe(200);
}
/** Who got what, decrypted. */
async function got() {
  return Promise.all(pushes.map(async (p) => ({ to: owner.get(p.url)!.split("@")[0], ...JSON.parse((await decryptPush(p.body, devices.get(p.url)!)).text) as { title: string; body: string; url: string; kind: string } })));
}
const to = async (name: string) => (await got()).filter((g) => g.to === name);

const PUB = "2026-12-09T00:00:00.000Z"; // after POST_TRIP_RULE_FROM: the post-trip rule
const proposal = { id: "cs-1", date: "2026-12-09", title: "Swap the days", published: PUB };

beforeAll(async () => {
  h = await createHarness({ settings: { timeZone: "Pacific/Apia" } });
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  Object.assign(h.env, {
    VAPID_PUBLIC_KEY: b64url(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer)),
    VAPID_PRIVATE_KEY: ((await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey).d!,
    VAPID_SUBJECT: "mailto:trip@example.com",
  });
  const orig = h.env.ASSETS;
  h.env.ASSETS = { fetch: async (req: Request) => (new URL(req.url).pathname === "/content/content.json" ? Response.json(content) : orig.fetch(req)) } as unknown as Fetcher;
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  for (const t of ["push_subscriptions", "notify_prefs", "notify_log", "user_prefs", "approvals", "backlog", "checklist"]) await h.tripDb.prepare(`DELETE FROM ${t}`).run();
  Object.assign(h.env, { PREVIEW: undefined });
  content = { changesets: [], prepTasks: [], days: [], hotels: [], restaurants: [], experiences: [], transport: [] };
  pushes = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    pushes.push({ url: String(input instanceof Request ? input.url : input), body: new Uint8Array(init?.body as Uint8Array<ArrayBuffer>) });
    return new Response(null, { status: 201 });
  });
  for (const [who, d] of [["alex", "d"], ["blair", "e"], ["casey", "j"], ["mum", "m"]] as const) await subscribe(`${who}@example.com`, `${d}-phone`);
});

describe("approvals", () => {
  it("tells those who haven't answered once, reminds them 24 hours before it closes, and tells everyone the outcome", async () => {
    content.changesets = [proposal];
    await h.tripDb.prepare("INSERT INTO approvals (changeset_id,user_id,decision,created_at) VALUES ('cs-1',?,'approve','2026-12-09T01:00:00Z')").bind(h.id("Blair")).run();
    const t0 = at(PUB) + 4 * H; // 17:00 NZDT on the 16th: open
    await h.inTrip(() => runNotifyCron(h.env, t0));
    await h.inTrip(() => runNotifyCron(h.env, t0 + 5 * 60_000)); // the next cron tick: nobody is told twice
    let all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["alex", "casey"]);
    expect(all[0]).toMatchObject({ kind: "approval", title: "A proposal needs your answer", url: "/approvals" });
    expect(all[0].body).toMatch(/^"Swap the days" goes into the plan .+ if more of you approve than ask for changes\.$/);

    pushes = [];
    await h.inTrip(() => runNotifyCron(h.env, at(PUB) + 25 * H)); // 23 hours left, 14:00 the next day on the trip's clock
    all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["alex", "casey"]);
    expect(all[0].title).toBe("A proposal closes soon");
    expect(all[0].body).toMatch(/^"Swap the days" closes .+\. You haven't answered yet\.$/);

    pushes = [];
    const closed = at(PUB) + 49 * H;
    await h.inTrip(() => recordProposalOutcomes(h.env, closed, [proposal]));
    await h.inTrip(() => runNotifyCron(h.env, closed));
    await h.inTrip(() => runNotifyCron(h.env, closed + 5 * 60_000));
    all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["alex", "blair", "casey"]);
    expect(all[0]).toMatchObject({ title: "A proposal passed", body: '"Swap the days" passed and is going into the plan.' });
    expect(all.some((g) => g.to === "mum")).toBe(false);
  });

  it("an expired proposal says so", async () => {
    await h.tripDb.prepare("INSERT INTO approvals (changeset_id,user_id,decision,created_at) VALUES ('cs-1',?,'changes','2026-12-09T01:00:00Z')").bind(h.id("Blair")).run();
    content.changesets = [{ ...proposal, affects: ["/itinerary/2026-12-10"] }];
    const t = at("2026-12-11T01:00:00Z");
    await h.inTrip(() => recordProposalOutcomes(h.env, t, content.changesets as never));
    await h.inTrip(() => runNotifyCron(h.env, t));
    expect((await to("blair"))[0]).toMatchObject({ title: "A proposal expired", body: '"Swap the days" wasn\'t approved in time, so nothing changes.' });
  });
});

describe("ideas", () => {
  const idea = { id: "bl-1", title: "Hot pot place", status: "done" as const, created_by: "Blair", resolution_note: null };
  // These triggers read the real clock. Pin it to the afternoon on the trip's clock, or the tests fail whenever they run in quiet hours (22:00–07:00).
  let clock: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-24T04:00:00.000Z"));
  });
  afterEach(() => clock.mockRestore());
  it("a resolved idea tells its author, once, but not the person who resolved it themselves", async () => {
    await h.inTrip(() => onBacklogChange(h.env, { item: idea, actor: null }));
    await h.inTrip(() => onBacklogChange(h.env, { item: idea, actor: null }));
    expect((await got()).map((g) => [g.to, g.title])).toEqual([["blair", "Your idea is in the plan!"]]);
    pushes = [];
    await h.inTrip(() => onBacklogChange(h.env, { item: { ...idea, id: "bl-2" }, actor: "Blair" }));
    expect(pushes).toHaveLength(0);
  });

  it("a declined idea gives the reason unless it mentions money", async () => {
    await h.inTrip(() => onBacklogChange(h.env, { item: { ...idea, status: "declined", resolution_note: "It is closed in November" }, actor: null }));
    await h.inTrip(() => onBacklogChange(h.env, { item: { ...idea, id: "bl-3", status: "declined", resolution_note: "Costs €900 each" }, actor: null }));
    const all = await got();
    expect(all[0]).toMatchObject({ title: "Your idea wasn't added this time", body: '"Hot pot place": It is closed in November' });
    expect(all[1].body).toBe('"Hot pot place" wasn\'t added. Open Ideas to see why.');
  });

  it("legacy: a stored question with no audience (question_for NULL, asked before 5.20) goes to every traveler, never to family", async () => {
    await h.call("POST", "/api/backlog", { type: "idea", title: "Hot pot place" }, { as: "blair@example.com" });
    const id = (await h.tripDb.prepare("SELECT id FROM backlog").first<{ id: string }>())!.id;
    await h.tripDb.prepare("UPDATE backlog SET status='question', resolution_note='Which Saturday did you mean?', question_for=NULL WHERE id=?").bind(id).run();
    await h.inTrip(() => notifyAckedIdeas(h.env, [id]));
    const all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["alex", "blair", "casey"]);
    expect(all[0]).toMatchObject({ kind: "question", title: "A question for the group in Ideas", body: "Which Saturday did you mean?" });
  });

  describe("a question about an idea (roadmap 5.20)", () => {
    const add = async (as = "blair@example.com") => (await h.call("POST", "/api/backlog", { type: "idea", title: "Night market" }, { as })).json.id as string;
    const ask = (id: string, extra: Record<string, unknown> = {}, note = "Which night?") => h.call("POST", "/api/triage/ack", { backlog: [{ id, status: "question", resolution_note: note, ...extra }] }, { triage: true });
    const seenAt = async (id: string) => (await h.tripDb.prepare("SELECT updated_at FROM backlog WHERE id=?").bind(id).first<{ updated_at: string }>())!.updated_at;
    const askEveryone = async (id: string, as: string, question_at?: string) => h.call("PATCH", `/api/backlog/${id}`, { question_for: "group", question_at: question_at ?? (await seenAt(id)) }, { as });
    const storedFor = async (id: string) => (await h.tripDb.prepare("SELECT question_for FROM backlog WHERE id=?").bind(id).first<{ question_for: string | null }>())?.question_for;

    it("goes only to whoever added the idea, by default", async () => {
      const id = await add();
      expect((await ask(id)).status).toBe(200);
      expect(await storedFor(id)).toBe("sharer");
      expect((await got()).map((g) => [g.to, g.kind, g.title])).toEqual([["blair", "question", "A question about your idea"]]);
    });

    it("goes to every traveler when triage says the group, as it did before", async () => {
      const id = await add();
      await ask(id, { question_for: "group" });
      expect(await storedFor(id)).toBe("group");
      expect((await got()).map((g) => g.to).sort()).toEqual(["alex", "blair", "casey"]);
    });

    it("goes to the group when the idea's author is not a traveler", async () => {
      await h.tripDb.prepare("INSERT INTO backlog (id,type,title,created_by_id,created_at,status,updated_at) VALUES ('bl-mum','idea','Garden tour',?,'2026-11-24T00:00:00Z','new','2026-11-24T00:00:00Z')").bind(h.id("Mum")).run();
      await ask("bl-mum");
      expect(await storedFor("bl-mum")).toBe("group");
      expect((await got()).map((g) => g.to).sort()).toEqual(["alex", "blair", "casey"]);
    });

    it("refuses question_for on any other status, naming the field", async () => {
      const id = await add();
      const r = await h.call("POST", "/api/triage/ack", { backlog: [{ id, status: "done", question_for: "group" }] }, { triage: true });
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.json)).toContain("question_for");
      expect(await storedFor(id)).toBeNull();
    });

    it("\"Ask everyone\" tells the other travelers once, and the author is not told twice", async () => {
      const id = await add();
      await ask(id);
      pushes = [];
      const r = await askEveryone(id, "blair@example.com");
      expect(r.status).toBe(200);
      expect(r.json.question_for).toBe("group");
      expect((await got()).map((g) => [g.to, g.title]).sort()).toEqual([["alex", "A question for the group in Ideas"], ["casey", "A question for the group in Ideas"]]);
      // Asking again, or triage acking the same question, tells nobody more.
      pushes = [];
      await askEveryone(id, "blair@example.com");
      await ask(id, { question_for: "group" });
      expect(pushes).toHaveLength(0);
    });

    it("\"Ask everyone\" is for the author or the trip owner; another traveler gets 403 and nothing changes", async () => {
      const id = await add();
      await ask(id);
      pushes = [];
      const r = await askEveryone(id, "casey@example.com");
      expect(r.status).toBe(403);
      expect(await storedFor(id)).toBe("sharer");
      expect(pushes).toHaveLength(0);
      // The owner can, and is not told about their own act.
      expect((await askEveryone(id, "alex@example.com")).status).toBe(200);
      expect((await got()).map((g) => g.to).sort()).toEqual(["casey"]);
    });

    it("a follow-up question starts with the author again", async () => {
      const id = await add();
      await ask(id, { question_for: "group" });
      expect(await storedFor(id)).toBe("group");
      pushes = [];
      await ask(id, {}, "And which stall?");
      expect(await storedFor(id)).toBe("sharer");
      expect((await got()).map((g) => g.to)).toEqual(["blair"]);
    });

    it("cannot be sent on when it is not a question", async () => {
      const id = await add();
      expect((await askEveryone(id, "blair@example.com")).status).toBe(409);
      expect(await storedFor(id)).toBeNull();
    });

    it("\"Ask everyone\" from an old view is refused (409) when the question changed since, and tells nobody", async () => {
      const id = await add();
      await ask(id);
      const seen = await seenAt(id);
      await new Promise((r) => setTimeout(r, 5));
      await ask(id, {}, "And which stall?"); // a follow-up: a new question, a new time
      pushes = [];
      const r = await askEveryone(id, "blair@example.com", seen);
      expect(r.status).toBe(409);
      expect(await storedFor(id)).toBe("sharer");
      expect(pushes).toHaveLength(0);
      // One that names no revision is refused as well, and neither rewrites the status or note.
      expect((await h.call("PATCH", `/api/backlog/${id}`, { question_for: "group" }, { as: "blair@example.com" })).status).toBe(400);
      expect((await h.call("PATCH", `/api/backlog/${id}`, { question_for: "group", question_at: await seenAt(id), status: "done" }, { as: "blair@example.com" })).status).toBe(400);
      expect(await h.tripDb.prepare("SELECT status, resolution_note FROM backlog WHERE id=?").bind(id).first()).toEqual({ status: "question", resolution_note: "And which stall?" });
    });

    it("sending on a question that is already for the group changes nothing: same row, same time, no notice", async () => {
      const id = await add();
      await ask(id, { question_for: "group" });
      const before = await h.tripDb.prepare("SELECT * FROM backlog WHERE id=?").bind(id).first();
      pushes = [];
      const r = await askEveryone(id, "blair@example.com");
      expect(r.status).toBe(200);
      expect(r.json.question_for).toBe("group");
      expect(await h.tripDb.prepare("SELECT * FROM backlog WHERE id=?").bind(id).first()).toEqual(before);
      expect(pushes).toHaveLength(0);
    });

    it("an ack sent again with the same question keeps its audience, its time and the answers given (replay)", async () => {
      const id = await add();
      await ask(id);
      await new Promise((r) => setTimeout(r, 5));
      await h.call("POST", "/api/comments", { target_id: id, body: "Friday" }, { as: "blair@example.com" });
      expect((await askEveryone(id, "blair@example.com")).status).toBe(200);
      const time = await seenAt(id);
      pushes = [];
      await ask(id); // the original ack, default audience, replayed
      expect(await storedFor(id)).toBe("group");
      expect(await seenAt(id)).toBe(time);
      expect(pushes).toHaveLength(0);
      const waiting = (await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.questions.find((b: { id: string }) => b.id === id);
      expect(waiting.replies.map((x: { body: string }) => x.body)).toEqual(["Friday"]);
      // A reply on a group question, then the same ack again: still group, the reply still waiting.
      await h.call("POST", "/api/comments", { target_id: id, body: "Saturday" }, { as: "casey@example.com" });
      await ask(id);
      const again = (await h.call("GET", "/api/triage/pending", undefined, { triage: true })).json.questions.find((b: { id: string }) => b.id === id);
      expect(again.question_for).toBe("group");
      expect(again.replies.map((x: { body: string }) => x.body)).toEqual(["Friday", "Saturday"]);
    });
  });

  it("changing an idea's status through the API and through triage's ack both notify", async () => {
    await h.call("POST", "/api/backlog", { type: "idea", title: "Night market" }, { as: "blair@example.com" });
    const id = (await h.tripDb.prepare("SELECT id FROM backlog").first<{ id: string }>())!.id;
    const r = await h.call("POST", "/api/triage/ack", { backlog: [{ id, status: "declined", resolution_note: "Too far" }] }, { triage: true });
    expect(r.status).toBe(200);
    expect((await to("blair")).map((g) => g.title)).toEqual(["Your idea wasn't added this time"]);
  });
});

describe("bookings", () => {
  const book = (id: string, cancel_at: string) =>
    h.tripDb.prepare("INSERT INTO booking_reports (id,target_id,user_id,provider,created_at,cancel_at,cancel_tz,traveler_ids,status) VALUES (?,?,?,?,?,?,?,?,'active')").bind(id, "h-1", h.id("Alex"), "Hotel", "2027-01-25T19:00:00Z", cancel_at, "Pacific/Apia", JSON.stringify([h.id("Blair"), h.id("Casey")])).run();
  it("free-cancellation cutoffs: 72 hours and 24 hours ahead, to the travelers on the booking, no references", async () => {
    await book("bk-1", "2027-02-13T23:00:00.000Z");
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-09T21:00:00Z"))); // 74h: too early
    expect(pushes).toHaveLength(0);
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-11T00:00:00Z"))); // 71h
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-11T00:05:00Z")));
    let all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["blair", "casey"]);
    expect(all[0].title).toBe("Free cancellation ends in 3 days");
    pushes = [];
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-13T00:00:00Z"))); // 23h
    all = await got();
    expect(all[0].title).toBe("Free cancellation ends soon");
    expect(JSON.stringify(all)).not.toMatch(/\bref\b|NZ\$|\$/);
  });

  it("a hotel paid at check-in: on the day, from 08:00, once, to whoever is expected to pay, without the amount", async () => {
    content.hotels = [{ id: "h-rest", name_en: "The Rest", check_in: "2027-02-11" }];
    await h.tripDb.prepare("INSERT INTO booking_reports (id,target_id,user_id,provider,confirmation_ref,cost,currency,cost_local,is_deposit,total_cost,paid_by_id,traveler_ids,created_at,status) VALUES ('bk-pl','h-rest','seed-alex','Booking.com','R1',0,'EUR',0,1,790,'seed-blair','[\"all\"]','2026-11-03T00:00:00Z','active')").run();
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-10T18:00:00Z"))); // 07:00 on the 18th: too early
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-09T23:00:00Z"))); // the day before
    expect(pushes).toHaveLength(0);
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-10T20:00:00Z"))); // 09:00 on the 18th
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-10T20:05:00Z")));
    const all = await got();
    expect(all.map((g) => [g.to, g.title, g.kind])).toEqual([["blair", "Payment due at check-in today", "booking-deadline"]]);
    expect(all[0].body).toBe("The Rest: mark it paid in Bookings once it's done.");
    expect(JSON.stringify(all)).not.toMatch(/790|NZ\$|\$/);
    // Once paid, nothing more.
    pushes = [];
    await h.tripDb.prepare("UPDATE booking_reports SET cost=790, cost_local=790, is_deposit=0, total_cost=NULL WHERE id='bk-pl'").run();
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-11T01:00:00Z")));
    expect(pushes).toHaveLength(0);
  });

  // Q.24 (corrected by the Q.17 review): the reminder is addressed by the payer's account id (payer_id), not by a name. The first answer
  // relied on names being unique "in any letter case"; SQLite NOCASE folds only A-Z, so "Élodie" and "élodie" can be two members.
  describe("a payment reminder reaches only the payer (Q.24)", () => {
    const DUE = at("2027-02-10T20:00:00Z"); // 09:00 on the 18th, the hotel's check-in day
    const seed = async (payerId: string | null) => {
      content.hotels = [{ id: "h-rest", name_en: "The Rest", check_in: "2027-02-11" }];
      await h.tripDb.prepare("INSERT INTO booking_reports (id,target_id,user_id,provider,confirmation_ref,cost,currency,cost_local,is_deposit,total_cost,paid_by_id,traveler_ids,created_at,status) VALUES ('bk-q24','h-rest','seed-alex','Booking.com','Q24',0,'EUR',0,1,790,?,'[\"all\"]','2026-11-03T00:00:00Z','active')").bind(payerId).run();
    };
    const tick = async () => {
      await h.inTrip(() => runNotifyCron(h.env, DUE));
      await h.inTrip(() => runNotifyCron(h.env, DUE + 300_000));
    };

    it("two members cannot share a display name, in any letter case, so a name always means one account", async () => {
      await h.db.prepare("UPDATE trip_members SET display_name='Sam' WHERE user_id='seed-blair'").run();
      await expect(h.db.prepare("UPDATE trip_members SET display_name='SAM' WHERE user_id='seed-casey'").run()).rejects.toThrow(/UNIQUE/);
    });

    it.each(["Blair", "Casey"])("only the payer (%s) is notified, not the other traveler", async (payer) => {
      await seed(h.id(payer));
      await tick();
      expect((await got()).map((g) => [g.to, g.title])).toEqual([[payer.toLowerCase(), "Payment due at check-in today"]]);
    });

    it("a renamed payer is still notified, and nobody who took the old name", async () => {
      expect((await h.call("PATCH", `/api/trip/members/${h.id("Blair")}`, { display_name: "Bea" }, { as: "alex@example.com" })).status).toBe(200);
      expect((await h.call("PATCH", `/api/trip/members/${h.id("Casey")}`, { display_name: "Blair" }, { as: "alex@example.com" })).status).toBe(200);
      await seed(h.id("Blair"));
      await tick();
      expect((await got()).map((g) => g.to)).toEqual(["blair"]); // the account seed-blair (now "Bea"), not the account now called "Blair"
    });

    it("no explicit payer: whoever reported it is notified", async () => {
      await seed(null);
      await tick();
      expect((await got()).map((g) => g.to)).toEqual(["alex"]);
    });

    // Q.17 review: the database folds only A-Z (SQLite NOCASE), so "Élodie" and "élodie" can both be members; the reminder is addressed by id.
    /** A member added straight to the shared database (the way a trip that predates the fixed name check can hold a pair). */
    const addMember = async (id: string, email: string, name: string, role = "traveler") => {
      await h.db.prepare('INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(id, name, email, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z").run();
      await h.db.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at,added_by) VALUES ('fixture',?,?,?,?,NULL)").bind(id, role, name, "2026-01-02T00:00:00.000Z").run();
    };
    it.each([
      ["u-el-up", "u-el-lo"],
      ["u-el-lo", "u-el-up"],
    ])("two members whose names differ only by an accented letter's case: only the payer (%s) is notified", async (payer) => {
      await addMember("u-el-up", "elodie.up@example.com", "Élodie");
      await addMember("u-el-lo", "elodie.lo@example.com", "élodie");
      await subscribe("elodie.up@example.com", "dev-up");
      await subscribe("elodie.lo@example.com", "dev-lo");
      await seed(payer);
      await tick();
      const all = await got();
      expect(all.map((g) => [g.to, g.title])).toEqual([[payer === "u-el-up" ? "elodie.up" : "elodie.lo", "Payment due at check-in today"]]);
    });

    const direct = (to: Parameters<typeof dispatch>[2]["to"]) =>
      h.inTrip(() => dispatch(h.env, DUE, { to, kind: "booking-deadline", title: { en: "x", "es-MX": "x" }, body: { en: "y", "es-MX": "y" }, url: "/bookings", dedupe: "direct-q17" }));

    it("a legacy recipient with a name and no id is still notified by that name", async () => {
      await direct([byName("Casey")]);
      expect((await got()).map((g) => g.to)).toEqual(["casey"]);
    });

    it("a name is never read as an address, whatever it contains; an address is only an address when given as one", async () => {
      await direct([byName("casey@example.com")]);
      expect(pushes).toHaveLength(0);
      await direct([byEmail("casey@example.com")]);
      expect((await got()).map((g) => g.to)).toEqual(["casey"]);
    });

    it("a name that two members share by another letter case is nobody's (the id form is the way to reach either)", async () => {
      await addMember("u-el-up", "elodie.up@example.com", "Élodie");
      await addMember("u-el-lo", "elodie.lo@example.com", "élodie");
      await subscribe("elodie.up@example.com", "dev-up");
      await subscribe("elodie.lo@example.com", "dev-lo");
      await direct([byName("élodie")]);
      expect(pushes).toHaveLength(0);
      await direct([byId("u-el-lo")]);
      expect((await got()).map((g) => g.to)).toEqual(["elodie.lo"]);
    });

    it("a member whose display name is another member's address: the reminder goes to the account that owes", async () => {
      await h.db.prepare("UPDATE trip_members SET display_name='casey@example.com' WHERE user_id='seed-blair'").run();
      await seed(h.id("Blair"));
      await tick();
      expect((await got()).map((g) => g.to)).toEqual(["blair"]);
    });
  });

  it("a charge date of its own (due_on) moves the reminder to that day", async () => {
    content.hotels = [{ id: "h-rest", name_en: "The Rest", check_in: "2027-02-11" }];
    await h.tripDb.prepare("INSERT INTO booking_reports (id,target_id,user_id,provider,confirmation_ref,cost,currency,cost_local,is_deposit,total_cost,due_on,traveler_ids,created_at,status) VALUES ('bk-pl2','h-rest','seed-alex','Booking.com','R2',0,'EUR',0,1,266.3,'2027-02-08','[\"all\"]','2026-11-03T00:00:00Z','active')").run();
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-10T20:00:00Z"))); // 09:00 on the 18th, check-in day: not due then
    expect(pushes).toHaveLength(0);
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-07T20:00:00Z"))); // 09:00 on the 15th
    expect((await got()).map((g) => [g.to, g.title])).toEqual([["alex", "Payment due today"]]);
  });

  it("a to-book item with an owner and a book-by date within 72 hours tells the owner", async () => {
    content.restaurants = [{ id: "r-1", name_en: "Duck House", status: "chosen", needs_booking: "yes", book_by: "2027-02-13" }];
    await h.tripDb.prepare("INSERT INTO item_owners (item_id,owner_id,set_by_id,set_at) VALUES ('r-1','seed-casey','seed-casey','2027-01-25T19:00:00Z')").run();
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-10T23:00:00Z")));
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-10T23:05:00Z")));
    expect((await got()).map((g) => [g.to, g.title])).toEqual([["casey", "You have a booking to make"]]);
  });
});

describe("journal posts", () => {
  const post = (id: string, over = {}) => ({ id, author: "Blair", trip_date: "2027-02-11", body: "Duck was great", travelers_only: false, ...over });
  const stamp = (iso: string) => h.tripDb.prepare("UPDATE notify_journal_pending SET created_at=?").bind(iso).run();
  it("several posts within the window become one notification; family get it too; the author does not", async () => {
    await h.inTrip(() => queueJournalPost(h.env, post("p1")));
    await h.inTrip(() => queueJournalPost(h.env, post("p2")));
    await h.inTrip(() => queueJournalPost(h.env, post("p3")));
    await stamp("2027-02-10T23:00:00.000Z");
    await h.inTrip(() => runNotifyCron(h.env, NOON + 2 * 60_000)); // too soon: wait for more
    expect(pushes).toHaveLength(0);
    await h.inTrip(() => runNotifyCron(h.env, NOON + 6 * 60_000));
    await h.inTrip(() => runNotifyCron(h.env, NOON + 11 * 60_000));
    const all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["alex", "casey", "mum"]);
    expect(all.every((g) => g.title === "3 new posts in the Journal" && g.body === "From Blair. Catch up on the trip!")).toBe(true);
  });

  it("a travelers-only post never reaches family", async () => {
    await h.inTrip(() => queueJournalPost(h.env, post("p4", { travelers_only: true })));
    await stamp("2027-02-10T23:00:00.000Z");
    await h.inTrip(() => runNotifyCron(h.env, NOON + 6 * 60_000));
    expect((await got()).map((g) => g.to).sort()).toEqual(["alex", "casey"]);
    // ... even if asked directly.
    pushes = [];
    await h.inTrip(() => dispatch(h.env, NOON, { to: [byEmail("mum@example.com")], kind: "journal-post", title: { en: "x", "es-MX": "x" }, body: { en: "y", "es-MX": "y" }, url: "/journal", dedupe: "direct", travelersOnly: true }));
    expect(pushes).toHaveLength(0);
  });

  it("a single post shows its words", async () => {
    await h.inTrip(() => queueJournalPost(h.env, post("p5")));
    await stamp("2027-02-10T23:00:00.000Z");
    await h.inTrip(() => runNotifyCron(h.env, NOON + 6 * 60_000));
    expect((await to("mum"))[0]).toMatchObject({ title: "New post in the Journal", body: "Blair: Duck was great" });
  });
});

describe("journal posts whose send failed (R10b)", () => {
  it("stay queued for a bounded number of tries, then go", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      pushes.push({ url: String(input instanceof Request ? input.url : input), body: new Uint8Array(init?.body as Uint8Array<ArrayBuffer>) });
      return new Response(null, { status: 500 });
    });
    await h.inTrip(() => queueJournalPost(h.env, { id: "pf", author: "Blair", trip_date: "2027-02-11", body: "Duck", travelers_only: false }));
    await h.tripDb.prepare("UPDATE notify_journal_pending SET created_at=?").bind("2027-02-10T23:00:00.000Z").run();
    const pending = async () => (await h.tripDb.prepare("SELECT attempts FROM notify_journal_pending").all<{ attempts: number }>()).results;
    await h.inTrip(() => runNotifyCron(h.env, NOON + 6 * 60_000));
    expect(await pending()).toEqual([{ attempts: 1 }]);
    await h.inTrip(() => runNotifyCron(h.env, NOON + 11 * 60_000));
    expect(await pending()).toEqual([{ attempts: 2 }]);
    await h.inTrip(() => runNotifyCron(h.env, NOON + 16 * 60_000));
    expect(await pending()).toEqual([]);
  });

  it("are dropped at once when nobody wants journal posts", async () => {
    await h.tripDb.prepare("DELETE FROM notify_prefs").run();
    await h.call("PUT", "/api/notify/prefs", { enabled: true }, { as: "blair@example.com" }); // someone is on, for another kind
    await h.call("PUT", "/api/notify/prefs", { kinds: { "journal-post": { enabled: false, channel: "auto" } } }, { as: "blair@example.com" });
    await h.inTrip(() => queueJournalPost(h.env, { id: "pg", author: "Casey", trip_date: "2027-02-11", body: "x", travelers_only: false }));
    await h.inTrip(() => runNotifyCron(h.env, NOON + 30 * 60_000));
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM notify_journal_pending").first<{ n: number }>())!.n).toBe(0);
    expect(pushes).toHaveLength(0);
  });
});

describe("trip documents (roadmap F.7)", () => {
  const MIN = 60_000;
  const iso = (t: number) => new Date(t).toISOString();
  /** A document and its files as worker/documents.ts stores them; each file `[lang, title, version, at, by]` (version 0: a title, no file). */
  async function seedDoc(id: string, opts: { by: string; at: number; audience?: string[]; files: [string, string, number, number, string][]; removed?: boolean }) {
    const named = opts.audience ? JSON.stringify(opts.audience.map((n) => h.id(n))) : null;
    await h.tripDb
      .prepare("INSERT INTO documents (id,audience,audience_ids,topic,position,added_by_id,created_at,updated_at,removed_at) VALUES (?,?,?,NULL,0,?,?,?,?)")
      .bind(id, named ? "named" : "travelers", named, h.id(opts.by), iso(opts.at), iso(opts.at), opts.removed ? iso(opts.at) : null)
      .run();
    for (const [lang, title, version, at, by] of opts.files)
      await h.tripDb
        .prepare("INSERT INTO document_files (document_id,lang,title,file_key,content_type,size,version,updated_at,updated_by_id) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(id, lang, title, version ? `documents/${id}/${lang}-v${version}.pdf` : null, version ? "application/pdf" : null, version ? 100 : null, version, iso(at), h.id(by))
        .run();
  }
  const replace = (id: string, lang: string, version: number, at: number, by: string) =>
    h.tripDb.prepare("UPDATE document_files SET version=?, file_key=?, updated_at=?, updated_by_id=? WHERE document_id=? AND lang=?").bind(version, `documents/${id}/${lang}-v${version}.pdf`, iso(at), h.id(by), id, lang).run();
  const cron = (t: number) => h.inTrip(() => runNotifyCron(h.env, t));

  beforeEach(async () => {
    for (const t of ["document_files", "documents"]) await h.tripDb.prepare(`DELETE FROM ${t}`).run();
  });

  it("a new document added in two languages a minute apart is one notification to each traveler but the one who added it, and none to a follower", async () => {
    await h.tripDb.prepare("INSERT INTO user_prefs (user_id,lang,updated_at) VALUES (?,'es-MX','x')").bind(h.id("Casey")).run();
    // Blair adds it with its English file, then sends the Spanish file a minute later (the app's two requests).
    await seedDoc("doc-1", { by: "Blair", at: NOON - 20 * MIN, files: [["en", "Packing guide", 1, NOON - 20 * MIN, "Blair"], ["es-MX", "Guía de equipaje", 1, NOON - 19 * MIN, "Blair"]] });
    await cron(NOON - 15 * MIN); // four minutes after the last file: it may still be changing
    expect(await got()).toEqual([]);
    await cron(NOON); // quiet for long enough: told once
    await cron(NOON + 5 * MIN); // the next tick tells nobody again
    const all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["alex", "casey"]);
    expect(await to("alex")).toEqual([{ to: "alex", kind: "document", title: "New document added", body: '"Packing guide" has been added. Open it once with signal to keep it on your phone.', url: "/documents/doc-1", tag: "document:doc-1:en.1+es-MX.1" }]);
    // In the reader's language, the title in that language.
    expect((await to("casey"))[0]).toMatchObject({ title: "Hay un documento nuevo", body: 'Se agregó "Guía de equipaje". Ábrelo una vez con señal para tenerlo en tu celular.' });
    expect(await to("mum")).toEqual([]);
  });

  it("through the real routes: a document added and its file replaced seconds later is one 'New document' per traveler (an owner adds: owners only since 2026-12-02)", async () => {
    const pdf = (s: string) => new TextEncoder().encode(`%PDF-1.7\n% ${s}\n%%EOF\n`);
    const headers = { "content-type": "application/pdf" };
    const made = await h.call("POST", `/api/trip/documents?${documentAddQuery({ lang: "en", titles: { en: "Airport walk-through" } })}`, undefined, { as: "alex@example.com", raw: pdf("v1"), headers });
    expect(made.status, made.text).toBe(201);
    const id = made.json.id as string;
    expect((await h.call("PUT", `/api/trip/documents/${id}/files/en`, undefined, { as: "alex@example.com", raw: pdf("v2"), headers })).status).toBe(200);
    // The routes stored them now: move both to a quarter of an hour before a trip day's noon, keeping their order.
    const shift = NOON - 15 * MIN - Date.now();
    const move = (v: string) => iso(Date.parse(v) + shift);
    const f = (await h.tripDb.prepare("SELECT updated_at, version FROM document_files WHERE document_id=?").bind(id).first<{ updated_at: string; version: number }>())!;
    const d = (await h.tripDb.prepare("SELECT created_at FROM documents WHERE id=?").bind(id).first<{ created_at: string }>())!;
    expect(f.version).toBe(2);
    await h.tripDb.batch([
      h.tripDb.prepare("UPDATE document_files SET updated_at=? WHERE document_id=?").bind(move(f.updated_at), id),
      h.tripDb.prepare("UPDATE documents SET created_at=?, updated_at=? WHERE id=?").bind(move(d.created_at), move(d.created_at), id),
    ]);
    await cron(NOON);
    await cron(NOON + 5 * MIN);
    const all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["blair", "casey"]);
    expect(all.every((g) => g.title === "New document added" && g.body.startsWith('"Airport walk-through" has been added.') && g.url === `/documents/${id}`)).toBe(true);
  });

  it("each replaced file is one more notification, 'Updated', to everyone it is for but who replaced it", async () => {
    await seedDoc("doc-1", { by: "Blair", at: NOON - 3 * 60 * MIN, files: [["en", "Packing guide", 1, NOON - 3 * 60 * MIN, "Blair"]] });
    await cron(NOON - 2 * 60 * MIN);
    expect((await got()).map((g) => g.title)).toEqual(["New document added", "New document added"]);
    pushes = [];
    await replace("doc-1", "en", 2, NOON - 30 * MIN, "Alex");
    await cron(NOON);
    await cron(NOON + 5 * MIN);
    const all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["blair", "casey"]);
    expect(all.every((g) => g.title === "A document was updated" && g.body.startsWith('"Packing guide" has a new version.') && g.url === "/documents/doc-1")).toBe(true);
    pushes = [];
    await replace("doc-1", "en", 3, NOON + 10 * MIN, "Alex");
    await cron(NOON + 25 * MIN);
    expect((await got()).map((g) => g.to).sort()).toEqual(["blair", "casey"]);
  });

  it("an updated one says what the owner said changed, after the title, to everyone it tells; never for a new one (R.11)", async () => {
    const note = (line: string | null) => h.tripDb.prepare("UPDATE documents SET change_note=? WHERE id='doc-1'").bind(line).run();
    await seedDoc("doc-1", { by: "Blair", at: NOON - 3 * 60 * MIN, files: [["en", "Packing guide", 1, NOON - 3 * 60 * MIN, "Blair"]] });
    await note("Not said for a new one");
    await cron(NOON - 2 * 60 * MIN);
    expect((await got()).every((g) => g.body.includes("has been added"))).toBe(true);
    pushes = [];

    await replace("doc-1", "en", 2, NOON - 30 * MIN, "Alex");
    await note("The north entrance now");
    // Casey has already opened the new file: the line may be about another language's, so they get it too.
    await h.tripDb.prepare("INSERT INTO user_seen (user_id,what,seen_at) VALUES (?,'document:doc-1:en',?)").bind(h.id("Casey"), iso(NOON - 30 * MIN)).run();
    await cron(NOON);
    await cron(NOON + 5 * MIN);
    const all = await got();
    expect(all.map((g) => [g.to, g.body]).sort()).toEqual([["blair", '"Packing guide": The north entrance now'], ["casey", '"Packing guide": The north entrance now']]);
  });

  it.each([
    ["one, sent as a push of its own", ["doc-1"]],
    ["two, folded into a digest", ["doc-1", "doc-2"]],
  ])("held overnight, what is about a document is not sent to someone taken off it or once it is removed: %s (R.11)", async (_name, ids) => {
    for (const how of ["narrowed", "removed"]) {
      for (const t of ["document_files", "documents", "notify_log", "notify_pending"]) await h.tripDb.prepare(`DELETE FROM ${t}`).run();
      pushes = [];
      for (const id of ids) {
        await seedDoc(id, { by: "Blair", at: NIGHT - 3 * 24 * 60 * MIN, files: [["en", `Secret ${id}`, 1, NIGHT - 3 * 24 * 60 * MIN, "Blair"]] });
        await replace(id, "en", 2, NIGHT - 20 * MIN, "Blair");
        await h.tripDb.prepare("UPDATE documents SET change_note='Secret line' WHERE id=?").bind(id).run();
      }
      await cron(NIGHT);
      expect(await got()).toEqual([]);
      for (const id of ids) {
        if (how === "removed") await h.tripDb.prepare("UPDATE documents SET removed_at=? WHERE id=?").bind(iso(NIGHT), id).run();
        else await h.tripDb.prepare("UPDATE documents SET audience='named', audience_ids=? WHERE id=?").bind(JSON.stringify([h.id("Alex")]), id).run();
      }
      await cron(NIGHT + 8 * 60 * MIN); // 07:30
      const readers = (await got()).map((g) => g.to);
      // Casey is off it either way; Alex still reads a narrowed one.
      expect(readers, how).toEqual(how === "removed" ? [] : ["alex"]);
      expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM notify_pending").first<{ n: number }>())!.n, how).toBe(0);
    }
  });

  it("a document for named people reaches only them: no other traveler, owner or follower learns of it", async () => {
    await seedDoc("visa", { by: "Blair", at: NOON - 20 * MIN, audience: ["Casey", "Blair"], files: [["en", "Casey's visa letter", 1, NOON - 20 * MIN, "Blair"]] });
    await cron(NOON);
    const all = await got();
    expect(all.map((g) => g.to)).toEqual(["casey"]);
    expect(pushes).toHaveLength(1);
    const logged = await h.tripDb.prepare("SELECT user_id FROM notify_log WHERE kind='document'").all<{ user_id: string }>();
    expect(logged.results.map((r) => r.user_id)).toEqual([h.id("Casey")]);
  });

  it("nothing for a removed document, a change older than two days, or anyone who switched the kind off", async () => {
    await seedDoc("gone", { by: "Blair", at: NOON - 20 * MIN, removed: true, files: [["en", "Old guide", 1, NOON - 20 * MIN, "Blair"]] });
    await seedDoc("old", { by: "Blair", at: NOON - 3 * 24 * 60 * MIN, files: [["en", "Old news", 1, NOON - 3 * 24 * 60 * MIN, "Blair"]] });
    await cron(NOON);
    expect(await got()).toEqual([]);
    await h.call("PUT", "/api/notify/prefs", { kinds: { document: { enabled: false, channel: "auto" } } }, { as: "alex@example.com" });
    await seedDoc("new", { by: "Blair", at: NOON - 20 * MIN, files: [["en", "Fresh guide", 1, NOON - 20 * MIN, "Blair"]] });
    await cron(NOON);
    expect((await got()).map((g) => g.to)).toEqual(["casey"]);
  });

  it("at night it waits for the morning, and two documents held overnight are one notification", async () => {
    await seedDoc("a", { by: "Blair", at: NIGHT - 20 * MIN, files: [["en", "Guide A", 1, NIGHT - 20 * MIN, "Blair"]] });
    await seedDoc("b", { by: "Blair", at: NIGHT - 19 * MIN, files: [["en", "Guide B", 1, NIGHT - 19 * MIN, "Blair"]] });
    await cron(NIGHT);
    expect(await got()).toEqual([]);
    await cron(NIGHT + 8 * 60 * MIN); // 07:30
    const casey = await to("casey");
    expect(casey).toHaveLength(1);
    expect(casey[0]).toMatchObject({ kind: "document", title: "2 new or updated documents", body: "New document: Guide A · New document: Guide B", url: "/documents" });
  });
});

describe("new places in Explore (decided 2026-12-10)", () => {
  const MIN = 60_000;
  const iso = (t: number) => new Date(t).toISOString();
  const cron = (t: number) => h.inTrip(() => runNotifyCron(h.env, t));
  /** An option the routine found, as worker/discovery.ts records it. */
  const find = (id: string, kind: string, run: string, at: number) =>
    h.tripDb.prepare("INSERT INTO discovery_items (item_id, run_id, kind, source_url, page_url, found_at) VALUES (?,?,?,?,?,?)").bind(id, run, kind, "https://guide.example.org", `https://guide.example.org/${id}`, iso(at)).run();
  const option = (id: string, name_en: string, status = "suggested") => ({ id, name_en, status });

  beforeEach(async () => {
    await h.tripDb.prepare("DELETE FROM discovery_items").run();
    await h.tripDb.prepare("DELETE FROM notify_pending").run();
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_lock'").run();
  });

  it("a run that found five options is ONE notification to each traveler, with the counts by list and a name; never one for each, never a follower's", async () => {
    await h.tripDb.prepare("INSERT INTO user_prefs (user_id,lang,updated_at) VALUES (?,'es-MX','x')").bind(h.id("Casey")).run();
    for (const id of ["corner-noodles", "quay-bakery", "tea-room"]) await find(id, "restaurant", "run-1", NOON - 30 * MIN);
    for (const id of ["harbour-lights", "old-fort"]) await find(id, "experience", "run-1", NOON - 30 * MIN);
    content.restaurants = [option("corner-noodles", "Corner Noodles"), option("quay-bakery", "Quay Bakery"), option("tea-room", "Tea Room")];
    content.experiences = [option("harbour-lights", "Harbour lights"), option("old-fort", "Old fort")];
    await cron(NOON);
    await cron(NOON + 5 * MIN); // the next tick tells nobody again
    const all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["alex", "blair", "casey"]);
    expect(await to("alex")).toEqual([
      { to: "alex", kind: "explore-new", title: "New places in Explore", body: "3 new places to eat and 2 things to do, including Corner Noodles. Have a look and react to your favourites.", url: "/explore", tag: "explore-new:run-1" },
    ]);
    expect((await to("casey"))[0]).toMatchObject({ title: "Hay lugares nuevos en Explorar", body: "3 lugares nuevos para comer y 2 cosas que hacer, como Corner Noodles. Échales un ojo y reacciona a tus favoritos." });
    expect(await to("mum")).toEqual([]);
  });

  it("waits until the options are published, then tells; what was rejected meanwhile is not counted", async () => {
    await find("corner-noodles", "restaurant", "run-1", NOON - 3 * H);
    await find("quay-bakery", "restaurant", "run-1", NOON - 3 * H);
    await find("tea-room", "restaurant", "run-1", NOON - 3 * H);
    await cron(NOON - 2 * H); // the draft is not published: the plan people read does not hold them
    expect(await got()).toEqual([]);
    content.restaurants = [option("corner-noodles", "Corner Noodles"), option("quay-bakery", "Quay Bakery"), option("tea-room", "Tea Room", "rejected")];
    await cron(NOON);
    // One list only: two names, and the link goes straight to it.
    expect((await to("blair"))[0]).toMatchObject({ body: "2 new places to eat, including Corner Noodles and Quay Bakery. Have a look and react to your favourites.", url: "/food" });
  });

  it("two runs are two notifications, and a run from more than two days ago is not news", async () => {
    await find("old-find", "shop", "run-old", NOON - 49 * H);
    await find("old-market", "shop", "run-1", NOON - 26 * H);
    await find("quay-inn", "hotel", "run-2", NOON - 1 * H);
    content.shopping = [option("old-find", "Old find"), option("old-market", "Old Market")];
    content.hotels = [option("quay-inn", "Quay Inn")];
    await cron(NOON);
    const alex = await to("alex");
    expect(alex.map((g) => g.body).sort()).toEqual([
      "1 new place to stay, including Quay Inn. Have a look and react to your favourites.",
      "1 new shop, including Old Market. Have a look and react to your favourites.",
    ]);
    expect(alex.map((g) => g.url).sort()).toEqual(["/hotels", "/shopping"]);
  });

  it("is a kind of its own in Settings: switched off, that person is not told, and the others still are", async () => {
    const state = (await h.call("GET", "/api/notify", undefined, { as: "blair@example.com" })).json;
    expect(state.kinds).toContain("explore-new");
    expect((await h.call("GET", "/api/notify", undefined, { as: "mum@example.com" })).json.kinds).not.toContain("explore-new");
    expect((await h.call("PUT", "/api/notify/prefs", { kinds: { "explore-new": { enabled: false, channel: "auto" } } }, { as: "blair@example.com" })).status).toBe(200);
    await find("corner-noodles", "restaurant", "run-1", NOON - 30 * MIN);
    content.restaurants = [option("corner-noodles", "Corner Noodles")];
    await cron(NOON);
    expect((await got()).map((g) => g.to).sort()).toEqual(["alex", "casey"]);
  });

  /** The option's row in the draft, as a report writes it (or as it is once turned down). */
  const inDraft = async (id: string, status = "suggested") => {
    const data = { id, status, city: "lisbon", name_en: id, tier: "local", suggested_by: "triage", ...(status === "rejected" ? { reason: "Not for this trip" } : {}) };
    const r = await h.call("PUT", `/api/triage/plan/items/${id}`, { kind: "restaurant", data }, { triage: true });
    expect(r.status, r.text).toBeLessThan(300);
  };

  it("a run is told about once, so it waits until every option it reported is published or turned down: none is left out for good", async () => {
    for (const id of ["nx-corner-noodles", "nx-quay-bakery", "nx-tea-room"]) {
      await find(id, "restaurant", "run-1", NOON - 3 * H);
      await inDraft(id);
    }
    // A publish took one of the three; the other two are still only in the draft.
    content.restaurants = [option("nx-corner-noodles", "Corner Noodles")];
    await cron(NOON - 2 * H);
    expect(await got()).toEqual([]);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM notify_log WHERE dedupe='explore-new:run-1'").first<{ n: number }>())!.n).toBe(0);
    // The second is published and the third turned down in the draft: the run is whole, and is told about with both.
    await inDraft("nx-tea-room", "rejected");
    content.restaurants = [option("nx-corner-noodles", "Corner Noodles"), option("nx-quay-bakery", "Quay Bakery")];
    await cron(NOON);
    expect(await to("blair")).toMatchObject([{ body: "2 new places to eat, including Corner Noodles and Quay Bakery. Have a look and react to your favourites." }]);
    pushes = [];
    await cron(NOON + 5 * MIN);
    expect(pushes).toHaveLength(0);
  });

  it("a run that still holds the trip is not told about yet: it may report more", async () => {
    await find("corner-noodles", "restaurant", "run-1", NOON - 30 * MIN);
    content.restaurants = [option("corner-noodles", "Corner Noodles")];
    await h.tripDb.prepare("INSERT OR REPLACE INTO meta (key,value,updated_at) VALUES ('triage_lock',?,?)").bind(JSON.stringify({ run: "run-1", at: iso(NOON - 40 * MIN) }), iso(NOON)).run();
    await cron(NOON);
    expect(await got()).toEqual([]);
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_lock'").run();
    await cron(NOON + 5 * MIN);
    expect((await got()).map((g) => g.to).sort()).toEqual(["alex", "blair", "casey"]);
  });

  it("held back overnight, it says what is there in the morning: an option turned down meanwhile is not announced, and with none left nothing is sent", async () => {
    const MORNING = at("2027-02-11T18:30:00Z"); // 07:30 on the trip's clock
    await find("corner-noodles", "restaurant", "run-1", NIGHT - 30 * MIN);
    await find("quay-bakery", "restaurant", "run-1", NIGHT - 30 * MIN);
    await find("old-fort", "experience", "run-2", NIGHT - 30 * MIN);
    content.restaurants = [option("corner-noodles", "Corner Noodles"), option("quay-bakery", "Quay Bakery")];
    content.experiences = [option("old-fort", "Old fort")];
    await cron(NIGHT);
    expect(pushes).toHaveLength(0);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM notify_pending WHERE kind='explore-new'").first<{ n: number }>())!.n).toBe(6); // two runs, three travelers
    // Overnight one place is turned down and the other run's only option is too.
    content.restaurants = [option("corner-noodles", "Corner Noodles"), option("quay-bakery", "Quay Bakery", "rejected")];
    content.experiences = [option("old-fort", "Old fort", "rejected")];
    await h.inTrip(() => flushPending(h.env, MORNING));
    expect(await to("alex")).toMatchObject([{ title: "New places in Explore", body: "1 new place to eat, including Corner Noodles. Have a look and react to your favourites.", url: "/food" }]);
    expect((await got()).map((g) => g.to).sort()).toEqual(["alex", "blair", "casey"]);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM notify_pending").first<{ n: number }>())!.n).toBe(0);
  });
});

describe("prepare", () => {
  const task =(id: string, due: string, over = {}) => ({ id, title: `Task ${id}`, status: "active", due, who: "all", aliases: [], ...over });
  it("a task that becomes overdue is announced once per person; done and skipped ones are not", async () => {
    content.prepTasks = [task("t1", "2027-01-26"), task("t2", "2027-01-26", { who: personId("Blair") }), task("t3", "2027-02-14")];
    await h.tripDb.prepare("INSERT INTO checklist (item_id,user_id,done,updated_at) VALUES ('t1','seed-casey',1,'2027-01-27')").run();
    const t = at("2027-01-27T23:00:00Z");
    await h.inTrip(() => runNotifyCron(h.env, t));
    await h.inTrip(() => runNotifyCron(h.env, t + 5 * 60_000));
    const all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["alex", "blair"]); // Casey did t1; t2 is Blair's; t3 isn't due
    expect(all.find((g) => g.to === "blair")!.title).toBe("2 Prepare tasks are overdue");
    expect(all.find((g) => g.to === "alex")).toMatchObject({ title: "A Prepare task is overdue", body: '"Task t1" is past its date. Tick it off in Prepare once it\'s done.' });
    pushes = [];
    await h.inTrip(() => runNotifyCron(h.env, t + DAY_MS));
    expect(pushes).toHaveLength(0);
  });

  it("a task whose plan items are all booked is done for everyone: no reminder, and a half-booked one still reminds", async () => {
    content.transport = [{ id: "fl-out", travelers: "all" }, { id: "fl-home", travelers: "all" }];
    content.prepTasks = [task("flights", "2027-01-26", { items: ["fl-out", "fl-home"] }), task("cars", "2027-01-26", { items: ["car-a", "car-b"] })];
    const book = (id: string, target: string, travelers: string | null) =>
      h.tripDb.prepare("INSERT INTO booking_reports (id,target_id,user_id,provider,traveler_ids,created_at) VALUES (?,?,'seed-alex','Qantas',?,'2026-12-25')").bind(id, target, travelers && JSON.stringify(travelers.split(/\s*,\s*/).map((n) => (n === "all" ? n : h.id(n))))).run();
    await book("b1", "fl-out", null);
    await book("b2", "fl-home", null);
    await book("b3", "car-a", null);
    await h.inTrip(() => runNotifyCron(h.env, at("2027-01-27T23:00:00Z")));
    expect((await to("blair")).map((g) => g.title)).toEqual(["A Prepare task is overdue"]);
  });

  // Issue #77: a journey booked one person at a time. One person's ticket says who is booked; only the plan or a saved party says who it is for.
  describe("a journey booked one person at a time", () => {
    const ticket = (who: string) =>
      h.tripDb.prepare("INSERT INTO booking_reports (id,target_id,user_id,provider,traveler_ids,created_at) VALUES ('b-solo','fl-solo',?,'Qantas',?,'2026-12-25')").bind(h.id(who), JSON.stringify([h.id(who)])).run();
    const setUp = (travelers: string) => {
      content.transport = [{ id: "fl-solo", travelers }];
      content.prepTasks = [task("flight", "2027-01-26", { items: ["fl-solo"] })];
    };
    const overdue = async () => {
      await h.inTrip(() => runNotifyCron(h.env, at("2027-01-27T23:00:00Z")));
      return (await to("blair")).map((g) => g.title);
    };

    it("a solo journey a traveler saved is done by that person's ticket: no reminder", async () => {
      setUp("all");
      await h.tripDb.prepare("INSERT INTO booking_parties (item_id,traveler_ids,set_by_id,set_at) VALUES ('fl-solo',?,?,'2026-12-25')").bind(JSON.stringify([h.id("Alex")]), h.id("Alex")).run();
      await ticket("Alex");
      expect(await overdue()).toEqual([]);
    });

    it("a solo journey the plan names is done the same way, with no saved party", async () => {
      setUp(personId("Alex"));
      await ticket("Alex");
      expect(await overdue()).toEqual([]);
    });

    it("a group journey with one person's ticket still reminds the others", async () => {
      setUp("all");
      await ticket("Alex");
      expect(await overdue()).toEqual(["A Prepare task is overdue"]);
    });
  });

  it("in the final week it is one digest per person per day", async () => {
    content.prepTasks = [task("t1", "2027-02-04"), task("t2", "2027-02-06"), task("t3", "2027-02-08")];
    const t = at("2027-02-04T23:00:00Z");
    await h.inTrip(() => runNotifyCron(h.env, t));
    await h.inTrip(() => runNotifyCron(h.env, t + 5 * 60_000));
    expect((await to("blair")).map((g) => g.title)).toEqual(["3 things to finish before the trip"]);
    pushes = [];
    await h.inTrip(() => runNotifyCron(h.env, t + DAY_MS));
    expect((await to("blair")).map((g) => g.title)).toEqual(["3 things to finish before the trip"]);
  });

  it("never once the trip has started", async () => {
    content.prepTasks = [task("t1", "2027-01-26")];
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-08T23:00:00Z")));
    expect(pushes).toHaveLength(0);
  });
});
const DAY_MS = 24 * H;

describe("quiet hours and the cap", () => {
  it("nothing goes out at night; what was held goes at 07:00, one per kind", async () => {
    const msg = (n: number) => ({ to: [byName("Blair")], kind: "approval" as const, title: { en: `Proposal ${n}`, "es-MX": `Propuesta ${n}` }, body: { en: "b", "es-MX": "b" }, url: "/approvals", dedupe: `q-${n}` });
    await h.inTrip(() => dispatch(h.env, NIGHT, msg(1)));
    await h.inTrip(() => dispatch(h.env, NIGHT, msg(2)));
    await h.inTrip(() => dispatch(h.env, NIGHT, { ...msg(3), kind: "question" }));
    await h.inTrip(() => dispatch(h.env, NIGHT, msg(1))); // the same event again: still one
    expect(pushes).toHaveLength(0);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM notify_pending").first<{ n: number }>())!.n).toBe(3);
    await h.inTrip(() => flushPending(h.env, NIGHT + 2 * H)); // 01:30: still night
    expect(pushes).toHaveLength(0);
    await h.inTrip(() => flushPending(h.env, at("2027-02-11T18:30:00Z"))); // 07:30 trip time
    const all = await got();
    expect(all.map((g) => g.title).sort()).toEqual(["2 updates in Approvals", "Proposal 3"]);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM notify_pending").first<{ n: number }>())!.n).toBe(0);
    pushes = [];
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-11T18:35:00Z")));
    expect(pushes).toHaveLength(0);
  });

  it("a family member's quiet hours follow their own zone", async () => {
    await h.tripDb.prepare("INSERT OR REPLACE INTO notify_zone (user_id,tz,updated_at) VALUES ('seed-mum','America/Regina','2027-01-26')").run();
    const msg = { to: [byEmail("mum@example.com")], kind: "journal-post" as const, title: { en: "Hi", "es-MX": "Hola" }, body: { en: "b", "es-MX": "b" }, url: "/journal", dedupe: "z-1" };
    await h.inTrip(() => dispatch(h.env, at("2027-02-11T04:30:00Z"), msg)); // 17:30 on the trip's clock = 22:30 the day before in Saskatchewan
    expect(pushes).toHaveLength(0);
    await h.inTrip(() => dispatch(h.env, at("2027-02-11T16:00:00Z"), { ...msg, dedupe: "z-2" })); // 10:00 in Saskatchewan (05:00 on the trip's clock)
    expect(pushes).toHaveLength(1);
  });

  it("one held alone goes out in its own words; several go out as one that lists each one's short line", async () => {
    const held = (n: number, kind: "approval" | "question") => ({ to: [byName("Blair")], kind, title: { en: "A proposal needs your answer", "es-MX": "Una propuesta necesita tu respuesta" }, body: { en: `"Plan ${n}": open Approvals to answer.`, "es-MX": `"Plan ${n}": abre Aprobaciones para responder.` }, digest: { en: `New proposal: Plan ${n}`, "es-MX": `Nueva propuesta: Plan ${n}` }, url: "/approvals", dedupe: `held-${n}` });
    await h.inTrip(() => dispatch(h.env, NIGHT, held(1, "approval")));
    await h.inTrip(() => dispatch(h.env, NIGHT, held(2, "approval")));
    await h.inTrip(() => dispatch(h.env, NIGHT, held(3, "question")));
    await h.inTrip(() => flushPending(h.env, at("2027-02-11T18:30:00Z"))); // 07:30 trip time
    const all = (await got()).map((g) => [g.title, g.body]).sort();
    expect(all).toEqual([
      ["2 updates in Approvals", "New proposal: Plan 1 · New proposal: Plan 2"],
      ["A proposal needs your answer", '"Plan 3": open Approvals to answer.'],
    ]);
  });

  it("the evening wrap-up is dropped at night rather than sent in the morning", async () => {
    await h.inTrip(() => dispatch(h.env, NIGHT, { to: [byName("Blair")], kind: "wrap-up", title: { en: "Wrap up", "es-MX": "Cierra" }, body: { en: "b", "es-MX": "b" }, url: "/wrap-up", dedupe: "wrap-up:x", drop: true }));
    await h.inTrip(() => flushPending(h.env, at("2027-02-11T18:30:00Z")));
    expect(pushes).toHaveLength(0);
  });

  it("at most eight a day per person", async () => {
    // notify() stamps sent_at with the real clock: put it at NOON, as the cron would be.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOON);
    onTestFinished(() => void vi.useRealTimers());
    for (let i = 0; i < 11; i++) await h.inTrip(() => dispatch(h.env, NOON, { to: [byName("Blair")], kind: "approval", title: { en: `n${i}`, "es-MX": `n${i}` }, body: { en: "b", "es-MX": "b" }, url: "/approvals", dedupe: `cap-${i}` }));
    expect(pushes).toHaveLength(8);
  });
});

describe("the evening wrap-up", () => {
  const day = { date: "2027-02-11", stops: [{ title: "Wall", ref: "wall", kind: "sight" }, { title: "Duck", ref: "duck", kind: "meal" }, { title: "Flight", ref: "fl", kind: "transport" }] };
  it("tells each traveler what is left, from 18:00 trip time, once, and only when there is something to do", async () => {
    content.days = [day];
    await h.tripDb.prepare("INSERT INTO stop_outcomes (stop_key,outcome,set_by_id,set_at) VALUES ('2027-02-11~wall','done','seed-blair','x')").run();
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-11T04:00:00Z"))); // 17:00: too early
    expect(pushes).toHaveLength(0);
    const t = at("2027-02-11T05:30:00Z"); // 18:30
    await h.inTrip(() => runNotifyCron(h.env, t));
    await h.inTrip(() => runNotifyCron(h.env, t + 5 * 60_000));
    const all = await got();
    expect(all.map((g) => g.to).sort()).toEqual(["alex", "blair", "casey"]);
    expect(all[0]).toMatchObject({ kind: "wrap-up", title: "Wrap up today", body: "1 stop to mark, costs to add, add photos", url: "/wrap-up" });
  });

  it("not for someone who already wrapped up, and nothing when everything is done", async () => {
    content.days = [day];
    await h.tripDb.prepare("INSERT INTO wrap_up_days (user_id,date,state,at) VALUES ('seed-alex','2027-02-11','done','x')").run();
    await h.tripDb.prepare("INSERT INTO stop_outcomes (stop_key,outcome,set_by_id,set_at) VALUES ('2027-02-11~wall','done','x','x'),('2027-02-11~duck','skipped','x','x')").run();
    await h.tripDb.prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,created_at) VALUES ('p','Casey','seed-casey','2027-02-11','hi','x')").run();
    await h.tripDb.prepare("INSERT INTO expenses (id,paid_by_id,amount,currency,description,category,date,split_ids,created_by_id,created_at) VALUES ('e1','seed-casey',10,'EUR','x','food','2027-02-11','[]','seed-casey','x')").run();
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-11T05:30:00Z")));
    expect((await got()).map((g) => g.to)).toEqual(["blair"]);
  });

  it("waits until 45 minutes after the last timed stop of the day as edited, and counts only stops whose time has passed (U9)", async () => {
    content.days = [{ date: "2027-02-11", stops: [{ title: "Wall", ref: "wall", kind: "sight", time: "10:00" }, { title: "Show", ref: "show", kind: "show", time: "19:00" }, { title: "Bund", ref: "bund", kind: "sight", time: "20:30" }] }];
    await h.tripDb.prepare("INSERT INTO stop_outcomes (stop_key,outcome,set_by_id,set_at) VALUES ('2027-02-11~wall','done','seed-blair','x')").run();
    const tripAt = (hm: string) => Date.parse(zonedTimeToUtc("2027-02-11", hm, "Pacific/Apia"));
    await h.inTrip(() => runNotifyCron(h.env, tripAt("18:30"))); // 19:00 and 20:30 are still ahead
    await h.inTrip(() => runNotifyCron(h.env, tripAt("21:10"))); // 20:30 + 45 min = 21:15
    expect(pushes).toHaveLength(0);
    await h.inTrip(() => runNotifyCron(h.env, tripAt("21:15")));
    expect((await to("blair"))[0]).toMatchObject({ kind: "wrap-up", body: "2 stops to mark, costs to add, add photos" });
  });

  it("follows the day's edits: an added late stop moves it, a dropped one isn't counted, and it never waits past 21:30", async () => {
    content.days = [{ date: "2027-02-11", stops: [{ title: "Wall", ref: "wall", kind: "sight", time: "10:00" }, { title: "Duck", ref: "duck", kind: "meal", time: "17:00" }] }];
    const edit = (id: string, action: string, extra: string, values: string) =>
      h.tripDb.prepare(`INSERT INTO stop_edits (id,date,action,${extra},set_by_id,set_at) VALUES ('${id}','2027-02-11','${action}',${values},'seed-blair','2027-02-10T20:00:00Z')`).run();
    await edit("se-add-000001", "add", "title,time", "'Night market','21:00'");
    await edit("se-drop-00001", "drop", "stop_key", "'2027-02-11~wall'");
    const tripAt = (hm: string) => Date.parse(zonedTimeToUtc("2027-02-11", hm, "Pacific/Apia"));
    await h.inTrip(() => runNotifyCron(h.env, tripAt("18:00"))); // without the edit it would go now (17:00 + 45 min)
    await h.inTrip(() => runNotifyCron(h.env, tripAt("21:25")));
    expect(pushes).toHaveLength(0);
    await h.inTrip(() => runNotifyCron(h.env, tripAt("21:30"))); // 21:00 + 45 would be 21:45: capped at 21:30
    expect((await to("casey"))[0].body).toBe("2 stops to mark, costs to add, add photos"); // Duck and the market, not the dropped Wall
  });

  it("not before the trip or after it", async () => {
    content.days = [{ ...day, date: "2027-02-24" }];
    await h.inTrip(() => runNotifyCron(h.env, at("2027-02-24T05:30:00Z")));
    expect(pushes).toHaveLength(0);
  });
});

describe("without push keys, or on a preview", () => {
  it("does nothing and writes nothing", async () => {
    const keep = h.env.VAPID_PUBLIC_KEY;
    Object.assign(h.env, { VAPID_PUBLIC_KEY: undefined });
    await h.inTrip(() => queueJournalPost(h.env, { id: "p9", author: "Blair", trip_date: "2027-02-11", body: "x", travelers_only: false }));
    await h.inTrip(() => onBacklogChange(h.env, { item: { id: "b", title: "t", status: "done", created_by: "Blair", resolution_note: null }, actor: null }));
    await h.inTrip(() => runNotifyCron(h.env, NOON));
    Object.assign(h.env, { VAPID_PUBLIC_KEY: keep, PREVIEW: "1" });
    await h.inTrip(() => queueJournalPost(h.env, { id: "p10", author: "Blair", trip_date: "2027-02-11", body: "x", travelers_only: false }));
    await h.inTrip(() => runNotifyCron(h.env, NOON));
    expect(pushes).toHaveLength(0);
    for (const t of ["notify_journal_pending", "notify_pending", "notify_log"]) expect((await h.tripDb.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n).toBe(0);
  });
});

describe("wrap-up routes and the time zone", () => {
  it("a traveler saves and reads their wrapped-up days; family are refused", async () => {
    const blair = { as: "blair@example.com" };
    expect((await h.call("PUT", "/api/wrap-up", { date: "2027-02-11", state: "done" }, blair)).status).toBe(200);
    expect((await h.call("GET", "/api/wrap-up", undefined, blair)).json.days).toEqual([{ date: "2027-02-11", state: "done" }]);
    expect((await h.call("GET", "/api/wrap-up", undefined, { as: "casey@example.com" })).json.days).toEqual([]);
    expect((await h.call("GET", "/api/wrap-up", undefined, { as: "mum@example.com" })).status).toBe(403);
    expect((await h.call("PUT", "/api/wrap-up", { date: "2027-02-11", state: null }, blair)).status).toBe(200);
    expect((await h.call("GET", "/api/wrap-up", undefined, blair)).json.days).toEqual([]);
  });

  it("the zone is saved with the subscription and a bad one is refused", async () => {
    const row = await h.tripDb.prepare("SELECT tz FROM notify_zone WHERE user_id='seed-mum'").first<{ tz: string }>();
    expect(row?.tz).toBe("Pacific/Apia");
    const keys = await browserKeys();
    const res = await h.call("PUT", "/api/notify/subscription", { endpoint: "https://fcm.googleapis.com/fcm/send/bad", keys: { p256dh: keys.p256dh, auth: keys.authB64 }, tz: "Mars/Olympus" }, { as: "mum@example.com" });
    expect(res.status).toBe(400);
  });
});

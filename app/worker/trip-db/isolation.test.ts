/**
 * The real path, in workerd: the REAL Worker (worker/index.ts, through test-entry.ts) with its real routes, the real
 * TripDatabase Durable Object for each trip and a local D1 for the shared index. Two trips answer at two hostnames; what
 * is written at one is absent at the other; the trip database migrates itself on the first request; an unknown hostname
 * touches no Durable Object. (The same checks run against the Node stand-in in worker/trips.test.ts; this is the proof
 * with nothing standing in.)
 */
import { applyD1Migrations, listDurableObjectIds, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { serializeSignedCookie } from "better-call";
import { beforeAll, describe, expect, it } from "vitest";
import fixtureTrip from "../../../fixtures/trips/lisbon-porto/trip.json";
import { documentAddQuery } from "../../src/shared/trip-documents";
import { seedPeopleStatements } from "../../src/test/seed-people";
import { MIGRATIONS } from "./migrations";
import { tripAdmin } from "./remote-d1";
import { upsertTrip } from "../trips";

const A = "alpha.test";
const B = "beta.test";
const ALEX = { "x-dev-user": "alex@example.com" };
const BLAIR = { "x-dev-user": "blair@example.com" };
const call = (host: string, method: string, path: string, body?: unknown, headers: Record<string, string> = BLAIR) =>
  SELF.fetch(`http://${host}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (res: Response) => (await res.json()) as any;
const touched = async () => (await listDurableObjectIds(env.TRIP_DB)).map((id) => id.toString()).sort();
const idOf = (name: string) => env.TRIP_DB.idFromName(name).toString();

/** A target id and a changeset the plan really has: the real Worker validates ids against the built plan served as static assets. */
let target = "";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.D1_MIGRATIONS);
  const at = "2026-01-01T00:00:00.000Z";
  await upsertTrip(env, { id: "trip-a", hostname: A, settings: { ...fixtureTrip, name: "Alpha Trip", shortName: "Alpha" } }, at);
  await upsertTrip(env, { id: "trip-b", hostname: B, settings: { ...fixtureTrip, name: "Beta Trip", shortName: "Beta" } }, "2026-01-02T00:00:00.000Z");
  await env.DB.batch(seedPeopleStatements(["trip-a", "trip-b"]).map((sql) => env.DB.prepare(sql)));
  // Read from the deployment's assets directly: a request for the plan through the gate learns the trip's published version, which opens its database (worker/plan/published.ts), and the first test below needs no trip opened yet.
  const content = await json(await (env as unknown as { ASSETS: Fetcher }).ASSETS.fetch("https://assets.local/content/content.json"));
  target = content.hotels[0].id;
}, 60_000);

describe("the trip database is created and migrated by the first request, and only for a trip", () => {
  it("an unknown hostname (page or API) touches no Durable Object", async () => {
    const before = await touched();
    expect((await SELF.fetch("http://nobody.test/api/state", { headers: BLAIR })).status).toBe(404);
    expect((await SELF.fetch("http://nobody.test/", { headers: BLAIR })).status).toBe(404);
    expect(await touched()).toEqual(before);
    expect(before).not.toContain(idOf("trip-a")); // nothing has been asked of the trips yet either
  });

  it("the first request at a trip's hostname opens its database, migrated to the latest file", async () => {
    expect((await call(A, "GET", "/api/state")).status).toBe(200);
    expect(await touched()).toContain(idOf("trip-a"));
    expect(await touched()).not.toContain(idOf("trip-b")); // B's database does not exist until B is asked for something
    const v = await tripAdmin(env, "trip-a").schemaVersion();
    expect(v.latest).toBe(MIGRATIONS.at(-1)?.name);
    expect(v.pending).toEqual([]);
  });
});

describe("what is written at one hostname is absent at the other", () => {
  it("an expense, an idea, a comment, a booking, a journal post and a file", async () => {
    const written = await Promise.all([
      call(A, "PUT", "/api/expenses/ex-onlyinalpha", { kind: "expense", paid_by: "Alex", amount: 10, currency: fixtureTrip.money.localCurrency, description: "Lunch only in Alpha", category: "food", date: fixtureTrip.dates.start, split: ["Alex"] }, ALEX),
      call(A, "POST", "/api/backlog", { type: "idea", title: "Idea only in Alpha" }),
      call(A, "POST", "/api/comments", { target_id: target, body: "Comment only in Alpha" }),
      call(A, "POST", "/api/bookings", { target_id: target, provider: "Provider only in Alpha", confirmation_ref: "ONLY-ALPHA", cost: 100, currency: fixtureTrip.money.localCurrency, paid_on: fixtureTrip.dates.windowStart }),
      call(A, "POST", "/api/journal", { id: "post-alpha-only", trip_date: fixtureTrip.dates.start, body: "Journal only in Alpha" }),
      SELF.fetch(`http://${A}/api/attachments?target_id=${target}&filename=alpha-ticket.pdf`, { method: "POST", headers: { ...BLAIR, "content-type": "application/pdf" }, body: new Uint8Array([37, 80, 68, 70]) }),
      // ... and at the same moment, writes at B of the same kinds (the same ids are free there).
      call(B, "PUT", "/api/expenses/ex-onlyinalpha", { kind: "expense", paid_by: "Alex", amount: 7, currency: fixtureTrip.money.localCurrency, description: "Lunch only in Beta", category: "food", date: fixtureTrip.dates.start, split: ["Alex"] }, ALEX),
      call(B, "POST", "/api/backlog", { type: "idea", title: "Idea only in Beta" }),
    ]);
    expect(written).not.toHaveLength(0);
    for (const r of written) expect([200, 201], await r.clone().text()).toContain(r.status);

    const [a, b] = [await json(await call(A, "GET", "/api/state")), await json(await call(B, "GET", "/api/state"))];
    const titles = (s: any) => s.backlog.map((x: { title: string }) => x.title);
    expect(titles(a)).toEqual(["Idea only in Alpha"]);
    expect(titles(b)).toEqual(["Idea only in Beta"]);
    expect(a.expenses.map((e: { description: string }) => e.description)).toEqual(["Lunch only in Alpha"]);
    expect(b.expenses.map((e: { description: string }) => e.description)).toEqual(["Lunch only in Beta"]);
    expect(a.comments).toHaveLength(1);
    expect(b.comments).toEqual([]);
    expect(a.bookings).toHaveLength(1);
    expect(b.bookings).toEqual([]);
    expect(a.attachments).toHaveLength(1);
    expect(b.attachments).toEqual([]);
    expect(JSON.stringify(b)).not.toMatch(/only in alpha|ONLY-ALPHA|alpha-ticket/i);
    expect((await json(await call(A, "GET", "/api/journal"))).posts.map((p: { id: string }) => p.id)).toEqual(["post-alpha-only"]);
    expect((await json(await call(B, "GET", "/api/journal"))).posts).toEqual([]);

    // The rows are in each trip's own database, nowhere else.
    expect((await tripAdmin(env, "trip-a").stats()).tables.backlog).toBe(1);
    expect((await tripAdmin(env, "trip-b").stats()).tables.backlog).toBe(1);
    expect((await tripAdmin(env, "trip-b").stats()).tables.journal_posts).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM backlog").first<{ n: number }>())?.n).toBe(0); // the shared D1 holds no trip data

    // The file is under its own trip's prefix, and B cannot fetch it by id.
    const keys = (await env.FILES.list()).objects.map((o) => o.key);
    expect(keys.filter((k) => k.startsWith("trips/trip-a/")).length).toBe(1);
    expect(keys.filter((k) => k.startsWith("trips/trip-b/")).length).toBe(0);
    const id = a.attachments[0].id as string;
    expect((await call(A, "GET", `/api/attachments/${id}`)).status).toBe(200);
    expect((await call(B, "GET", `/api/attachments/${id}`)).status).toBe(404);
  });

  it("a trip document (roadmap F.1): its rows and its file are the trip's own, and the other trip cannot list or fetch it", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.7\n% only in alpha\n%%EOF\n");
    const added = await SELF.fetch(`http://${A}/api/trip/documents?${documentAddQuery({ lang: "en", titles: { en: "Guide only in Alpha" } })}`, { method: "POST", headers: { ...ALEX, "content-type": "application/pdf" }, body: pdf });
    expect(added.status, await added.clone().text()).toBe(201);
    const doc = await json(added);
    const url = doc.languages[0].file.url as string;

    expect((await json(await call(A, "GET", "/api/trip/documents"))).documents.map((d: { id: string }) => d.id)).toEqual([doc.id]);
    expect((await json(await call(B, "GET", "/api/trip/documents"))).documents).toEqual([]);
    const own = await call(A, "GET", url);
    expect(own.status).toBe(200);
    expect(new TextDecoder().decode(await own.arrayBuffer())).toContain("only in alpha");
    expect((await call(B, "GET", url)).status).toBe(404);
    // Under B's address, the same id names nothing either way: B cannot replace, change or remove it.
    expect((await call(B, "PATCH", `/api/trip/documents/${doc.id}`, { topic: null }, ALEX)).status).toBe(404);
    expect((await call(B, "DELETE", `/api/trip/documents/${doc.id}`, undefined, ALEX)).status).toBe(404);

    // The rows are in A's database only, and the file is under A's prefix only.
    const [statsA, statsB] = [(await tripAdmin(env, "trip-a").stats()).tables, (await tripAdmin(env, "trip-b").stats()).tables];
    expect([statsA.documents, statsA.document_files]).toEqual([1, 1]);
    expect([statsB.documents, statsB.document_files]).toEqual([0, 0]);
    const keys = (await env.FILES.list({ prefix: "trips/" })).objects.map((o) => o.key);
    expect(keys.filter((k) => k.startsWith(`trips/trip-a/documents/${doc.id}/`))).toHaveLength(1);
    expect(keys.filter((k) => k.startsWith("trips/trip-b/documents/"))).toEqual([]);
  });

  it("each trip answers with its own settings while a request of the other is held halfway through its body", async () => {
    // Trip A's upload is in flight: its body has not finished, so the Worker is waiting inside A's request scope.
    let finish!: () => void;
    const rest = new Promise<void>((r) => (finish = r));
    const body = new ReadableStream<Uint8Array>({
      async start(c) {
        c.enqueue(new Uint8Array([37, 80]));
        await rest;
        c.enqueue(new Uint8Array([68, 70]));
        c.close();
      },
    });
    const slowA = SELF.fetch(`http://${A}/api/attachments?target_id=${target}&filename=slow.pdf`, { method: "POST", headers: { ...BLAIR, "content-type": "application/pdf" }, body, duplex: "half" } as RequestInit);
    // Meanwhile trip B is served completely, with its own settings and its own data.
    const settingsB = await json(await call(B, "GET", "/api/trip/settings"));
    expect(settingsB.name).toBe("Beta Trip");
    expect((await call(B, "POST", "/api/backlog", { type: "idea", title: "Served while A waits" })).status).toBe(201);
    finish();
    const done = await slowA;
    expect(done.status, await done.clone().text()).toBe(201);
    const [a, b] = [await json(await call(A, "GET", "/api/state")), await json(await call(B, "GET", "/api/state"))];
    expect(a.attachments.map((x: { filename: string }) => x.filename)).toContain("slow.pdf");
    expect(b.attachments).toEqual([]);
    expect(b.backlog.map((x: { title: string }) => x.title)).toContain("Served while A waits");
    expect(a.backlog.map((x: { title: string }) => x.title)).not.toContain("Served while A waits");
    expect((await json(await call(A, "GET", "/api/trip/settings"))).name).toBe("Alpha Trip");
  });

  it("the trips' databases are the only ones that exist", async () => {
    expect(await touched()).toEqual([idOf("trip-a"), idOf("trip-b")].sort());
  });
});

/**
 * Architecture §10 on the real path: an account with a valid session that is a member of trip A, asking for trip C's address, is
 * refused on every route class, and trip C's Durable Object is never addressed (listDurableObjectIds only lists objects that were).
 * The session is a real one: the library creates it in the shared D1 and its cookie is signed with the Worker's own secret.
 */
describe("a member of one trip at another trip's address (real Durable Objects)", () => {
  const SECRET = "isolation-test-only-secret-0123456789abcdef";
  const C = "gamma.test";
  let cookie = "";

  beforeAll(async () => {
    await upsertTrip(env, { id: "trip-c", hostname: C, settings: { ...fixtureTrip, name: "Gamma Trip", shortName: "Gamma" } }, "2026-01-03T00:00:00.000Z");
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('u-dana','Dana','dana@example.com',1,'t','t')`),
      env.DB.prepare(`INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at) VALUES ('trip-a','u-dana','traveler','Dana','t')`),
    ]);
    const auth = betterAuth({ secret: SECRET, database: env.DB, baseURL: `http://${A}` });
    const ctx = await auth.$context;
    const session = await ctx.internalAdapter.createSession("u-dana");
    cookie = (await serializeSignedCookie("better-auth.session_token", session.token, SECRET)).split(";")[0];
  });

  const asDana = (host: string, path: string, init: RequestInit = {}, page = false) =>
    SELF.fetch(`http://${host}${path}`, { ...init, headers: { cookie, ...(page ? { "sec-fetch-mode": "navigate", accept: "text/html" } : {}), ...(init.body ? { "content-type": "application/json" } : {}) } });

  it("works at trip A (the session is valid and the membership is read), and is refused on every class of request at trip C", async () => {
    const me = await asDana(A, "/api/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ name: "Dana" });
    const before = await touched();
    for (const [m, p, body] of [["GET", "/api/me"], ["GET", "/api/state"], ["GET", "/api/family"], ["GET", "/api/trip/members"], ["GET", "/api/attachments/x"], ["GET", "/api/trip/documents"], ["GET", "/api/trip/documents/x/files/en/v/1"], ["GET", "/api/img/abcdef012345-t.webp"], ["POST", "/api/backlog", { type: "idea", title: "x" }], ["POST", "/api/trip/invitations", { email: "x@example.com", role: "follower", name: "X" }]] as const) {
      const r = await asDana(C, p, { method: m, body: body ? JSON.stringify(body) : undefined });
      expect(r.status, `${m} ${p}`).toBe(403);
    }
    for (const p of ["/content/content.json", "/content/family.json", "/content/pages.json"]) expect((await asDana(C, p)).status, p).toBe(403);
    for (const p of ["/", "/index.html", "/manifest.webmanifest", "/itinerary"]) {
      const r = await asDana(C, p, {}, true);
      expect(r.status, p).toBe(403);
      expect(await r.text(), p).not.toContain("Gamma");
    }
    expect(await touched()).toEqual(before);
    expect(await touched()).not.toContain(idOf("trip-c"));
    // Not signed in as anyone (a name that is no account) is a 401, so the 403s were the membership check.
    expect((await SELF.fetch(`http://${C}/api/me`, { headers: { "x-dev-user": "nobody-at-all@example.com" } })).status).toBe(401);
  });
});

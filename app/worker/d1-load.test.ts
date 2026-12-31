/**
 * D1 load probe (R6): how many statements and round trips a request or a cron tick costs. Upper bounds here are a
 * regression guard; the printed numbers are the ones the basis of D1_QUERY_LIMIT (docs/hosting/configuration.md).
 *
 * Two kinds of round trip are counted, because data lives in two places (worker/table-homes.ts): the shared D1
 * (`roundtrips`: the number Cloudflare limits to 50 per invocation on Workers Free, and the one worker/d1-budget.ts
 * meters) and the trip's own Durable Object (`tripRoundtrips`: one RPC per statement, one per batch). The bounds
 * below are on the SUM, which is what the request or tick actually waits for (and what a Worker subrequest budget
 * would count), so splitting the data cannot hide a chatty route.
 *
 *   npx vitest run worker/d1-load.test.ts      # prints "d1-load: <case> statements=<n> roundtrips=<n> tripRoundtrips=<n>"
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { browserKeys } from "./push-test-utils";
import { browser, lastCode } from "./test-browser";
import { createHarness, type Harness } from "./test-harness";
import { b64url } from "./webpush";
import { releasedFor, SWITCHES } from "../src/shared/switches";

let h: Harness;
let realDb: D1Database;
const counts = { statements: 0, roundtrips: 0, tripStatements: 0, tripRoundtrips: 0 };
const sumTrips = (r: typeof counts) => r.roundtrips + r.tripRoundtrips;
let content: Record<string, unknown> = {};

/** Count every prepared statement and every call that reaches D1 (run/first/all/raw, or one batch). */
function counting(db: D1Database): D1Database {
  const wrapStmt = (st: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(st, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (prop === "bind") return (...args: unknown[]) => wrapStmt((v as (...a: unknown[]) => D1PreparedStatement).apply(target, args));
        if (["run", "first", "all", "raw"].includes(String(prop)))
          return (...args: unknown[]) => {
            counts.roundtrips++;
            return (v as (...a: unknown[]) => unknown).apply(target, args);
          };
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  return new Proxy(db, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (prop === "prepare")
        return (sql: string) => {
          counts.statements++;
          if (process.env.D1_LOAD_SQL) process.stdout.write(`  sql: ${sql.replace(/\s+/g, " ").slice(0, 90)}\n`);
          return wrapStmt((v as (s: string) => D1PreparedStatement).call(target, sql));
        };
      if (prop === "batch")
        return (stmts: D1PreparedStatement[]) => {
          counts.roundtrips++;
          return (v as (s: D1PreparedStatement[]) => Promise<unknown>).call(target, stmts);
        };
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

/** Count every RPC that reaches a trip's database: one per statement, one per batch (however many statements it carries). */
function countingTripDb(ns: Harness["env"]["TRIP_DB"]): Harness["env"]["TRIP_DB"] {
  return {
    idFromName: (n: string) => ns.idFromName(n),
    get: (id: never) => {
      const stub = ns.get(id) as unknown as Record<string, (...a: unknown[]) => unknown>;
      return new Proxy(stub, {
        get(t, p) {
          const v = Reflect.get(t, p);
          if (typeof v !== "function") return v;
          return (...a: unknown[]) => {
            if (["stmtAll", "stmtFirst", "stmtRaw"].includes(String(p))) (counts.tripRoundtrips++, counts.tripStatements++);
            if (p === "stmtBatch") (counts.tripRoundtrips++, (counts.tripStatements += (a[0] as unknown[]).length));
            return v.apply(t, a);
          };
        },
      });
    },
  } as never;
}

async function measure(name: string, run: () => Promise<unknown>) {
  counts.statements = 0;
  counts.roundtrips = 0;
  counts.tripStatements = 0;
  counts.tripRoundtrips = 0;
  await run();
  const out = { ...counts };
  process.stdout.write(`d1-load: ${name} statements=${out.statements} roundtrips=${out.roundtrips} tripStatements=${out.tripStatements} tripRoundtrips=${out.tripRoundtrips}\n`);
  return out;
}

beforeAll(async () => {
  h = await createHarness({ settings: { timeZone: "Pacific/Apia" } });
  realDb = h.env.DB;
  h.env.DB = counting(realDb);
  h.env.TRIP_DB = countingTripDb(h.env.TRIP_DB);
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
  for (const t of ["push_subscriptions", "notify_prefs", "notify_log"]) await h.tripDb.prepare(`DELETE FROM ${t}`).run();
  content = { changesets: [], prepTasks: [], days: [], hotels: [], restaurants: [], experiences: [], transport: [] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 201 }));
});

describe("D1 load", () => {
  it("GET /api/state", async () => {
    const r = await measure("GET /api/state", () => h.call("GET", "/api/state", undefined, { as: "blair@example.com" }));
    // One call for everything the answer needs from the trip's database, so one snapshot too (worker/reads.ts). A new list joins that call.
    expect(r.tripRoundtrips).toBe(1);
    expect(r.roundtrips).toBeLessThanOrEqual(7);
  });

  it("GET /api/me, a vote, a spend and a page of the plan: what the common requests cost", async () => {
    const as = { as: "blair@example.com" };
    const me = await measure("GET /api/me", () => h.call("GET", "/api/me", undefined, as));
    const vote = await measure("PUT /api/votes/h-1", () => h.call("PUT", "/api/votes/h-1", { value: 1 }, as));
    const spend = await measure("PUT /api/expenses/:id", () => h.call("PUT", "/api/expenses/ex-load0001", { kind: "expense", paid_by: "Alex", amount: 10, currency: "EUR", description: "Lunch", category: "food", date: "2027-02-10", split: ["Alex"] }, { as: "alex@example.com" }));
    const page = await measure("GET /content/family.json", () => h.call("GET", "/content/family.json", undefined, as));
    // One of them reads the language kept on the account (account_prefs, roadmap U.2), beside the trip's own.
    // One more while a feature switch still waits for its release (worker/switches.ts `earlySwitches`: the trips' early switches are one more read; it goes when none is waiting).
    const waiting = Object.values(SWITCHES).some((d) => !releasedFor(d));
    expect(me.tripRoundtrips).toBe(1);
    expect(sumTrips(me)).toBeLessThanOrEqual(waiting ? 6 : 5);
    // 7, not 6: a request that looks a plan id up (a vote's target, the plan file) first reads which plan version is published, one small read per request (worker/plan/published.ts).
    expect(sumTrips(vote)).toBeLessThanOrEqual(7);
    expect(sumTrips(spend)).toBeLessThanOrEqual(12);
    expect(sumTrips(page)).toBeLessThanOrEqual(7);
  });

  it("GET /api/me with a real session cookie: what signing in adds to every request", async () => {
    vi.mocked(globalThis.fetch).mockRestore();
    const b = browser(h);
    const at = { host: "trip.test", scheme: "http" as const };
    expect((await b.call("POST", "/api/auth/email-otp/send-verification-otp", { email: "blair@example.com", type: "sign-in" }, at)).status).toBe(200);
    expect((await b.call("POST", "/api/auth/sign-in/email-otp", { email: "blair@example.com", otp: lastCode(h.mail.all(), "blair@example.com") }, at)).status).toBe(200);
    const dev = await measure("GET /api/me (dev header)", () => h.call("GET", "/api/me", undefined, { as: "blair@example.com" }));
    const none = browser(h); // no cookie: this machine's default account answers, which must not be taken for the session
    expect((await none.call("GET", "/api/me", undefined, at)).json.name).not.toBe("Blair");
    let who: unknown;
    const real = await measure("GET /api/me (session)", async () => {
      who = (await b.call("GET", "/api/me", undefined, at)).json.name;
    });
    expect(who).toBe("Blair");
    // The dev header finds the account in one statement; a session takes three: the session, its account, and whether the account is off.
    // The library's own schema check would add about 120 (worker/auth-instance.ts, `validateSchema`).
    expect(real.statements - dev.statements).toBeLessThanOrEqual(2);
    expect(sumTrips(real) - sumTrips(dev)).toBeLessThanOrEqual(2);
  });

  it("GET /api/img/:name (a photo; 404 here, the same log path)", async () => {
    const r = await measure("GET /api/img/:name", () => h.call("GET", "/api/img/0123456789abcdef.jpg", undefined, { as: "blair@example.com" }));
    expect(sumTrips(r)).toBeLessThanOrEqual(3);
  });

  it("a quiet tick: nothing to do, nobody opted in to notifications", async () => {
    const r = await measure("quiet tick", () => h.scheduled());
    // 33 since O.10g (one read of what has waited a week for the routine, worker/routine-waits.ts); 32 since Q.17: one fresh read of each trip's life just before its tick, and one before the storage count opens a trip's database
    // (a trip archived or deleted after the tick loaded its list is left alone; docs/evidence/Q.2/protocol.md).
    // 33 since O.10a: the timer's one read of the trip's own database for the routine's fixed-rule jobs (worker/timer.ts), every job in a single batch.
    // 35 since O.10e and O.10f: one read each to see whether a hand-added option or an event's address waits for the map (worker/geo-fill.ts).
    // 36 since O.10g: one read to see whether a photo request or a "details coming" mark has waited 7 days with no routine (worker/routine-waits.ts).
    expect(sumTrips(r)).toBeLessThanOrEqual(36);
  });

  it("a busy tick: a trip evening, two travelers opted in (Casey and Mum not), an open proposal, a journal post waiting", async () => {
    const now = Date.parse("2027-02-14T07:30:00Z"); // 20:30 on the trip's clock, a trip day
    // The whole clock, not just Date.now: notify_log stamps rows with new Date(), and this tick is in the future.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    // The weather counts as just fetched at that time too (the harness stamps the real clock), so the tick doesn't refresh it.
    await h.tripDb.prepare("UPDATE meta SET value=? WHERE key='weather_fetched_at'").bind(new Date(now).toISOString()).run();
    for (const [who, d, on] of [["alex", "d", true], ["blair", "e", true], ["casey", "j", false], ["mum", "m", false]] as const) {
      const keys = await browserKeys();
      const as = `${who}@example.com`;
      await h.call("PUT", "/api/notify/subscription", { endpoint: `https://fcm.googleapis.com/fcm/send/${d}-phone`, keys: { p256dh: keys.p256dh, auth: keys.authB64 }, label: "Phone", tz: "Pacific/Apia" }, { as });
      if (on) await h.call("PUT", "/api/notify/prefs", { enabled: true }, { as });
    }
    content.days = [{ date: "2027-02-14", stops: [{ title: "Wall", ref: "wall", kind: "sight", time: "10:00" }, { title: "Duck", ref: "duck", kind: "meal", time: "18:00" }] }];
    content.changesets = [{ id: "2026-10-01-01", date: "2027-02-14", title: "Add a stop", published: "2027-02-14T06:30:00Z" }];
    await h.tripDb.prepare("INSERT INTO notify_journal_pending (post_id,author_id,trip_date,body,travelers_only,created_at) VALUES ('p1','seed-blair','2027-02-14','x',0,?)").bind(new Date(now - 30 * 60_000).toISOString()).run();
    const pushes = () => vi.mocked(globalThis.fetch).mock.calls.filter(([u]) => String(u instanceof Request ? u.url : u).includes("fcm.googleapis.com")).length;
    const before = pushes();
    const r = await measure("busy tick", () => h.scheduled());
    const first = pushes() - before;
    // Workers Free allows 50 D1 queries per invocation (docs/hosting/configuration.md: D1_QUERY_LIMIT): the shared D1 is metered against it.
    // The trip's own database is not D1; its calls are bounded here as a guard against a chattier tick (the busy tick
    // makes more of them than the metered one could afford, because sends no longer wait for room on the shared D1).
    expect(r.roundtrips).toBeLessThanOrEqual(50);
    expect(r.tripRoundtrips).toBeLessThanOrEqual(75);
    const r2 = await measure("the tick after", () => h.scheduled());
    const r3 = await measure("and the one after that", () => h.scheduled());
    const total = pushes() - before;
    process.stdout.write(`d1-load: pushes first tick=${first} after three ticks=${total}\n`);
    vi.useRealTimers();
    expect(r2.roundtrips).toBeLessThanOrEqual(50);
    expect(r2.tripRoundtrips).toBeLessThanOrEqual(75);
    expect(r3.roundtrips).toBeLessThanOrEqual(50);
    expect(r3.tripRoundtrips).toBeLessThanOrEqual(75);
    expect(first).toBeGreaterThan(0);
    expect(total).toBe(5); // both travelers: the proposal, the journal post, the wrap-up (Blair wrote the post)
  });
});

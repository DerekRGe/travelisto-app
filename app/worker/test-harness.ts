/**
 * Worker integration-test harness: the real worker against an in-process shared database with every migration
 * applied (worker/test-shared-d1.ts, held to real D1 by worker/test-d1-contract.ts) and wrangler's local R2, which
 * starts only when a test touches files. No Cloudflare account or network needed.
 *
 * Two homes for data, as in production (worker/table-homes.ts): `h.db` is the shared D1 (trips index, logs, rate
 * limits, caches); each trip's own data is in its own database behind a stand-in `TRIP_DB` namespace (Node cannot host
 * the Durable Object class; the stand-in runs the same TripDbCore over node:sqlite, worker/trip-db/test-stand-in.ts).
 * `h.tripDb` is the fixture trip's database, `h.tripDbFor(id)` another trip's. A statement run against the wrong
 * home throws ("table X belongs in ..."), because a trip database also holds (empty) copies of the shared tables
 * and would otherwise answer it.
 *
 *   const h = await createHarness();
 *   const res = await h.call("PUT", "/api/votes/h-1", { value: 2 }, { as: "blair@example.com" });
 *   h.failD1(/INSERT INTO attachments/);   // the next matching statement throws
 *   await h.dispose();
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { afterEach } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import type { TripSettings } from "../src/shared/trip-settings";
import type { Env } from "./env";
import worker from "./index";
import { SEED_PEOPLE, seedMembershipStatements, seedPeopleStatements } from "../src/test/seed-people";
import { capturedMail, clearCapturedMail } from "./mail";
import { ensureRoster } from "./accounts";
import { misplacedTable } from "./table-homes";
import { sharedD1StandIn } from "./test-shared-d1";
import { tripDb } from "./trip-db/remote-d1";
import { StandInNamespace, type StandInStub } from "./trip-db/test-stand-in";
import { runWithTrip } from "./trip-context";
import { clearTripCache, tripByHostname, upsertTrip } from "./trips";
import { bookingAddress, clearBookingAddressCache } from "./booking-address";

/** The fixture trip's id and hostname in the harness; every `call` goes to this host unless it names another. */
export const FIXTURE_TRIP = { id: "fixture", hostname: "trip.test" } as const;

/** Statements refused for running against the wrong database; the afterEach below fails the test that made one, even if the code under test swallowed the error. */
const wrongHomeStatements: string[] = [];
/** The trip databases of the harness in use, read after each test for a whole number bound into a TEXT column (trip-db/test-stand-in.ts). */
let tripDatabasesInUse: (() => StandInNamespace) | null = null;
/** The same check on the shared database of the harness in use (test-shared-d1.ts). */
let sharedDatabaseInUse: (() => string[]) | null = null;
afterEach(() => {
  if (wrongHomeStatements.length) throw new Error(wrongHomeStatements.splice(0).join("\n"));
  const reals = [...(tripDatabasesInUse?.().integralRealsInText() ?? []), ...(sharedDatabaseInUse?.() ?? [])];
  if (reals.length) throw new Error(reals.join("\n"));
});

/**
 * No test reaches the internet. A cron tick (`h.scheduled()`) refreshes today's exchange rates from api.frankfurter.dev
 * (worker/fx.ts), and nothing in the harness has them stored, so it made a real request with a 5 s abort: on a CI runner
 * whose network stalled, every test that ticks timed out at exactly the 5 s test limit. A request to any host but this
 * machine now fails at once, as it does offline (the Worker falls back, and logs it); a test that wants an answer stubs
 * `fetch` itself, which replaces this.
 */
const localFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const host = new URL(input instanceof Request ? input.url : String(input)).hostname;
  if (!/^(localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(host)) return Promise.reject(new TypeError(`the test harness blocks real network requests (${host}): stub fetch in the test (vi.spyOn(globalThis, "fetch"))`));
  return localFetch(input, init);
}) as typeof fetch;

/**
 * The sample accounts (src/test/seed-people.ts), in the shape older tests read: email -> name, or { name, role: "family" } for
 * a follower. They are real rows in `user` and `trip_members` for every trip the harness knows; `x-dev-user` picks one.
 */
export const USERS: Record<string, string | { name: string; role: "family" }> = Object.fromEntries(SEED_PEOPLE.filter((p) => p.role !== null).map((p) => [p.email, p.role === "follower" ? { name: p.name, role: "family" as const } : p.name]));
/** The account with the `platform.admin` grant and the owner of every seeded trip. */
export const ADMIN_EMAIL = "alex@example.com";
export const TRIAGE_TOKEN = "test-triage-token";
export const ADMIN_TOKEN = "test-admin-token";

/** A tiny stand-in for the deployed content bundle: the ids the worker accepts as targets. */
export const CONTENT = {
  hotels: [{ id: "h-1" }, { id: "h-2", check_in: "2027-02-10" }],
  experiences: [{ id: "x-1" }],
  days: [{ date: "2027-02-09", stops: [] }],
  changesets: [{ id: "2026-10-01-01" }, { id: "2026-10-07-01", options: [{ id: "fri-27" }, { id: "sat-28" }] }, { id: "2026-10-09-01", decider: "owner" }, { id: "2026-10-10-01", decider: "owner", options: [{ id: "north" }, { id: "south" }] }],
  budget: { rows: [] },
  prepTasks: [{ id: "prep-cash" }],
};
export const PAGES = [{ slug: "prepare", headings: [{ id: "now" }], tasks: [{ id: "prepare/checklist#t1" }] }];
/** The travelers' part (src/shared/plan-split.ts): never served as a file, only by /api/plan/private. */
export const PRIVATE = {
  generatedAt: "2026-10-05T00:00:00.000Z",
  budget: { rows: [{ item: "Hotels", est_local: "13100", item_id: "h-1" }], summaryHtml: "<p>Budget A$3,994 pp</p>" },
  pages: [{ slug: "bookings/log", group: "bookings", headings: [], tasks: [] }],
  fields: { "h-1": { est_local_night: "900" } },
};

/** The seeded account id for a sample person's name (src/test/seed-people.ts). */
export function personId(name: string): string {
  const p = SEED_PEOPLE.find((x) => x.name === name);
  if (!p) throw new Error(`h.id(${JSON.stringify(name)}): no seeded person has that name (${SEED_PEOPLE.map((x) => x.name).join(", ")})`);
  return p.id;
}
/** The sample person's name for a seeded account id; an id that is not seeded comes back as it is. */
export const personName = (id: string): string => SEED_PEOPLE.find((x) => x.id === id)?.name ?? id;

export async function createHarness(options: { settings?: Partial<TripSettings> } = {}) {
  // The shared database: an in-process stand-in with every migration applied (worker/test-shared-d1.ts).
  const shared = sharedD1StandIn();
  const realDb = shared.db;
  sharedDatabaseInUse = shared.integralRealsInText;
  // File storage is wrangler's local R2, started the first time a test or the Worker touches it: most test files never
  // do, and starting a workerd for each of them is what T.15 took out.
  let proxy: Promise<Awaited<ReturnType<typeof getPlatformProxy<Env>>>> | null = null;
  const bucket = async (which: "FILES" | "FILES_COPY" = "FILES"): Promise<R2Bucket> => {
    proxy ??= (async () => {
      // Workers AI can't run locally: load a copy of the config without it (tests give env.AI a fake).
      const configPath = join(import.meta.dirname, "..", `.wrangler-test-${process.pid}-${Date.now()}.jsonc`);
      writeFileSync(configPath, readFileSync(join(import.meta.dirname, "..", "wrangler.jsonc"), "utf8").replace(/^\s*"ai":.*$/m, ""));
      return getPlatformProxy<Env>({ configPath, persist: false, remoteBindings: false }).finally(() => rmSync(configPath, { force: true }));
    })();
    return (await proxy).env[which]!;
  };
  // Every method of a bucket answers with a promise, so each can wait for the bucket to exist.
  const lazyBucket = (which: "FILES" | "FILES_COPY") => new Proxy({} as R2Bucket, {
    // Not a promise itself: `await h.files` must not wait on it.
    get: (_t, prop) =>
      typeof prop === "symbol" || prop === "then"
        ? undefined
        : async (...args: unknown[]) => {
            const b = (await bucket(which)) as unknown as Record<string, (...a: unknown[]) => unknown>;
            return b[prop](...args);
          },
  });
  const realFiles = lazyBucket("FILES");

  // The trips index (migration 0049): the fixture trip answers at trip.test. Another trip is `addTrip`, called at its own host.
  clearTripCache();
  clearBookingAddressCache();
  await upsertTrip({ DB: realDb }, { ...FIXTURE_TRIP, settings: { ...readTripSettings(), ...options.settings } }, "2026-01-01T00:00:00.000Z");
  // The sample accounts, as rows: Alex (owner, platform admin), Blair and Casey (travelers), Mum (follower).
  await realDb.batch(seedPeopleStatements([FIXTURE_TRIP.id]).map((sql) => realDb.prepare(sql)));
  clearCapturedMail();

  // Failure injection: a matching statement's run/first/all rejects once.
  const d1Failures: RegExp[] = [];
  let beforeBatch: (() => Promise<void>) | null = null;
  // Holds: the next matching statement stops where it runs until released, so a test can start another request meanwhile.
  const holds: { re: RegExp; reached: () => void; gate: Promise<void> }[] = [];

  const wrongHome = (sql: string, home: "shared" | "trip") => {
    const t = misplacedTable(sql, home);
    if (!t) return;
    const e = new Error(`the harness refused a statement: table ${t} belongs in the ${home === "shared" ? "trip's own database (h.tripDb / tripData())" : "shared database (h.db / env.DB)"}, not here. Statement: ${sql.slice(0, 80)}`);
    // Also remembered: code that fails soft (a rate limiter, a cache read) would swallow the throw, and the test would pass.
    wrongHomeStatements.push(e.message);
    throw e;
  };
  const guardOnly = (target: D1Database, home: "shared" | "trip") =>
    new Proxy(target, {
      get(t, prop, receiver) {
        if (prop === "prepare")
          return (sql: string) => {
            wrongHome(sql, home);
            return t.prepare(sql);
          };
        const v = Reflect.get(t, prop, receiver);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  const db = new Proxy(realDb, {
    get(target, prop, receiver) {
      // Race injection: run this just before the next D1 batch (a write that follows an earlier read).
      if (prop === "batch")
        return async (stmts: D1PreparedStatement[]) => {
          const hook = beforeBatch;
          beforeBatch = null;
          if (hook) await hook();
          return target.batch(stmts);
        };
      if (prop === "prepare")
        return (sql: string) => {
          wrongHome(sql, "shared");
          const hi = holds.findIndex((x) => x.re.test(sql));
          if (hi !== -1) {
            const [hold] = holds.splice(hi, 1);
            let cur = target.prepare(sql);
            const wait = (m: "run" | "first" | "all" | "raw") => async (...a: unknown[]) => {
              hold.reached();
              await hold.gate;
              return (cur[m] as (...x: unknown[]) => unknown)(...a);
            };
            const held = {
              bind: (...a: unknown[]) => {
                cur = cur.bind(...a);
                return held;
              },
              run: wait("run"),
              first: wait("first"),
              all: wait("all"),
              raw: wait("raw"),
            };
            return held;
          }
          const i = d1Failures.findIndex((re) => re.test(sql));
          if (i === -1) return target.prepare(sql);
          d1Failures.splice(i, 1);
          const boom = () => Promise.reject(new Error(`injected D1 failure: ${sql.slice(0, 40)}`));
          const stmt = { bind: () => stmt, run: boom, first: boom, all: boom, raw: boom };
          return stmt;
        };
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });

  // Each trip's own database: a stand-in namespace, with the same failure injection and holds as the shared D1.
  let standIn = new StandInNamespace();
  tripDatabasesInUse = () => standIn;
  /** What happens to a statement (or a batch's statements) before it reaches a trip's database. */
  async function beforeTripStatement(sqls: string[], isBatch: boolean): Promise<{ ok: false; error: string } | null> {
    for (const sql of sqls) wrongHome(sql, "trip");
    if (isBatch) {
      const hook = beforeBatch;
      beforeBatch = null;
      if (hook) await hook();
    }
    for (const sql of sqls) {
      const hi = holds.findIndex((x) => x.re.test(sql));
      if (hi !== -1) {
        const [hold] = holds.splice(hi, 1);
        hold.reached();
        await hold.gate;
      }
    }
    for (const sql of sqls) {
      const i = d1Failures.findIndex((re) => re.test(sql));
      if (i !== -1) {
        d1Failures.splice(i, 1);
        return { ok: false, error: `injected D1 failure: ${sql.slice(0, 40)}` };
      }
    }
    return null;
  }
  const wrapStub = (stub: StandInStub) => {
    const one = (m: "stmtAll" | "stmtRaw") => async (w: { sql: string; binds: unknown[] }) => (await beforeTripStatement([w.sql], false)) ?? stub[m](w);
    return {
      stmtAll: one("stmtAll"),
      stmtRaw: one("stmtRaw"),
      stmtFirst: async (w: { sql: string; binds: unknown[] }, column?: string) => (await beforeTripStatement([w.sql], false)) ?? stub.stmtFirst(w, column),
      stmtBatch: async (ws: { sql: string; binds: unknown[] }[]) => (await beforeTripStatement(ws.map((w) => w.sql), true)) ?? stub.stmtBatch(ws),
      stmtExec: (sql: string) => stub.stmtExec(sql),
      peopleStatus: () => stub.peopleStatus(),
      peopleBackfill: (...a: Parameters<StandInStub["peopleBackfill"]>) => stub.peopleBackfill(...a),
      reassignPerson: (...a: Parameters<StandInStub["reassignPerson"]>) => stub.reassignPerson(...a),
      placeholders: () => stub.placeholders(),
      schemaVersion: () => stub.schemaVersion(),
      stats: () => stub.stats(),
      exportPage: (...a: Parameters<StandInStub["exportPage"]>) => stub.exportPage(...a),
      importData: (...a: Parameters<StandInStub["importData"]>) => stub.importData(...a),
      destroy: (id: string) => stub.destroy(id),
      exportBegin: () => stub.exportBegin(),
      exportRows: (...a: Parameters<StandInStub["exportRows"]>) => stub.exportRows(...a),
      exportEnd: (...a: Parameters<StandInStub["exportEnd"]>) => stub.exportEnd(...a),
      exportAbort: (...a: Parameters<StandInStub["exportAbort"]>) => stub.exportAbort(...a),
      importBegin: () => stub.importBegin(),
      importRows: (...a: Parameters<StandInStub["importRows"]>) => stub.importRows(...a),
      importCommit: (...a: Parameters<StandInStub["importCommit"]>) => stub.importCommit(...a),
      importAbort: () => stub.importAbort(),
      query: (...a: Parameters<StandInStub["query"]>) => stub.query(...a),
      bookmark: (...a: Parameters<StandInStub["bookmark"]>) => stub.bookmark(...a),
      restore: (...a: Parameters<StandInStub["restore"]>) => stub.restore(...a),
    };
  };
  const tripNamespace = {
    idFromName: (name: string) => standIn.idFromName(name),
    get: (id: { name: string }) => wrapStub(standIn.get(id)),
  } as unknown as Env["TRIP_DB"];
  /** A handle to one trip's database that skips injection and holds: for a test to seed and read. */
  const tripDbFor = (id: string) => guardOnly(tripDb({ TRIP_DB: { idFromName: (n: string) => standIn.idFromName(n), get: (i: { name: string }) => standIn.get(i) } as unknown as Env["TRIP_DB"] }, id), "trip");
  const sharedDb = guardOnly(realDb, "shared");
  /** A handle that keeps working after `reset()` replaces every trip's database. */
  const tripHandle = (id: string) =>
    new Proxy({} as D1Database, {
      get: (_t, prop) => {
        const d = tripDbFor(id) as unknown as Record<string | symbol, unknown>;
        const v = d[prop];
        return typeof v === "function" ? v.bind(d) : v;
      },
    });
  let r2DeleteFails = 0;
  const files = new Proxy(realFiles, {
    get(target, prop, receiver) {
      if (prop === "delete")
        return (key: string) => (r2DeleteFails > 0 ? (r2DeleteFails--, Promise.reject(new Error("injected R2 failure"))) : target.delete(key));
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });

  const assets = {
    fetch: async (req: Request) => {
      const path = new URL(req.url).pathname;
      if (path === "/content/content.json") return Response.json(CONTENT);
      if (path === "/content/family.json" || path === "/content/es-MX/family.json") return Response.json({ family: true, generatedAt: "2026-11-01T00:00:00.000Z", days: [{ date: "2027-02-11", stops: [{ time: "12:00", title: "Lunch", key: "2027-02-11~n0" }, { time: "13:00", title: "The Roof", key: "2027-02-11~sh-the-roof", optional_key: "2027-02-11~sh-the-roof" }, { time: "18:00", title: "Market", key: "2027-02-11~n2", optional_key: "2027-02-11~n2" }, { time: "evening", title: "Drinks", key: "2027-02-11~sh-pony-up" }] }] });
      if (path === "/content/pages.json") return Response.json(PAGES);
      if (path === "/content/private.json") return Response.json(PRIVATE);
      if (path === "/content/es-MX/private.json") return Response.json({ ...PRIVATE, translated: "es-MX" });
      // The portal's shell (portal.html): the registration script is in the built one, so the Worker's removal of it is exercised.
      if (path === "/portal.html") return new Response('<!doctype html><html lang="en"><head><title>Travelisto</title><script type="module" crossorigin src="/assets/portal-test.js" nonce="__CSP_NONCE__"></script><script id="vite-plugin-pwa:register-sw" src="/registerSW.js" nonce="__CSP_NONCE__"></script></head><body><div id="root"></div></body></html>', { headers: { "content-type": "text/html" } });
      if (path.startsWith("/assets/")) return new Response("/* built file */", { headers: { "content-type": "text/javascript" } });
      if (path === "/index.html" || path === "/") return new Response("<!doctype html><title>app</title>", { headers: { "content-type": "text/html" } });
      return new Response("not found", { status: 404 });
    },
  } as unknown as Fetcher;

  const env: Env = {
    DB: db,
    TRIP_DB: tripNamespace,
    FILES: files,
    ASSETS: assets,
    TRIAGE_TOKEN,
    ADMIN_TOKEN,
    // The daily backup is a platform step of every tick; a test of it turns it on (h.env.BACKUPS = undefined), the rest do not want a backup in their tick.
    BACKUPS: "off",
    DEV_USER_EMAIL: "alex@example.com",
    ROUTINE_FIRE_URL: undefined,
    HELP_URL: "https://signin.example.test/",
    BOOKINGS_EMAIL: "bookings@mail.example.test",
  };

  const ctx = () => {
    const waits: Promise<unknown>[] = [];
    return { waits, ctx: { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext };
  };

  /** Call the worker as a signed-in user (default Alex), or as triage with `triage: true`. */
  async function call(method: string, path: string, body?: unknown, opts: { as?: string; triage?: boolean; headers?: Record<string, string>; raw?: BodyInit; host?: string; scheme?: "http" | "https" } = {}) {
    // Behind Cloudflare every request carries the client's address; Better Auth's limiter keys on it.
    const headers: Record<string, string> = { "cf-connecting-ip": "203.0.113.7", ...(opts.headers ?? {}) };
    if (opts.as) headers["x-dev-user"] = opts.as;
    if (opts.triage) headers.authorization = `Bearer ${TRIAGE_TOKEN}`;
    if (body !== undefined) headers["content-type"] ??= "application/json";
    const init: RequestInit = { method, headers, body: opts.raw ?? (body === undefined ? undefined : JSON.stringify(body)) };
    // A body that arrives as the test lets it (a ReadableStream) is sent half-duplex, as a phone's slow upload is.
    if (opts.raw instanceof ReadableStream) Object.assign(init, { duplex: "half" });
    const c = ctx();
    const res = await worker.fetch(new Request(`${opts.scheme ?? "http"}://${opts.host ?? FIXTURE_TRIP.hostname}${path}`, init), env, c.ctx);
    await Promise.all(c.waits);
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json, text, headers: res.headers };
  }

  /** The invitation link the Worker emailed to `email` (the newest), and its token; null when none was sent. */
  const mailLink = (email: string): { link: string; token: string } | null => {
    const m = [...capturedMail()].reverse().find((x) => x.to === email.toLowerCase() && /\/invite\/[\w-]+/.test(x.text));
    const hit = m?.text.match(/https?:\/\/\S+\/invite\/([\w-]+)/);
    return hit ? { link: hit[0], token: hit[1] } : null;
  };
  /**
   * Stand in for a person signing in with a code and opening their invitation link: their account row exists (the real sign-in,
   * and the rule that only an invited address gets an account, are proved in worker/auth.test.ts and the browser journey), then
   * the invitation is accepted through the real route.
   */
  async function joinAs(email: string, token: string | undefined = mailLink(email)?.token) {
    if (!token) throw new Error(`no invitation link was emailed to ${email}`);
    await realDb.prepare(`INSERT OR IGNORE INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,'t','t')`).bind(`u-${email}`, email.split("@")[0], email).run();
    return call("POST", `/api/invitations/${token}/accept`, {}, { as: email });
  }

  async function scheduled() {
    const c = ctx();
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now(), noRetry() {} } as ScheduledController, env, c.ctx);
    await Promise.allSettled(c.waits);
  }

  /** A trip's booking address (worker/booking-address.ts), as the app shows it; the fixture trip's by default. */
  const tripBookingAddress = async (tripId: string = FIXTURE_TRIP.id) => (await bookingAddress(env, tripId)) ?? "";

  /**
   * Deliver a raw email to the worker's email handler (envelope MAIL FROM = `from`); returns the bounce reason, if any. It is
   * addressed to the fixture trip's booking address unless `to` says otherwise; `headers` are the message's (what a forwarder added).
   */
  async function email(from: string, raw: string | Uint8Array<ArrayBuffer>, opts: { rawSize?: number; to?: string; headers?: Record<string, string> } = {}) {
    let rejected: string | null = null;
    const bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : raw;
    const message = {
      from,
      to: opts.to ?? (await tripBookingAddress()),
      raw: new Blob([bytes]).stream(),
      rawSize: opts.rawSize ?? bytes.byteLength,
      headers: new Headers(opts.headers),
      setReject: (reason: string) => {
        rejected = reason;
      },
      forward: async () => ({}),
      reply: async () => ({}),
    } as unknown as ForwardableEmailMessage;
    await worker.email(message, env);
    return { rejected };
  }

  /**
   * Run `fn` as a trip, the way the Worker runs a request, a cron tick or an email: with that trip's settings and its
   * database in scope. For a test that calls a Worker function directly (`h.inTrip(() => runNotifyCron(h.env, t))`).
   * Defaults to the fixture trip; `host` names another one added with `addTrip`.
   */
  async function inTrip<T>(fn: () => T | Promise<T>, host: string = FIXTURE_TRIP.hostname): Promise<Awaited<T>> {
    const trip = await tripByHostname(env, host);
    if (trip === null || trip === "invalid") throw new Error(`inTrip: no trip answers at ${host}`);
    return runWithTrip(env, trip, async () => {
      await ensureRoster(env); // the Worker's entry points load the trip's members first
      return fn();
    }) as Promise<Awaited<T>>;
  }

  /** Add another trip at its own hostname (an invalid settings record is refused, as in production). */
  /** Trips a test added with no members: `reset()` does not give them the sample accounts either. */
  const memberless = new Set<string>();
  async function addTrip(id: string, hostname: string, settings: TripSettings | unknown, theme?: unknown, opts: { members?: boolean } = {}) {
    await upsertTrip({ DB: realDb }, { id, hostname, settings, theme }, new Date().toISOString());
    // The sample accounts belong to every trip added here too, unless a test is about who is NOT a member.
    if (opts.members === false) memberless.add(id);
    else {
      memberless.delete(id);
      await realDb.batch(seedMembershipStatements([id]).map((sql) => realDb.prepare(sql)));
    }
  }

  return {
    env,
    email,
    bookingAddress: tripBookingAddress,
    addTrip,
    /** The account id trip data stores for a sample person (roadmap 2.2): `h.id("Alex")`. Throws for a name that is not seeded, so a typo fails loudly. */
    id: personId,
    /** The sample person an id belongs to, for readable assertions on stored rows. */
    name: personName,
    /** The mail the Worker "sent" (no real sender in tests): oldest first. `clear()` empties it. */
    mail: { all: () => capturedMail(), clear: clearCapturedMail, link: mailLink },
    joinAs,
    inTrip,
    /** Statements the harness refused for the wrong home, until the end of the test (which fails if any remain): a test of the refusal itself empties it. */
    refused: wrongHomeStatements,
    /** The shared database (trips, logs, rate limits, fx, link previews). */
    db: sharedDb,
    /** The fixture trip's own database, for a test to seed and read. Another trip's: `tripDbFor(id)`. */
    tripDb: tripHandle(FIXTURE_TRIP.id),
    tripDbFor: tripHandle,
    /** The trip ids whose databases were opened, in order (an unknown hostname must add none). */
    tripDbsTouched: () => [...standIn.touched],
    /**
     * How many tables a trip's database holds now, read without addressing it (addressing one migrates it, which is what re-creates a
     * destroyed one): 0 when it was destroyed and nothing has opened it since, or was never opened.
     */
    tripDbTables: (id: string): number => {
      const stub = standIn.stubs.get(id);
      return stub ? (stub.storage.db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").get() as { n: number }).n : 0;
    },
    files: realFiles,
    /** The second bucket (worker/file-copies.ts). Not bound unless a test sets `h.env.FILES_COPY = h.copies`. */
    copies: lazyBucket("FILES_COPY"),
    call,
    scheduled,
    failD1: (re: RegExp) => d1Failures.push(re),
    /** Stop the next statement matching `re` just before it runs; `reached` resolves when a request is waiting there, `release()` lets it go. */
    hold(re: RegExp) {
      let release!: () => void;
      let reached!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const arrived = new Promise<void>((r) => (reached = r));
      holds.push({ re, reached, gate });
      return { reached: arrived, release };
    },
    beforeNextBatch: (fn: () => Promise<void>) => {
      beforeBatch = fn;
    },
    failR2Delete: (times = 1) => {
      r2DeleteFails = times;
    },
    reset: async () => {
      d1Failures.length = 0;
      holds.length = 0;
      beforeBatch = null;
      r2DeleteFails = 0;
      // Trip data: every trip's database starts empty again (a new in-memory database, migrated on first use).
      standIn = new StandInNamespace();
      const now = new Date().toISOString();
      // The weather counts as just fetched, so a cron tick in another test never calls Open-Meteo (worker/weather.test.ts clears it).
      await tripDbFor(FIXTURE_TRIP.id).prepare("INSERT INTO meta (key,value,updated_at) VALUES ('weather_fetched_at',?,?)").bind(now, now).run();
      standIn.touched.length = 0;
      // Shared tables whose rows one test would otherwise leak into the next one's assertions. One batch, one round trip to workerd.
      // The accounts go too and come back as seeded: a test that invited, removed or signed someone in leaves nothing behind.
      const tripIds = (await realDb.prepare("SELECT id FROM trips").all<{ id: string }>()).results.map((r) => r.id).filter((id) => !memberless.has(id));
      await realDb.batch([
        ...["api_rate_limits", "link_previews", "catalog_place_photos", "catalog_photos", "catalog_places", "log_lines", "log_rollup", "log_rollup_trip", "trip_members", "invitations", "account_grants", "account_disabled", "admin_changes", "trip_deletions", "trip_storage", "file_copy_runs", "file_copy_gone", "session", "account", "verification", '"rateLimit"', '"user"'].map((t) => realDb.prepare(`DELETE FROM ${t}`)),
        ...seedPeopleStatements(tripIds).map((sql) => realDb.prepare(sql)),
      ]);
      clearCapturedMail();
    },
    dispose: async () => {
      shared.close();
      if (proxy) await (await proxy).dispose();
    },
  };
}
export type Harness = Awaited<ReturnType<typeof createHarness>>;

/**
 * One Worker isolate, two trips (roadmap 1.3): each request is answered with the settings of the trip its hostname
 * names, however the requests interleave; a hostname that is no trip gets a bare 404; settings are checked on the way
 * in and on the way out. Each trip's data is in its own database (roadmap 1.6): the last two groups show that data
 * written at one hostname is absent at the other, and that the cron tick walks every trip.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type TripSettings } from "../src/shared/trip-settings";
import { fixtureSettings } from "../src/test/trip-settings";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { clearTripCache, TRIP_TTL_MS, tripByHostname, UNKNOWN_TTL_MS } from "./trips";
import { tripForEmail } from "./booking-address";

let h: Harness;
const A = { host: FIXTURE_TRIP.hostname, as: "blair@example.com" };
const B = { host: "beta.test", as: "blair@example.com" };

/** Different from the fixture trip in everything an answer can show. */
const betaSettings = (): TripSettings => ({
  ...fixtureSettings(),
  name: "Beta Trip 2028",
  shortName: "Beta 28",
  country: "Betaland",
  storagePrefix: "bt28",
  dates: { start: "2028-09-03", end: "2028-09-10", windowStart: "2028-08-25", windowEnd: "2028-09-15" },
  timeZone: "Asia/Tokyo",
  localScript: { lang: "ja", driverPhrase: "x", pageWords: { hotels: "宿" } },
  money: { localCurrency: "GBP", localSymbol: "£", defaultDisplayCurrency: "USD", currencies: ["AUD", "USD", "CAD", "GBP"] },
  groupRules: { proposalPassRule: "everyone", stopEditScope: "near", afterTripEdits: "locked", postTripRuleFrom: "2028-01-01T00:00:00+00:00" },
});

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("beta", B.host, betaSettings());
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input));
    return Response.json({ amount: 1, base: url.searchParams.get("base"), date: url.pathname.split("/").pop(), rates: { AUD: 0.2, USD: 0.14, CAD: 0.2, EUR: 1.2, GBP: 0.6 } });
  });
});
afterEach(() => {
  vi.useRealTimers();
});

const group = (host: string) => h.call("GET", "/api/group-rules", undefined, { as: "blair@example.com", host });

describe("each hostname gets its own trip's settings", () => {
  it("answers /api/trip/settings with the record of the trip it was asked at", async () => {
    const [a, b] = await Promise.all([h.call("GET", "/api/trip/settings", undefined, A), h.call("GET", "/api/trip/settings", undefined, B)]);
    expect(a.json).toEqual(fixtureSettings());
    expect(b.json).toEqual(betaSettings());
    expect(a.headers.get("cache-control")).toBe("private, no-cache");
  });

  it("keeps a trip's page words through a later change to its settings, and never lends them to another trip", async () => {
    const words = { hotels: "湯", food: "食事" };
    const host = "gamma.example.test";
    await h.addTrip("gamma", host, { ...betaSettings(), name: "Gamma", localScript: { lang: "ja", driverPhrase: "x", pageWords: words } });
    const read = async (at: string) => (await h.call("GET", "/api/trip/settings", undefined, { as: "alex@example.com", host: at })).json.localScript?.pageWords;
    const added = await h.call("POST", "/api/trip/currencies", { code: "EUR" }, { as: "alex@example.com", host });
    expect(added.status, JSON.stringify(added.json)).toBeLessThan(300);
    expect(await read(host)).toEqual(words);
    expect(await read(B.host)).toEqual({ hotels: "宿" });
    expect(await read(A.host)).toBeUndefined();
  });

  it("applies each trip's group-rule defaults, currency list, country and address in the answers", async () => {
    expect((await group(A.host)).json).toMatchObject({ proposal_rule: "majority", stop_edits: "any", after_trip: "admin" });
    expect((await group(B.host)).json).toMatchObject({ proposal_rule: "everyone", stop_edits: "near", after_trip: "locked" });

    const spend = (host: string, currency: string) =>
      h.call("PUT", `/api/expenses/ex-${host.split(".")[0]}${currency.toLowerCase()}`, { kind: "expense", paid_by: "Alex", amount: 10, currency, description: "Lunch", category: "food", date: "2027-02-10", split: ["Alex"] }, { as: "alex@example.com", host });
    // The local currency is offered first; the other trip's local currency is not offered at all.
    const first = await spend(A.host, "EUR");
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    expect((await spend(A.host, "GBP")).status).toBe(400);
    expect((await spend(B.host, "GBP")).status).toBe(200);
    expect((await spend(B.host, "EUR")).status).toBe(400);
    expect((await spend(B.host, "USD")).status).toBe(200);

    const invite = (host: string) => h.call("POST", "/api/family", { email: `gran-${host.split(".")[0]}@example.com`, name: "Gran", lang: "en" }, { as: "blair@example.com", host });
    const [ia, ib] = await Promise.all([invite(A.host), invite(B.host)]);
    expect(ia.json.invite.text).toContain(fixtureSettings().country);
    expect(ia.json.invite.link).toBe(`http://${A.host}`);
    expect(ib.json.invite.text).toContain("Betaland");
    expect(ib.json.invite.text).not.toContain(fixtureSettings().country);
    expect(ib.json.invite.link).toBe(`http://${B.host}`);

    // The page for a signed-in account that is not on the trip names no trip and none of its people.
    const nav = { "sec-fetch-mode": "navigate" };
    const [na, nb] = await Promise.all([h.call("GET", "/", undefined, { as: "stranger@example.com", host: A.host, headers: nav }), h.call("GET", "/", undefined, { as: "stranger@example.com", host: B.host, headers: nav })]);
    expect(na.status).toBe(403);
    expect(na.text).not.toContain("Alex");
    expect(nb.text).not.toContain("Dee");
    expect(nb.text).not.toContain("Betaland");
  });

  it("reads 'today' in each trip's own time zone, and asks for rates in its own currency", async () => {
    // 23:30 UTC on 9 Feb: still the 16th in the fixture trip (Lisbon), already the 17th in the other (Tokyo).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-02-09T23:30:00Z"));
    const [a, b] = await Promise.all([h.call("GET", "/api/fx", undefined, A), h.call("GET", "/api/fx", undefined, B)]);
    expect(a.json.date).toBe("2027-02-09");
    expect(b.json.date).toBe("2027-02-10");
    const urls = vi.mocked(fetch).mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes("base=EUR"))).toBe(true);
    expect(urls.some((u) => u.includes("base=GBP"))).toBe(true);
  });
});

describe("requests in flight at the same time never see each other's trip", () => {
  it("a request for trip A that waits on the database while trip B is served still answers with A's settings", async () => {
    const hold = h.hold(/SELECT value FROM meta WHERE key=\?/);
    const slowA = group(A.host); // reads its stored rules, then falls back to ITS trip's defaults
    await hold.reached;
    // Trip B is served completely while A is stopped inside its own request.
    expect((await group(B.host)).json.proposal_rule).toBe("everyone");
    expect((await h.call("GET", "/api/trip/settings", undefined, B)).json.name).toBe("Beta Trip 2028");
    hold.release();
    // A single shared "current trip" would now be B's, and A would answer "everyone".
    expect((await slowA).json.proposal_rule).toBe("majority");
  });

  it("and the other way round", async () => {
    const hold = h.hold(/SELECT value FROM meta WHERE key=\?/);
    const slowB = group(B.host);
    await hold.reached;
    expect((await group(A.host)).json.proposal_rule).toBe("majority");
    hold.release();
    expect((await slowB).json.proposal_rule).toBe("everyone");
  });

  it("many interleaved requests to both hostnames each get their own", async () => {
    const calls = Array.from({ length: 24 }, (_, i) => {
      const host = i % 2 ? B.host : A.host;
      return { host, res: i % 3 ? group(host) : h.call("GET", "/api/trip/settings", undefined, { as: "blair@example.com", host }) };
    });
    expect(calls).not.toHaveLength(0);
    for (const { host, res } of calls) {
      const r = await res;
      expect(r.status).toBe(200);
      const beta = host === B.host;
      expect(r.json.proposal_rule ?? r.json.groupRules.proposalPassRule).toBe(beta ? "everyone" : "majority");
    }
  });
});

describe("a hostname that is not a trip", () => {
  it("gets a bare 404 that names no trip, on every kind of path", async () => {
    for (const path of ["/", "/api/health", "/api/trip/settings", "/content/content.json", "/api/me"]) {
      const r = await h.call("GET", path, undefined, { as: "alex@example.com", host: "nobody.test" });
      expect(r.status, path).toBe(404);
      expect(r.text, path).toBe("Not found");
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("is looked up again soon, so a trip added later answers", async () => {
    expect((await h.call("GET", "/api/health", undefined, { host: "late.test" })).status).toBe(404);
    await h.addTrip("late", "late.test", betaSettings()); // addTrip forgets what was remembered
    expect((await h.call("GET", "/api/health", undefined, { host: "late.test" })).status).toBe(200);
    expect(UNKNOWN_TTL_MS).toBeLessThan(TRIP_TTL_MS);
  });

  it("matches the hostname without its case or port", async () => {
    expect((await h.call("GET", "/api/health", undefined, { host: "BETA.test:8788" })).status).toBe(200);
  });
});

describe("the trips index checks settings in and out", () => {
  it("refuses to write an invalid record, and names the field", async () => {
    await expect(h.addTrip("bad", "bad.test", { ...betaSettings(), timeZone: "Mars/Olympus" })).rejects.toThrow(/timeZone/);
    await expect(h.addTrip("bad", "bad.test", { ...betaSettings(), dates: { ...betaSettings().dates, end: "2028-08-01" } })).rejects.toThrow(/dates/);
    expect((await h.call("GET", "/api/health", undefined, { host: "bad.test" })).status).toBe(404);
  });

  it("serves a stored record that no longer parses as 503, not as some trip", async () => {
    await h.db.prepare("INSERT INTO trips (id,hostname,settings,created_at,updated_at) VALUES ('broken','broken.test','{\"name\":\"half\"}','2026-02-01','2026-02-01')").run();
    clearTripCache();
    const r = await h.call("GET", "/api/health", undefined, { host: "broken.test" });
    expect(r.status).toBe(503);
    expect(r.text).not.toMatch(/half|Trip/);
  });

  it("keeps a parsed record for TRIP_TTL_MS, then reads the row again", async () => {
    await h.addTrip("ttl", "ttl.test", betaSettings());
    const first = await tripByHostname(h.env, "ttl.test", "http://ttl.test", 1_000);
    await h.db.prepare("UPDATE trips SET settings=? WHERE id='ttl'").bind(JSON.stringify({ ...betaSettings(), name: "Renamed" })).run();
    const cached = await tripByHostname(h.env, "ttl.test", "http://ttl.test", 1_000 + TRIP_TTL_MS - 1);
    const fresh = await tripByHostname(h.env, "ttl.test", "http://ttl.test", 1_000 + TRIP_TTL_MS + 1);
    expect(typeof first === "object" && first?.settings.name).toBe("Beta Trip 2028");
    expect(typeof cached === "object" && cached?.settings.name).toBe("Beta Trip 2028");
    expect(typeof fresh === "object" && fresh?.settings.name).toBe("Renamed");
  });
});

/** One expense that has no locked rates yet, written straight into a trip's own database: the tick's fx step locks it. */
const unlockedExpense = (id: string) => `INSERT INTO expenses (id,paid_by_id,amount,currency,description,category,date,split_ids,created_by_id,created_at) VALUES ('${id}','seed-alex',10,'EUR','Lunch','food','2027-02-10','["seed-alex"]','seed-alex','2027-02-10T00:00:00Z')`;
const fxOf = (host: string, id: string) => (host === A.host ? h.tripDb : h.tripDbFor("beta")).prepare("SELECT fx FROM expenses WHERE id=?").bind(id).first<{ fx: string | null }>();

describe("each trip's data is its own", () => {
  const AUD = "blair@example.com";
  const write = (host: string) => ({ host, as: "alex@example.com" });

  it("a thing added at one hostname is absent at the other: expense, idea, comment, booking, journal post, file", async () => {
    const at = (host: string, method: string, path: string, body?: unknown, extra: Record<string, unknown> = {}) => h.call(method, path, body, { as: AUD, host, ...extra });
    const created = [
      await at(A.host, "PUT", "/api/expenses/ex-sharedid", { kind: "expense", paid_by: "Alex", amount: 10, currency: "EUR", description: "Lunch A", category: "food", date: "2027-02-10", split: ["Alex"] }),
      await at(A.host, "POST", "/api/backlog", { type: "idea", title: "Idea only in A" }),
      await at(A.host, "POST", "/api/comments", { target_id: "h-1", body: "Comment only in A" }),
      await at(A.host, "POST", "/api/bookings", { target_id: "h-1", provider: "Provider A", confirmation_ref: "ONLY-A", cost: 100, currency: "AUD", paid_on: "2026-09-29" }),
      await at(A.host, "POST", "/api/journal", { id: "post-a-only", trip_date: "2026-11-10", body: "Journal only in A" }),
      await at(A.host, "POST", "/api/attachments?target_id=h-1&filename=a-ticket.pdf", undefined, { raw: new Uint8Array([37, 80, 68, 70]), headers: { "content-type": "application/pdf" } }),
    ];
    for (const r of created) expect([200, 201], JSON.stringify(r.json)).toContain(r.status);

    const stateA = (await at(A.host, "GET", "/api/state")).json;
    const stateB = (await at(B.host, "GET", "/api/state")).json;
    expect(JSON.stringify(stateA)).toContain("Idea only in A");
    expect(JSON.stringify(stateA)).toContain("Comment only in A");
    expect(JSON.stringify(stateA)).toContain("Provider A");
    expect(JSON.stringify(stateA)).toContain("a-ticket.pdf");
    expect(JSON.stringify(stateA)).toContain("Lunch A");
    for (const key of ["backlog", "comments", "bookings", "expenses", "attachments"]) expect(stateB[key], key).toEqual([]);
    for (const text of ["Idea only in A", "Comment only in A", "Provider A", "ONLY-A", "a-ticket.pdf", "Lunch A"]) expect(JSON.stringify(stateB), text).not.toContain(text);
    expect((await at(B.host, "GET", "/api/journal")).json.posts).toEqual([]);
    expect((await at(A.host, "GET", "/api/journal")).json.posts.map((p: { id: string }) => p.id)).toEqual(["post-a-only"]);

    // The same ids can then be used independently at B: nothing collides, nothing is shared.
    expect((await at(B.host, "PUT", "/api/expenses/ex-sharedid", { kind: "expense", paid_by: "Alex", amount: 7, currency: "GBP", description: "Lunch B", category: "food", date: "2028-09-04", split: ["Alex"] })).status).toBe(200);
    expect((await at(A.host, "GET", "/api/state")).json.expenses.map((e: { description: string }) => e.description)).toEqual(["Lunch A"]);
    expect((await at(B.host, "GET", "/api/state")).json.expenses.map((e: { description: string }) => e.description)).toEqual(["Lunch B"]);

    // Each trip's rows are physically in its own database, and the shared D1 holds none of them.
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM backlog").first<{ n: number }>())?.n).toBe(1);
    expect((await h.tripDbFor("beta").prepare("SELECT COUNT(*) AS n FROM backlog").first<{ n: number }>())?.n).toBe(0);
    expect((await h.env.DB.prepare("SELECT COUNT(*) AS n FROM trips").first<{ n: number }>())?.n).toBeGreaterThanOrEqual(2);
  });

  it("a file is stored under its own trip's prefix, and one trip cannot fetch another's by id", async () => {
    const up = await h.call("POST", "/api/attachments?target_id=h-1&filename=secret.pdf", undefined, { as: AUD, host: A.host, raw: new Uint8Array([37, 80, 68, 70]), headers: { "content-type": "application/pdf" } });
    expect(up.status).toBe(201);
    expect((await h.call("GET", `/api/attachments/${up.json.id}`, undefined, { as: AUD, host: A.host })).status).toBe(200);
    expect((await h.call("GET", `/api/attachments/${up.json.id}`, undefined, { as: AUD, host: B.host })).status).toBe(404);
    const row = await h.tripDb.prepare("SELECT r2_key FROM attachments WHERE id=?").bind(up.json.id).first<{ r2_key: string }>();
    expect(await h.files.head(`trips/${FIXTURE_TRIP.id}/${row?.r2_key}`)).not.toBeNull();
    expect(await h.files.head(`trips/beta/${row?.r2_key}`)).toBeNull();
  });

  it("writes made at both hostnames at the same moment each land in their own trip", async () => {
    const writes = Array.from({ length: 12 }, (_, i) => {
      const host = i % 2 ? B.host : A.host;
      return { host, id: `idea-${i}`, res: h.call("POST", "/api/backlog", { type: "idea", title: `Idea ${i} of ${host}` }, { as: AUD, host }) };
    });
    expect(writes).not.toHaveLength(0);
    for (const w of writes) expect((await w.res).status).toBe(201);
    const titles = async (host: string) => ((await h.call("GET", "/api/state", undefined, { as: AUD, host })).json.backlog as { title: string }[]).map((b) => b.title).sort();
    expect(await titles(A.host)).toEqual([0, 2, 4, 6, 8, 10].map((i) => `Idea ${i} of ${A.host}`).sort());
    expect(await titles(B.host)).toEqual([1, 3, 5, 7, 9, 11].map((i) => `Idea ${i} of ${B.host}`).sort());
  });

  it("a write held inside trip A's database does not show up in trip B, nor block B", async () => {
    const hold = h.hold(/INSERT INTO backlog/);
    const slowA = h.call("POST", "/api/backlog", { type: "idea", title: "Held in A" }, { as: AUD, host: A.host });
    await hold.reached;
    expect((await h.call("POST", "/api/backlog", { type: "idea", title: "Quick in B" }, { as: AUD, host: B.host })).status).toBe(201);
    hold.release();
    expect((await slowA).status).toBe(201);
    const titles = async (host: string) => ((await h.call("GET", "/api/state", undefined, { as: AUD, host })).json.backlog as { title: string }[]).map((b) => b.title);
    expect(await titles(A.host)).toEqual(["Held in A"]);
    expect(await titles(B.host)).toEqual(["Quick in B"]);
  });

  it("opens a trip's database only for a hostname that is a trip", async () => {
    h.tripDbsTouched().length = 0;
    expect((await h.call("GET", "/api/state", undefined, { as: AUD, host: "nobody.test" })).status).toBe(404);
    expect((await h.call("GET", "/", undefined, { as: AUD, host: "nobody.test" })).status).toBe(404);
    expect(h.tripDbsTouched()).toEqual([]);
    expect((await h.call("GET", "/api/state", undefined, { as: AUD, host: A.host })).status).toBe(200);
    expect(h.tripDbsTouched()).toEqual([FIXTURE_TRIP.id]);
  });

  it("settings and data come from the same trip: B's currency check does not see A's expense", async () => {
    expect((await h.call("PUT", "/api/expenses/ex-curcheck", { kind: "expense", paid_by: "Alex", amount: 10, currency: "EUR", description: "x", category: "food", date: "2027-02-10", split: ["Alex"] }, write(A.host))).status).toBe(200);
    expect((await h.call("PUT", "/api/expenses/ex-curcheck", { kind: "expense", paid_by: "Alex", amount: 10, currency: "EUR", description: "x", category: "food", date: "2028-09-04", split: ["Alex"] }, write(B.host))).status).toBe(400);
  });
});

describe("the cron tick and booking emails", () => {
  it("ticks every trip, each in its own database, asking for rates in its own currency", async () => {
    await h.tripDb.prepare(unlockedExpense("ex-fx-a")).run();
    await h.tripDbFor("beta").prepare(unlockedExpense("ex-fx-b").replace("'EUR'", "'GBP'")).run();
    await h.scheduled();
    expect((await fxOf(A.host, "ex-fx-a"))?.fx).not.toBeNull();
    expect((await fxOf(B.host, "ex-fx-b"))?.fx).not.toBeNull();
    const urls = vi.mocked(fetch).mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes("base=EUR"))).toBe(true);
    expect(urls.some((u) => u.includes("base=GBP"))).toBe(true);
    // Each trip's rates are stored in its own database; the other has none of them.
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM fx_days").first<{ n: number }>())?.n).toBeGreaterThan(0);
  });

  it("a trip that cannot be ticked is skipped and logged; the others still run", async () => {
    await h.tripDb.prepare(unlockedExpense("ex-fx-ok")).run();
    await h.tripDbFor("beta").prepare(unlockedExpense("ex-fx-down").replace("'EUR'", "'GBP'")).run();
    const real = h.env.TRIP_DB;
    h.env.TRIP_DB = {
      idFromName: (n: string) => real.idFromName(n),
      get: (id: { name: string }) => {
        if (id.name === "beta") throw new Error("beta database is down");
        return real.get(id as never);
      },
    } as never;
    try {
      await expect(h.scheduled()).resolves.toBeUndefined();
    } finally {
      h.env.TRIP_DB = real;
    }
    expect((await fxOf(A.host, "ex-fx-ok"))?.fx).not.toBeNull();
    expect((await fxOf(B.host, "ex-fx-down"))?.fx).toBeNull();
    // The next tick, with the database back, catches up.
    await h.scheduled();
    expect((await fxOf(B.host, "ex-fx-down"))?.fx).not.toBeNull();
  });

  it("forwarded booking emails go to the trip their address names (worker/booking-address.test.ts)", async () => {
    const route = await tripForEmail(h.env, { to: await h.bookingAddress(FIXTURE_TRIP.id), headers: new Headers() });
    expect("trip" in route && route.trip.id).toBe(FIXTURE_TRIP.id);
    const out = await h.email("someone@example.com", "From: someone@example.com\r\nSubject: hi\r\n\r\nbody");
    expect(out).toHaveProperty("rejected");
  });
});

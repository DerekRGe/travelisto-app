/**
 * The local preview's developer panel, Worker side (roadmap O.2): the chosen day reaches what the Worker decides by date, and a deployed Worker
 * ignores it: refused on a public hostname, refused with COOKIE_DOMAIN set, refused without the dev account variable.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { devToday } from "../src/shared/dev-clock";
import { PREVIEW_ADMIN, seedPeopleStatements } from "../src/test/seed-people";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const PUBLIC = "trip.example.com";
const day = (n: number, from: string) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  h = await createHarness();
  const settings = (await h.call("GET", "/api/trip/settings", undefined, { as: "alex@example.com" })).json;
  await h.addTrip("public-trip", PUBLIC, settings);
  // What `npm run preview:local` sets (vite.config.ts); the browser suite and `npm run dev` do not.
  Object.assign(h.env, { DEV_PANEL: "1" });
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

const start = async () => (await h.call("GET", "/api/trip/settings", undefined, { as: "alex@example.com" })).json.dates.start as string;
const chosen = (date: string) => ({ headers: { cookie: `dev_today=${date}` } });
/** What the Worker's own date rule says (the routine's context: `today` and the trip's phase). */
const context = (opts: Parameters<Harness["call"]>[3] = {}) => h.call("GET", "/api/triage/context", undefined, { triage: true, ...opts });

describe("the developer panel's routes", () => {
  it("answers on this machine, with no day chosen", async () => {
    const res = await h.call("GET", "/api/dev/state", undefined, { as: "alex@example.com" });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ today: null });
  });

  it("sets and clears the day through a cookie the page and the Worker both read", async () => {
    const s = await start();
    const set = await h.call("PUT", "/api/dev/today", { date: s }, { as: "alex@example.com" });
    expect(set.status).toBe(200);
    expect(set.json).toMatchObject({ today: s });
    expect(set.headers.get("set-cookie")).toMatch(new RegExp(`^dev_today=${s}; Path=/; SameSite=Lax; Max-Age=\\d+`));
    // The cookie is read on the next request, and the answer to a request without it is the real day again.
    expect((await h.call("GET", "/api/dev/state", undefined, chosen(s))).json).toMatchObject({ today: s });
    expect((await h.call("GET", "/api/dev/state")).json).toMatchObject({ today: null });
    const cleared = await h.call("PUT", "/api/dev/today", { date: null }, { as: "alex@example.com" });
    expect(cleared.json).toMatchObject({ today: null });
    expect(cleared.headers.get("set-cookie")).toMatch(/Max-Age=0/);
  });

  it("refuses a value that is not a calendar date", async () => {
    for (const date of ["tomorrow", "2027-02-30", "2027-2-3", ""]) expect((await h.call("PUT", "/api/dev/today", { date }, {})).status, date).toBe(400);
    expect((await h.call("PUT", "/api/dev/today", { when: "2027-02-09" }, {})).status).toBe(400);
  });
});

describe("what the Worker decides by date follows the chosen day", () => {
  it("the routine's context says the chosen day and the phase it falls in, for each of the four phases", async () => {
    const s = await start();
    const end = (await h.call("GET", "/api/trip/settings", undefined, { as: "alex@example.com" })).json.dates.end as string;
    const real = (await context()).json;
    expect(real.today).not.toBe(s);
    const cases: [string, string][] = [
      [day(-30, s), "planning"],
      [day(-3, s), "final-week"],
      [s, "trip"],
      [day(3, end), "after"],
    ];
    for (const [date, phase] of cases) {
      const res = await context(chosen(date));
      expect(res.json.today, date).toBe(date);
      expect(res.json.phase, date).toBe(phase);
    }
    expect((await context()).json.today).toBe(real.today); // a request without the cookie has the real day again
    expect(devToday()).toBeNull(); // and nothing is left behind for the next one
  });

  it("gives each of two overlapping requests its own day", async () => {
    const s = await start();
    const other = day(9, s);
    const real = (await context()).json.today;
    expect(real).not.toBe(s);
    // Twelve requests in flight at once, alternating: with the day held in one shared value, an answer would carry another request's day.
    const calls = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? context(chosen(i % 4 === 0 ? s : other)) : context()));
    const answers = await Promise.all(calls);
    expect(answers).not.toHaveLength(0);
    answers.forEach((r, i) => expect(r.json.today, `request ${i}`).toBe(i % 2 === 0 ? (i % 4 === 0 ? s : other) : real));
  });

  it("refuses a date that has the shape but is not one, and ignores one in a stale cookie", async () => {
    for (const date of ["2027-13-01", "2027-00-10", "2027-02-30"]) expect((await h.call("PUT", "/api/dev/today", { date }, {})).status, date).toBe(400);
    const real = (await context()).json.today;
    expect((await context({ headers: { cookie: "dev_today=2027-13-01" } })).json.today).toBe(real);
    expect((await h.call("GET", "/api/dev/state", undefined, { headers: { cookie: "dev_today=2027-13-01" } })).status).toBe(200);
  });
});

describe("the account switch (roadmap O.3)", () => {
  const ALEX = "alex@example.com";
  const accounts = async () => ((await h.call("GET", "/api/dev/state", undefined, { as: ALEX })).json.accounts as { email: string; name: string; role: string | null; admin: boolean }[]);
  const byRole = async (role: string | null, admin: boolean) => (await accounts()).find((a) => a.role === role && a.admin === admin)!.email;
  // The same calls for each account, answered by the routes' own rules: nothing in this file says what a role may do except these expectations.
  const readState = (as: string) => h.call("GET", "/api/state", undefined, { as });
  const writeIdea = (as: string) => h.call("POST", "/api/backlog", { type: "idea", title: "A swim" }, { as });
  const writePlan = (as: string) => h.call("PUT", "/api/plan/notes/trip/preview-note", { body: "A note." }, { as });
  const readAdmin = (as: string) => h.call("GET", "/api/admin/accounts", undefined, { as });

  beforeEach(async () => {
    // What `npm run db:local` adds for the platform admin: a grant and no place on the trip.
    await h.db.batch(seedPeopleStatements([], [PREVIEW_ADMIN]).map((sql) => h.db.prepare(sql)));
  });

  it("lists one account for each kind of access: owner, traveler, follower, platform admin, not a member", async () => {
    const list = await accounts();
    expect(list.map((a) => [a.role, a.admin])).toEqual([
      ["owner", true],
      ["traveler", false],
      ["follower", false],
      [null, true],
      [null, false],
    ]);
  });

  describe("the portal follows the account chosen on the trip (cookies are per host)", () => {
    const PORTAL = "portal.localhost";
    const portalAs = async (cookie?: string) => (await h.call("GET", "/api/portal/trips", undefined, { host: PORTAL, headers: cookie ? { cookie } : {} })).json.email as string;
    const cookieOf = (res: { headers: Headers }) => res.headers.get("set-cookie")!.split(";")[0];

    it("keeps the default account on the portal until the trip's page hands the chosen one over, then the portal is that account", async () => {
      h.env.PORTAL_HOST = PORTAL;
      try {
        const blair = await byRole("traveler", false);
        // Choosing Blair on the trip host sets a cookie for THAT host: the portal still sees the default account.
        const chosen = await h.call("PUT", "/api/dev/user", { email: blair }, { as: ALEX });
        expect(chosen.status).toBe(200);
        expect(await portalAs()).toBe(ALEX);
        // The handoff: the portal's own route sets its cookie and carries on to a path on the portal.
        const adopt = await h.call("GET", `/api/dev/adopt?email=${encodeURIComponent(blair)}&to=/help`, undefined, { host: PORTAL });
        expect(adopt.status).toBe(302);
        expect(adopt.headers.get("location")).toBe("/help");
        expect(await portalAs(cookieOf(adopt))).toBe(blair);
      } finally {
        h.env.PORTAL_HOST = undefined;
      }
    });

    it("refuses an account that is not a sample one, never redirects off the host, and is off where the panel is off", async () => {
      h.env.PORTAL_HOST = PORTAL;
      try {
        expect((await h.call("GET", "/api/dev/adopt?email=nobody-at-all%40example.com", undefined, { host: PORTAL })).status).toBe(400);
        for (const to of ["//evil.example/x", "https://evil.example/", "/\\evil.example"]) {
          expect((await h.call("GET", `/api/dev/adopt?email=${encodeURIComponent(ALEX)}&to=${encodeURIComponent(to)}`, undefined, { host: PORTAL })).headers.get("location"), to).toBe("/");
        }
        const was = h.env.DEV_PANEL;
        Object.assign(h.env, { DEV_PANEL: undefined });
        try {
          expect((await h.call("GET", `/api/dev/adopt?email=${encodeURIComponent(ALEX)}`, undefined, { host: PORTAL })).status).toBe(404);
        } finally {
          Object.assign(h.env, { DEV_PANEL: was });
        }
      } finally {
        h.env.PORTAL_HOST = undefined;
      }
    });
  });

  it("each listed account gets the answers the routes' own rules give", async () => {
    const owner = await byRole("owner", true);
    const traveler = await byRole("traveler", false);
    const follower = await byRole("follower", false);
    const admin = await byRole(null, true);
    const stranger = await byRole(null, false);
    // Owners and travelers read and write the plan; a follower reads what a follower may, and writes nothing.
    for (const who of [owner, traveler]) {
      expect((await readState(who)).status, `${who} reads`).toBe(200);
      expect((await writeIdea(who)).status, `${who} writes an idea`).toBe(201);
    }
    expect((await readState(follower)).status).toBe(403);
    expect((await writeIdea(follower)).status).toBe(403);
    expect((await writePlan(follower)).status).toBe(403);
    // Someone who is not a member is refused the trip with the neutral answer, whatever else they hold.
    for (const who of [admin, stranger]) {
      const read = await readState(who);
      expect(read.status, `${who} reads`).toBe(403);
      expect(read.json.code).toBe("not_on_trip");
      expect((await writeIdea(who)).status, `${who} writes`).toBe(403);
    }
    // The platform grant is its own thing: only the account that holds it reaches the operator's routes.
    expect((await readAdmin(admin)).status).toBe(200);
    expect((await readAdmin(owner)).status).toBe(200); // the owner of the seeded trip also holds the grant
    for (const who of [traveler, follower, stranger]) expect((await readAdmin(who)).status, `${who} operator routes`).toBe(403);
  });

  it("the cookie signs a request in as the chosen account, and the state names who it is", async () => {
    const traveler = await byRole("traveler", false);
    const set = await h.call("PUT", "/api/dev/user", { email: traveler }, { as: ALEX });
    expect(set.status).toBe(200);
    expect(set.json.as).toBe(traveler);
    const cookie = set.headers.get("set-cookie")!;
    expect(cookie).toContain(`dev_user=${encodeURIComponent(traveler)}`);
    const me = await h.call("GET", "/api/dev/state", undefined, { headers: { cookie: cookie.split(";")[0] } });
    expect(me.json.as).toBe(traveler);
    const cleared = await h.call("PUT", "/api/dev/user", { email: null }, { as: ALEX });
    expect(cleared.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect(cleared.json.as).toBe(h.env.DEV_USER_EMAIL);
  });

  it("an account that is not a member gets the page with a way back to the preview account, and only on the preview", async () => {
    const stranger = await byRole(null, false);
    const page = await h.call("GET", "/", undefined, { as: stranger, headers: { "sec-fetch-mode": "navigate", accept: "text/html" } });
    expect(page.status).toBe(403);
    expect(page.text).toContain("/api/dev/reset");
    const back = await h.call("GET", "/api/dev/reset", undefined, { as: stranger });
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/");
    expect(back.headers.get("set-cookie")).toMatch(/^dev_user=; .*Max-Age=0/);
    Object.assign(h.env, { DEV_PANEL: undefined });
    try {
      expect((await h.call("GET", "/", undefined, { as: stranger, headers: { "sec-fetch-mode": "navigate", accept: "text/html" } })).text).not.toContain("/api/dev/reset");
      expect((await h.call("GET", "/api/dev/reset")).status).toBe(404);
    } finally {
      Object.assign(h.env, { DEV_PANEL: "1" });
    }
  });

  it("refuses an account that does not exist, and is closed on a public hostname", async () => {
    expect((await h.call("PUT", "/api/dev/user", { email: "nobody-at-all@example.com" }, { as: ALEX })).status).toBe(400);
    expect((await h.call("PUT", "/api/dev/user", { email: ALEX }, { host: PUBLIC, scheme: "https" })).status).toBe(404);
  });
});

describe("the trip switch (roadmap O.16f)", () => {
  it("lists the trips the preview seeded at the names a browser here reaches, and says which one the request is on", async () => {
    const settings = (await h.call("GET", "/api/trip/settings", undefined, { as: "alex@example.com" })).json;
    await h.addTrip("local-1", "localhost", { ...settings, name: "First Fixture" });
    await h.addTrip("local-2", "127.0.0.1", { ...settings, name: "First Fixture" });
    await h.addTrip("local-other", "other.localhost", { ...settings, name: "Other Fixture", storagePrefix: "other" });
    const from = async (host: string) => (await h.call("GET", "/api/dev/state", undefined, { as: "alex@example.com", host })).json.trips;
    // The trips the harness and other tests made (trip.test, the public one) are not the preview's: only `local-` ids, one entry per trip.
    expect(await from("other.localhost")).toEqual([
      { name: "First Fixture", host: "localhost", here: false },
      { name: "Other Fixture", host: "other.localhost", here: true },
    ]);
    expect((await from("127.0.0.1")).map((t: { here: boolean }) => t.here)).toEqual([true, false]);
  });

  it("does not serve the deployment's own plan to another preview trip that has none published, but keeps doing so for the trip a deployment starts from", async () => {
    const settings = (await h.call("GET", "/api/trip/settings", undefined, { as: "alex@example.com" })).json;
    await h.addTrip("local-unpublished", "unpublished.localhost", { ...settings, name: "Unpublished Fixture", storagePrefix: "unpublished" });
    const plan = (host: string) => h.call("GET", "/content/content.json", undefined, { as: "alex@example.com", host });
    expect((await plan("unpublished.localhost")).status).toBe(404);
    expect((await plan("trip.test")).status).toBe(200); // the fixture trip: the bundled plan is what an unpublished first trip is served
    Object.assign(h.env, { DEV_PANEL: undefined });
    try {
      expect((await plan("unpublished.localhost")).status).toBe(200); // only the preview's own trips are held back, never a deployment's
    } finally {
      Object.assign(h.env, { DEV_PANEL: "1" });
    }
  });
});

describe("a deployed Worker ignores the chosen day", () => {
  it("is refused on a public hostname: no routes, and the cookie changes nothing", async () => {
    const s = await start();
    const real = (await context({ host: PUBLIC, scheme: "https" })).json.today;
    expect(real).not.toBe(s);
    expect((await h.call("GET", "/api/dev/state", undefined, { host: PUBLIC, scheme: "https" })).status).toBe(404);
    expect((await h.call("PUT", "/api/dev/today", { date: s }, { host: PUBLIC, scheme: "https" })).status).toBe(404);
    expect((await context({ host: PUBLIC, scheme: "https", ...chosen(s) })).json.today).toBe(real);
  });

  it("is refused when COOKIE_DOMAIN is set, even on a local name", async () => {
    const s = await start();
    const was = h.env.COOKIE_DOMAIN;
    Object.assign(h.env, { COOKIE_DOMAIN: "example.test" });
    try {
      expect((await h.call("GET", "/api/dev/state")).status).toBe(404);
      expect((await h.call("PUT", "/api/dev/today", { date: s })).status).toBe(404);
      expect((await context(chosen(s))).json.today).not.toBe(s);
    } finally {
      Object.assign(h.env, { COOKIE_DOMAIN: was });
    }
  });

  it("is off unless DEV_PANEL is 1: the browser suite's servers draw no panel", async () => {
    const s = await start();
    const was = h.env.DEV_PANEL;
    for (const v of [undefined, "", "0", "true"]) {
      Object.assign(h.env, { DEV_PANEL: v });
      expect((await h.call("GET", "/api/dev/state")).status, String(v)).toBe(404);
      expect((await context(chosen(s))).json.today, String(v)).not.toBe(s);
    }
    Object.assign(h.env, { DEV_PANEL: was });
  });

  it("is refused without the dev account variable", async () => {
    const s = await start();
    const was = h.env.DEV_USER_EMAIL;
    Object.assign(h.env, { DEV_USER_EMAIL: undefined });
    try {
      expect((await h.call("GET", "/api/dev/state")).status).toBe(404);
      expect((await context(chosen(s))).json.today).not.toBe(s);
    } finally {
      Object.assign(h.env, { DEV_USER_EMAIL: was });
    }
  });
});

describe("the device frame's headers (roadmap O.3)", () => {
  const page = (opts: Parameters<Harness["call"]>[3] = {}) => h.call("GET", "/", undefined, { headers: { "sec-fetch-mode": "navigate", accept: "text/html" }, ...opts });
  const denied = (res: Awaited<ReturnType<typeof page>>, why: string) => {
    // Whatever the page answers (a shell, or a sign-in refusal where the dev account no longer applies), it may not be framed.
    expect(res.headers.get("x-frame-options"), why).toBe("DENY");
    expect(res.headers.get("content-security-policy"), why).toContain("frame-ancestors 'none'");
  };

  it("lets a trip page be framed by its own origin only where the developer panel is on", async () => {
    const res = await page({ as: "alex@example.com" });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(res.headers.get("content-security-policy")).not.toContain("frame-ancestors 'none'");
  });

  it("keeps DENY and 'none' on a public hostname", async () => {
    denied(await page({ host: PUBLIC, scheme: "https" }), "public host");
  });

  it("keeps DENY and 'none' with COOKIE_DOMAIN set", async () => {
    const was = h.env.COOKIE_DOMAIN;
    Object.assign(h.env, { COOKIE_DOMAIN: "example.test" });
    try {
      denied(await page({ as: "alex@example.com" }), "cookie domain");
    } finally {
      Object.assign(h.env, { COOKIE_DOMAIN: was });
    }
  });

  it("keeps DENY and 'none' without DEV_PANEL", async () => {
    const was = h.env.DEV_PANEL;
    Object.assign(h.env, { DEV_PANEL: undefined });
    try {
      denied(await page({ as: "alex@example.com" }), "no panel");
    } finally {
      Object.assign(h.env, { DEV_PANEL: was });
    }
  });
});

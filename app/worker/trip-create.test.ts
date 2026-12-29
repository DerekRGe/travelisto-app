/**
 * Making a trip from the portal (roadmap 4.1): POST /api/portal/trips, the address check, the retry of an address that was not
 * attached, and what the new trip is: owned, themed, with its own database and an empty published plan of its own.
 * The signed-in person is picked with the dev header (worker/dev.ts); every trip made here answers at `<label>.test`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GALLERY } from "../src/shared/theme-presets";
import { readTripSettings } from "../scripts/content-root";
import { createHarness, type Harness } from "./test-harness";
import { hostnameAttacher, useHostnameAttacher } from "./trip-address";
import { INVITEES_KEY, SETUP_KEY } from "./trip-create";
import { PROFILE_KEY } from "../src/shared/trip-profile";
import { clearTripCache } from "./trips";

const PORTAL = "travelisto.test";
let h: Harness;
const ALEX = { as: "alex@example.com", host: PORTAL }; // platform admin, holds trips.create
const BLAIR = { as: "blair@example.com", host: PORTAL }; // traveler of the fixture trip, no grants

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  await h.db.prepare("DELETE FROM trips WHERE id<>'fixture'").run(); // the trips an earlier test made (their members and invitations go with them)
  clearTripCache();
  h.env.PORTAL_HOST = PORTAL;
});
afterEach(() => {
  h.env.PORTAL_HOST = undefined;
  useHostnameAttacher(null);
});

const form = (over: Record<string, unknown> = {}) => ({
  name: "Ridge Walk",
  shortName: "Ridge",
  address: "ridge-walk",
  where: { country: "Portugal", places: ["Lisbon", "Porto"] },
  when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" },
  timeZone: "Europe/Lisbon",
  currency: "EUR",
  languages: ["en"],
  people: [{ email: "dana@example.com", name: "Dana", role: "traveler" }],
  pace: "balanced",
  budget: "moderate",
  notes: "We like quiet mornings.",
  theme: GALLERY[0].id,
  ...over,
});
const create = (body: unknown, who: { as: string; host: string } = ALEX) => h.call("POST", "/api/portal/trips", body, who);
const row = (id: string) => h.db.prepare("SELECT id, hostname, status, created_by, address_note, theme, theme_id, settings FROM trips WHERE id=?").bind(id).first<Record<string, string | null>>();
const meta = async (id: string, key: string) => (await h.tripDbFor(id).prepare("SELECT value FROM meta WHERE key=?").bind(key).first<{ value: string }>())?.value ?? null;

describe("POST /api/portal/trips", () => {
  it("makes the trip: an index row, its owner, its look, its answers in its own database, its invitations, and the address answers", async () => {
    const r = await create(form());
    expect(r.status, r.text).toBe(201);
    expect(r.json).toMatchObject({ hostname: "ridge-walk.test", url: "http://ridge-walk.test/", status: "live", existing: false, invited: [{ name: "Dana", role: "traveler", emailed: true }], notInvited: [] });
    const id = r.json.id as string;
    expect(id).toMatch(/^trip-[0-9a-f]{12}$/);

    // The index row: live, made by Alex, in the chosen look, with settings from the form and nothing from any other trip.
    const t = (await row(id))!;
    expect(t).toMatchObject({ hostname: "ridge-walk.test", status: "live", created_by: "seed-alex", address_note: null, theme_id: GALLERY[0].id });
    expect(JSON.parse(t.theme!)).toMatchObject({ headingFont: GALLERY[0].theme.headingFont, hero: GALLERY[0].theme.hero });
    const settings = JSON.parse(t.settings!);
    expect(settings).toMatchObject({ name: "Ridge Walk", shortName: "Ridge", country: "Portugal", storagePrefix: "ridgewalk", timeZone: "Europe/Lisbon", money: { localCurrency: "EUR", localSymbol: "€" }, languages: ["en"], weatherCities: [] });
    expect(settings.dates).toEqual({ start: "2027-05-01", end: "2027-05-10", windowStart: "2027-04-17", windowEnd: "2027-05-24" });
    expect(JSON.stringify(settings)).not.toContain(readTripSettings().name);

    // The creator is its owner; the invitee waits as an invitation and was emailed a link on the NEW address.
    const owner = await h.db.prepare("SELECT user_id, role FROM trip_members WHERE trip_id=?").bind(id).all();
    expect(owner.results).toEqual([{ user_id: "seed-alex", role: "owner" }]);
    const invites = await h.db.prepare("SELECT email, role, display_name, invited_by FROM invitations WHERE trip_id=?").bind(id).all();
    expect(invites.results).toEqual([{ email: "dana@example.com", role: "traveler", display_name: "Dana", invited_by: "seed-alex" }]);
    const mail = h.mail.all().filter((m) => m.to === "dana@example.com");
    expect(mail).toHaveLength(1);
    expect(mail[0].text).toMatch(/http:\/\/ridge-walk\.test\/invite\/[\w-]{43}/);
    expect(mail[0].text).toContain("Ridge Walk");

    // The setup answers are in the new trip's database and nowhere else; the addresses are not kept once the people are invited.
    const answers = JSON.parse((await meta(id, SETUP_KEY))!);
    expect(answers).toMatchObject({ version: 1, name: "Ridge Walk", where: { country: "Portugal", places: ["Lisbon", "Porto"] }, when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" }, pace: "balanced", budget: "moderate", notes: "We like quiet mornings.", people: [{ name: "Dana", role: "traveler" }] });
    expect(JSON.stringify(answers)).not.toContain("dana@example.com");
    expect(await meta(id, INVITEES_KEY)).toBeNull();
    expect(await meta("fixture", SETUP_KEY)).toBeNull();
  });

  it("keeps the trip's profile in its own database (roadmap 5.5): the four rounds, the dates, the passports by account or invited name", async () => {
    const r = await create(
      form({
        currency: "MXN",
        ownerNationalities: ["PT"],
        people: [{ email: "dana@example.com", name: "Dana", role: "traveler", nationalities: ["ES"] }],
        profile: { interests: { top: ["food", "hiking"] }, essentials: { region: "The north coast", departureCities: ["Lisbon"] }, style: { rooms: "per_couple" }, constraints: { hardNos: ["Night buses"] }, bigChange: { amount: 500, currency: "MXN" } },
      }),
    );
    expect(r.status, r.text).toBe(201);
    const id = r.json.id as string;
    // Any ISO currency (roadmap 4.5): this one has no symbol of the app's own.
    expect(JSON.parse((await row(id))!.settings!).money).toMatchObject({ localCurrency: "MXN", defaultDisplayCurrency: "MXN" });
    const profile = JSON.parse((await meta(id, PROFILE_KEY))!);
    expect(profile).toMatchObject({
      version: 1,
      updatedBy: "seed-alex",
      essentials: { region: "The north coast", departureCities: ["Lisbon"], budget: "moderate" },
      interests: { top: ["food", "hiking"] },
      style: { pace: "balanced", rooms: "per_couple" },
      constraints: { hardNos: ["Night buses"], notes: "We like quiet mornings." },
      dateWindow: { earliest: "2027-05-01", latest: "2027-05-10", fixed: true },
      passports: [
        { person: "seed-alex", nationalities: ["PT"] },
        { person: null, name: "Dana", nationalities: ["ES"] },
      ],
      bigChange: { amount: 500, currency: "MXN" },
    });
    expect(JSON.stringify(profile)).not.toContain("example.com");
    // Its owner reads it on the trip's own address.
    const read = await h.call("GET", "/api/trip/profile", undefined, { as: "alex@example.com", host: "ridge-walk.test" });
    expect(read.json).toMatchObject({ canEdit: true, profile: { interests: { top: ["food", "hiking"] } } });
  });

  it("keeps the links it was given, and takes its files right after from its owner only (roadmap 5.6)", async () => {
    const r = await create(form({ resources: [{ url: "https://video.example.test/playlist?list=abc", note: "Two playlists" }, { url: "https://blog.example.test/route" }] }));
    expect(r.status, r.text).toBe(201);
    const id = r.json.id as string;
    const links = await h.tripDbFor(id).prepare("SELECT kind, url, note, added_by_id FROM resources ORDER BY url").all();
    expect(links.results).toEqual([
      { kind: "link", url: "https://blog.example.test/route", note: null, added_by_id: "seed-alex" },
      { kind: "link", url: "https://video.example.test/playlist?list=abc", note: "Two playlists", added_by_id: "seed-alex" },
    ]);
    const send = (who: { as: string; host: string }, type = "text/csv", tripId = id) =>
      h.call("POST", `/api/portal/trips/${tripId}/resources?filename=plan.csv`, undefined, { ...who, raw: "day,place\n1,Lisbon\n", headers: { "content-type": type } });
    expect((await send(BLAIR)).status).toBe(404); // not an owner of it: the same answer as no trip
    expect((await send(ALEX, "text/csv", "trip-000000000000")).status).toBe(404);
    expect((await send(ALEX, "text/html")).json).toMatchObject({ code: "type" });
    const ok = await send(ALEX);
    expect(ok.status, ok.text).toBe(201);
    expect(ok.json).toMatchObject({ kind: "file", title: "plan.csv", contentType: "text/csv", addedBy: "seed-alex" });
    // On the trip's own address, its owner and the routine see all three.
    const listed = await h.call("GET", "/api/trip/resources", undefined, { as: "alex@example.com", host: "ridge-walk.test" });
    expect(listed.json.resources.map((x: { kind: string }) => x.kind).sort()).toEqual(["file", "link", "link"]);
    const file = await h.call("GET", `/api/trip/resources/${ok.json.id}/file`, undefined, { as: "alex@example.com", host: "ridge-walk.test" });
    expect(file.text).toBe("day,place\n1,Lisbon\n");
    // A bad link refuses the whole form, and names it.
    const bad = await create(form({ address: "ridge-walk-two", resources: [{ url: "javascript:alert(1)" }] }));
    expect(bad.status).toBe(400);
    expect(bad.json.fields).toEqual({ "resources.0.url": "url" });
  });

  it("the new address serves its owner and refuses a non-member; its plan is empty and every page's data route answers", async () => {
    const id = (await create(form())).json.id as string;
    const host = "ridge-walk.test";
    const owner = { as: "alex@example.com", host };
    const shell = await h.call("GET", "/", undefined, owner);
    expect(shell.status).toBe(200);
    // A member of ANOTHER trip, signed in, is refused here (the neutral page says nothing about this trip).
    for (const path of ["/", "/api/state", "/content/content.json", "/api/trip/members"]) expect((await h.call("GET", path, undefined, { as: "blair@example.com", host })).status, path).toBe(403);
    expect((await h.call("GET", "/", undefined, { as: "stranger@example.com", host })).status).toBe(403);
    expect((await h.call("GET", "/api/state", undefined, { as: "nobody-at-all@example.com", host })).status).toBe(401);

    // The empty plan is the trip's own published version 1: never the deployment's copy of another plan.
    const content = await h.call("GET", "/content/content.json", undefined, owner);
    expect(content.status).toBe(200);
    expect(content.json).toMatchObject({ trip: { start: "2027-05-01", end: "2027-05-10" }, days: [], hotels: [], restaurants: [], destinations: [], experiences: [], transport: [], places: [], changesets: [] });
    expect(JSON.stringify(content.json)).not.toMatch(/Lisbon|Sintra|Fixture/);
    expect((await h.call("GET", "/content/pages.json", undefined, owner)).json).toEqual([]);
    const versions = await h.call("GET", "/api/plan/versions", undefined, owner);
    expect(versions.json.versions).toHaveLength(1);
    for (const path of ["/api/me", "/api/state", "/api/plan/private", "/api/trip/settings", "/api/trip/members", "/api/trip/invitations", "/api/weather", "/api/family", "/api/plan/changes", "/api/group-rules"]) {
      const r = await h.call("GET", path, undefined, owner);
      expect(r.status, `${path} ${r.text.slice(0, 120)}`).toBe(200);
    }
    const members = await h.call("GET", "/api/trip/members", undefined, owner);
    expect(members.json.members).toEqual([expect.objectContaining({ name: "Alex", role: "owner" })]);
    // Nothing of the new trip is in the fixture trip's database, and the other way round.
    expect((await h.call("GET", "/api/trip/settings", undefined, owner)).json).toMatchObject({ name: "Ridge Walk" });
    expect((await h.call("GET", "/api/trip/settings", undefined, { as: "alex@example.com", host: "trip.test" })).json.name).toBe(readTripSettings().name);
    expect(id).toBeTruthy();
  });

  it("the portal lists it under the creator's trips in its own look", async () => {
    await create(form());
    const list = await h.call("GET", "/api/portal/trips", undefined, ALEX);
    const card = list.json.trips.find((t: { hostname: string }) => t.hostname === "ridge-walk.test");
    expect(card).toMatchObject({ name: "Ridge Walk", role: "owner", status: "live", url: "http://ridge-walk.test/", dates: { start: "2027-05-01", end: "2027-05-10" } });
    expect(card.look.hero).toBe(GALLERY[0].theme.hero);
    expect((await h.call("GET", "/api/portal/trips", undefined, { ...BLAIR })).json.trips.map((t: { hostname: string }) => t.hostname)).toEqual(["trip.test"]);
  });

  it("starts in the default look when none is chosen, and refuses a look that is not in the gallery", async () => {
    const r = await create(form({ theme: null }));
    expect(r.status).toBe(201);
    expect((await row(r.json.id))!.theme).toBeNull();
    const bad = await create(form({ address: "other-walk", theme: "no-such-look" }));
    expect(bad.status).toBe(400);
    expect(bad.json).toMatchObject({ code: "unknown_theme" });
  });

  it("without the grant: 403, and nothing is written; signed out: 401; on a trip's own address: not found", async () => {
    const before = (await h.db.prepare("SELECT COUNT(*) AS n FROM trips").first<{ n: number }>())!.n;
    expect((await create(form(), BLAIR)).status).toBe(403);
    expect((await h.call("POST", "/api/portal/trips", form(), { as: "nobody-at-all@example.com", host: PORTAL })).status).toBe(401);
    expect((await h.call("POST", "/api/portal/trips", form(), { as: "alex@example.com", host: "trip.test" })).status).toBe(404);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trips").first<{ n: number }>())!.n).toBe(before);
  });

  it("an account granted trips.create can make one (the grant, not the person, is checked); one whose grant was revoked cannot", async () => {
    await h.call("PUT", "/api/admin/accounts/seed-blair/grants", { grant: "trips.create" }, ALEX);
    const r = await create(form({ address: "blair-trip", people: [] }), BLAIR);
    expect(r.status, r.text).toBe(201);
    expect((await h.db.prepare("SELECT user_id, role FROM trip_members WHERE trip_id=?").bind(r.json.id).first())).toEqual({ user_id: "seed-blair", role: "owner" });
    await h.call("DELETE", "/api/admin/accounts/seed-blair/grants?grant=trips.create", undefined, ALEX);
    expect((await create(form({ address: "blair-two" }), BLAIR)).status).toBe(403);
  });

  it("enforces the grant's limit on the trips an account owns, and stops at it", async () => {
    // Alex already owns the fixture trip: a limit of 2 leaves room for exactly one more.
    await h.call("PUT", "/api/admin/accounts/seed-alex/grants", { grant: "trips.create", max_trips: 2 }, ALEX);
    expect((await create(form({ people: [] }))).status).toBe(201);
    const over = await create(form({ address: "second-walk", people: [] }));
    expect(over.status).toBe(403);
    expect(over.json).toMatchObject({ code: "limit_reached" });
    expect((await h.db.prepare("SELECT 1 AS n FROM trips WHERE hostname='second-walk.test'").first())).toBeNull();
    // Raised, it works again.
    await h.call("PUT", "/api/admin/accounts/seed-alex/grants", { grant: "trips.create", max_trips: 3 }, ALEX);
    expect((await create(form({ address: "second-walk", people: [] }))).status).toBe(201);
  });

  it("checks the whole form and names each field; a platform admin is held to the same checks", async () => {
    const bad = await create({ ...form(), name: " ", when: { kind: "dates", start: "2027-05-10", end: "2027-05-01" }, timeZone: "Mars/Base", currency: "xyz", people: [{ email: "nope", name: "D", role: "traveler" }], pace: "fast" });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe("invalid");
    expect(Object.keys(bad.json.fields).sort()).toEqual(["currency", "name", "pace", "people.0.email", "timeZone", "when.end"]);
    expect(bad.json.fields["people.0.email"]).toBe("email");
    expect(bad.json.fields["when.end"]).toBe("end_before_start");
    expect((await create({ ...form(), surprise: 1 })).status).toBe(400); // unknown keys
    expect((await create({ ...form(), people: [{ email: "a@example.com", name: "Ann" }, { email: "A@example.com", name: "Ann" }] })).json.fields).toMatchObject({ "people.1.email": "duplicate", "people.1.name": "duplicate" });
    expect((await h.call("POST", "/api/portal/trips", "not json", { ...ALEX, headers: { "content-type": "application/json" }, raw: "not json" })).status).toBe(400);
    expect((await h.call("POST", "/api/portal/trips", undefined, { ...ALEX, raw: "x" })).status).toBe(415);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trips").first<{ n: number }>())!.n).toBe(1);
  });

  it("when the dates are not known yet, the window is the trip's room and the answers say so", async () => {
    const r = await create(form({ when: { kind: "unsure", windowStart: "2027-09-01", windowEnd: "2027-10-15" }, people: [] }));
    expect(r.status, r.text).toBe(201);
    expect(JSON.parse((await row(r.json.id))!.settings!).dates).toEqual({ start: "2027-09-01", end: "2027-10-15", windowStart: "2027-09-01", windowEnd: "2027-10-15" });
    expect(JSON.parse((await meta(r.json.id, SETUP_KEY))!).when).toEqual({ kind: "unsure", windowStart: "2027-09-01", windowEnd: "2027-10-15" });
  });

  it("refuses a deployment with no domain to put trips under", async () => {
    h.env.PORTAL_HOST = undefined;
    const r = await h.call("POST", "/api/portal/trips", form(), { as: "alex@example.com", host: "trip.test" });
    expect(r.status).toBe(404); // not the portal host
    h.env.PORTAL_HOST = "localhost"; // a portal with no parent domain to share
    expect((await h.call("POST", "/api/portal/trips", form(), { as: "alex@example.com", host: "localhost" })).json).toMatchObject({ code: "no_domain" });
  });
});

describe("the address", () => {
  const check = (label: string, who = ALEX) => h.call("GET", `/api/portal/trips/address/${encodeURIComponent(label)}`, undefined, who);

  it("says free, taken, reserved or invalid, and a taken one reveals nothing about the trip that holds it", async () => {
    expect((await check("ridge-walk")).json).toEqual({ status: "free", hostname: "ridge-walk.test" });
    expect((await check("trip")).json).toEqual({ status: "taken" }); // the fixture trip's own address
    expect((await check("travelisto")).json).toEqual({ status: "reserved" }); // the portal's own label
    for (const label of ["www", "api", "auth", "mail", "admin", "bookings", "booking"]) expect((await check(label)).json, label).toEqual({ status: "reserved" });
    for (const [label, problem] of [["ab", "too_short"], ["x".repeat(41), "too_long"], ["bad_label", "characters"], ["-lead", "hyphen_edge"], ["trail-", "hyphen_edge"], ["a--b", "double_hyphen"], ["xn--mango", "double_hyphen"], ["UP per", "characters"]] as const) {
      expect((await check(label)).json, label).toEqual({ status: "invalid", problem });
    }
    expect((await check("Ridge-Walk")).json.status).toBe("free"); // typed in capitals: read in lower case
    const taken = await check("trip");
    expect(taken.text).not.toContain(readTripSettings().name);
    expect(taken.text).not.toMatch(/fixture|alex/i);
  });

  it("names the labels the deployment's own settings use as reserved, whatever they are called", async () => {
    Object.assign(h.env, { APP_URL: "https://engine.test", HELP_URL: "https://howto.test/", SIGN_IN_FROM: "Travelisto <a@postbox.test>", BOOKINGS_EMAIL: "bookings@inbound.test" });
    try {
      for (const label of ["engine", "howto", "postbox", "inbound"]) expect((await check(label)).json, label).toEqual({ status: "reserved" });
    } finally {
      Object.assign(h.env, { APP_URL: undefined, HELP_URL: "https://signin.example.test/", SIGN_IN_FROM: undefined, BOOKINGS_EMAIL: undefined });
    }
  });

  it("is for accounts that may create trips, only on the portal host, and is rate limited", async () => {
    expect((await check("ridge-walk", BLAIR)).status).toBe(403);
    expect((await h.call("GET", "/api/portal/trips/address/ridge-walk", undefined, { as: "nobody-at-all@example.com", host: PORTAL })).status).toBe(401);
    expect((await h.call("GET", "/api/portal/trips/address/ridge-walk", undefined, { as: "alex@example.com", host: "trip.test" })).status).toBe(404);
    for (let i = 0; i < 60; i++) expect((await check("ridge-walk")).status).toBe(200);
    const capped = await check("ridge-walk");
    expect(capped.status).toBe(429);
    expect(capped.headers.get("retry-after")).toBe("60");
  });

  it("refuses a reserved, taken or invalid address when creating, and writes nothing", async () => {
    for (const [address, code] of [["www", "address_reserved"], ["trip", "address_taken"], ["no", "invalid"], ["bad_one", "invalid"]] as const) {
      const r = await create(form({ address }));
      expect(r.status, address).toBe(address === "no" || address === "bad_one" ? 400 : 409);
      expect(r.json.code, address).toBe(code);
      expect(r.json.fields.address, address).toBeTruthy();
    }
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trips").first<{ n: number }>())!.n).toBe(1);
    expect(h.mail.all()).toEqual([]);
  });

  it("another account cannot take an address a trip already holds, and the first creator's trip is not touched", async () => {
    await h.call("PUT", "/api/admin/accounts/seed-blair/grants", { grant: "trips.create" }, ALEX);
    const first = await create(form({ people: [] }));
    const second = await create(form({ people: [] }), BLAIR);
    expect(second.status).toBe(409);
    expect(second.json.code).toBe("address_taken");
    expect(second.text).not.toContain(first.json.id);
    expect((await h.db.prepare("SELECT created_by FROM trips WHERE hostname='ridge-walk.test'").first())).toEqual({ created_by: "seed-alex" });
  });
});

describe("what fails along the way", () => {
  it("an invitation that cannot be made does not undo the trip, and the response says who was not invited", async () => {
    h.failD1(/INSERT INTO invitations/);
    const r = await create(form({ people: [{ email: "dana@example.com", name: "Dana", role: "traveler" }, { email: "alex@example.com", name: "Alexa", role: "follower" }, { email: "eve@example.com", name: "Eve", role: "follower" }] }));
    expect(r.status, r.text).toBe(201);
    expect(r.json.status).toBe("live");
    expect(r.json.invited).toEqual([expect.objectContaining({ name: "Eve", role: "follower" })]);
    expect(r.json.notInvited).toEqual([
      { name: "Dana", reason: "failed" },
      { name: "Alexa", reason: "already_member" },
    ]);
    expect((await h.call("GET", "/api/state", undefined, { as: "alex@example.com", host: "ridge-walk.test" })).status).toBe(200);
    expect(h.mail.all().map((m) => m.to)).toEqual(["eve@example.com"]);
  });

  it("invitations keep their usual limits: a person already invited three times this hour is reported, not forced", async () => {
    const people = [{ email: "same@example.com", name: "Sam", role: "follower" }];
    for (let i = 0; i < 3; i++) expect((await h.call("POST", "/api/trip/invitations", { email: "same@example.com", role: "follower", name: `S${i}` }, { as: "alex@example.com", host: "trip.test" })).status).toBe(200);
    const r = await create(form({ people }));
    expect(r.status).toBe(201);
    expect(r.json.notInvited).toEqual([{ name: "Sam", reason: "rate_limited" }]);
  });

  it("a failure in the trip's own database, its first plan or the index leaves no trip behind", async () => {
    const count = async () => (await h.db.prepare("SELECT COUNT(*) AS n FROM trips").first<{ n: number }>())!.n;
    h.failD1(/INSERT INTO meta/);
    const a = await create(form());
    expect(a).toMatchObject({ status: 500, json: { code: "failed", step: "database" } });
    const files = h.env.FILES;
    h.env.FILES = undefined;
    const b = await create(form());
    h.env.FILES = files;
    expect(b).toMatchObject({ status: 500, json: { code: "failed", step: "plan" } });
    h.failD1(/INSERT INTO trip_members/);
    const c = await create(form());
    expect(c.status).toBe(500);
    expect(c.json).toMatchObject({ code: "failed", step: "index" });
    expect(await count()).toBe(1); // the fixture trip only: no row, no member, no invitation
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trip_members WHERE trip_id<>'fixture'").first<{ n: number }>())!.n).toBe(0);
    expect(h.mail.all()).toEqual([]);
    // The same address is free again: a retry by the client works.
    expect((await create(form())).status).toBe(201);
  });
});

describe("an address that cannot be attached yet", () => {
  const refusing = { attach: async () => ({ error: "unavailable" as const }) };
  const working = { attach: async () => ({ ok: true as const }) };

  it("leaves the trip owned and listed as pending, sends no invitations, and a retry by the owner completes it", async () => {
    useHostnameAttacher(refusing);
    const r = await create(form());
    expect(r.status, r.text).toBe(201);
    expect(r.json).toMatchObject({ status: "pending_address", invited: [], notInvited: [] });
    const id = r.json.id as string;
    expect(await row(id)).toMatchObject({ status: "pending_address", address_note: "unavailable" });
    expect(h.mail.all()).toEqual([]); // nobody is told about an address that does not work yet
    expect(await meta(id, INVITEES_KEY)).toContain("dana@example.com"); // waiting, in the trip's own database

    const listed = (await h.call("GET", "/api/portal/trips", undefined, ALEX)).json.trips.find((t: { id: string }) => t.id === id);
    expect(listed).toMatchObject({ role: "owner", status: "pending_address", name: "Ridge Walk" });

    // Still refused: stays pending. Not the owner: not found. Owner, working attacher: live, and the people are invited.
    expect((await h.call("POST", `/api/portal/trips/${id}/address`, {}, ALEX)).json.status).toBe("pending_address");
    expect((await h.call("POST", `/api/portal/trips/${id}/address`, {}, BLAIR)).status).toBe(404);
    useHostnameAttacher(working);
    const done = await h.call("POST", `/api/portal/trips/${id}/address`, {}, ALEX);
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ status: "live", invited: [{ name: "Dana", role: "traveler", emailed: true }], notInvited: [] });
    expect(await row(id)).toMatchObject({ status: "live", address_note: null });
    expect(await meta(id, INVITEES_KEY)).toBeNull();
    expect(h.mail.all().map((m) => m.to)).toEqual(["dana@example.com"]);
    expect((await h.call("GET", "/api/portal/trips", undefined, ALEX)).json.trips.find((t: { id: string }) => t.id === id).status).toBe("live");
    // A second retry changes nothing and invites nobody again.
    expect((await h.call("POST", `/api/portal/trips/${id}/address`, {}, ALEX)).json).toMatchObject({ status: "live", invited: [] });
    expect(h.mail.all()).toHaveLength(1);
  });

  it("a second POST of the same address by the same account while it is pending is the same trip, not a second one", async () => {
    useHostnameAttacher(refusing);
    const first = await create(form());
    const again = await create(form());
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ id: first.json.id, existing: true, status: "pending_address" });
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trips WHERE hostname='ridge-walk.test'").first<{ n: number }>())!.n).toBe(1);
    // The retry of the form finishes the job once the address can be attached.
    useHostnameAttacher(working);
    const done = await create(form());
    expect(done.json).toMatchObject({ id: first.json.id, existing: true, status: "live", invited: [{ name: "Dana" }] });
    expect(h.mail.all()).toHaveLength(1);
  });

  it("a hostname off this machine is only confirmed, never attached: with nothing answering it, the trip stays pending", async () => {
    expect(await hostnameAttacher(h.env).attach("ridge-walk.test")).toEqual({ ok: true });
    expect(await hostnameAttacher(h.env).attach("ridge-walk.example.org")).toEqual({ error: "not_configured" });
  });
});

describe("the first outline (roadmap 5.7)", () => {
  const refusing = { attach: async () => ({ error: "unavailable" as const }) };
  const working = { attach: async () => ({ ok: true as const }) };
  let nudges = 0;
  const waker = { idFromName: (n: string) => n, get: () => ({ nudge: async () => void nudges++ }) };
  beforeEach(() => {
    nudges = 0;
    Object.assign(h.env, { ROUTINE_FIRE_URL: "https://routine.test/fire", ROUTINE_FIRE_TOKEN: "t", ROUTINE_WAKER: waker });
  });
  afterEach(() => Object.assign(h.env, { ROUTINE_FIRE_URL: undefined, ROUTINE_FIRE_TOKEN: undefined, ROUTINE_WAKER: undefined }));

  it("a trip that goes live is marked as having work and wakes the routine once; one still waiting for its address does neither", async () => {
    useHostnameAttacher(refusing);
    const id = (await create(form())).json.id as string;
    expect(await meta(id, "triage_dirty_at")).toBeNull();
    expect(nudges).toBe(0);

    useHostnameAttacher(working);
    expect((await h.call("POST", `/api/portal/trips/${id}/address`, {}, ALEX)).json.status).toBe("live");
    expect(await meta(id, "triage_dirty_at")).not.toBeNull(); // the timer and the waker now see it as waiting work
    expect(nudges).toBe(1);

    // Asking again about a live trip's address is not new work.
    await h.call("POST", `/api/portal/trips/${id}/address`, {}, ALEX);
    expect(nudges).toBe(1);
  });

  it("a trip whose address works at once is woken for in the same request", async () => {
    useHostnameAttacher(working);
    const r = await create(form());
    expect(r.json.status).toBe("live");
    expect(await meta(r.json.id as string, "triage_dirty_at")).not.toBeNull();
    expect(nudges).toBe(1);
  });
});

describe("a client retry", () => {
  it("of a finished request answers the same trip, invites nobody twice and makes no second row", async () => {
    const first = await create(form());
    const again = await create(form());
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ id: first.json.id, existing: true, status: "live", invited: [], notInvited: [] });
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trips WHERE hostname='ridge-walk.test'").first<{ n: number }>())!.n).toBe(1);
    expect(h.mail.all().filter((m) => m.to === "dana@example.com")).toHaveLength(1);
  });

  it("two at once make one trip", async () => {
    const [a, b] = await Promise.all([create(form({ people: [] })), create(form({ people: [] }))]);
    expect([a.status, b.status].sort()).toEqual(expect.arrayContaining([201]));
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trips WHERE hostname='ridge-walk.test'").first<{ n: number }>())!.n).toBe(1);
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM trip_members WHERE trip_id IN (SELECT id FROM trips WHERE hostname='ridge-walk.test')").first<{ n: number }>())!.n).toBe(1);
  });
});

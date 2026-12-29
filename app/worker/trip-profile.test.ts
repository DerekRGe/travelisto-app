/** The trip's profile (roadmap 5.5, worker/trip-profile.ts): who reads it, who changes it, the checks, the audit row, and a trip without one. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PROFILE_KEY } from "../src/shared/trip-profile";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" }; // owner
const BLAIR = { as: "blair@example.com" }; // traveler
const MUM = { as: "mum@example.com" }; // follower

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM meta WHERE key=?").bind(PROFILE_KEY).run();
  await h.tripDb.prepare("DELETE FROM change_events WHERE entity='profile'").run();
});

const answers = {
  essentials: { region: "The north coast", budget: "comfortable", departureCities: ["Lisbon"], driving: "shared" },
  interests: { top: ["food", "hiking"], extra: "Old lighthouses" },
  style: { pace: "relaxed", bases: "few", lodging: "modest", gettingAround: "drive", rooms: "per_couple" },
  constraints: { mobility: "easy", food: ["No shellfish"], mustDos: ["A boat trip"], hardNos: ["Night buses"] },
  dateWindow: { earliest: "2027-05-01", latest: "2027-05-10", fixed: true },
  passports: [{ person: "seed-alex", nationalities: ["PT"] }],
  bigChange: { amount: 400, currency: "EUR" },
};
const put = (body: unknown, who = ALEX) => h.call("PUT", "/api/trip/profile", body, who);

describe("/api/trip/profile", () => {
  it("a trip made before 5.5 has none: owners and travelers read null, and nothing fails", async () => {
    const r = await h.call("GET", "/api/trip/profile", undefined, BLAIR);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ profile: null, canEdit: false, sources_looked_at: null });
    expect((await h.call("GET", "/api/trip/profile", undefined, ALEX)).json).toEqual({ profile: null, canEdit: true, sources_looked_at: null });
  });

  it("an owner saves it whole; travelers read it; who and when are recorded, and the change is audited", async () => {
    const r = await put(answers);
    expect(r.status, r.text).toBe(200);
    expect(r.json.profile).toMatchObject({ version: 1, updatedBy: h.id("Alex"), interests: { top: ["food", "hiking"] }, style: { pace: "relaxed", note: null }, passports: [{ person: "seed-alex", name: null, nationalities: ["PT"] }] });
    const read = await h.call("GET", "/api/trip/profile", undefined, BLAIR);
    expect(read.json.profile).toEqual(r.json.profile);
    expect(read.json.canEdit).toBe(false);

    await put({ ...answers, interests: { top: ["art"] } });
    const audit = (await h.tripDb.prepare("SELECT user_id, action, before FROM change_events WHERE entity='profile' ORDER BY id").all<Record<string, string | null>>()).results;
    expect(audit.map((a) => a.action)).toEqual(["create", "change"]);
    expect(audit[0]).toMatchObject({ user_id: h.id("Alex"), before: null });
    expect(JSON.parse(audit[1].before!)).toMatchObject({ interests: { top: ["food", "hiking"] } });
  });

  it("a later edit keeps what is stored: an answer a condition no longer asks for is not dropped (5.11 review fix)", async () => {
    const note = { ...answers, constraints: { ...answers.constraints, mobility: "any", mobilityNote: "Left knee" } };
    const r = await put(note);
    expect(r.status, r.text).toBe(200);
    expect(r.json.profile).toMatchObject({ constraints: { mobility: "any", mobilityNote: "Left knee" } });
    const edited = await put({ ...note, interests: { top: ["art"] } });
    expect(edited.json.profile).toMatchObject({ constraints: { mobilityNote: "Left knee" } });
    const tours = await put({ ...answers, style: { ...answers.style, gettingAround: "tours" } });
    expect(tours.json.profile).toMatchObject({ essentials: { driving: "shared" }, style: { gettingAround: "tours", rooms: "per_couple" } });
  });

  it("only an owner may change it; a follower cannot read it", async () => {
    expect((await put(answers, BLAIR)).status).toBe(403);
    expect((await h.call("GET", "/api/trip/profile", undefined, MUM)).status).toBe(403);
    expect((await put(answers, MUM)).status).toBe(403);
    expect(await h.tripDb.prepare("SELECT 1 FROM meta WHERE key=?").bind(PROFILE_KEY).first()).toBeNull();
  });

  it("checks the answers with the shared schema and names each field; nothing is written", async () => {
    const r = await put({ ...answers, interests: { top: ["food", "art", "hiking", "markets"] }, passports: [{ person: "seed-alex", nationalities: ["Portugal"] }] });
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ code: "invalid", fields: { "interests.top": "too_many", "passports.0.nationalities.0": "country" } });
    expect((await put({ ...answers, passports: [{ person: "seed-alex", nationalities: ["PT"], number: "X1" }] })).status).toBe(400);
    expect((await h.call("PUT", "/api/trip/profile", undefined, { ...ALEX, raw: "not json", headers: { "content-type": "application/json" } })).status).toBe(400);
    expect(await h.tripDb.prepare("SELECT 1 FROM meta WHERE key=?").bind(PROFILE_KEY).first()).toBeNull();
  });

  it("a person held by their invited name gets their account id when they join, by the trip's link or the portal (roadmap 5.6a)", async () => {
    h.env.PORTAL_HOST = "travelisto.test";
    const waiting = [
      { person: null, name: "Dana", nationalities: ["ES"] },
      { person: null, name: "Sam", nationalities: ["FR", "DE"] },
      { person: null, name: "Kai", nationalities: ["JP"] },
    ];
    expect((await put({ ...answers, passports: [{ person: "seed-alex", nationalities: ["PT"] }, ...waiting] })).status).toBe(200);
    const invite = async (email: string, name: string) => {
      const r = await h.call("POST", "/api/trip/invitations", { email, role: "traveler", name }, ALEX);
      expect(r.status, r.text).toBe(200);
      return r.json.link.match(/\/invite\/([\w-]+)/)![1] as string;
    };
    const passports = async () => (await h.call("GET", "/api/trip/profile", undefined, ALEX)).json.profile.passports as { person: string | null; name: string | null }[];

    // By the link in the email: the name is matched whatever its case.
    const token = await invite("dana@example.com", "dana");
    expect((await h.joinAs("dana@example.com", token)).status).toBe(200);
    const dana = "u-dana@example.com";
    // From the portal's list of invitations.
    const sam = "u-sam@example.com";
    await invite("sam@example.com", "Sam");
    await h.db.prepare(`INSERT OR IGNORE INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,'t','t')`).bind(sam, "sam", "sam@example.com").run();
    const id = (await h.call("GET", "/api/portal/invitations", undefined, { as: "sam@example.com" })).json.invitations[0].id;
    expect((await h.call("POST", `/api/portal/invitations/${id}/accept`, {}, { as: "sam@example.com" })).status).toBe(200);

    expect(await passports()).toEqual([
      { person: "seed-alex", name: null, nationalities: ["PT"] },
      { person: dana, name: null, nationalities: ["ES"] },
      { person: sam, name: null, nationalities: ["FR", "DE"] },
      { person: null, name: "Kai", nationalities: ["JP"] }, // not joined yet
    ]);
    // Audited as a change made by the person who joined.
    const audit = (await h.tripDb.prepare("SELECT user_id, action FROM change_events WHERE entity='profile' ORDER BY id").all<Record<string, string>>()).results;
    expect(audit).toEqual([
      { user_id: h.id("Alex"), action: "create" },
      { user_id: dana, action: "change" },
      { user_id: sam, action: "change" },
    ]);

    // Someone joining under a name no passport waits for changes nothing; nor does a trip with no profile.
    expect((await h.joinAs("lee@example.com", await invite("lee@example.com", "Lee"))).status).toBe(200);
    expect(await passports()).toHaveLength(4);
    await h.tripDb.prepare("DELETE FROM meta WHERE key=?").bind(PROFILE_KEY).run();
    expect((await h.joinAs("kai@example.com", await invite("kai@example.com", "Kai"))).status).toBe(200);
    expect(await h.tripDb.prepare("SELECT 1 FROM meta WHERE key=?").bind(PROFILE_KEY).first()).toBeNull();
  });

  // ---------- the sites to search (decided 2026-12-10, src/shared/trip-sources.ts) ----------
  it("an owner keeps the trip's sites to search, in their order; the addresses are stored tidy and travelers read them", async () => {
    const sources = [
      { url: "Example.org/Eat/", label: "The city guide", kinds: ["food"] },
      { url: "http://listings.example.com/whats-on#today" },
    ];
    const r = await put({ ...answers, sources });
    expect(r.status, r.text).toBe(200);
    expect(r.json.profile.sources).toEqual([
      { url: "https://example.org/Eat", label: "The city guide", kinds: ["food"] },
      { url: "https://listings.example.com/whats-on", label: null, kinds: ["food", "things", "shops"] },
    ]);
    const read = await h.call("GET", "/api/trip/profile", undefined, BLAIR);
    expect(read.json).toMatchObject({ canEdit: false, profile: { sources: r.json.profile.sources } });
    // Reordered and one removed: the list is saved as sent.
    const next = await put({ ...answers, sources: [r.json.profile.sources[1]] });
    expect(next.json.profile.sources.map((s: { url: string }) => s.url)).toEqual(["https://listings.example.com/whats-on"]);
  });

  it("a save that does not mention the sites keeps them; only an explicit empty list clears them", async () => {
    // A trip with no sites, saved by an app that knows nothing of them, has none and is still a profile.
    expect((await put(answers)).json.profile.sources).toEqual([]);
    const kept = (await put({ ...answers, sources: [{ url: "example.org/eat", kinds: ["food"] }] })).json.profile.sources;
    await h.tripDb.prepare("DELETE FROM meta WHERE key='discover_dirty_at'").run();
    // An app loaded before the sites existed saves another field: the list is as it was, and is not marked as changed for the routine.
    const older = await put({ ...answers, style: { ...answers.style, pace: "packed" } });
    expect(older.status, older.text).toBe(200);
    expect(older.json.profile).toMatchObject({ style: { pace: "packed" }, sources: kept });
    expect((await h.call("GET", "/api/trip/profile", undefined, BLAIR)).json.profile.sources).toEqual(kept);
    expect(await h.tripDb.prepare("SELECT 1 FROM meta WHERE key='discover_dirty_at'").first()).toBeNull();
    // Clearing the list is said, not implied.
    expect((await put({ ...answers, sources: [] })).json.profile.sources).toEqual([]);
    expect(await h.tripDb.prepare("SELECT 1 FROM meta WHERE key='discover_dirty_at'").first()).not.toBeNull();
  });

  it("only an owner changes the sites: a traveler's and a follower's lists are refused, and nothing is written", async () => {
    await put({ ...answers, sources: [{ url: "example.org" }] });
    expect((await put({ ...answers, sources: [{ url: "elsewhere.example.com" }] }, BLAIR)).status).toBe(403);
    expect((await put({ ...answers, sources: [] }, MUM)).status).toBe(403);
    expect((await h.call("GET", "/api/trip/profile", undefined, MUM)).status).toBe(403);
    expect((await h.call("GET", "/api/trip/profile", undefined, ALEX)).json.profile.sources).toEqual([{ url: "https://example.org", label: null, kinds: ["food", "things", "shops"] }]);
  });

  it("refuses a site that is not a public https address, one given twice, and more than the cap, naming the field", async () => {
    const bad = async (sources: unknown) => {
      const r = await put({ ...answers, sources });
      expect(r.status).toBe(400);
      return r.json.fields;
    };
    expect(await bad([{ url: "ftp://example.org" }])).toEqual({ "sources.0.url": "source_https" });
    expect(await bad([{ url: "https://owner:secret@example.org" }])).toEqual({ "sources.0.url": "source_credentials" });
    expect(await bad([{ url: "example.org" }, { url: "http://127.0.0.1:8787" }])).toEqual({ "sources.1.url": "source_private" });
    expect(await bad([{ url: "http://169.254.169.254/latest" }])).toEqual({ "sources.0.url": "source_private" });
    expect(await bad([{ url: "printer.local" }])).toEqual({ "sources.0.url": "source_private" });
    expect(await bad([{ url: "example.org/a" }, { url: "https://EXAMPLE.org/a/" }])).toEqual({ "sources.1.url": "duplicate" });
    expect(await bad([{ url: "example.org", kinds: [] }])).toEqual({ "sources.0.kinds": "required" });
    expect(await bad(Array.from({ length: 21 }, (_, i) => ({ url: `example.org/${i}` })))).toEqual({ sources: "too_many" });
    expect(await h.tripDb.prepare("SELECT 1 FROM meta WHERE key=?").bind(PROFILE_KEY).first()).toBeNull();
    expect((await put({ ...answers, sources: Array.from({ length: 20 }, (_, i) => ({ url: `example.org/${i}` })) })).status).toBe(200);
  });

  it("a stored profile that can no longer be read is answered as none, not an error", async () => {
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?)").bind(PROFILE_KEY, "not json", "x").run();
    expect((await h.call("GET", "/api/trip/profile", undefined, BLAIR)).json).toEqual({ profile: null, canEdit: false, sources_looked_at: null });
  });

  it("says when a run last looked through the sites to search, or null for never (roadmap O.10g)", async () => {
    expect(((await h.call("GET", "/api/trip/profile", undefined, ALEX)).json as { sources_looked_at: unknown }).sources_looked_at).toBeNull();
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('discover_done_at',?,?)").bind("2026-11-26T10:00:00.000Z", "x").run();
    expect(((await h.call("GET", "/api/trip/profile", undefined, ALEX)).json as { sources_looked_at: unknown }).sources_looked_at).toBe("2026-11-26T10:00:00.000Z");
  });
});

/**
 * The portal (roadmap 2.5, 2.4): the signed-in account's own trips and invitations, the operator's list of trips, the portal page
 * and its delivery, and the invitation page's states. The signed-in person is picked with the dev header (worker/dev.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { GALLERY } from "../src/shared/theme-presets";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" }; // owner of the fixture trip, platform admin, may create trips
const BLAIR = { as: "blair@example.com" }; // traveler, no grants
const STRANGER = { as: "stranger@example.com" }; // on no trip
const OUTSIDER = { as: "outsider@example.com" };
const SOMEONE = { as: "someone@example.com" };
const PORTAL = "travelisto.test";

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset(); // it is asynchronous: without the wait it could still be clearing tables while the test seeded them
  h.env.PORTAL_HOST = PORTAL;
});

const member = (trip: string, user: string, role: string, name: string) =>
  h.env.DB.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at,added_by) VALUES (?,?,?,?,?,NULL)").bind(trip, user, role, name, "2026-01-01T00:00:00.000Z").run();

/** Two more trips, neither with the sample accounts, each in its own look and dates. */
async function threeTrips() {
  const base = readTripSettings();
  await h.addTrip("trip-b", "b.test", { ...base, name: "Beta Journey", shortName: "Beta", storagePrefix: "beta" }, GALLERY[0].theme, { members: false });
  await h.addTrip("trip-c", "c.test", { ...base, name: "Gamma Voyage", shortName: "Gamma", storagePrefix: "gamma" }, undefined, { members: false });
  await member("trip-b", "seed-stranger", "owner", "Stranger");
  await member("trip-b", "seed-someone", "follower", "Someone");
  await member("trip-c", "seed-outsider", "traveler", "Outsider");
}

describe("GET /api/portal/trips", () => {
  it("sends each account its own trips with name, dates, role and the trip's look, and nothing about a trip it is not on (three accounts, three trips)", async () => {
    await threeTrips();
    const names = (r: { json: { trips: { name: string }[] } }) => r.json.trips.map((t) => t.name);
    const alex = await h.call("GET", "/api/portal/trips", undefined, ALEX);
    const stranger = await h.call("GET", "/api/portal/trips", undefined, STRANGER);
    const outsider = await h.call("GET", "/api/portal/trips", undefined, OUTSIDER);
    expect(names(alex)).toEqual([readTripSettings().name]);
    expect(names(stranger)).toEqual(["Beta Journey"]);
    expect(names(outsider)).toEqual(["Gamma Voyage"]);
    // The text of one account's answer never holds another trip's name, address or look.
    expect(alex.text).not.toMatch(/Beta|Gamma|b\.test|c\.test/);
    expect(stranger.text).not.toMatch(/Gamma|c\.test|trip\.test/);
    expect(stranger.text).not.toContain(readTripSettings().name);
    expect(outsider.text).not.toMatch(/Beta|b\.test|trip\.test/);

    const card = stranger.json.trips[0];
    expect(card).toMatchObject({ id: "trip-b", hostname: "b.test", role: "owner", url: "http://b.test/", shortName: "Beta" });
    expect(card.dates).toEqual({ start: readTripSettings().dates.start, end: readTripSettings().dates.end });
    // The look is a small summary in hex, from that trip's own theme: never the theme itself.
    for (const mode of ["light", "dark"]) for (const v of Object.values(card.look[mode])) expect(v).toMatch(/^#[0-9a-f]{6}$/i);
    expect(card.look.hero).toBe(GALLERY[0].theme.hero);
    expect(Object.keys(card.look).sort()).toEqual(["dark", "hero", "light", ...(GALLERY[0].theme.seal ? ["seal"] : [])].sort());
    // A trip with no theme of its own gets the neutral look, still valid.
    expect(outsider.json.trips[0].look.light.tile).toMatch(/^#[0-9a-f]{6}$/i);
    expect(outsider.json.trips[0].look.light).not.toEqual(card.look.light);
  });

  it("carries the account's own email and grants, and answers 401 with no session", async () => {
    const alex = await h.call("GET", "/api/portal/trips", undefined, ALEX);
    expect(alex.json.email).toBe("alex@example.com");
    expect(alex.json.grants.map((g: { grant: string }) => g.grant).sort()).toEqual(["platform.admin", "trips.create"]);
    const blair = await h.call("GET", "/api/portal/trips", undefined, BLAIR);
    expect(blair.json.grants).toEqual([]);
    expect((await h.call("GET", "/api/portal/trips", undefined, { as: "nobody-at-all@example.com" })).status).toBe(401);
  });
});

describe("pending invitations in the portal", () => {
  const invite = (body: Record<string, unknown>) => h.call("POST", "/api/trip/invitations", body, ALEX);

  it("lists only the invitations sent to the signed-in address, with the trip's name and who invited", async () => {
    await invite({ email: "someone@example.com", role: "traveler", name: "Sam" });
    await invite({ email: "outsider@example.com", role: "follower", name: "Olive" });
    const mine = await h.call("GET", "/api/portal/invitations", undefined, SOMEONE);
    expect(mine.status).toBe(200);
    expect(mine.json.invitations).toEqual([expect.objectContaining({ trip_name: readTripSettings().name, role: "traveler", invited_by: "Alex" })]);
    expect(mine.text).not.toContain("Olive");
    expect(mine.text).not.toContain("outsider@example.com");
    expect(Object.keys(mine.json.invitations[0]).sort()).toEqual(["expires_at", "id", "invited_by", "role", "trip_name"]);
    expect((await h.call("GET", "/api/portal/invitations", undefined, STRANGER)).json.invitations).toEqual([]);
    expect((await h.call("GET", "/api/portal/invitations", undefined, { as: "nobody-at-all@example.com" })).status).toBe(401);
  });

  it("accepting from the portal makes the membership, once, only for the address invited, and never an expired or withdrawn one", async () => {
    await invite({ email: "someone@example.com", role: "traveler", name: "Sam" });
    await invite({ email: "stranger@example.com", role: "follower", name: "Stan" });
    const id = (await h.call("GET", "/api/portal/invitations", undefined, SOMEONE)).json.invitations[0].id;
    // Another account cannot accept it, and learns nothing of it.
    const other = await h.call("POST", `/api/portal/invitations/${id}/accept`, {}, STRANGER);
    expect(other.status).toBe(410);
    expect((await h.call("GET", "/api/portal/trips", undefined, STRANGER)).json.trips).toEqual([]);
    expect((await h.call("POST", `/api/portal/invitations/${id}/accept`, {}, { as: "nobody-at-all@example.com" })).status).toBe(401);

    const ok = await h.call("POST", `/api/portal/invitations/${id}/accept`, {}, SOMEONE);
    expect(ok.status, ok.text).toBe(200);
    expect(ok.json).toEqual({ ok: true, role: "traveler", url: "http://trip.test/" });
    const trips = (await h.call("GET", "/api/portal/trips", undefined, SOMEONE)).json.trips;
    expect(trips).toEqual([expect.objectContaining({ id: "fixture", role: "traveler" })]);
    expect((await h.call("GET", "/api/portal/invitations", undefined, SOMEONE)).json.invitations).toEqual([]);
    expect((await h.call("POST", `/api/portal/invitations/${id}/accept`, {}, SOMEONE)).status).toBe(410); // used

    // A withdrawn one: gone from the list, and the id no longer opens the door.
    const stanId = (await h.call("GET", "/api/portal/invitations", undefined, STRANGER)).json.invitations[0].id;
    expect((await h.call("DELETE", `/api/trip/invitations/${stanId}`, undefined, ALEX)).status).toBe(200);
    expect((await h.call("GET", "/api/portal/invitations", undefined, STRANGER)).json.invitations).toEqual([]);
    expect((await h.call("POST", `/api/portal/invitations/${stanId}/accept`, {}, STRANGER)).status).toBe(410);
  });

  it("a name already taken on the trip is reported, not accepted", async () => {
    await invite({ email: "someone@example.com", role: "follower", name: "Sam" });
    const id = (await h.call("GET", "/api/portal/invitations", undefined, SOMEONE)).json.invitations[0].id;
    // Someone else takes the name after the invitation was made.
    await member("fixture", "seed-outsider", "follower", "Sam");
    const r = await h.call("POST", `/api/portal/invitations/${id}/accept`, {}, SOMEONE);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("name_taken");
  });
});

describe("GET /api/admin/trips (the operator's read-only list)", () => {
  it("is for a platform admin or the operator token only", async () => {
    expect((await h.call("GET", "/api/admin/trips", undefined, BLAIR)).status).toBe(403);
    expect((await h.call("GET", "/api/admin/trips", undefined, STRANGER)).status).toBe(403);
    expect((await h.call("GET", "/api/admin/trips", undefined, { as: "nobody-at-all@example.com" })).status).toBe(401);
    expect((await h.call("GET", "/api/admin/trips", undefined, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await h.call("GET", "/api/admin/trips", undefined, { headers: { authorization: "Bearer test-admin-token" } })).status).toBe(200);
    expect((await h.call("GET", "/api/admin/trips", undefined, { ...ALEX, host: PORTAL })).status).toBe(200); // the portal host serves it too
    expect((await h.call("GET", "/api/admin/trips", undefined, { ...BLAIR, host: PORTAL })).status).toBe(403);
  });

  it("lists id, address, name, how many members and the last backup, and changes nothing", async () => {
    await threeTrips();
    const r = await h.call("GET", "/api/admin/trips", undefined, { ...ALEX, host: PORTAL });
    expect(r.json.trips).toEqual([
      expect.objectContaining({ id: "fixture", hostname: "trip.test", name: readTripSettings().name, members: 4, last_backup_at: null }),
      expect.objectContaining({ id: "trip-b", hostname: "b.test", name: "Beta Journey", members: 2, last_backup_at: null, status: "live", address_note: null }),
      expect.objectContaining({ id: "trip-c", hostname: "c.test", name: "Gamma Voyage", members: 1, last_backup_at: null, status: "live", address_note: null }),
    ]);
    expect(Object.keys(r.json.trips[0]).sort()).toEqual(["address_note", "created_at", "hostname", "id", "last_backup_at", "members", "name", "status"]);
    expect(h.tripDbsTouched()).toEqual([]);
  });

  it("the grant routes the admin page uses: grant, refuse the last admin, revoke", async () => {
    const accounts = await h.call("GET", "/api/admin/accounts", undefined, { ...ALEX, host: PORTAL });
    const blair = accounts.json.accounts.find((a: { email: string }) => a.email === "blair@example.com");
    expect(blair).toMatchObject({ trips: 1, grants: [] });
    const put = await h.call("PUT", `/api/admin/accounts/${blair.id}/grants`, { grant: "trips.create", max_trips: 3 }, { ...ALEX, host: PORTAL });
    expect(put.json.grants).toEqual([expect.objectContaining({ grant: "trips.create", max_trips: 3 })]);
    expect((await h.call("GET", "/api/portal/trips", undefined, BLAIR)).json.grants).toEqual([{ grant: "trips.create", max_trips: 3 }]);
    // The last platform admin cannot be revoked: a 409 whose message the page shows.
    const last = await h.call("DELETE", "/api/admin/accounts/seed-alex/grants?grant=platform.admin", undefined, { ...ALEX, host: PORTAL });
    expect(last.status).toBe(409);
    expect(last.json.error).toContain("last platform admin");
    expect((await h.call("DELETE", `/api/admin/accounts/${blair.id}/grants?grant=trips.create`, undefined, { ...ALEX, host: PORTAL })).status).toBe(200);
    // A non-admin cannot reach any of it.
    expect((await h.call("PUT", `/api/admin/accounts/${blair.id}/grants`, { grant: "platform.admin" }, { ...BLAIR, host: PORTAL })).status).toBe(403);
  });
});

describe("the portal page", () => {
  const at = (path: string, who: { as: string }, headers: Record<string, string> = {}) => h.call("GET", path, undefined, { ...who, host: PORTAL, headers });

  it("is the portal app's own shell: a nonce on every tag, the neutral theme, the page's language, no service worker, a policy of its own", async () => {
    const r = await at("/", BLAIR);
    expect(r.status).toBe(200);
    const nonce = /nonce="([^"]+)"/.exec(r.text)![1];
    expect(r.text).not.toContain("__CSP_NONCE__");
    expect(r.text).not.toContain("registerSW");
    expect(r.text).not.toContain("sw.js");
    for (const tag of r.text.match(/<(script|style)\b[^>]*>/g) ?? []) expect(tag, tag).toContain(`nonce="${nonce}"`);
    expect(r.text).toContain("--accent-fill"); // the neutral theme's colours
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain(`script-src 'self' 'nonce-${nonce}'`);
    expect(csp).toContain("worker-src 'none'");
    expect(csp).toContain("script-src-attr 'none'");
    expect(csp).toContain("style-src-attr 'none'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect((await at("/", BLAIR, { "accept-language": "es-MX,es;q=0.9" })).text).toContain('<html lang="es-MX">');
    expect((await at("/?lang=es-MX", BLAIR)).text).toContain('<html lang="es-MX">');
    expect(r.text).toContain('<html lang="en">');
  });

  it("keeps the language chosen on the account (roadmap U.2): the portal opens in it, `?lang=` still wins, and a trip offers it as the person's language", async () => {
    expect((await h.call("PUT", "/api/portal/prefs", { lang: "es-MX" }, { ...BLAIR, host: PORTAL })).json).toEqual({ lang: "es-MX" });
    expect((await at("/", BLAIR)).text).toContain('<html lang="es-MX">');
    expect((await at("/?lang=en", BLAIR)).text).toContain('<html lang="en">');
    expect((await at("/", ALEX)).text).toContain('<html lang="en">'); // someone else's choice is theirs
    expect((await h.call("GET", "/api/me", undefined, BLAIR)).json.lang).toBe("es-MX");
    await h.call("PUT", "/api/me/prefs", { lang: "en" }, BLAIR);
    expect((await h.call("GET", "/api/me", undefined, BLAIR)).json.lang).toBe("en"); // the trip's own choice wins
    expect((await h.call("PUT", "/api/portal/prefs", { lang: "fr" }, { ...BLAIR, host: PORTAL })).status).toBe(400);
    expect((await h.call("PUT", "/api/portal/prefs", { lang: "en" }, { as: "nobody-at-all@example.com", host: PORTAL })).status).toBe(401);
  });

  it("signed out: the language buttons sit beside the brand, the page's language marked and the other a link that keeps `?lang=`", async () => {
    const nobody = { as: "nobody-at-all@example.com" };
    const en = (await at("/", nobody)).text;
    expect(en).toContain('<nav class="langs" aria-label="Language">');
    expect(en).toContain('<span lang="en" aria-current="true" aria-label="English">English</span>');
    expect(en).toMatch(/<a href="\/\?lang=es-MX" lang="es-MX" hreflang="es-MX" aria-label="Español \(México\)">Español<\/a>/);
    const es = (await at("/?lang=es-MX", nobody)).text;
    expect(es).toContain('<nav class="langs" aria-label="Idioma">');
    expect(es).toContain('<span lang="es-MX" aria-current="true" aria-label="Español (México)">Español</span>');
  });

  it("signed out: the sign-in page at the front, a redirect back to it from an inner page", async () => {
    const nobody = { as: "nobody-at-all@example.com" };
    expect((await at("/", nobody)).text).toContain('id="email-form"');
    const inner = await at("/admin", nobody);
    expect(inner.status).toBe(302);
    expect(inner.headers.get("location")).toBe("/?next=%2Fadmin");
  });

  it("the help page (roadmap U.6) opens signed out on the portal's address, in either language, and names no trip", async () => {
    const nobody = { as: "nobody-at-all@example.com" };
    await threeTrips();
    for (const path of ["/help", "/help/"]) {
      const r = await at(path, nobody);
      expect(r.status, path).toBe(200);
      expect(r.text).toContain("<title>");
      expect(r.text).not.toContain('id="email-form"'); // the portal app's shell, not the sign-in page
      expect(r.text).not.toMatch(/Beta|Gamma|b\.test|c\.test/);
      expect(r.text).not.toContain(readTripSettings().name);
    }
    expect((await at("/help", nobody, { "accept-language": "es-MX,es;q=0.9" })).text).toContain('<html lang="es-MX">');
    expect((await at("/help?lang=es-MX", nobody)).text).toContain('<html lang="es-MX">');
    expect((await at("/help", BLAIR)).status).toBe(200); // signed in too
    // Only the help page is open: every other inner page still sends the signed-out visitor to sign in.
    expect((await at("/new", nobody)).status).toBe(302);
    // Only to read: nothing else can be sent to it.
    expect((await h.call("POST", "/help", {}, { ...nobody, host: PORTAL })).status).toBe(404);
  });

  it("the sign-in pages link to the help page on the portal's address, from the portal and from a trip's own address", async () => {
    const nobody = { as: "nobody-at-all@example.com" };
    expect((await at("/", nobody)).text).toMatch(/<a class="help-link" href="https?:\/\/travelisto\.test\/help">Help<\/a>/);
    expect((await at("/?lang=es-MX", nobody)).text).toMatch(/<a class="help-link" href="https?:\/\/travelisto\.test\/help">Ayuda<\/a>/);
    const onTrip = await h.call("GET", "/api/sign-in", undefined, nobody);
    expect(onTrip.text).toMatch(/<a class="help-link" href="https?:\/\/travelisto\.test\/help">/);
    h.env.PORTAL_HOST = undefined;
    expect((await h.call("GET", "/api/sign-in", undefined, nobody)).text).not.toContain('class="help-link"'); // no portal address: no link
  });

  it("serves the app's built files and the neutral icon, and nothing else (no worker, no manifest, no trip files)", async () => {
    expect((await at("/assets/portal-test.js", BLAIR)).status).toBe(200);
    const icon = await at("/icons/icon.svg", BLAIR);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toContain("svg");
    for (const path of ["/sw.js", "/registerSW.js", "/manifest.webmanifest", "/index.html", "/content/content.json", "/itinerary", "/portal.html"]) expect((await at(path, BLAIR)).status, path).toBe(404);
    for (const path of ["/", "/admin", "/new"]) expect((await at(path, BLAIR)).status, path).toBe(200);
    expect(h.tripDbsTouched()).toEqual([]);
  });

  it("an unknown address is Travelisto's own 'no page here' (404) with the way home, in the visitor's language, naming no trip (roadmap D.5)", async () => {
    await threeTrips();
    const nobody = { as: "nobody-at-all@example.com" };
    const signedIn = await at("/no-such-page?lang=en", BLAIR); // Blair's account is in Spanish; the address asks for English
    expect((await at("/no-such-page", BLAIR)).text).toContain('<html lang="es-MX">'); // the account's own language without one
    expect(signedIn.status).toBe(404);
    expect(signedIn.headers.get("content-type")).toContain("text/html");
    expect(signedIn.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    expect(signedIn.text).toContain("<title>Page not found · Travelisto</title>");
    expect(signedIn.text).toContain("<h1>There&#39;s no page at this address</h1>");
    expect(signedIn.text).toContain('<a class="btn" href="/">Go to your trips</a>');
    expect(signedIn.text).toMatch(/<a class="help-link" href="https?:\/\/travelisto\.test\/help">Help<\/a>/);
    expect(signedIn.text).not.toMatch(/could not be loaded|connection|Try again/i); // not the trip app's crash screen, and it blames nothing
    expect(signedIn.text).not.toMatch(/Beta|Gamma|b\.test|c\.test/);
    expect(signedIn.text).not.toContain(readTripSettings().name);
    // Signed out: the way home is to sign in (the front door), not a redirect into a loop.
    const out = await at("/old/link", nobody);
    expect(out.status).toBe(404);
    expect(out.text).toContain('<a class="btn" href="/">Sign in</a>');
    // In the visitor's language, with the switch to the other.
    const es = await at("/no-such-page?lang=es-MX", nobody);
    expect(es.text).toContain('<html lang="es-MX">');
    expect(es.text).toContain("<h1>No hay ninguna página en esta dirección</h1>");
    expect(es.text).toContain('<a class="btn" href="/">Entrar</a>');
    expect(es.text).toContain('href="/no-such-page?lang=en"');
    // A file that is not here stays a plain 404.
    const file = await at("/no-such-file.js", BLAIR);
    expect([file.status, file.text]).toEqual([404, "Not found"]);
  });

  it("names no trip in what it sends, whoever asks", async () => {
    await threeTrips();
    for (const who of [ALEX, BLAIR, STRANGER, OUTSIDER]) {
      const r = await at("/", who);
      expect(r.text).not.toMatch(/Beta|Gamma|b\.test|c\.test/);
      expect(r.text).not.toContain(readTripSettings().name);
    }
  });
});

describe("the invitation page (/invite/<token> on a trip's own address)", () => {
  const send = (body: Record<string, unknown>) => h.call("POST", "/api/trip/invitations", body, ALEX);
  const page = (token: string, who?: { as: string }, headers: Record<string, string> = {}) => h.call("GET", `/invite/${token}`, undefined, { ...(who ?? {}), headers });
  const NOBODY = { as: "nobody-at-all@example.com" };

  it("signed out with a usable link: the sign-in form, headed Invitation, naming no trip", async () => {
    const r = await send({ email: "someone@example.com", role: "traveler", name: "Sam" });
    const token = r.json.link.split("/invite/")[1];
    const p = await page(token, NOBODY);
    expect(p.status).toBe(200);
    expect(p.text).toContain('id="email-form"');
    expect(p.text).toContain("<h1>Invitation</h1>");
    expect(p.text).not.toContain(readTripSettings().name);
  });

  it("unknown, withdrawn, used and expired links get one neutral answer (410), with no form and no trip name", async () => {
    const made = await send({ email: "someone@example.com", role: "traveler", name: "Sam" });
    const token = made.json.link.split("/invite/")[1];
    const unknown = await page("x".repeat(43), NOBODY);
    expect(unknown.status).toBe(410);
    expect(unknown.text).toContain("This invitation can&#39;t be used");
    expect(unknown.text).not.toContain('id="email-form"');
    expect(unknown.text).not.toContain(readTripSettings().name);

    // Withdrawn.
    const id = (await h.call("GET", "/api/trip/invitations", undefined, ALEX)).json.invitations[0].id;
    await h.call("DELETE", `/api/trip/invitations/${id}`, undefined, ALEX);
    const withdrawn = await page(token, NOBODY);
    expect(withdrawn.status).toBe(410);
    const bare = (t: string) => t.replace(/nonce="[^"]+"/g, "").replace(/href="[^"]*"/g, "");
    expect(bare(withdrawn.text)).toBe(bare(unknown.text)); // the same page as a made-up link
    // Used: a fresh one, accepted, then opened again.
    const again = await send({ email: "someone@example.com", role: "traveler", name: "Sam" });
    const t2 = again.json.link.split("/invite/")[1];
    expect((await h.call("POST", `/api/invitations/${t2}/accept`, {}, SOMEONE)).status).toBe(200);
    expect((await page(t2, SOMEONE)).status).toBe(410);
    // Expired.
    const third = await send({ email: "outsider@example.com", role: "follower", name: "Olive" });
    await h.env.DB.prepare("UPDATE invitations SET expires_at='2020-01-01T00:00:00.000Z' WHERE email='outsider@example.com'").run();
    expect((await page(third.json.link.split("/invite/")[1], NOBODY)).status).toBe(410);
    // A token for another trip is no more usable here than a made-up one.
    await h.addTrip("trip-b", "b.test", { ...readTripSettings(), name: "Beta Journey", shortName: "Beta", storagePrefix: "beta" }, undefined, { members: false });
    const other = await h.call("GET", `/invite/${token}`, undefined, { host: "b.test" });
    expect(other.status).toBe(410);
  });

  it("signed in as another address: a clear message with that address and a way to sign out, no form, no trip name", async () => {
    const r = await send({ email: "someone@example.com", role: "traveler", name: "Sam" });
    const p = await page(r.json.link.split("/invite/")[1], STRANGER);
    expect(p.status).toBe(200);
    expect(p.text).toContain("This invitation is for someone else");
    expect(p.text).toContain("stranger@example.com");
    expect(p.text).toContain('id="signout"');
    expect(p.text).not.toContain('id="email-form"');
    expect(p.text).not.toContain(readTripSettings().name);
    expect(p.text).not.toContain("someone@example.com"); // the address the invitation was sent to is not shown
  });

  it("signed in as the invited address: join with one tap; the trip's name and the role appear to that account only, in either language", async () => {
    const r = await send({ email: "someone@example.com", role: "traveler", name: "Sam" });
    const token = r.json.link.split("/invite/")[1];
    const p = await page(token, SOMEONE);
    expect(p.status).toBe(200);
    expect(p.text).toContain(`Join ${readTripSettings().name}`);
    expect(p.text).toContain("You&#39;re invited as Traveler.");
    expect(p.text).toContain('id="join"');
    expect(p.text).toContain('id="welcome" hidden');
    const es = await page(token, SOMEONE, { "accept-language": "es-MX" });
    expect(es.text).toContain(`Únete a ${readTripSettings().name}`);
    expect(es.text).toContain("Viajero");
    expect(p.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    expect(p.headers.get("content-security-policy")).not.toContain("unsafe-inline");
  });
});

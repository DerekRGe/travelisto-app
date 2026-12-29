/**
 * A booking email address per trip (roadmap 4.3): `<base>+<token>@<domain>`, the trip read from the recipient.
 * Parsing is pure and tested as such; routing, isolation, rotation and what the app shows run through the Worker.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type LogLine, setLogSink } from "../src/shared/log-core";
import { fixtureSettings } from "../src/test/trip-settings";
import { bookingBase, tripForEmail, formatBookingAddress, labelOfHostname, messageToken, newBookingToken, recipientToken, slugFor, slugOfToken } from "./booking-address";
import { createHarness, type Harness } from "./test-harness";

const BASE = bookingBase({ BOOKINGS_EMAIL: "Bookings@Mail.Example.Test" })!;

describe("the shape of a booking address", () => {
  it("reads the base address from the deployment's value, in lower case, and is off when there is none or it is not a plain address", () => {
    expect(BASE).toEqual({ local: "bookings", domain: "mail.example.test" });
    expect(bookingBase({})).toBeNull();
    expect(bookingBase({ BOOKINGS_EMAIL: "" })).toBeNull();
    expect(bookingBase({ BOOKINGS_EMAIL: "bookings+x@mail.example.test" })).toBeNull();
    expect(bookingBase({ BOOKINGS_EMAIL: "bookings" })).toBeNull();
    expect(bookingBase({ BOOKINGS_EMAIL: "a@b@c.example" })).toBeNull();
  });

  it("writes base+token@domain, and makes tokens of the label and 6 random lower-case letters and digits", () => {
    expect(formatBookingAddress(BASE, "lake-trip-27-abcd23")).toBe("bookings+lake-trip-27-abcd23@mail.example.test");
    const a = newBookingToken("lake-trip-27", BASE);
    expect(a).toMatch(/^lake-trip-27-[a-z2-7]{6}$/);
    expect(newBookingToken("lake-trip-27", BASE)).not.toBe(a);
    expect(labelOfHostname("Lake-Trip-27.Example.Test")).toBe("lake-trip-27");
  });

  it("keeps the whole local part within 64 characters by cutting a long label at a hyphen", () => {
    const long = "a-very-long-label-for-a-trip-that-goes-on-and-on-and-on-and-on-forever";
    const slug = slugFor(long, BASE);
    expect(long.startsWith(slug)).toBe(true);
    expect(long[slug.length]).toBe("-"); // cut at a hyphen, not in a word
    const token = newBookingToken(long, BASE);
    expect(`${BASE.local}+${token}`.length).toBeLessThanOrEqual(64);
    expect(token).toMatch(/^[a-z0-9-]+-[a-z2-7]{6}$/);
    expect(recipientToken(formatBookingAddress(BASE, token), BASE)).toBe(token);
    expect(slugFor("short-label", BASE)).toBe("short-label");
    // no hyphen to cut at: cut where it must be
    expect(`${BASE.local}+${newBookingToken("x".repeat(80), BASE)}`.length).toBe(64);
    // a longer base leaves less room
    const wide = bookingBase({ BOOKINGS_EMAIL: `${"b".repeat(30)}@mail.example.test` })!;
    expect(`${wide.local}+${newBookingToken(long, wide)}`.length).toBeLessThanOrEqual(64);
  });

  it("reads the label back out of a token", () => {
    expect(slugOfToken("lake-trip-27-abcd23")).toBe("lake-trip-27");
    expect(slugOfToken("abcd2345efgh2345")).toBeNull(); // the old 16-character shape is no token // not a trip's, but shaped like one: the lookup refuses it
    expect(slugOfToken("nodash")).toBeNull();
  });

  it.each([
    ["a plain address", "bookings+lake-abcd23@mail.example.test", "lake-abcd23"],
    ["any letter case", "Bookings+Lake-AbCd23@MAIL.Example.TEST", "lake-abcd23"],
    ["a display name", 'Trip bookings <bookings+lake-abcd23@mail.example.test>', "lake-abcd23"],
    ["a display name with a comma and an at sign", '"Doe, J <j@x.test>" <bookings+lake-abcd23@mail.example.test>', "lake-abcd23"],
    ["angle brackets alone", "<bookings+lake-abcd23@mail.example.test>", "lake-abcd23"],
    ["a quoted local part", '"bookings+lake-abcd23"@mail.example.test', "lake-abcd23"],
    ["a trailing dot on the domain", "bookings+lake-abcd23@mail.example.test.", "lake-abcd23"],
    ["a second plus (the sender's own tag is dropped)", "bookings+lake-abcd23+invoice@mail.example.test", "lake-abcd23"],
    ["surrounding spaces", "  bookings+lake-abcd23@mail.example.test  ", "lake-abcd23"],
  ])("finds the token in %s", (_, address, token) => {
    expect(recipientToken(address, BASE)).toBe(token);
  });

  it.each([
    ["no token at all", "bookings@mail.example.test"],
    ["an empty token", "bookings+@mail.example.test"],
    ["a token with a dot in it (dots are not ignored)", "bookings+lake-abcd.23@mail.example.test"],
    ["a token with fewer than 6 random characters", "bookings+lake-abcd2@mail.example.test"],
    ["a token with 7 random characters after the label (no hyphen between)", "bookings+lakeabcd234@mail.example.test"],
    ["a token with no label before the hyphen", "bookings+-abcd23@mail.example.test"],
    ["a token with a capital-free but underscore label", "bookings+la_ke-abcd23@mail.example.test"],
    ["another domain", "bookings+lake-abcd23@other.example.test"],
    ["a parent domain", "bookings+lake-abcd23@example.test"],
    ["another base", "other+lake-abcd23@mail.example.test"],
    ["a longer base that ends the same", "xbookings+lake-abcd23@mail.example.test"],
    ["no @", "bookings+lake-abcd23"],
    ["nothing", ""],
  ])("finds no token in %s", (_, address) => {
    expect(recipientToken(address, BASE)).toBeNull();
  });

  it("matches a base with dots in it exactly", () => {
    const dotted = bookingBase({ BOOKINGS_EMAIL: "trip.bookings@mail.example.test" })!;
    expect(recipientToken("trip.bookings+lake-abcd23@mail.example.test", dotted)).toBe("lake-abcd23");
    expect(recipientToken("tripbookings+lake-abcd23@mail.example.test", dotted)).toBeNull();
  });

  it("takes the envelope recipient first, and a forwarder's header only when the envelope carries no token", () => {
    const h = (o: Record<string, string>) => new Headers(o);
    const to = "bookings+lake-envel1@mail.example.test";
    expect(messageToken({ to, headers: h({ "x-original-to": "bookings+lake-header@mail.example.test" }) }, BASE)).toBe("lake-envel1");
    expect(messageToken({ to: "bookings@mail.example.test", headers: h({ "x-original-to": "bookings+lake-header@mail.example.test" }) }, BASE)).toBe("lake-header");
    expect(messageToken({ to: "bookings@mail.example.test", headers: h({ "delivered-to": "Someone <a@b.test>, Trip <bookings+lake-hdr345@mail.example.test>" }) }, BASE)).toBe("lake-hdr345");
    expect(messageToken({ to: "bookings@mail.example.test", headers: h({}) }, BASE)).toBeNull();
    expect(messageToken({ to: "bookings@mail.example.test", headers: h({ "x-original-to": "bookings+lake-short@mail.example.test" }) }, BASE)).toBeNull();
  });
});

// ---------- through the Worker ----------

let h: Harness;
const CF = "mx.cloudflare.net";
const mail = (from = "alex@example.com", body = "Your booking ref ABC123") =>
  [
    `Received: from mail.example.com (mail.example.com [203.0.113.5]) by ${CF} (Postfix) with ESMTPS id 4ab; Mon, 12 Oct 2026 01:02:03 +0000`,
    `Authentication-Results: ${CF}; dkim=pass header.d=example.com; dmarc=pass header.from=example.com policy.dir=none; spf=pass smtp.mailfrom=${from}`,
    `From: ${from}`,
    "Subject: Booking confirmed",
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
    "",
  ].join("\r\n");
const betaSettings = () => ({ ...fixtureSettings(), name: "Beta Trip 2028", shortName: "Beta 28", storagePrefix: "bt28" });
const emailCount = async (tripId: string) => {
  const db = h.tripDbFor(tripId);
  const n = async (table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
  return (await n("inbound_emails")) + (await n("inbound_email_ingests")) + (await n("attachments"));
};
const tokenOf = (address: string) => address.split("+")[1]!.split("@")[0]!;
const OWNER = { as: "alex@example.com" };

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("beta", "beta.test", betaSettings());
  await h.addTrip("gamma", "gamma.test", betaSettings(), undefined, { members: false });
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  for (const id of ["fixture", "beta", "gamma"]) await h.tripDbFor(id).prepare("DELETE FROM inbound_email_ingests").run();
});
afterEach(() => {
  h.env.BOOKINGS_EMAIL = "bookings@mail.example.test";
  setLogSink(() => {});
});

describe("mail is routed to the trip its address names", () => {
  it("gives each trip its own address, made on first use and the same every time after", async () => {
    const a = await h.bookingAddress("fixture");
    const b = await h.bookingAddress("beta");
    expect(a).toMatch(/^bookings\+trip-[a-z2-7]{6}@mail\.example\.test$/); // the label of trip.test, then 6 random characters
    expect(b).toMatch(/^bookings\+beta-[a-z2-7]{6}@mail\.example\.test$/);
    expect(a).not.toBe(b);
    expect(await h.bookingAddress("fixture")).toBe(a);
    expect(await h.bookingAddress("nope")).toBe("");
  });

  it("stores a message at its own trip's address, and only there", async () => {
    const [a, b] = [await h.bookingAddress("fixture"), await h.bookingAddress("beta")];
    expect((await h.email("alex@example.com", mail(), { to: a })).rejected).toBeNull();
    expect([(await emailCount("fixture")) > 0, await emailCount("beta")]).toEqual([true, 0]);
    expect((await h.email("blair@example.com", mail("blair@example.com"), { to: b })).rejected).toBeNull();
    const rows = async (id: string) => (await h.tripDbFor(id).prepare("SELECT user_id FROM inbound_emails").all<{ user_id: string }>()).results.map((r) => h.name(r.user_id));
    expect(await rows("fixture")).toEqual(["Alex"]);
    expect(await rows("beta")).toEqual(["Blair"]);
  });

  it("finds the trip whatever the case or form of the recipient, and from a forwarder's header when the envelope lost its token", async () => {
    const a = await h.bookingAddress("fixture");
    const shouted = a.toUpperCase();
    expect((await h.email("alex@example.com", mail(), { to: shouted })).rejected).toBeNull();
    expect((await h.email("alex@example.com", mail("alex@example.com", "second"), { to: `Trips <${a}>` })).rejected).toBeNull();
    expect((await h.email("alex@example.com", mail("alex@example.com", "third"), { to: "bookings@mail.example.test", headers: { "x-original-to": a } })).rejected).toBeNull();
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM inbound_emails").first<{ n: number }>())!.n).toBe(3);
  });

  it("refuses an unknown token, no token, another domain and a rewritten token, with one text that says nothing about which, and stores nothing", async () => {
    const refusals: string[] = [];
    for (const to of ["bookings+trip-zzzzzz@mail.example.test", "bookings+nosuch-abcd23@mail.example.test", "bookings@mail.example.test", "bookings+trip-abcd23@other.example.test", "someone@mail.example.test"]) {
      const r = await h.email("alex@example.com", mail(), { to });
      expect(r.rejected).not.toBeNull();
      refusals.push(r.rejected!);
    }
    expect(new Set(refusals).size).toBe(1);
    expect(refusals[0]).not.toMatch(/trip|token|unknown/i);
    for (const id of ["fixture", "beta", "gamma"]) expect(await emailCount(id)).toBe(0);
  });

  it("ignores a +tag the sender adds after the address, and refuses a reserved or unknown label even with this trip's 6 characters", async () => {
    const a = await h.bookingAddress("fixture");
    const [local, domain] = a.split("@") as [string, string];
    expect((await h.email("alex@example.com", mail(), { to: `${local}+invoice@${domain}` })).rejected).toBeNull();
    const six = tokenOf(a).slice(-6);
    for (const slug of ["bookings", "www", "nosuch", "tri"]) {
      const r = await h.email("alex@example.com", mail("alex@example.com", "x"), { to: `bookings+${slug}-${six}@${domain}` });
      expect(r.rejected, slug).not.toBeNull();
    }
    // another trip's label with this trip's 6 characters does not reach this trip either
    expect((await h.email("alex@example.com", mail("alex@example.com", "y"), { to: `bookings+beta-${six}@${domain}` })).rejected).not.toBeNull();
  });

  it("looks a message's trip up with one read of the whole token, and refuses a reserved label before any read", async () => {
    const reads: string[] = [];
    const db = h.env.DB;
    const spy = { prepare: (q: string) => (reads.push(q), db.prepare(q)) } as unknown as D1Database;
    const a = await h.bookingAddress("fixture");
    expect(await tripForEmail({ ...h.env, DB: spy }, { to: a, headers: new Headers() })).toHaveProperty("trip");
    expect(reads.filter((q) => /booking_token\s*=\s*\?/.test(q))).toHaveLength(1);
    reads.length = 0;
    expect(await tripForEmail({ ...h.env, DB: spy }, { to: `bookings+www-${tokenOf(a).slice(-6)}@mail.example.test`, headers: new Headers() })).toEqual({ refused: "address_unknown" });
    expect(reads).toEqual([]);
  });

  it("treats a member of one trip mailing another trip's address as a stranger there", async () => {
    // Gamma has no members at all; Blair is a traveler on the fixture trip and on beta, but not on gamma.
    const gamma = await h.bookingAddress("gamma");
    const r = await h.email("blair@example.com", mail("blair@example.com"), { to: gamma });
    expect(r.rejected).toMatch(/travelers/);
    for (const id of ["fixture", "beta", "gamma"]) expect(await emailCount(id)).toBe(0);
  });

  it("does not let a header the sender wrote move a message to another trip's inbox when the envelope names one", async () => {
    const [a, b] = [await h.bookingAddress("fixture"), await h.bookingAddress("beta")];
    expect((await h.email("alex@example.com", mail(), { to: a, headers: { "x-original-to": b } })).rejected).toBeNull();
    expect([(await emailCount("fixture")) > 0, (await emailCount("beta")) > 0]).toEqual([true, false]);
  });

  it("is off, and refuses everything, when the deployment has no base address", async () => {
    const a = await h.bookingAddress("fixture");
    h.env.BOOKINGS_EMAIL = undefined;
    expect((await h.email("alex@example.com", mail(), { to: a })).rejected).not.toBeNull();
    expect(await emailCount("fixture")).toBe(0);
    expect(await h.bookingAddress("fixture")).toBe("");
    const state = await h.call("GET", "/api/state", undefined, OWNER);
    expect(state.json.triage.bookings_email).toBeNull();
    expect((await h.call("POST", "/api/booking-address/rotate", undefined, OWNER)).status).toBe(404);
  });
});

describe("what the app shows", () => {
  it("shows a traveler and the owner their own trip's address, and another trip's people theirs", async () => {
    const [a, b] = [await h.bookingAddress("fixture"), await h.bookingAddress("beta")];
    expect((await h.call("GET", "/api/state", undefined, OWNER)).json.triage.bookings_email).toBe(a);
    expect((await h.call("GET", "/api/state", undefined, { as: "blair@example.com" })).json.triage.bookings_email).toBe(a);
    expect((await h.call("GET", "/api/state", undefined, { ...OWNER, host: "beta.test" })).json.triage.bookings_email).toBe(b);
  });

  it("never shows it to a follower", async () => {
    const a = await h.bookingAddress("fixture");
    const r = await h.call("GET", "/api/state", undefined, { as: "mum@example.com" });
    expect(r.status).toBe(403);
    expect(r.text).not.toContain(tokenOf(a));
    expect((await h.call("POST", "/api/booking-address/rotate", undefined, { as: "mum@example.com" })).status).toBe(403);
  });
});

describe("replacing the address", () => {
  it("lets the owner replace it: the old one stops working at once, the new one works, other trips are untouched", async () => {
    const [old, other] = [await h.bookingAddress("fixture"), await h.bookingAddress("beta")];
    expect((await h.email("alex@example.com", mail(), { to: old })).rejected).toBeNull(); // known to this isolate's cache
    const r = await h.call("POST", "/api/booking-address/rotate", undefined, OWNER);
    expect(r.status).toBe(200);
    const fresh = r.json.address as string;
    expect(fresh).toMatch(/^bookings\+trip-[a-z2-7]{6}@mail\.example\.test$/);
    expect(fresh).not.toBe(old);
    expect(fresh.split("-")[0]).toBe(old.split("-")[0]); // only the 6 random characters change
    expect((await h.email("alex@example.com", mail("alex@example.com", "again"), { to: old })).rejected).not.toBeNull();
    expect((await h.email("alex@example.com", mail("alex@example.com", "again"), { to: fresh })).rejected).toBeNull();
    expect((await h.call("GET", "/api/state", undefined, OWNER)).json.triage.bookings_email).toBe(fresh);
    expect(await h.bookingAddress("beta")).toBe(other);
    // On the record, by who, never the token.
    const ev = await h.tripDb.prepare("SELECT user_id,action FROM change_events WHERE entity='booking_address'").all<{ user_id: string; action: string }>();
    expect(ev.results.map((e) => [h.name(e.user_id), e.action])).toEqual([["Alex", "rotate"]]);
  });

  it("is for the trip owner only", async () => {
    const before = await h.bookingAddress("fixture");
    expect((await h.call("POST", "/api/booking-address/rotate", undefined, { as: "blair@example.com" })).status).toBe(403);
    expect(await h.bookingAddress("fixture")).toBe(before);
  });
});

describe("logs", () => {
  it("name the reason and never the address, the token, the sender or the text", async () => {
    const lines: LogLine[] = [];
    setLogSink((l) => lines.push(l));
    const a = await h.bookingAddress("fixture");
    await h.email("alex@example.com", mail("alex@example.com", "SECRET BODY"), { to: "bookings+trip-zzzzzz@mail.example.test" });
    await h.email("alex@example.com", mail("alex@example.com", "SECRET BODY"), { to: "bookings@mail.example.test" });
    await h.email("alex@example.com", mail("alex@example.com", "SECRET BODY"), { to: a });
    const rotated = (await h.call("POST", "/api/booking-address/rotate", undefined, OWNER)).json.address as string;
    const decisions = lines.filter((l) => l.event === "email.received").map((l) => (l.fields as { decision: string }).decision);
    expect(decisions).toEqual(["address_unknown", "address_missing", "stored"]);
    expect(lines.some((l) => l.event === "booking_address.rotated")).toBe(true);
    const logged = JSON.stringify(lines);
    for (const secret of [tokenOf(a), tokenOf(rotated), "trip-zzzzzz", "mail.example.test", "alex@example.com", "SECRET BODY"]) expect(logged).not.toContain(secret);
  });
});

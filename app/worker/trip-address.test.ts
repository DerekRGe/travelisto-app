import { describe, expect, it } from "vitest";
import { hostnameAttacher, hostnameFor, parentDomain, RESERVED_LABELS, reservedLabels, useHostnameAttacher } from "./trip-address";

// A database that is never asked: these are the pure rules.
const env = (over: Record<string, string | undefined> = {}) => ({ DB: {} as D1Database, COOKIE_DOMAIN: undefined, PORTAL_HOST: undefined, APP_URL: undefined, HELP_URL: undefined, SIGN_IN_FROM: undefined, BOOKINGS_EMAIL: undefined, RESERVED_LABELS: undefined, ...over });

describe("the domain trips sit under", () => {
  it("is the cookie's domain when the deployment has one, however it is written", () => {
    expect(parentDomain({ COOKIE_DOMAIN: "example.test", PORTAL_HOST: "travelisto.other.test" })).toBe("example.test");
    expect(parentDomain({ COOKIE_DOMAIN: ".Example.Test " })).toBe("example.test");
  });
  it("is the portal's hostname without its first label otherwise, and nothing when there is no portal or it has no parent", () => {
    expect(parentDomain({ PORTAL_HOST: "travelisto.example.test" })).toBe("example.test");
    expect(parentDomain({ PORTAL_HOST: "portal.localhost" })).toBe("localhost");
    expect(parentDomain({ PORTAL_HOST: "localhost" })).toBeNull();
    expect(parentDomain({})).toBeNull();
  });
  it("puts a label in front of it, in lower case; none without a parent", () => {
    expect(hostnameFor({ PORTAL_HOST: "travelisto.example.test" }, " Ridge-Walk ")).toBe("ridge-walk.example.test");
    expect(hostnameFor({}, "ridge-walk")).toBeNull();
  });
});

describe("the labels nobody may choose", () => {
  it("are the fixed list and every first label the deployment's own settings use under the parent domain", () => {
    const labels = reservedLabels(
      env({
        PORTAL_HOST: "gateway.example.test",
        APP_URL: "https://engine.example.test/x",
        HELP_URL: "https://howto.example.test/",
        SIGN_IN_FROM: "Travelisto <signin@postbox.example.test>",
        BOOKINGS_EMAIL: "bookings@inbound.example.test",
      }),
    );
    for (const l of [...RESERVED_LABELS, "gateway", "engine", "howto", "postbox", "inbound"]) expect(labels.has(l), l).toBe(true);
    expect(labels.has("ridge-walk")).toBe(false);
  });
  it("ignore a setting on another domain, and cover the names a booking address and a sign-in page use", () => {
    expect(reservedLabels(env({ PORTAL_HOST: "gateway.example.test", HELP_URL: "https://howto.elsewhere.test/" })).has("howto")).toBe(false);
    for (const l of ["www", "api", "auth", "mail", "admin", "booking", "bookings", "portal", "travelisto"]) expect(RESERVED_LABELS).toContain(l);
  });
  it("are all themselves valid labels, so the list can only ever refuse what could otherwise be chosen", () => {
    for (const l of RESERVED_LABELS) expect(l, l).toMatch(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/);
  });
});

describe("attaching a hostname", () => {
  it("needs nothing for a hostname on this machine, and only confirms any other (a hostname that is no trip is never asked)", async () => {
    const attacher = hostnameAttacher({ DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } as unknown as D1Database });
    for (const h of ["localhost", "ridge-walk.localhost", "ridge-walk.test"]) expect(await attacher.attach(h), h).toEqual({ ok: true });
    for (const h of ["ridge-walk.example.org", "ridge-walk.example.test.org"]) expect(await attacher.attach(h), h).toEqual({ error: "not_configured" });
  });
  it("is the deployment's attacher unless a test puts another in its place: a local name needs nothing, any other is only confirmed", async () => {
    const e = { DB: {} as D1Database };
    expect(await hostnameAttacher(e).attach("ridge-walk.test")).toEqual({ ok: true });
    const fake = { attach: async () => ({ ok: true as const }) };
    useHostnameAttacher(fake);
    expect(hostnameAttacher(e)).toBe(fake);
    useHostnameAttacher(null);
    expect(hostnameAttacher(e)).not.toBe(fake);
  });
});

describe("the labels the operator lists as already in use on the zone (RESERVED_LABELS)", () => {
  const e = (raw: string | undefined) => ({ ...env({ PORTAL_HOST: "travelisto.example.test", RESERVED_LABELS: raw }) });
  it("are reserved on top of the fixed list, whatever the separator or case, and a full hostname under the domain counts as its label", () => {
    const got = reservedLabels(e("Old-App, other-app\nthird;Some-Name.example.test  "));
    for (const l of ["old-app", "other-app", "third", "some-name"]) expect(got.has(l), l).toBe(true);
    for (const l of RESERVED_LABELS) expect(got.has(l), l).toBe(true);
    expect(got.has("travelisto")).toBe(true);
  });
  it("drops what is not a valid label, and nothing set adds nothing", () => {
    const base = reservedLabels(e(undefined)).size;
    expect(reservedLabels(e("")).size).toBe(base);
    expect(reservedLabels(e("-bad, bad-, has space, a.b.other.org, under_score, x!y")).size).toBe(base + 2); // "has" and "space" are two entries; the rest are dropped
    expect(reservedLabels(e("ok-1,-no")).has("ok-1")).toBe(true);
  });
  it("hold without a parent domain too", () => {
    expect(reservedLabels({ ...env({ RESERVED_LABELS: "kept" }) }).has("kept")).toBe(true);
  });
});

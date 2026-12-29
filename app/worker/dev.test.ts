/** The development shortcuts cannot exist in a deployment (worker/dev.ts): the rule, and the files that configure a deployment. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { devAllowed, devOutboundOff, isLocalHostname } from "./dev";
import { log, setOutboundOff } from "./log";

const APP = join(import.meta.dirname, "..");
const at = (url: string) => new URL(url);

describe("devAllowed", () => {
  const dev = { DEV_USER_EMAIL: "alex@example.com", COOKIE_DOMAIN: undefined };
  it("is open only on this machine or a reserved test name, with the variable set and no cookie domain", () => {
    for (const u of ["http://localhost:5173/", "http://127.0.0.1:4173/", "http://[::1]:8787/", "http://second.localhost:8787/", "http://trip.test/", "https://a.b.test/"]) expect(devAllowed(dev, at(u)), u).toBe(true);
  });
  it("is closed on any public hostname, even with the variable set", () => {
    for (const u of ["https://trip.example.com/", "https://travelisto.example.org/", "https://localhost.example.com/", "https://x.workers.dev/", "https://notlocalhost/", "https://evil-127.0.0.1.example.com/"]) expect(devAllowed(dev, at(u)), u).toBe(false);
  });
  it("is closed when a cookie domain is set (a real deployment), whatever the hostname", () => {
    expect(devAllowed({ ...dev, COOKIE_DOMAIN: "example.test" }, at("http://127.0.0.1:4173/"))).toBe(false);
    expect(devAllowed({ ...dev, COOKIE_DOMAIN: " example.test " }, at("https://a.example.test/"))).toBe(false);
  });
  it("is closed without the variable", () => {
    for (const v of [undefined, "", "   "]) expect(devAllowed({ DEV_USER_EMAIL: v, COOKIE_DOMAIN: undefined }, at("http://127.0.0.1/"))).toBe(false);
  });
  it("names loopback and reserved names only", () => {
    expect(isLocalHostname("LOCALHOST")).toBe(true);
    expect(isLocalHostname("a.localhost.")).toBe(true);
    expect(isLocalHostname("test")).toBe(false); // the bare TLD is not a host of ours
    expect(isLocalHostname("mytest.com")).toBe(false);
  });
});

describe("outbound calls switched off (the field guide's server)", () => {
  const on = { DEV_USER_EMAIL: "alex@example.com", COOKIE_DOMAIN: undefined, DEV_PANEL: "1", DEV_NO_OUTBOUND: "1" };
  it("is on only where the developer panel is and the flag is 1", () => {
    expect(devOutboundOff(on, at("http://localhost:5173/"))).toBe(true);
    expect(devOutboundOff({ ...on, DEV_NO_OUTBOUND: undefined }, at("http://localhost:5173/"))).toBe(false);
    expect(devOutboundOff({ ...on, DEV_PANEL: undefined }, at("http://localhost:5173/"))).toBe(false);
  });
  it("can never be on for a deployment: a public hostname or a cookie domain closes it", () => {
    expect(devOutboundOff(on, at("https://trip.example.com/"))).toBe(false);
    expect(devOutboundOff({ ...on, COOKIE_DOMAIN: "example.test" }, at("http://localhost:5173/"))).toBe(false);
  });
  it("makes log.outbound fail before the call is made, and lets it through again once off", async () => {
    let called = 0;
    setOutboundOff(true);
    await expect(log.outbound("api.open-meteo.com", async () => ++called, { target: "open_meteo" })).rejects.toThrow(/switched off/);
    expect(called).toBe(0);
    setOutboundOff(false);
    await expect(log.outbound("api.open-meteo.com", async () => ++called, { target: "open_meteo" })).resolves.toBe(1);
  });
});

describe("what a deployment is configured with", () => {
  // wrangler.jsonc has comments; strip them the way e2e/prepare.ts does.
  const stripped = (s: string) => s.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str) => str ?? "").replace(/,(\s*[}\]])/g, "$1");
  const config = JSON.parse(stripped(readFileSync(join(APP, "wrangler.jsonc"), "utf8"))) as { vars?: Record<string, string> };

  it("wrangler.jsonc never sets the development shortcut, a secret, or a leftover of the old sign-in", () => {
    const names = Object.keys(config.vars ?? {});
    for (const forbidden of ["DEV_USER_EMAIL", "DEV_PANEL", "DEV_NO_OUTBOUND", "BETTER_AUTH_SECRET", "RESEND_API_KEY", "ADMIN_TOKEN", "TRIAGE_TOKEN", "USERS_JSON", "ADMIN_EMAIL", "ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "PREVIEW"]) expect(names, forbidden).not.toContain(forbidden);
  });

  it(".dev.vars.example holds only fake values and no deployment's cookie domain", () => {
    const text = readFileSync(join(APP, ".dev.vars.example"), "utf8");
    const set = Object.fromEntries(text.split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    expect(set.COOKIE_DOMAIN).toBeUndefined();
    // The portal answers locally at a name of this machine (roadmap 4.5), never at a deployment's.
    expect(set.PORTAL_HOST).toMatch(/^[a-z0-9-]+\.localhost$/);
    expect(set.RESEND_API_KEY).toBeUndefined();
    expect(set.BETTER_AUTH_SECRET).toMatch(/fake|dev-only/);
  });
});

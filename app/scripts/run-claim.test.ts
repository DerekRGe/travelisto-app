import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agent, tripAddress } from "./agent";
import { type Claim, claimPath, deleteClaim, readClaim, withClaim, writeClaim } from "./run-claim";

const claim: Claim = { api_url: "https://a.example", run: "run-1", token: "tok-a", expires_at: "2099-01-01T00:00:00Z" };
let dir: string;
let env: Record<string, string>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "claim-"));
  env = { TRIP_CLAIM_FILE: join(dir, "sub", "claim.json") };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a claimed run kept for the run", () => {
  it("writes a private file, reads it back, and deletes it", () => {
    writeClaim(claim, env);
    expect(statSync(claimPath(env)).mode & 0o777).toBe(0o600);
    expect(readClaim(env)).toEqual(claim);
    deleteClaim(env, "run-1");
    expect(existsSync(claimPath(env))).toBe(false);
    expect(readClaim(env)).toBeNull();
  });

  it("another run's release leaves the claim", () => {
    writeClaim(claim, env);
    deleteClaim(env, "run-2");
    expect(readClaim(env)).toEqual(claim);
  });

  it("fills in the run when the environment has no token", () => {
    writeClaim(claim, env);
    expect(withClaim(env)).toMatchObject({ TRIP_API_URL: "https://a.example", TRIP_RUN_ID: "run-1", TRIP_RUN_TOKEN: "tok-a" });
    expect(withClaim({ ...env, TRIP_API_URL: "https://a.example/" })).toMatchObject({ TRIP_RUN_TOKEN: "tok-a" });
  });

  it("is not used for another trip, past its expiry, or over a token the environment has", () => {
    writeClaim(claim, env);
    expect(withClaim({ ...env, TRIP_API_URL: "https://b.example" }).TRIP_RUN_TOKEN).toBeUndefined();
    expect(withClaim(env, Date.parse("2100-01-01")).TRIP_RUN_TOKEN).toBeUndefined();
    expect(withClaim({ ...env, TRIP_RUN_TOKEN: "own" }).TRIP_RUN_TOKEN).toBe("own");
  });

  it("is not used for a command that names another run", () => {
    writeClaim(claim, env);
    expect(withClaim({ ...env, TRIP_RUN_ID: "run-2" }).TRIP_RUN_TOKEN).toBeUndefined();
    expect(withClaim({ ...env, TRIP_RUN_ID: "run-1" }).TRIP_RUN_TOKEN).toBe("tok-a");
  });

  it("is nothing when the file is missing or damaged", () => {
    expect(withClaim(env).TRIP_RUN_TOKEN).toBeUndefined();
    writeClaim({ ...claim, token: undefined as unknown as string }, env);
    expect(readClaim(env)).toBeNull();
  });

  it.each(["", "soon"])("is not used when its expiry is no date (%j)", (expires_at) => {
    writeClaim({ ...claim, expires_at }, env);
    expect(withClaim(env).TRIP_RUN_TOKEN).toBeUndefined();
  });
});

it.each([
  ["https://portal.example", "a.example", "https://a.example"],
  ["http://portal.localhost:5199/", "a.localhost", "http://a.localhost:5199"],
  ["http://portal.localhost", "localhost", "http://localhost"],
  // A run token is sent there: only a name on this machine may go without https.
  ["http://portal.localhost:5199", "a.example", "https://a.example"],
  ["http://portal.example:5199", "a.localhost", "https://a.localhost"],
  ["http://notlocalhost:5199", "a.localhost", "https://a.localhost"],
  ["http://localhost.example:5199", "a.localhost", "https://a.localhost"],
])("a trip claimed at %s, at %s, is reached at %s", (portal, hostname, address) => {
  expect(tripAddress(portal, hostname)).toBe(address);
});

describe("agent claim and release keep and drop the claim", () => {
  const answer = (url: string) => (url.endsWith("/runs") ? Response.json({ run: "run-9", token: "tok-9", expires_at: "2099-01-01T00:00:00Z", trip: { id: "t", hostname: "a.example" } }) : Response.json({}));
  const run = async (argv: string[]) => {
    const out: string[] = [];
    const fetch = (async (url: string) => answer(String(url))) as unknown as typeof globalThis.fetch;
    const code = await agent(argv, { base: "https://x", env: { ...env, AGENT_TOKEN: "a", PORTAL_URL: "https://portal.example" }, fetch }, { out: (l) => out.push(l) });
    return { code, text: out.join("\n") };
  };

  it("claim saves the run for the next shell, and release deletes it", async () => {
    const claimed = await run(["claim", "t"]);
    expect(claimed.code).toBe(0);
    expect(readClaim(env)).toEqual({ api_url: "https://a.example", run: "run-9", token: "tok-9", expires_at: "2099-01-01T00:00:00Z" });
    expect(withClaim(env)).toMatchObject({ TRIP_RUN_TOKEN: "tok-9", TRIP_RUN_ID: "run-9" });
    await run(["release", "run-9", "--failed"]);
    expect(readClaim(env)).toBeNull();
  });

  it("a trip claimed at a local portal is saved with its local address", async () => {
    const fetch = (async () => Response.json({ run: "run-9", token: "tok-9", expires_at: "2099-01-01T00:00:00Z", trip: { id: "t", hostname: "a.localhost" } })) as unknown as typeof globalThis.fetch;
    await agent(["claim", "t"], { base: "https://x", env: { ...env, AGENT_TOKEN: "a", PORTAL_URL: "http://portal.localhost:5199" }, fetch }, { out: () => {} });
    expect(readClaim(env)?.api_url).toBe("http://a.localhost:5199");
  });

  it("the old routine prompt still releases: `release \"$TRIP_RUN_ID\"` with the variable unset passes an empty id, and the saved run is used", async () => {
    await run(["claim", "t"]);
    const urls: string[] = [];
    const fetch = (async (url: string) => {
      urls.push(String(url));
      return Response.json({});
    }) as unknown as typeof globalThis.fetch;
    const code = await agent(["release", ""], { base: "https://x", env: { ...withClaim(env), AGENT_TOKEN: "a", PORTAL_URL: "https://portal.example" }, fetch }, { out: () => {} });
    expect(code).toBe(0);
    expect(urls.some((u) => u.endsWith("/runs/run-9/release"))).toBe(true);
    expect(readClaim(env)).toBeNull();
  });

  it("a second claim is refused while one is saved, and works after release or expiry", async () => {
    await run(["claim", "t"]);
    const urls: string[] = [];
    const counting = (async (url: string) => {
      urls.push(String(url));
      return answer(String(url));
    }) as unknown as typeof globalThis.fetch;
    const cfg = { base: "https://x", env: { ...env, AGENT_TOKEN: "a", PORTAL_URL: "https://portal.example" }, fetch: counting };
    await expect(agent(["claim", "other"], cfg, { out: () => {} })).rejects.toThrow(/already saved.*release run-9/);
    expect(urls).toEqual([]); // the other trip's lock is not even taken
    expect(readClaim(env)?.run).toBe("run-9");
    await run(["release", "run-9"]);
    expect((await run(["claim", "other"])).code).toBe(0);
    writeClaim({ ...claim, expires_at: "2000-01-01T00:00:00Z" }, env);
    expect((await run(["claim", "other"])).code).toBe(0);
  });

  it("`call` reaches a triage route with the saved run's token, in a fresh shell", async () => {
    await run(["claim", "t"]);
    const seen: { url: string; auth: string | null; method: string }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init.headers).get("authorization"), method: String(init.method) });
      return Response.json({ ok: true });
    }) as unknown as typeof globalThis.fetch;
    const e = withClaim(env);
    const code = await agent(["call", "GET", "/api/triage/themes"], { base: e.TRIP_API_URL!, env: e, fetch }, { out: () => {} });
    expect(code).toBe(0);
    expect(seen).toEqual([{ url: "https://a.example/api/triage/themes", auth: "Bearer tok-9", method: "GET" }]);
    await expect(agent(["call", "GET", "/api/other"], { base: e.TRIP_API_URL!, env: e, fetch }, { out: () => {} })).rejects.toThrow(/usage/);
  });
});

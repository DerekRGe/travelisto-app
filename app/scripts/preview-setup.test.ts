/** The local preview's setup steps (roadmap O.1): `.dev.vars` is made when missing and never overwritten; the plan copy carries a photo credit. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "./content-root";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { emptyPlanSource } from "../src/shared/plan/source";
import { loopbackFetch, previewSteps, publishPlan, readPreviewSamples, runSteps } from "./preview-content";
import { devVar, ensureDevVars, makePreviewPlan, previewAddresses } from "./preview-setup";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "preview-setup-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("ensureDevVars", () => {
  it("writes .dev.vars from the example when it is missing", () => {
    const app = tmp();
    writeFileSync(path.join(app, ".dev.vars.example"), "DEV_USER_EMAIL=alex@example.com\n");
    expect(ensureDevVars(app)).toBe("created");
    expect(readFileSync(path.join(app, ".dev.vars"), "utf8")).toBe("DEV_USER_EMAIL=alex@example.com\n");
  });

  it("never overwrites a .dev.vars that is already there", () => {
    const app = tmp();
    writeFileSync(path.join(app, ".dev.vars.example"), "DEV_USER_EMAIL=alex@example.com\n");
    writeFileSync(path.join(app, ".dev.vars"), "DEV_USER_EMAIL=mine@example.com\nEXTRA=1\n");
    expect(ensureDevVars(app)).toBe("kept");
    expect(readFileSync(path.join(app, ".dev.vars"), "utf8")).toBe("DEV_USER_EMAIL=mine@example.com\nEXTRA=1\n");
  });

  it("the example the repository holds has a made-up dev account and no COOKIE_DOMAIN", () => {
    const text = readFileSync(path.join(import.meta.dirname, "..", ".dev.vars.example"), "utf8");
    expect(devVar(text, "DEV_USER_EMAIL")).toMatch(/@example\.com$/);
    expect(devVar(text, "COOKIE_DOMAIN")).toBeUndefined();
  });
});

describe("addresses", () => {
  it("names the trip and the portal at the chosen port", () => {
    expect(previewAddresses(5199, "portal.localhost")).toEqual({ trip: "http://localhost:5199/", portal: "http://portal.localhost:5199/" });
    expect(previewAddresses(5199, undefined).portal).toBeNull();
  });
});

describe("makePreviewPlan", () => {
  it("copies the plan and adds a photo credit, leaving the source alone", () => {
    const into = path.join(tmp(), "trip");
    makePreviewPlan(FIXTURE_ROOT, into);
    expect(readFileSync(path.join(into, "data", "images.csv"), "utf8")).toContain("lx-belem-walk,4db92b8684d7");
    expect(() => readFileSync(path.join(FIXTURE_ROOT, "data", "images.csv"))).toThrow();
  });

  it("is rebuilt from scratch each time", () => {
    const into = path.join(tmp(), "trip");
    makePreviewPlan(FIXTURE_ROOT, into);
    mkdirSync(path.join(into, "stale"));
    makePreviewPlan(FIXTURE_ROOT, into);
    expect(() => readFileSync(path.join(into, "stale"))).toThrow();
  });
});

describe("the sample content", () => {
  const steps = previewSteps({ day: "2027-02-09", languages: ["en", "es-MX"], pdf: new Uint8Array([1]) });

  it("makes each write repeatable: a check for what is there, a client key or an id of its own", () => {
    const own = (s: (typeof steps)[number]) => s.alreadyThere ?? (s.json as { client_key?: string; id?: string } | undefined)?.client_key ?? (s.json as { id?: string } | undefined)?.id;
    expect(steps.every((s) => own(s))).toBe(true);
  });

  it("writes nothing the second time: an idea and a document already there are skipped", async () => {
    const writes: string[] = [];
    const there = { backlog: [{ title: "Sunrise swim at Carcavelos beach" }], documents: [{ languages: [{ title: "Sample trip guide" }] }] };
    const fake = (async (url: URL, init: RequestInit) => {
      if (!init.method || init.method === "GET") return Response.json(there);
      writes.push(url.pathname);
      return new Response("{}", { status: 201 });
    }) as unknown as typeof fetch;
    await runSteps("http://localhost:5199/", steps, fake);
    expect(writes).toEqual(["/api/bookings", "/api/journal"]);
  });

  it("creates nothing when the lookup fails, whether it answers an error or does not answer", async () => {
    for (const failing of [async () => new Response("nope", { status: 500 }), async () => Promise.reject(new Error("down"))]) {
      const writes: string[] = [];
      const fake = (async (url: URL, init: RequestInit) => {
        if (!init.method || init.method === "GET") return failing();
        writes.push(url.pathname);
        return new Response("{}", { status: 201 });
      }) as unknown as typeof fetch;
      await expect(runSteps("http://localhost:5199/", steps, fake)).rejects.toThrow(/could not check whether an idea waiting for triage is already there/);
      expect(writes).toEqual([]);
    }
  });

  it("makes each write as a sample account, with the account in the header", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fake = (async (url: URL, init: RequestInit) => {
      if (init.method === "GET" || !init.method) return Response.json({});
      seen.push({ url: String(url), headers: init.headers as Record<string, string> });
      return new Response("{}", { status: 201 });
    }) as unknown as typeof fetch;
    const done = await runSteps("http://localhost:5199/", steps, fake);
    expect(done.every((d) => d.status === 201)).toBe(true);
    expect(seen.map((s) => s.headers["x-dev-user"])).toEqual(steps.map((s) => s.as));
    expect(seen[3].url).toContain("title.es-MX=");
  });

  it("keys the booking by the sample itself, so a preview made from an older sample is not refused (409) and the same sample again adds nothing", async () => {
    const dir = tmp();
    const sample = (target_id: string) => ({ booking: { as: "casey@example.com", target_id, provider: "Sample Stays", confirmation_ref: "SAMPLE1", cost: 240, currency: "EUR", paid_on: "2026-11-24" } });
    const stepsFor = (target_id: string) => {
      writeFileSync(path.join(dir, "preview.json"), JSON.stringify(sample(target_id)));
      return previewSteps({ day: "2027-02-09", languages: ["en"], pdf: new Uint8Array([1]), samples: readPreviewSamples(dir) });
    };
    // The state of an older preview: Casey's booking for another hotel under the key the sample used to have for every trip.
    const stored = new Map<string, string>([["casey@example.com preview-booking-0001", JSON.stringify({ target_id: "old-hotel" })]]);
    const worker = (async (url: URL, init: RequestInit) => {
      if (!init.method || init.method === "GET") return Response.json({});
      const b = JSON.parse(String(init.body)) as { client_key: string; target_id: string };
      const key = `${(init.headers as Record<string, string>)["x-dev-user"]} ${b.client_key}`;
      const content = JSON.stringify({ target_id: b.target_id });
      if (stored.has(key)) return new Response("{}", { status: stored.get(key) === content ? 200 : 409 });
      stored.set(key, content);
      return new Response("{}", { status: 201 });
    }) as unknown as typeof fetch;
    const [first] = await runSteps("http://localhost:5199/", stepsFor("lx-casa-rio"), worker);
    expect(first.status).toBe(201);
    expect((await runSteps("http://localhost:5199/", stepsFor("lx-casa-rio"), worker))[0].status).toBe(200);
    expect((await runSteps("http://localhost:5199/", stepsFor("os-namba-hotel"), worker))[0].status).toBe(201);
    expect((stepsFor("lx-casa-rio")[0].json as { client_key: string }).client_key).toMatch(/^[\w.:-]{8,100}$/);
  });

  it("writes only what a trip's preview.json lists, and none for a trip with no file", () => {
    const dir = tmp();
    expect(previewSteps({ day: "2027-02-09", languages: ["en"], pdf: new Uint8Array([1]), samples: readPreviewSamples(dir) })).toEqual([]);
    writeFileSync(path.join(dir, "preview.json"), JSON.stringify({ journal: { as: "alex@example.com", body: "A first post." } }));
    expect(previewSteps({ day: "2027-02-09", languages: ["en"], pdf: new Uint8Array([1]), samples: readPreviewSamples(dir) }).map((s) => s.path)).toEqual(["/api/journal"]);
    writeFileSync(path.join(dir, "preview.json"), JSON.stringify({ journal: { as: "alex@example.com", body: "x" }, poll: {} }));
    expect(() => readPreviewSamples(dir)).toThrow();
  });
});

describe("another fixture trip's plan", () => {
  /** A fake Worker: the draft answers `version` and a generation; the other calls answer as told. */
  const worker = (opts: { version: number | null; put?: number; publish?: number }) => {
    const calls: string[] = [];
    const bodies: { generation?: string }[] = [];
    const fetchFn = (async (url: URL, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push(`${method} ${new URL(url).pathname} ${(init.headers as Record<string, string>)["x-dev-user"]}`);
      if (method === "GET") return Response.json({ version: opts.version, generation: "3.7" });
      if (method === "PUT") bodies.push(JSON.parse(String(init.body)));
      const status = method === "PUT" ? (opts.put ?? 200) : (opts.publish ?? 200);
      return status < 300 ? new Response("{}", { status }) : Response.json({ error: "No such place" }, { status });
    }) as unknown as typeof fetch;
    return { calls, bodies, fetchFn };
  };
  const OTHER = "http://other.localhost:5199/";

  it("is put into the trip's draft as its owner, at the generation read, then published", async () => {
    const w = worker({ version: null });
    expect(await publishPlan(OTHER, "alex@example.com", emptyPlanSource(), w.fetchFn)).toEqual([{ label: "the plan, published", status: 200 }]);
    expect(w.calls).toEqual(["GET /api/plan/draft alex@example.com", "PUT /api/plan/source alex@example.com", "POST /api/plan/publish alex@example.com"]);
    expect(w.bodies[0].generation).toBe("3.7");
  });

  it("keeps a trip that already has a plan as it is on a restart, so draft edits survive, and puts the fixture back only on a reset", async () => {
    const kept = worker({ version: 2 });
    expect(await publishPlan(OTHER, "alex@example.com", emptyPlanSource(), kept.fetchFn)).toEqual([{ label: "the plan, kept as it is", status: 200 }]);
    expect(kept.calls).toEqual(["GET /api/plan/draft alex@example.com"]);
    const reset = worker({ version: 2 });
    expect(await publishPlan(OTHER, "alex@example.com", emptyPlanSource(), reset.fetchFn, { reset: true })).toEqual([{ label: "the plan, published", status: 200 }]);
    expect(reset.calls).toHaveLength(3);
  });

  it("throws what the Worker said when the plan is refused, a draft that moved, or a publish that fails, and publishes nothing after a refusal", async () => {
    const refused = worker({ version: null, put: 422 });
    await expect(publishPlan(OTHER, "alex@example.com", emptyPlanSource(), refused.fetchFn)).rejects.toThrow(/other\.localhost.*422.*No such place/);
    expect(refused.calls).toHaveLength(2);
    await expect(publishPlan(OTHER, "alex@example.com", emptyPlanSource(), worker({ version: null, put: 409 }).fetchFn)).rejects.toThrow(/409/);
    await expect(publishPlan(OTHER, "alex@example.com", emptyPlanSource(), worker({ version: null, publish: 422 }).fetchFn)).rejects.toThrow(/could not be published.*422/);
  });

  it("reaches the server on this machine with the trip's own name as the Host header", async () => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => res.end(JSON.stringify({ host: req.headers.host, path: req.url, method: req.method, body })));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const port = (server.address() as AddressInfo).port;
      const res = await loopbackFetch(port)(`http://other.localhost:${port}/api/x?y=1`, { method: "POST", body: "{}" });
      expect(await res.json()).toEqual({ host: `other.localhost:${port}`, path: "/api/x?y=1", method: "POST", body: "{}" });
    } finally {
      server.close();
    }
  });
});

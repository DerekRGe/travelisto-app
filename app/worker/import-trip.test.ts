/**
 * The importer (roadmap 3.6, scripts/import-trip.ts) against the real Worker in the Node harness: an older app's database dump is
 * converted and loaded through the operator import route, the row counts are checked against the trip's own, plan photos and
 * tickets and journal photos are stored through the operator file route (roadmap 3.12), and a plan is uploaded.
 The plan goes through the real plan routes with the triage token (worker/plan/routes.ts).
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { oldDump } from "../scripts/import/test-dump";
import { run } from "../scripts/import-trip";
import { fixtureSettings } from "../src/test/trip-settings";
import worker from "./index";
import { ADMIN_TOKEN, createHarness, type Harness, TRIAGE_TOKEN } from "./test-harness";

const TRIP = { id: "imported", host: "imported.test" };
const SETTINGS = path.join(FIXTURE_ROOT, "trip.json");
const scratch: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "import-trip-worker-"));
  scratch.push(d);
  return d;
};

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
  await h.addTrip(TRIP.id, TRIP.host, fixtureSettings());
}, 60_000);
afterAll(async () => {
  await h?.dispose();
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
});


let tamperStats: "votes" | "fx_days" | null = null;
/** Requests the engine answers with its change limit once, and what happens while the importer waits. */
let busyOnce: RegExp | null = null;
/** Requests something in front of the engine refuses every time. */
let busyAlways: RegExp | null = null;
let whileWaiting: () => Promise<void> = async () => {};
const world = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const req = new Request(`http://${TRIP.host}${url.pathname}${url.search}`, { ...(init as RequestInit), headers: { "cf-connecting-ip": "203.0.113.7", ...((init?.headers as Record<string, string>) ?? {}) } });
  if (busyOnce?.test(`${req.method} ${url.pathname}`)) {
    busyOnce = null;
    return new Response(JSON.stringify({ error: "Too many changes; try again in a minute" }), { status: 429, headers: { "retry-after": "60" } });
  }
  if (busyAlways?.test(`${req.method} ${url.pathname}`)) return new Response("slow down", { status: 429, headers: { "retry-after": "10" } });
  const res = await worker.fetch(req, h.env, { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext);
  if (tamperStats && url.pathname.endsWith("/db/stats")) {
    const body = (await res.json()) as { tables: Record<string, number> };
    body.tables[tamperStats] = (body.tables[tamperStats] ?? 0) + 1;
    return new Response(JSON.stringify(body), { status: res.status, headers: res.headers });
  }
  return res;
}) as typeof fetch;

async function cli(argv: string[], env: Record<string, string> = { TRIP_ADMIN_TOKEN: ADMIN_TOKEN, TRIAGE_TOKEN }) {
  const lines: string[] = [];
  const code = await run(argv, { env, fetch: world, sleep: () => whileWaiting(), out: (l) => lines.push(l), now: () => new Date("2026-12-25T00:00:00Z") });
  return { code, text: lines.join("\n") };
}

const roster = () => {
  const f = path.join(tmp(), "roster.json");
  writeFileSync(f, JSON.stringify([{ id: "seed-alex", name: "Alex", email: "alex@example.test" }, { id: "seed-blair", name: "Blair" }]));
  return f;
};
const dump = () => {
  const f = path.join(tmp(), "old.sql");
  writeFileSync(f, oldDump());
  return f;
};
const TICKET = "uploads/item-1/at-1-ticket.pdf";
const PHOTO = "journal/j-1/ph-1";
const filesDir = () => {
  const d = tmp();
  for (const k of [TICKET, PHOTO]) {
    mkdirSync(path.dirname(path.join(d, k)), { recursive: true });
    writeFileSync(path.join(d, k), `object ${k}`);
  }
  return d;
};
/** The fixture plan with no photos of its places: these tests hand over the tickets and the journal's photos, and the plan's photos have tests of their own. */
function planWithoutPhotos(): string {
  const dir = path.join(tmp(), "plan");
  cpSync(FIXTURE_ROOT, dir, { recursive: true });
  rmSync(path.join(dir, "data", "images.csv"));
  return dir;
}
const base = (extra: string[]) => [planWithoutPhotos(), "--trip", TRIP.id, "--url", "http://localhost", "--settings", SETTINGS, "--out", tmp(), ...extra];

beforeEach(async () => {
  await h.reset();
  tamperStats = null;
  busyOnce = null;
  busyAlways = null;
  whileWaiting = async () => {};
  // `reset` empties the sample trip; the imported trip's own database is replaced too.
  const keys = (await h.files.list({ prefix: "trips/" })).objects.map((o) => o.key);
  if (keys.length) await h.files.delete(keys);
});

describe("import-trip against the Worker", () => {
  it("loads an older app's database through the operator route, with people as account ids and every count checked", async () => {
    const { code, text } = await cli(base(["--database", dump(), "--roster", roster(), "--only", "database"]));
    expect(text).toMatch(/Importing the database into imported/);
    expect(text).toMatch(/row counts in the trip's database: match the file/);
    expect(code, text).toBe(0);
    const q = async (sql: string) => (await h.tripDbFor(TRIP.id).prepare(sql).all()).results as Record<string, unknown>[];
    expect((await q("SELECT user_id FROM votes ORDER BY user_id")).map((r) => r.user_id)).toEqual(["ghost:Dana", "seed-alex", "seed-blair"]);
    expect((await q("SELECT paid_by_id, split_ids FROM expenses"))[0]).toEqual({ paid_by_id: "seed-alex", split_ids: '["seed-alex","seed-blair"]' });
    expect((await q("SELECT author_id FROM journal_posts"))[0].author_id).toBe("seed-alex");
    expect(text).toMatch(/placeholders to assign: 1/); // Dana
  });

  it("stops with a nonzero exit when the trip's counts differ from the file's after the import", async () => {
    tamperStats = "votes";
    const { code, text } = await cli(base(["--database", dump(), "--roster", roster(), "--only", "database"]));
    expect(code).toBe(1);
    expect(text).toMatch(/votes: 3 written, 4 in the trip's database/);
    expect(text).toMatch(/NOT DONE: 1 table\(s\) differ after the import/);
  });

  it("is not put off by a rate the timer stored between the import and the count", async () => {
    tamperStats = "fx_days";
    const { code, text } = await cli(base(["--database", dump(), "--roster", roster(), "--only", "database"]));
    expect(text).toMatch(/row counts in the trip's database: match the file/);
    expect(code, text).toBe(0);
  });

  it.each([
    ["missing", { TRIP_ADMIN_TOKEN: ADMIN_TOKEN }, /TRIAGE_TOKEN/],
    ["wrong", { TRIP_ADMIN_TOKEN: ADMIN_TOKEN, TRIAGE_TOKEN: "another" }, /401/],
  ])("writes nothing, the database included, when the plan's token is %s", async (_how, env, message) => {
    await expect(cli(base(["--database", dump(), "--roster", roster()]), env)).rejects.toThrow(message);
    expect((await h.tripDbFor(TRIP.id).prepare("SELECT COUNT(*) AS n FROM votes").first<{ n: number }>())?.n).toBe(0);
  });

  it("refuses to import a database into a trip that already holds data", async () => {
    await cli(base(["--database", dump(), "--only", "database"]));
    await expect(cli(base(["--database", dump(), "--only", "database"]))).rejects.toThrow(/import refused|409/);
  });

  it("uploads the plan, checks it with the engine, and refuses to replace a draft that is not empty unless asked", async () => {
    const first = await cli(base(["--only", "plan", "--publish"]));
    expect(first.code, first.text).toBe(0);
    expect(first.text).toMatch(/the engine's check: ok/);
    expect(first.text).toMatch(/published as version 1/);
    expect((await h.tripDbFor(TRIP.id).prepare("SELECT COUNT(*) AS n FROM plan_items WHERE kind='hotel'").first<{ n: number }>())?.n).toBeGreaterThan(0);

    const again = await cli(base(["--only", "plan"]));
    expect(again.code).toBe(1);
    expect(again.text).toMatch(/draft plan is not empty. Nothing was uploaded/);

    const replaced = await cli(base(["--only", "plan", "--replace"]));
    expect(replaced.code, replaced.text).toBe(0);
  });

  it("goes on after the engine's change limit, in the catalogue and the plan, and never over an edit made during the wait", async () => {
    for (const limited of [/POST .*\/catalogue\/seed$/, /PUT .*\/plan\/source$/]) {
      busyOnce = limited;
      const ok = await cli(base(["--only", "plan,catalogue", "--replace"]));
      expect(ok.code, ok.text).toBe(0);
      expect(ok.text).toMatch(/limit of changes a minute is reached; going on in 60 s/);
    }
    const headers = { authorization: `Bearer ${TRIAGE_TOKEN}`, "content-type": "application/json" };
    busyOnce = /PUT .*\/plan\/source$/;
    whileWaiting = async () => {
      const { source } = (await (await world("http://localhost/api/triage/plan/draft", { headers })).json()) as { source: { items: { restaurants: { rows: Record<string, string>[] } } } };
      const row = source.items.restaurants.rows[0];
      const edit = await world(`http://localhost/api/triage/plan/items/${row.id}`, { method: "PUT", headers, body: JSON.stringify({ kind: "restaurant", data: { ...row, name_en: "Edited during the wait" } }) });
      expect(edit.status, await edit.clone().text()).toBe(200);
    };
    await expect(cli(base(["--only", "plan", "--replace"]))).rejects.toThrow(/plan\/source -> 409/);
    expect((await h.tripDbFor(TRIP.id).prepare("SELECT COUNT(*) AS n FROM plan_items WHERE data LIKE '%Edited during the wait%'").first<{ n: number }>())?.n).toBe(1);
  });

  it("puts tickets and journal photos through the admin file route under their old keys, resumably, and lists every key back", async () => {
    const args = base(["--database", dump(), "--roster", roster(), "--files", filesDir()]);
    const first = await cli(args.concat(["--only", "database,files"]));
    expect(first.text).toMatch(/tickets and journal photos \(2\): 2 uploaded, 0 already on the trip, 0 problem/);
    expect(first.text).toMatch(/tickets that open through the engine: 1 of 1/);
    expect(first.code, first.text).toBe(0);
    expect(first.text).not.toMatch(/r2-put|wrangler/);
    const stored = await h.files.get(`trips/${TRIP.id}/${TICKET}`);
    expect(await stored?.text()).toBe(`object ${TICKET}`);
    expect(stored?.httpMetadata?.contentType).toBe("application/pdf");
    expect((await h.files.get(`trips/${TRIP.id}/${PHOTO}`))?.httpMetadata?.contentType).toBe("image/webp");

    // A second run finds both there at the file's size and sends nothing.
    const second = await cli(args.concat(["--only", "files"]));
    expect(second.text).toMatch(/0 uploaded, 2 already on the trip/);
    expect(second.code, second.text).toBe(0);

    // A key that holds something else is reported, never overwritten.
    await h.files.put(`trips/${TRIP.id}/${PHOTO}`, "someone else's bytes, longer than the file");
    const third = await cli(args.concat(["--only", "files"]));
    expect(third.code).toBe(1);
    expect(third.text).toMatch(/the trip already holds it at \d+ bytes/);
    expect(await (await h.files.get(`trips/${TRIP.id}/${PHOTO}`))?.text()).toBe("someone else's bytes, longer than the file");
  });

  it("tells a ticket it could not check from one that does not open", async () => {
    const args = base(["--database", dump(), "--roster", roster(), "--files", filesDir()]);
    busyAlways = /GET \/api\/triage\/files\//;
    const limited = await cli(args.concat(["--only", "database,files"]));
    expect(limited.code).toBe(1);
    expect(limited.text).toMatch(/NOT DONE: 1 ticket\(s\) not checked: too many requests/);
    expect(limited.text).not.toMatch(/do not open/);

    busyAlways = null;
    await h.tripDbFor(TRIP.id).prepare("DELETE FROM attachments").run();
    const missing = await cli(args.concat(["--only", "files"]));
    expect(missing.code).toBe(1);
    expect(missing.text).toMatch(/NOT DONE: 1 ticket\(s\) do not open$/m);
  });

  it("reads the trip's settings with the admin token when --settings is not given", async () => {
    const out = tmp();
    const { code, text } = await cli([planWithoutPhotos(), "--trip", TRIP.id, "--url", "http://localhost", "--out", out, "--only", "files"]);
    expect(code, text).toBe(0);
    expect(text).toMatch(/Plan:/);
  });
});

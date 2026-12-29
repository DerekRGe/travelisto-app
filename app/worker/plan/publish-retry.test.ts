/**
 * Retrying a failed publish, and remembering why it failed (roadmap 3.13). The invariants:
 *  - a retry after a failed publish goes through at once, by anyone, for any state of the draft; the failed attempt's files were in keys of
 *    its own (roadmap H.8), are never served, and are removed when no row lists them;
 *  - two publishes at once still lose to each other (the lease), and a crashed one frees the lease by itself after two minutes;
 *  - a version row never points at missing or mixed files: it lists the five keys of ONE attempt, recorded only after it wrote them all;
 *  - the last publish that did not go through is kept for the History page and cleared by the next one that does.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import { readPlanFolder } from "../../scripts/plan-folder";
import type { PlanSource } from "../../src/shared/plan/source";
import { createHarness, type Harness } from "../test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const MUM = { as: "mum@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
  expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
});

const NAMES = ["content", "family", "pages", "private", "source"];
/** The copies at the fixed keys a Worker from before roadmap H.8 reads, written once a version is recorded. */
const keys = (v: number) => NAMES.map((n) => `trips/fixture/plan/v${v}/${n}.json`);
/** The keys a version's row lists: one attempt's own folder. */
const listed = async (v: number) => {
  const r = await h.tripDb.prepare("SELECT files FROM plan_versions WHERE version=?").bind(v).first<{ files: string }>();
  return Object.fromEntries(Object.entries(JSON.parse(r!.files) as Record<string, { key: string }>).map(([n, f]) => [n, `trips/fixture/${f.key}`]));
};
/** Everything a recorded version keeps: its attempt's five files and their fixed copies. */
const versionFiles = async (v: number) => [...Object.values(await listed(v)), ...keys(v)].sort();
const stored = async () => (await h.files.list({ prefix: "trips/fixture/plan/" })).objects.map((o) => o.key).sort();
const text = async (key: string) => (await h.files.get(key))!.text();
const count = async (sql: string) => (await h.tripDb.prepare(sql).first<{ n: number }>())!.n;
const row = (): Record<string, string> => structuredClone(fixture.items.restaurants.rows[0]);
const rename = (name: string, who = BLAIR) => h.call("PUT", `/api/plan/items/${row().id}`, { kind: "restaurant", data: { ...row(), name_en: name } }, who);
const publish = (who = BLAIR) => h.call("POST", "/api/plan/publish", {}, who);
const lease = async () => (await h.tripDb.prepare("SELECT value, updated_at FROM meta WHERE key='plan:publish_lease'").first<{ value: string; updated_at: string }>()) ?? null;
const failure = async (who = BLAIR) => (await h.call("GET", "/api/plan/versions", undefined, who)).json.last_publish_failure;

/** Every file of a version comes from one attempt: its row lists one attempt's folder, they carry one build stamp, and the fixed copies are the same files. */
async function expectOneAttempt(v: number) {
  const files = await listed(v);
  expect(Object.keys(files).sort()).toEqual(NAMES);
  expect(new Set(Object.values(files).map((k) => k.split("/").slice(0, -1).join("/"))).size, "one attempt's folder").toBe(1);
  const stamps = new Set<string>();
  for (const name of ["content", "pages", "private", "family"]) {
    const stamp = JSON.parse(await text(files[name])).generatedAt;
    if (stamp !== undefined) stamps.add(stamp);
  }
  expect(stamps.size, "one generatedAt across the built files that carry one").toBe(1);
  for (const name of NAMES) expect(await text(`trips/fixture/plan/v${v}/${name}.json`), `the fixed copy of ${name}`).toBe(await text(files[name]));
}

/** The bucket as the Worker sees it, with the Nth put (from now) refused: a publish that dies part-way through its files. */
function failNthPut(n: number) {
  const real = h.env.FILES!;
  let puts = 0;
  h.env.FILES = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === "put")
        return (...a: Parameters<R2Bucket["put"]>) => (++puts === n ? Promise.reject(new Error("injected R2 failure")) : target.put(...a));
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return () => {
    h.env.FILES = real;
  };
}

describe("a retry after a failed publish", () => {
  it("goes through at once, when the version row failed; the failed attempt's files are gone", async () => {
    h.failD1(/INSERT INTO plan_versions/);
    expect((await publish()).status).toBe(500);
    expect(await stored()).toEqual([]);
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(0);
    expect((await lease())?.value).toMatch(/^failed:/);

    const retry = await publish();
    expect(retry.status, retry.text).toBe(200);
    expect(retry.json.version).toBe(1);
    expect(await stored()).toEqual(await versionFiles(1));
    await expectOneAttempt(1);
    expect(await lease()).toBeNull();
  });

  it("when it dies part-way through the files, its two are removed and the retry writes all five of its own", async () => {
    const restore = failNthPut(3);
    try {
      expect((await publish()).status).toBe(500);
    } finally {
      restore();
    }
    expect((await stored()).length, "the two it wrote are removed").toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(0);
    const retry = await publish();
    expect(retry.status, retry.text).toBe(200);
    expect(await stored()).toEqual(await versionFiles(1));
    await expectOneAttempt(1);
  });

  it("by a different person, and for a draft that changed in between: all five files are the retry's, none the failed attempt's", async () => {
    expect((await rename("Before The Failure")).status).toBe(200);
    h.failD1(/INSERT INTO plan_versions/);
    expect((await publish(BLAIR)).status).toBe(500);
    expect(await stored(), "the failed attempt left nothing").toEqual([]);

    expect((await rename("After The Failure", ALEX)).status).toBe(200);
    const retry = await publish(ALEX);
    expect(retry.status, retry.text).toBe(200);
    for (const n of ["content", "source"]) expect(await text(`trips/fixture/plan/v1/${n}.json`), n).toContain("After The Failure");
    for (const n of NAMES) expect(await text(`trips/fixture/plan/v1/${n}.json`), n).not.toContain("Before The Failure");
    await expectOneAttempt(1);
    expect((await h.tripDb.prepare("SELECT published_by_id FROM plan_versions").first<{ published_by_id: string }>())!.published_by_id).toBe(h.id("Alex"));
    // The changes of both edits are carried by the one version.
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE version IS NULL")).toBe(0);
  });

  it("after a published version 1, a failed version 2 is retried at once and version 1's files are never touched", async () => {
    expect((await publish()).status).toBe(200);
    const v1 = await Promise.all(keys(1).map(text));
    expect((await rename("Second")).status).toBe(200);
    h.failD1(/INSERT INTO plan_versions/);
    expect((await publish()).status).toBe(500);
    expect((await publish(ALEX)).json.version).toBe(2);
    expect(await Promise.all(keys(1).map(text))).toEqual(v1);
    await expectOneAttempt(2);
  });

  it("a number somebody else already published is never written over: the retry is refused and its own files removed", async () => {
    h.failD1(/INSERT INTO plan_versions/);
    expect((await publish()).status).toBe(500);
    // The retry has written its files and is about to record version 1; another publish records version 1 at that moment.
    const hold = h.hold(/INSERT INTO plan_versions/);
    const retry = publish(ALEX);
    await hold.reached;
    const other = JSON.stringify({ content: { key: "plan/v1/a-other/content.json", bytes: 1 } });
    await h.tripDb.prepare("INSERT INTO plan_versions (version, published_at, published_by_id, summary, counts, files) VALUES (1, ?, ?, NULL, NULL, ?)").bind(new Date().toISOString(), h.id("Blair"), other).run();
    hold.release();
    expect((await retry).status).toBe(409);
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(1);
    expect((await h.tripDb.prepare("SELECT files FROM plan_versions").first<{ files: string }>())!.files).toBe(other);
    expect(await stored(), "neither the retry's files nor fixed copies").toEqual([]);
  });
});

describe("two publishes at once still lose to each other", () => {
  it("while one is running, a second is refused; the first finishes with all five of its own files", async () => {
    const hold = h.hold(/INSERT INTO plan_versions/);
    const first = publish(BLAIR);
    await hold.reached;
    expect((await lease())?.value).toMatch(/^running:/);
    const second = await publish(ALEX);
    expect(second.status).toBe(409);
    expect(second.json.error).toContain("Another publish");
    hold.release();
    const done = await first;
    expect(done.status, done.text).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(1);
    expect(await stored()).toEqual(await versionFiles(1));
    await expectOneAttempt(1);
    expect(await lease()).toBeNull();
  });

  it("a publish that died without saying so (its lease is old) no longer blocks; a young one still does", async () => {
    const put = (at: string) => h.tripDb.prepare("INSERT OR REPLACE INTO meta (key,value,updated_at) VALUES ('plan:publish_lease','running:gone',?)").bind(at).run();
    await put(new Date(Date.now() - 30_000).toISOString());
    expect((await publish()).status).toBe(409);
    await put(new Date(Date.now() - 3 * 60_000).toISOString());
    const r = await publish();
    expect(r.status, r.text).toBe(200);
    expect(await lease()).toBeNull();
  });

  it("a publish that finished between another's read of the draft and its lease is not written over", async () => {
    // B reads the draft (no version yet) and builds; A records version 1 before B takes the lease: B must not write under version 1.
    expect((await rename("Before")).status).toBe(200);
    const hold = h.hold(/INSERT INTO meta \(key,value,updated_at\) VALUES \(\?,\?,\?\) ON CONFLICT/);
    const b = publish(ALEX);
    await hold.reached;
    const a = await publish(BLAIR);
    expect(a.status, a.text).toBe(200);
    const v1 = await Promise.all(keys(1).map(text));
    hold.release();
    const lost = await b;
    expect(lost.status).toBe(409);
    expect(await Promise.all(keys(1).map(text))).toEqual(v1);
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(1);
  });
});

describe("why the last publish did not go through", () => {
  const breakDay = async () => {
    const day = fixture.days[0];
    const stops = [...((day.data.stops as unknown[]) ?? []), { time: "21:00", title: "A stop on nothing", ref: "no-such-id" }];
    expect((await h.call("PUT", `/api/plan/days/${day.name.slice(0, 10)}`, { data: { ...day.data, stops }, body: day.body }, BLAIR)).status).toBe(200);
    return { day, stops };
  };

  it("a refused publish is remembered: when, by whom, how many problems and the first messages", async () => {
    expect(await failure()).toBeNull();
    await breakDay();
    const r = await publish(BLAIR);
    expect(r.status).toBe(422);
    const f = await failure(ALEX);
    expect(f).toMatchObject({ kind: "errors", by: "Blair", by_id: h.id("Blair"), count: r.json.errors.length, messages: r.json.errors });
    expect(f.messages.join("\n")).toContain('refs unknown id "no-such-id"');
    expect(f.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // Travelers read it too (they see the History page); the draft payload carries it as well.
    expect((await failure(BLAIR)).kind).toBe("errors");
    expect((await h.call("GET", "/api/plan/draft", undefined, BLAIR)).json.last_publish_failure.kind).toBe("errors");
    // A follower is not let in at all.
    expect((await h.call("GET", "/api/plan/versions", undefined, MUM)).status).toBe(403);
  });

  it("keeps at most ten messages, each cut short, and the count of them all", async () => {
    await breakDay();
    const many = fixture.days.map((d) => d.name.slice(0, 10));
    expect(many).not.toHaveLength(0);
    for (const date of many) {
      const d = fixture.days.find((x) => x.name.startsWith(date))!;
      const stops = [...((d.data.stops as unknown[]) ?? []), ...Array.from({ length: 4 }, (_v, i) => ({ time: "21:00", title: `Nothing ${i}`, ref: `no-such-id-${i}-${"x".repeat(400)}` }))];
      expect((await h.call("PUT", `/api/plan/days/${date}`, { data: { ...d.data, stops }, body: d.body }, BLAIR)).status).toBe(200);
    }
    expect((await publish()).status).toBe(422);
    const f = await failure();
    expect(f.count).toBeGreaterThan(10);
    expect(f.messages).toHaveLength(10);
    for (const m of f.messages) expect(m.length).toBeLessThanOrEqual(300);
  });

  it("a publish that failed half-way is remembered with its step, the retry clears it, and nothing is kept once it has gone through", async () => {
    h.failD1(/INSERT INTO plan_versions/);
    expect((await publish(ALEX)).status).toBe(500);
    expect(await failure()).toMatchObject({ kind: "failed", step: "record", by: "Alex", by_id: h.id("Alex") });
    expect((await publish(BLAIR)).status).toBe(200);
    expect(await failure()).toBeNull();
    expect((await h.call("GET", "/api/plan/draft", undefined, BLAIR)).json.last_publish_failure).toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'plan:publish_%'")).toBe(0);
  });

  it("a failure of the files step says files", async () => {
    const restore = failNthPut(2);
    try {
      expect((await publish()).status).toBe(500);
    } finally {
      restore();
    }
    expect(await failure()).toMatchObject({ kind: "failed", step: "files" });
  });

  it("failing to write the note does not hide the real failure: the publish still answers its own error, and the retry is not blocked", async () => {
    h.failD1(/INSERT INTO plan_versions/);
    h.failD1(/UPDATE meta SET value=\? WHERE key=\? AND value=\?/);
    expect((await publish()).status).toBe(500);
    // The lease could not be marked failed, so it is still `running` and young: that is the 2-minute fallback.
    expect((await lease())?.value).toMatch(/^running:/);
    expect((await publish()).status).toBe(409);
  });

  it("a refusal because nothing changed is not a failure", async () => {
    expect((await publish()).status).toBe(200);
    expect((await publish()).status).toBe(409);
    expect(await failure()).toBeNull();
  });
});

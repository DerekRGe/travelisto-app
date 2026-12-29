/**
 * Version history, roll back and the change log (roadmap 3.4). The done-when in miniature: publish version 1, edit, publish version 2, and
 * an owner restores version 1 as a NEW version 3, with versions 1 and 2 and their files still there and the log saying who did what.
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
const STRANGER = { as: "stranger@example.com" };
const TRIAGE = { triage: true };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
});

const row = (): Record<string, string> => structuredClone(fixture.items.restaurants.rows[0]);
const rename = (name: string, who = BLAIR) => h.call("PUT", `/api/plan/items/${row().id}`, { kind: "restaurant", data: { ...row(), name_en: name } }, who);
const publish = async (summary?: string) => {
  const r = await h.call("POST", "/api/plan/publish", summary ? { summary } : {}, ALEX);
  expect(r.status, r.text).toBe(200);
  return r.json.version as number;
};
const count = async (sql: string) => (await h.tripDb.prepare(sql).first<{ n: number }>())!.n;
const storedKeys = async () => (await h.files.list({ prefix: "trips/fixture/plan/" })).objects.map((o) => o.key).sort();
const fileText = async (key: string) => (await h.files.get(key))!.text();
const draft = async () => (await h.call("GET", "/api/plan/draft", undefined, ALEX)).json;
/** The key a version's row lists for one of its files (roadmap H.8: one publish attempt's own folder), which every reader follows. */
const recordedKey = async (v: number, name: string) => {
  const row = await h.tripDb.prepare("SELECT files FROM plan_versions WHERE version=?").bind(v).first<{ files: string }>();
  return `trips/fixture/${(JSON.parse(row!.files) as Record<string, { key: string }>)[name].key}`;
};
/** A recorded version's files: its attempt's five, and the copies at the fixed keys a Worker from before H.8 reads. */
const versionFiles = async (v: number) => [
  ...(await Promise.all(["content", "family", "pages", "private", "source"].map((n) => recordedKey(v, n)))),
  ...["content", "family", "pages", "private", "source"].map((n) => `trips/fixture/plan/v${v}/${n}.json`),
];
/** A built file without what differs between two builds of the same plan. */
const stable = (text: string) => JSON.stringify(JSON.parse(text), (k, v) => (k === "generatedAt" || k === "commit" ? undefined : v));

/** Version 1 (the fixture), then an edit published as version 2. */
async function twoVersions() {
  expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
  expect(await publish("first")).toBe(1);
  expect((await rename("Renamed In Two")).status).toBe(200);
  expect(await publish("renamed")).toBe(2);
}

describe("roll back", () => {
  it("an owner restores version 1 as version 3: the plan served is version 1's, nothing of history is rewritten", async () => {
    await twoVersions();
    const v1Content = await fileText("trips/fixture/plan/v1/content.json");
    const before = await storedKeys();

    const r = await h.call("POST", "/api/plan/versions/1/restore", {}, ALEX);
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ version: 3, restored_from: 1, discarded: 0 });

    // The plan people read is version 1's again (a new build: only its stamp differs).
    const served = await h.call("GET", "/content/content.json", undefined, BLAIR);
    expect(served.headers.get("x-plan-version")).toBe("3");
    expect(stable(served.text)).toBe(stable(v1Content));
    expect(served.text).not.toContain("Renamed In Two");
    // The draft is version 1's source, and it is not ahead of anything.
    const d = await draft();
    expect(d).toMatchObject({ version: 3, unpublished: 0 });
    expect(JSON.stringify(d.source)).toBe(await fileText("trips/fixture/plan/v1/source.json"));
    // Versions 1 and 2 are still there with every file, and 3 has its own.
    expect(await storedKeys()).toEqual([...before, ...(await versionFiles(3))].sort());
    const versions = (await h.call("GET", "/api/plan/versions", undefined, BLAIR)).json.versions;
    expect(versions.map((v: { version: number; restored_from: number | null; restorable: boolean }) => [v.version, v.restored_from, v.restorable])).toEqual([[3, 1, true], [2, null, true], [1, null, true]]);
    expect(versions[0]).toMatchObject({ by: "Alex", by_id: h.id("Alex"), summary: null });
    expect(versions[0].counts).not.toHaveProperty("restoredFrom");
    // The restore is a line in the log, carried by version 3.
    const log = (await h.call("GET", "/api/plan/changes?version=3", undefined, BLAIR)).json.changes;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ tbl: "plan", event: "restore", of: 1, by: "Alex", discarded: false, diff: { kind: "counts" } });
  });

  it("a restore can itself be rolled back: version 2 comes back as version 4", async () => {
    await twoVersions();
    expect((await h.call("POST", "/api/plan/versions/1/restore", {}, ALEX)).json.version).toBe(3);
    const r = await h.call("POST", "/api/plan/versions/2/restore", {}, ALEX);
    expect(r.json).toMatchObject({ version: 4, restored_from: 2 });
    expect((await h.call("GET", "/content/content.json", undefined, BLAIR)).text).toContain("Renamed In Two");
  });

  it("restoring the plan that is already published is refused, and says so", async () => {
    await twoVersions();
    const r = await h.call("POST", "/api/plan/versions/2/restore", {}, ALEX);
    expect(r.status).toBe(409);
    expect(r.json.reason).toBe("already_current");
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(2);
  });

  it("only an owner: a traveler, the triage token and a follower are refused, and nothing changes", async () => {
    await twoVersions();
    for (const [who, path] of [
      [BLAIR, "/api/plan/versions/1/restore"],
      [TRIAGE, "/api/triage/plan/versions/1/restore"],
      [MUM, "/api/plan/versions/1/restore"],
    ] as const) {
      expect((await h.call("POST", path, {}, who)).status, path).toBe(403);
    }
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(2);
    expect((await draft()).unpublished).toBe(0);
  });

  it("an unknown version is a 404", async () => {
    await twoVersions();
    expect((await h.call("POST", "/api/plan/versions/9/restore", {}, ALEX)).status).toBe(404);
    expect((await h.call("POST", "/api/plan/versions/abc/restore", {}, ALEX)).status).toBe(404);
  });

  it("a version published before versions kept their source cannot be restored, and says why", async () => {
    await twoVersions();
    await h.files.delete(await recordedKey(1, "source"));
    await h.files.delete("trips/fixture/plan/v1/source.json");
    const files = JSON.parse((await h.tripDb.prepare("SELECT files FROM plan_versions WHERE version=1").first<{ files: string }>())!.files);
    delete files.source;
    await h.tripDb.prepare("UPDATE plan_versions SET files=? WHERE version=1").bind(JSON.stringify(files)).run();
    const r = await h.call("POST", "/api/plan/versions/1/restore", {}, ALEX);
    expect(r.status).toBe(422);
    expect(r.json.reason).toBe("no_source");
    expect(r.json.error).toContain("before versions kept their source");
    expect((await h.call("GET", "/api/plan/versions", undefined, ALEX)).json.versions.find((v: { version: number }) => v.version === 1).restorable).toBe(false);
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(2);
  });

  it("a version whose source no longer passes the checks is refused before the draft is touched", async () => {
    await twoVersions();
    const source = JSON.parse(await fileText("trips/fixture/plan/v1/source.json")) as PlanSource;
    source.days[0].data.date = "1999-01-01";
    await h.files.put(await recordedKey(1, "source"), JSON.stringify(source));
    expect((await rename("Unpublished Edit")).status).toBe(200);
    const r = await h.call("POST", "/api/plan/versions/1/restore", { discard: true }, ALEX);
    expect(r.status).toBe(422);
    expect(r.json.errors.length).toBeGreaterThan(0);
    expect((await draft()).unpublished).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE version=0")).toBe(0);
  });
});

describe("unpublished changes", () => {
  it("a restore needs `discard` when the draft has changes, and the discarded changes stay in the log, marked", async () => {
    await twoVersions();
    expect((await rename("Never Published")).status).toBe(200);

    const refused = await h.call("POST", "/api/plan/versions/1/restore", {}, ALEX);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ reason: "unpublished_changes", unpublished: 1 });
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(2);
    expect((await draft()).unpublished).toBe(1);

    const r = await h.call("POST", "/api/plan/versions/1/restore", { discard: true }, ALEX);
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ version: 3, discarded: 1 });
    expect((await draft()).unpublished).toBe(0);

    // Nothing was deleted: the edit is still there, stamped version 0 (carried by no version).
    const thrown = (await h.call("GET", "/api/plan/changes?version=0", undefined, BLAIR)).json;
    expect(thrown.total).toBe(1);
    expect(thrown.changes[0]).toMatchObject({ discarded: true, version: 0, tbl: "plan_items", by: "Blair", diff: { kind: "row", fields: [{ field: "name_en", op: "changed", from: "Renamed In Two", to: "Never Published" }] } });
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE version IS NULL")).toBe(0);
    // Version 3 carries only the restore.
    expect((await h.call("GET", "/api/plan/changes?version=3", undefined, BLAIR)).json.changes.map((c: { event?: string }) => c.event)).toEqual(["restore"]);
  });

  it("reset puts the draft back to the published source, makes no version, and keeps the discarded changes", async () => {
    await twoVersions();
    expect((await rename("Draft Only")).status).toBe(200);
    expect((await draft()).unpublished).toBe(1);

    const r = await h.call("POST", "/api/plan/draft/reset", {}, ALEX);
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ reset: true, version: 2, discarded: 1, unpublished: 0 });
    const d = await draft();
    expect(d).toMatchObject({ version: 2, unpublished: 0 });
    expect(JSON.stringify(d.source)).toBe(await fileText("trips/fixture/plan/v2/source.json"));
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(2);
    const thrown = (await h.call("GET", "/api/plan/changes?version=0", undefined, BLAIR)).json.changes;
    expect(thrown.map((c: { event?: string; tbl: string }) => c.event ?? c.tbl)).toEqual(["reset", "plan_items"]);
    // The next publish has nothing to carry.
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(409);
  });

  it("reset with nothing to discard changes nothing; with nothing published it is refused", async () => {
    expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
    const none = await h.call("POST", "/api/plan/draft/reset", {}, ALEX);
    expect(none.status).toBe(409);
    expect(none.json.error).toContain("Nothing has been published");
    await publish();
    expect((await h.call("POST", "/api/plan/draft/reset", {}, ALEX)).json).toMatchObject({ reset: false, unpublished: 0 });
  });

  it("reset is for owners only", async () => {
    await twoVersions();
    expect((await rename("Draft Only")).status).toBe(200);
    for (const [who, path] of [
      [BLAIR, "/api/plan/draft/reset"],
      [TRIAGE, "/api/triage/plan/draft/reset"],
      [MUM, "/api/plan/draft/reset"],
    ] as const) {
      expect((await h.call("POST", path, {}, who)).status, path).toBe(403);
    }
    expect((await draft()).unpublished).toBe(1);
  });

  it("a reset of a version with no kept source is refused", async () => {
    await twoVersions();
    await h.files.delete(await recordedKey(2, "source"));
    expect((await rename("Draft Only")).status).toBe(200);
    const r = await h.call("POST", "/api/plan/draft/reset", {}, ALEX);
    expect(r.status).toBe(409);
    expect(r.json.error).toContain("before versions kept their source");
    expect((await draft()).unpublished).toBe(1);
  });
});

describe("a failure half-way leaves a state a retry finishes", () => {
  it("step 1 failing leaves the draft and its changes exactly as they were", async () => {
    await twoVersions();
    expect((await rename("Draft Only")).status).toBe(200);
    h.failD1(/UPDATE plan_changes SET version=0/);
    expect((await h.call("POST", "/api/plan/versions/1/restore", { discard: true }, ALEX)).status).toBe(500);
    expect(await draft()).toMatchObject({ version: 2, unpublished: 1 });
    expect(JSON.stringify((await draft()).source)).toContain("Draft Only");
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE version=0")).toBe(0);
    expect((await h.call("POST", "/api/plan/versions/1/restore", { discard: true }, ALEX)).status).toBe(200);
  });

  it("the publish failing after the draft was replaced: the draft is version 1's, a retry publishes without discarding or logging twice", async () => {
    await twoVersions();
    expect((await rename("Draft Only")).status).toBe(200);
    h.failD1(/INSERT INTO plan_versions/);
    expect((await h.call("POST", "/api/plan/versions/1/restore", { discard: true }, ALEX)).status).toBe(500);

    // The half state: the draft is version 1's source, nothing is published, the old edit is already marked discarded.
    expect(await count("SELECT COUNT(*) AS n FROM plan_versions")).toBe(2);
    expect(JSON.stringify((await draft()).source)).toBe(await fileText("trips/fixture/plan/v1/source.json"));
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE version=0")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE row_id='restore:1'")).toBe(1);

    // The failed publish's files were its own and no row lists them, so they are gone; its lease says it is over: the retry goes at once (publish.ts).
    expect((await storedKeys()).filter((k) => k.includes("/v3/"))).toHaveLength(0);
    const retry = await h.call("POST", "/api/plan/versions/1/restore", {}, ALEX);
    expect(retry.status, retry.text).toBe(200);
    expect(retry.json).toMatchObject({ version: 3, restored_from: 1 });
    expect(await count("SELECT COUNT(*) AS n FROM plan_changes WHERE row_id='restore:1'")).toBe(1);
    expect(await draft()).toMatchObject({ version: 3, unpublished: 0 });
  });
});

describe("the change log", () => {
  it("each line says who, when, which table and row, and what changed field by field", async () => {
    await twoVersions();
    const log = (await h.call("GET", "/api/plan/changes?version=2", undefined, BLAIR)).json;
    expect(log.total).toBe(1);
    expect(log.changes[0]).toMatchObject({
      by: "Blair",
      by_id: h.id("Blair"),
      tbl: "plan_items",
      row: row().id,
      action: "change",
      version: 2,
      discarded: false,
      diff: { kind: "row", itemKind: "restaurant", fields: [{ field: "name_en", op: "changed", from: row().name_en, to: "Renamed In Two" }] },
    });
    expect(log.changes[0].at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // The first version carries the whole-plan import, as counts per part.
    const first = (await h.call("GET", "/api/plan/changes?version=1", undefined, BLAIR)).json.changes[0];
    expect(first).toMatchObject({ tbl: "plan", event: "replace", diff: { kind: "counts" } });
    expect(first.diff.parts.find((p: { part: string }) => p.part === "days")).toEqual({ part: "days", from: 0, to: fixture.days.length });
  });

  it("not yet published changes are `draft`, newest first, and pages are followed with `before`", async () => {
    await twoVersions();
    for (const n of ["One", "Two", "Three"]) expect((await rename(n)).status).toBe(200);
    const first = (await h.call("GET", "/api/plan/changes?version=draft&limit=2", undefined, BLAIR)).json;
    expect(first.total).toBe(3);
    expect(first.changes.map((c: { diff: { fields: { to: string }[] } }) => c.diff.fields[0].to)).toEqual(["Three", "Two"]);
    expect(first.next).toBe(first.changes[1].id);
    const second = (await h.call("GET", `/api/plan/changes?version=draft&limit=2&before=${first.next}`, undefined, BLAIR)).json;
    expect(second.changes.map((c: { diff: { fields: { to: string }[] } }) => c.diff.fields[0].to)).toEqual(["One"]);
    expect(second.next).toBeNull();
  });

  it("filters to one row, and to one table", async () => {
    await twoVersions();
    const other = fixture.items.hotels.rows[0];
    expect((await h.call("PUT", `/api/plan/items/${other.id}`, { kind: "hotel", data: { ...other, name_en: "Other Hotel" } }, BLAIR)).status).toBe(200);
    const mine = (await h.call("GET", `/api/plan/changes?tbl=plan_items&row=${row().id}`, undefined, BLAIR)).json;
    expect(mine.changes.map((c: { row: string }) => c.row)).toEqual([row().id]);
    const items = (await h.call("GET", "/api/plan/changes?tbl=plan_items", undefined, BLAIR)).json;
    expect(items.changes.map((c: { row: string }) => c.row)).toEqual([other.id, row().id]);
    expect((await h.call("GET", "/api/plan/changes?tbl=plan", undefined, BLAIR)).json.total).toBe(1);
  });

  it("a long text is reported as changed with its lengths, not its text", async () => {
    await twoVersions();
    const page = fixture.pages[0];
    const body = `${page.body}\n\nA new paragraph with a secret-marker in it.`;
    expect((await h.call("PUT", `/api/plan/pages/${page.path}`, { data: page.data, body }, BLAIR)).status).toBe(200);
    const r = await h.call("GET", "/api/plan/changes?version=draft", undefined, BLAIR);
    expect(r.json.changes[0].diff.fields).toEqual([{ field: "body", op: "changed", long: { from: page.body.length, to: body.length } }]);
    expect(r.text).not.toContain("secret-marker");
  });

  it("stores ids, never names: the log's rows hold account ids and the page is named from the roster", async () => {
    await twoVersions();
    expect((await h.call("PUT", `/api/triage/plan/items/${row().id}`, { kind: "restaurant", data: { ...row(), name_en: "By Triage" } }, TRIAGE)).status).toBe(200);
    const stored = (await h.tripDb.prepare("SELECT by_id, before, after FROM plan_changes").all<{ by_id: string; before: string | null; after: string | null }>()).results ?? [];
    expect(new Set(stored.map((s) => s.by_id))).toEqual(new Set([h.id("Alex"), h.id("Blair"), "triage"]));
    for (const s of stored) for (const person of ["Alex", "Blair"]) expect(`${s.before}${s.after}`).not.toContain(person);
    const v = (await h.tripDb.prepare("SELECT published_by_id, summary FROM plan_versions").all<{ published_by_id: string }>()).results ?? [];
    expect(v.every((x) => x.published_by_id === h.id("Alex"))).toBe(true);
    expect((await h.call("GET", "/api/plan/changes?version=draft", undefined, BLAIR)).json.changes[0]).toMatchObject({ by: "triage", by_id: "triage" });
  });

  it("refuses a filter it cannot read", async () => {
    await twoVersions();
    for (const q of ["version=latest", "limit=0", "limit=500", "before=x"]) expect((await h.call("GET", `/api/plan/changes?${q}`, undefined, BLAIR)).status, q).toBe(400);
  });
});

describe("viewing a version", () => {
  it("a traveler sees a version's row and the changes it carried; a follower and a stranger do not", async () => {
    await twoVersions();
    const r = await h.call("GET", "/api/plan/versions/2", undefined, BLAIR);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ version: 2, by: "Alex", summary: "renamed", restored_from: null, restorable: true, total: 1 });
    expect(r.json.changes).toHaveLength(1);
    expect((await h.call("GET", "/api/plan/versions/7", undefined, BLAIR)).status).toBe(404);
    expect((await h.call("GET", "/api/plan/versions/2", undefined, MUM)).status).toBe(403);
    expect((await h.call("GET", "/api/plan/changes", undefined, MUM)).status).toBe(403);
    expect((await h.call("GET", "/api/plan/versions/2", undefined, STRANGER)).status).toBe(403);
  });

  it("an owner reads an old version's built files and its source, never cached; nobody else does", async () => {
    await twoVersions();
    for (const name of ["content", "pages", "private", "family", "source"]) {
      const r = await h.call("GET", `/api/plan/versions/1/files/${name}`, undefined, ALEX);
      expect(r.status, name).toBe(200);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.text).toBe(await fileText(await recordedKey(1, name)));
    }
    expect((await h.call("GET", "/api/plan/versions/1/files/content", undefined, ALEX)).text).not.toContain("Renamed In Two");
    expect((await h.call("GET", "/api/plan/versions/1/files/nope", undefined, ALEX)).status).toBe(404);
    expect((await h.call("GET", "/api/plan/versions/9/files/content", undefined, ALEX)).status).toBe(404);
    for (const who of [BLAIR, MUM, STRANGER]) expect((await h.call("GET", "/api/plan/versions/1/files/source", undefined, who)).status).toBe(403);
    expect((await h.call("GET", "/api/triage/plan/versions/1/files/source", undefined, TRIAGE)).status).toBe(403);
  });

  it("the triage token may read the log", async () => {
    await twoVersions();
    expect((await h.call("GET", "/api/triage/plan/changes?version=2", undefined, TRIAGE)).json.total).toBe(1);
  });
});

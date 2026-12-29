/** "Request a new photo" (decided 2026-12-10): the write, one open request per item, who may ask and cancel, the routine's queue and its answer. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import type { PlanSource } from "../src/shared/plan/source";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" }; // the trip's owner
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };
const FOLLOWER = { as: "mum@example.com" };
const TRIAGE = { triage: true };
// Items of the made-up trip in fixtures/trips/lisbon-porto: two with a photo, one with none at first.
const ITEM = "lx-belem-walk";
const OTHER = "lx-tile-museum";
const BARE = "si-pena-trail";
const OLD = "0123456789ab";
const NEW = "ba9876543210";
const OTHER_FILE = "aaaaaaaaaaaa";
const FIRST = "bbbbbbbbbbbb";
const SECOND = "cccccccccccc";
/**
 * The photos each published version shows, in order: a request is about the photo the published plan shows. Every test publishes the
 * same versions in the same order, because each starts from an empty trip database and a version's catalogue is kept by its number.
 */
const VERSIONS: Record<string, string>[] = [
  { [ITEM]: OLD, [OTHER]: OTHER_FILE },
  { [ITEM]: NEW, [OTHER]: OTHER_FILE },
  { [ITEM]: NEW, [OTHER]: OTHER_FILE, [BARE]: FIRST },
  { [ITEM]: NEW, [OTHER]: OTHER_FILE, [BARE]: SECOND },
];
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);

const key = (k: string) => ({ "x-idempotency-key": k });
const ask = (body: Record<string, unknown> = {}, who: { as: string } = BLAIR, k?: string) => h.call("POST", "/api/photo-requests", { item_id: ITEM, file: OLD, reason: "Wrong place", ...body }, { ...who, ...(k ? { headers: key(k) } : {}) });
const count = async (where = "1=1") => (await h.tripDb.prepare(`SELECT COUNT(*) AS n FROM photo_requests WHERE ${where}`).first<{ n: number }>())!.n;
const dirty = async () => (await h.tripDb.prepare("SELECT value FROM meta WHERE key='triage_dirty_at'").first<{ value: string }>())?.value ?? null;
const pending = async () => (await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.photo_requests as Record<string, unknown>[];
const stateOf = async (who: { as: string }) => (await h.call("GET", "/api/state", undefined, who)).json.photo_requests as Record<string, unknown>[];
const close = (closed: Record<string, unknown>[]) => h.call("POST", "/api/triage/photo-requests/closed", { closed }, TRIAGE);
const planVersion = async () => (await h.tripDb.prepare("SELECT COALESCE(MAX(version),0) AS v FROM plan_versions").first<{ v: number }>())!.v;
const statusOf = async (id: unknown) => (await h.tripDb.prepare("SELECT status FROM photo_requests WHERE id=?").bind(id).first<{ status: string }>())?.status;

/** Publish the next versions of VERSIONS up to `n`: the plan then shows those photos. */
async function publishUpTo(n: number) {
  for (let v = (await planVersion()) + 1; v <= n; v++) {
    const rows = Object.entries(VERSIONS[v - 1]).map(([id, file]) => ({ id, file, credit: "Photo: Example Site", source_url: `https://example.test/${id}`, permission: "credited", checked_on: "2026-12-03" }));
    const src: PlanSource = { ...structuredClone(fixture), images: { file: "data/images.csv", present: true, columns: ["id", "file", "credit", "source_url", "permission", "checked_on"], rows, parseErrors: [] } };
    const put = await h.call("PUT", "/api/plan/source", src, ALEX);
    expect(put.status, put.text).toBe(200);
    const p = await h.call("POST", "/api/plan/publish", { summary: `v${v}` }, ALEX);
    expect(p.status, p.text).toBe(200);
  }
  expect(await planVersion()).toBe(n);
}

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  h.env.PHOTO_RULE = "credited"; // each published plan holds credited photos: the whole-plan door takes them only under this setting
  await publishUpTo(1);
  // The publish itself marks waiting work: the tests watch the mark a request makes.
  await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_dirty_at'").run();
});

describe("asking for another photo", () => {
  it("stores the request for the item, shows it to the travelers, and marks the trip as having waiting work", async () => {
    const before = await planVersion();
    expect(await dirty()).toBeNull();
    const made = await ask();
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ item_id: ITEM, status: "open", file: OLD, reason: "Wrong place", requested_by_name: "Blair" });
    expect(made.json.id).toMatch(/^pr-/);
    expect(await dirty()).not.toBeNull();
    expect(await stateOf(CASEY)).toEqual([made.json]);
    // A request is about a picture: the published plan does not change.
    expect(await planVersion()).toBe(before);
  });

  it("a place with no photo yet, and no reason, is a request too", async () => {
    const made = await h.call("POST", "/api/photo-requests", { item_id: BARE }, BLAIR);
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ status: "open", reason: "" });
    expect(made.json.file).toBeUndefined();
  });

  it("is about the photo the published plan shows: another photo, none where there is one, or one where there is none is refused", async () => {
    expect((await ask({ file: NEW })).status).toBe(409);
    expect((await h.call("POST", "/api/photo-requests", { item_id: ITEM }, BLAIR)).status).toBe(409);
    expect((await ask({ item_id: BARE, file: OLD })).status).toBe(409);
    expect(await count()).toBe(0);
    // Once the new photo is published, a request about it is taken, and one about the old one is refused.
    await publishUpTo(2);
    expect((await ask()).status).toBe(409);
    expect((await ask({ file: NEW })).status).toBe(201);
  });

  it("an offline retry with the same key makes one request", async () => {
    const first = await ask({}, BLAIR, "w-photo-retry-1");
    const again = await ask({}, BLAIR, "w-photo-retry-1");
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.json).toEqual(first.json);
    expect(await count()).toBe(1);
    // The same key for another request is refused, not replayed.
    expect((await ask({ reason: "Not appealing" }, BLAIR, "w-photo-retry-1")).status).toBe(409);
  });

  it("one open request per item: a second person is shown the first one's, unchanged", async () => {
    const first = await ask();
    const second = await ask({ reason: "Too dark" }, CASEY, "w-photo-second-1");
    expect(second.status).toBe(200);
    expect(second.json).toEqual(first.json);
    expect(await count()).toBe(1);
    // Another item has its own.
    expect((await ask({ item_id: OTHER, file: OTHER_FILE }, CASEY)).status).toBe(201);
    expect(await count("status='open'")).toBe(2);
  });

  it("the answer that someone already asked is kept for that key: a retry after the request was answered makes no second one", async () => {
    const first = (await ask()).json;
    const shown = await ask({ reason: "Too dark" }, CASEY, "w-photo-lost-1");
    expect(shown.json).toEqual(first);
    expect((await close([{ id: first.id, outcome: "kept" }])).json).toMatchObject({ closed: 1 });
    // The answer was lost; the phone sends it again with the same key.
    const again = await ask({ reason: "Too dark" }, CASEY, "w-photo-lost-1");
    expect(again.status).toBe(200);
    expect(again.headers.get("x-idempotent-replay")).toBe("1");
    expect(again.json).toEqual(first);
    expect(await count()).toBe(1);
  });

  it("the request, its receipt and the routine's wake-up are stored together, or not at all", async () => {
    h.failD1(/^INSERT INTO meta /);
    expect((await ask({}, BLAIR, "w-photo-atomic-1")).status).toBe(500);
    expect(await count()).toBe(0);
    expect(await dirty()).toBeNull();
    // The retry stores all three.
    const again = await ask({}, BLAIR, "w-photo-atomic-1");
    expect(again.status).toBe(201);
    expect(await count()).toBe(1);
    expect(await dirty()).not.toBeNull();
  });

  it("two people asking at the same moment: the one whose write lost is told to try again, and its retry is shown the other's", async () => {
    h.beforeNextBatch(async () => {
      await h.tripDb.prepare("INSERT INTO photo_requests (id,item_id,status,file,reason,requested_by_id,created_at) VALUES ('pr-first',?, 'open', ?, '', 'seed-blair', ?)").bind(ITEM, OLD, new Date().toISOString()).run();
    });
    expect((await ask({}, CASEY, "w-photo-race-1")).status).toBe(503);
    expect(await count()).toBe(1);
    const again = await ask({}, CASEY, "w-photo-race-1");
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ id: "pr-first" });
    // That answer is the key's receipt: after the request is answered, the same retry still makes nothing new.
    await close([{ id: "pr-first", outcome: "kept" }]);
    expect((await ask({}, CASEY, "w-photo-race-1")).json).toMatchObject({ id: "pr-first" });
    expect(await count()).toBe(1);
  });

  it("refuses a follower, an unknown item, a long reason, a bad file name and an unknown field", async () => {
    expect((await ask({}, FOLLOWER)).status).toBe(403);
    expect((await ask({ item_id: "no-such-item" })).status).toBe(400);
    for (const bad of [{ reason: "x".repeat(141) }, { file: "not-a-file" }, { who: "someone" }, { status: "replaced" }]) expect((await ask(bad)).status, JSON.stringify(bad)).toBe(400);
    expect(await count()).toBe(0);
    // A follower never reads them either.
    expect((await h.call("GET", "/api/state", undefined, FOLLOWER)).status).toBe(403);
  });

  it("cleans the reason to one line", async () => {
    expect((await ask({ reason: "  wrong\n  place  " })).json.reason).toBe("wrong place");
  });
});

describe("cancelling", () => {
  it("its requester cancels it; another traveler cannot; an owner can", async () => {
    const mine = (await ask()).json;
    expect((await h.call("DELETE", `/api/photo-requests/${mine.id}`, undefined, CASEY)).status).toBe(403);
    expect((await h.call("DELETE", `/api/photo-requests/${mine.id}`, undefined, FOLLOWER)).status).toBe(403);
    const gone = await h.call("DELETE", `/api/photo-requests/${mine.id}`, undefined, { ...BLAIR, headers: key("w-photo-cancel-1") });
    expect(gone.status).toBe(200);
    expect(gone.json).toMatchObject({ id: mine.id, status: "cancelled" });
    // A retry is the same answer, and cancelling twice changes nothing.
    expect((await h.call("DELETE", `/api/photo-requests/${mine.id}`, undefined, { ...BLAIR, headers: key("w-photo-cancel-1") })).json).toEqual(gone.json);
    expect((await h.call("DELETE", `/api/photo-requests/${mine.id}`, undefined, BLAIR)).status).toBe(200);
    expect(await stateOf(BLAIR)).toEqual([]);
    expect(await pending()).toEqual([]);
    // The item can be asked about again, and the owner may cancel someone else's.
    const next = (await ask({}, CASEY)).json;
    expect(next.id).not.toBe(mine.id);
    expect((await h.call("DELETE", `/api/photo-requests/${next.id}`, undefined, ALEX)).status).toBe(200);
    expect((await h.call("DELETE", "/api/photo-requests/pr-nothing", undefined, ALEX)).status).toBe(404);
  });

  it("a request the routine answers while it is being cancelled stays answered, and the cancel says so", async () => {
    const mine = (await ask()).json;
    h.beforeNextBatch(async () => {
      await h.tripDb.prepare("UPDATE photo_requests SET status='kept', closed_at=? WHERE id=?").bind(new Date().toISOString(), mine.id).run();
    });
    expect((await h.call("DELETE", `/api/photo-requests/${mine.id}`, undefined, { ...BLAIR, headers: key("w-photo-cancel-race") })).status).toBe(409);
    expect(await statusOf(mine.id)).toBe("kept");
  });
});

describe("the routine", () => {
  it("reads open requests in its work queue, with the photos the item has already shown", async () => {
    const made = (await ask()).json;
    const list = await pending();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: made.id, item_id: ITEM, file: OLD, reason: "Wrong place", requested_by_name: "Blair", tried: [OLD] });
    // Only the triage token reads the queue or closes a request.
    expect((await h.call("POST", "/api/triage/photo-requests/closed", { closed: [{ id: made.id, outcome: "kept" }] }, BLAIR)).status).toBe(401);
    expect(await count("status='open'")).toBe(1);
  });

  it("closes a request as replaced once the published plan shows the new photo, never with a photo the item has already shown", async () => {
    const made = (await ask()).json;
    const same = await close([{ id: made.id, outcome: "replaced", file: OLD }]);
    expect(same.status).toBe(200);
    expect(same.json).toMatchObject({ closed: 0, unmatched: [], refused: [{ id: made.id }] });
    expect(await count("status='open'")).toBe(1);
    for (const bad of [{ id: made.id, outcome: "replaced" }, { id: made.id, outcome: "replaced", file: "XYZ" }, { id: made.id, outcome: "deleted" }, { id: made.id, outcome: "kept", note: "x".repeat(201) }])
      expect((await close([bad])).status, JSON.stringify(bad)).toBe(400);

    // Not while only the draft has it: the person would be told it was replaced and still see the old one.
    expect((await close([{ id: made.id, outcome: "replaced", file: NEW }])).json).toMatchObject({ closed: 0, refused: [{ id: made.id, why: expect.stringMatching(/publish/) }] });
    expect(await count("status='open'")).toBe(1);
    await publishUpTo(2);
    const done = await close([{ id: made.id, outcome: "replaced", file: NEW }, { id: "pr-wrong", outcome: "kept" }]);
    expect(done.json).toMatchObject({ closed: 1, unmatched: ["pr-wrong"], refused: [] });
    expect(await h.tripDb.prepare("SELECT status, file, new_file, closed_by_id FROM photo_requests WHERE id=?").bind(made.id).first()).toEqual({ status: "replaced", file: OLD, new_file: NEW, closed_by_id: null });
    expect(await pending()).toEqual([]);
    // The travelers see the answer; closing it again matches nothing.
    expect(await stateOf(BLAIR)).toEqual([expect.objectContaining({ id: made.id, status: "replaced", new_file: NEW })]);
    expect((await close([{ id: made.id, outcome: "kept" }])).json).toMatchObject({ closed: 0, unmatched: [made.id] });

    // A later request about the new photo may not bring the first one back.
    const next = (await ask({ file: NEW }, CASEY)).json;
    expect((await pending())[0]).toMatchObject({ id: next.id, tried: [NEW, OLD] });
    expect((await close([{ id: next.id, outcome: "replaced", file: OLD }])).json).toMatchObject({ closed: 0, refused: [{ id: next.id }] });
  });

  it("remembers the photo a request for a first photo put in place, so it is never brought back", async () => {
    const first = (await h.call("POST", "/api/photo-requests", { item_id: BARE }, BLAIR)).json;
    await publishUpTo(3);
    expect((await close([{ id: first.id, outcome: "replaced", file: FIRST }])).json).toMatchObject({ closed: 1 });
    // The photo changed again in an edit of the plan; someone asks about that one.
    await publishUpTo(4);
    const next = (await ask({ item_id: BARE, file: SECOND }, CASEY)).json;
    expect((await pending())[0]).toMatchObject({ id: next.id, tried: [SECOND, FIRST] });
  });

  it("closes a request as kept with one sentence, which the person who asked is shown", async () => {
    const made = (await ask()).json;
    expect((await close([{ id: made.id, outcome: "kept", note: "No better photo of this place could be found." }])).json).toMatchObject({ closed: 1 });
    expect(await stateOf(BLAIR)).toEqual([expect.objectContaining({ id: made.id, status: "kept", file: OLD, note: "No better photo of this place could be found." })]);
    // An answered request cannot be cancelled, and the item can be asked about again.
    expect((await h.call("DELETE", `/api/photo-requests/${made.id}`, undefined, BLAIR)).status).toBe(409);
    expect((await ask()).status).toBe(201);
  });

  it("counts what its own updates closed: one cancelled meanwhile is unmatched, and an id listed twice is closed once", async () => {
    const made = (await ask()).json;
    const other = (await ask({ item_id: OTHER, file: OTHER_FILE }, CASEY)).json;
    h.beforeNextBatch(async () => {
      await h.tripDb.prepare("UPDATE photo_requests SET status='cancelled', closed_at=? WHERE id=?").bind(new Date().toISOString(), made.id).run();
    });
    const r = await close([{ id: made.id, outcome: "kept" }, { id: other.id, outcome: "kept" }, { id: other.id, outcome: "kept", note: "Again." }]);
    expect(r.json).toMatchObject({ closed: 1, unmatched: [made.id], refused: [{ id: other.id }] });
    expect(await statusOf(made.id)).toBe("cancelled");
    expect(await statusOf(other.id)).toBe("kept");
  });

  it("a database it can't read is a retryable error, never every request unmatched", async () => {
    const made = (await ask()).json;
    h.failD1(/FROM photo_requests WHERE status='open'/);
    expect((await close([{ id: made.id, outcome: "kept" }])).status).toBe(503);
    expect(await statusOf(made.id)).toBe("open");
  });
});

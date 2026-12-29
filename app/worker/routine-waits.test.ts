/**
 * Roadmap O.10g: with no routine run for 7 days the timer ends the two waits that cost a person something. A photo request closes as
 * kept (with the app's own note), and a hand-added option stops saying "details coming". It leaves a trip alone while a run holds its
 * lock or one ran lately, touches only what is itself 7 days old, and does a bounded number a tick.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import type { ExploreAdded } from "../src/shared/explore-added";
import { PHOTO_REQUEST_TIMED_OUT_NOTE } from "../src/shared/photo-requests";
import type { PlanSource } from "../src/shared/plan/source";
import { endRoutineWaits, WAITS_BATCH } from "./routine-waits";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const DAY = 86_400_000;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);

const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const meta = (key: string, value: string) => h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key, value, ago(0)).run();
const request = (id: string, item: string, createdDaysAgo: number) =>
  h.tripDb.prepare("INSERT INTO photo_requests (id,item_id,status,reason,requested_by_id,created_at) VALUES (?,?,'open','Wrong place',?,?)").bind(id, item, h.id("Blair"), ago(createdDaysAgo)).run();
const statusOf = async (id: string) => (await h.tripDb.prepare("SELECT status, note, closed_at FROM photo_requests WHERE id=?").bind(id).first<{ status: string; note: string | null; closed_at: string | null }>())!;
const run = () => h.inTrip(() => endRoutineWaits());

const city = fixture.items.destinations.rows[0].id.replace(/^dest-/, "");
const addOption = (id: string) =>
  h.call(
    "PUT",
    `/api/plan/items/${id}`,
    { kind: "restaurant", quick_add: true, data: { id, status: "suggested", city, name_en: `Option ${id}`, tier: "local", lat: "41.4037", lng: "2.1745", source_type: "idea", suggested_by: h.id("Blair") } },
    { ...BLAIR, headers: { "x-idempotency-key": `key-${id}` } },
  );
const ageOption = (id: string, days: number) => h.tripDb.prepare("UPDATE plan_changes SET at=? WHERE row_id=? AND quick_add=1").bind(ago(days), id).run();
const comingFor = async (id: string) => ((await h.call("GET", "/api/state", undefined, ALEX)).json.explore_added as ExploreAdded[]).find((e) => e.id === id)?.details_coming;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  const seeded = await h.call("PUT", "/api/plan/source", fixture, ALEX);
  expect(seeded.status, seeded.text).toBe(200);
  const published = await h.call("POST", "/api/plan/publish", {}, ALEX);
  expect(published.status, published.text).toBe(200);
});

describe("a photo request with no routine for a week", () => {
  it("closes as kept with the app's own note, and the traveler's state says so", async () => {
    await request("pr-old", "lx-belem-walk", 8);
    await request("pr-new", "lx-tile-museum", 3);
    const done = await run();
    expect(done).toMatchObject({ n: 1, photo_requests: 1, options: 0 });
    const old = await statusOf("pr-old");
    expect(old).toMatchObject({ status: "kept", note: PHOTO_REQUEST_TIMED_OUT_NOTE });
    expect(old.closed_at).not.toBeNull();
    // A request only 3 days old is still open: the routine may yet get to it.
    expect((await statusOf("pr-new")).status).toBe("open");
    const shown = (await h.call("GET", "/api/state", undefined, BLAIR)).json.photo_requests as { id: string; status: string; note?: string }[];
    expect(shown.find((r) => r.id === "pr-old")).toMatchObject({ status: "kept", note: PHOTO_REQUEST_TIMED_OUT_NOTE });
  });

  it("leaves a request the routine answered in the meantime as it answered it", async () => {
    await request("pr-old", "lx-belem-walk", 9);
    await h.tripDb.prepare("UPDATE photo_requests SET status='replaced', closed_at=?, new_file='ba9876543210' WHERE id='pr-old'").bind(ago(1)).run();
    expect((await run()).n).toBe(0);
    expect((await statusOf("pr-old")).status).toBe("replaced");
  });
});

describe("a hand-added option with no routine for a week", () => {
  it("stops saying details are coming, and stays in Explore as the plain option it is", async () => {
    expect((await addOption("old-noodles")).status).toBe(201);
    expect((await addOption("new-noodles")).status).toBe(201);
    await ageOption("old-noodles", 8);
    await ageOption("new-noodles", 2);
    expect(await comingFor("old-noodles")).toBe(true);
    expect(await run()).toMatchObject({ n: 1, options: 1, photo_requests: 0 });
    expect(await comingFor("old-noodles")).toBe(false);
    expect(await comingFor("new-noodles")).toBe(true);
    // Said once: the next tick has nothing left to do.
    expect((await run()).n).toBe(0);
  });
});

describe("when the timer leaves a trip alone", () => {
  it("while a run holds the trip's lock", async () => {
    await request("pr-old", "lx-belem-walk", 8);
    await meta("triage_lock", JSON.stringify({ run: "run-1", at: new Date().toISOString() }));
    expect(await run()).toMatchObject({ n: 0, result: "locked" });
    expect((await statusOf("pr-old")).status).toBe("open");
  });

  it("when a run took or let go of the trip in the last 7 days", async () => {
    await request("pr-old", "lx-belem-walk", 8);
    await meta("triage_finished_at", ago(2));
    expect(await run()).toMatchObject({ n: 0, result: "routine_ran" });
    expect((await statusOf("pr-old")).status).toBe("open");
  });

  it("but not for a run that ended 9 days ago", async () => {
    await request("pr-old", "lx-belem-walk", 12);
    await meta("triage_started_at", ago(9));
    await meta("triage_finished_at", ago(9));
    expect(await run()).toMatchObject({ n: 1, photo_requests: 1 });
  });

  it("does a bounded number each tick, oldest first", async () => {
    const total = WAITS_BATCH + 5;
    const stmts = Array.from({ length: total }, (_, i) =>
      h.tripDb.prepare("INSERT INTO photo_requests (id,item_id,status,reason,requested_by_id,created_at) VALUES (?,?,'open','',?,?)").bind(`pr-${i}`, `item-${i}`, h.id("Blair"), ago(20 - i / 100)),
    );
    await h.tripDb.batch(stmts);
    expect((await run()).photo_requests).toBe(WAITS_BATCH);
    expect((await run()).photo_requests).toBe(5);
    expect((await run()).n).toBe(0);
  });
});

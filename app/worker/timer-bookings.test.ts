/**
 * The timer's second job (roadmap O.10b): it lines the plan up with a booking the app already holds, as the routine's skill says
 * (`trip-triage/references/bookings.md`), and leaves what takes judgment for the routine.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import type { PlanSource } from "../src/shared/plan/source";
import { timerTick } from "./timer";
import { bookingEdits } from "./timer-bookings";
import { acquireLock } from "./triage";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" };
const LODGE = "lx-casa-rio";

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
});

/** The fixture plan with the lodge not yet chosen, so a booking for it has something to do. */
function unbookedPlan(over: (s: PlanSource) => void = () => {}): PlanSource {
  const s = readPlanFolder(FIXTURE_ROOT);
  const lodge = s.items.hotels.rows.find((r) => r.id === LODGE)!;
  Object.assign(lodge, { status: "suggested", decided_on: "" });
  over(s);
  return s;
}
async function start(plan: PlanSource) {
  expect((await h.call("PUT", "/api/plan/source", plan, ALEX)).status).toBe(200);
  const first = await h.call("POST", "/api/plan/publish", { summary: "v1" }, ALEX);
  expect(first.json, JSON.stringify(first.json)).toMatchObject({ version: 1 });
}
let made = 0;
const booking = (id: string, target: string, over: { travelers?: string[]; notes?: string } = {}) =>
  h.tripDb
    .prepare("INSERT INTO booking_reports (id,target_id,user_id,provider,created_at,status,traveler_ids,notes,version) VALUES (?,?,?,?,?,'active',?,?,2)")
    .bind(id, target, h.id("Alex"), "Hotel", new Date(Date.parse("2026-11-24T00:00:00Z") + ++made * 1000).toISOString(), over.travelers ? JSON.stringify(over.travelers) : null, over.notes ?? null)
    .run();
const synced = async (id: string) => (await h.tripDb.prepare("SELECT synced_at FROM booking_reports WHERE id=?").bind(id).first<{ synced_at: string | null }>())!.synced_at;
const versions = () => h.tripDb.prepare("SELECT version, published_by_id, summary FROM plan_versions ORDER BY version").all<{ version: number; published_by_id: string; summary: string }>().then((r) => r.results);
const draft = async () => (await h.call("GET", "/api/plan/draft", undefined, ALEX)).json as { source: PlanSource; unpublished: number };
const tick = () => h.inTrip(() => timerTick(h.env));

describe("timer: lining the plan up with a booking", () => {
  it("chooses the item, as the assistant under a timer run, publishes, and marks the booking done", async () => {
    await start(unbookedPlan());
    await booking("bk-1", LODGE);
    expect(await tick()).toBe(1);
    const d = await draft();
    const lodge = d.source.items.hotels.rows.find((r) => r.id === LODGE)!;
    expect(lodge.status).toBe("chosen");
    expect(lodge.decided_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(d.unpublished).toBe(0);
    expect(await versions()).toEqual([expect.objectContaining({ version: 1 }), { version: 2, published_by_id: "triage", summary: "Lined the plan up with new bookings" }]);
    const log = await h.tripDb.prepare("SELECT DISTINCT by_id, triage_run FROM plan_changes WHERE version=2").all<{ by_id: string; triage_run: string }>();
    expect(log.results.length).toBe(1);
    expect(log.results[0].by_id).toBe("triage");
    expect(log.results[0].triage_run).toMatch(/^timer-/);
    expect(await synced("bk-1")).not.toBeNull();
  });

  it("an item already chosen with its nights given needs no plan change: the booking is marked done and nothing is published", async () => {
    await start(readPlanFolder(FIXTURE_ROOT));
    await booking("bk-2", LODGE);
    expect(await tick()).toBe(1);
    expect(await synced("bk-2")).not.toBeNull();
    expect(await versions()).toHaveLength(1);
  });

  it("leaves what takes judgment, and does not look at it again until the booking is edited", async () => {
    await start(unbookedPlan());
    await booking("bk-notes", LODGE, { notes: "Check-in moved to 15:00" });
    await booking("bk-part", LODGE, { travelers: [h.id("Alex")] });
    await booking("bk-gone", "no-such-item");
    expect(await tick()).toBe(0);
    for (const id of ["bk-notes", "bk-part", "bk-gone"]) expect(await synced(id)).toBeNull();
    expect((await draft()).source.items.hotels.rows.find((r) => r.id === LODGE)!.status).toBe("suggested");
    expect(await versions()).toHaveLength(1);
    // A booking with notes is never read; one it cannot line up is listed, so neither comes back into the read.
    expect(await h.tripDb.prepare("SELECT value FROM meta WHERE key='timer_left_bookings'").first<{ value: string }>()).toEqual({ value: JSON.stringify(["bk-part@2", "bk-gone@2"]) });
  });

  it("bookings left for the routine never take the places of one it can line up", async () => {
    await start(unbookedPlan());
    for (let i = 0; i < 25; i++) await booking(`bk-n${String(i).padStart(2, "0")}`, LODGE, { notes: "Late check-in" });
    for (let i = 0; i < 25; i++) await booking(`bk-p${String(i).padStart(2, "0")}`, LODGE, { travelers: [h.id("Alex")] });
    await booking("bk-z-last", LODGE);
    // The first tick leaves the 25 it cannot line up (the ones with notes are not read at all); the next one reaches the 51st booking.
    expect(await tick()).toBe(0);
    expect(await tick()).toBe(1);
    expect(await synced("bk-z-last")).not.toBeNull();
  });

  it("a booking cancelled after the timer read it: nothing is chosen, published or marked, and the next tick has nothing to do", async () => {
    await start(unbookedPlan());
    await booking("bk-x", LODGE);
    const cancel = () => h.tripDb.prepare("UPDATE booking_reports SET status='cancelled', synced_at=NULL, version=version+1 WHERE id='bk-x'").run().then(() => undefined);
    expect(await h.inTrip(() => timerTick(h.env, { afterRead: cancel }))).toBe(0);
    const d = await draft();
    expect(d.source.items.hotels.rows.find((r) => r.id === LODGE)!.status).toBe("suggested");
    expect(d.unpublished).toBe(0);
    expect(await versions()).toHaveLength(1);
    expect(await synced("bk-x")).toBeNull();
    expect(await tick()).toBe(0);
  });

  it("a hotel's nights: each night's day that has none gets the hotel; a night another hotel holds, or a stay with no dates, is the agent's", () => {
    const plan = (over: (s: PlanSource) => void = () => {}) => {
      const s = unbookedPlan();
      delete s.days.find((d) => d.name === "2027-02-10.md")!.data.overnight;
      over(s);
      return s;
    };
    expect(bookingEdits(plan(), LODGE, "2026-12-08")).toEqual([
      { type: "item", id: LODGE, set: { status: "chosen", decided_on: "2026-12-08", reason: "" } },
      { type: "day", date: "2027-02-10", set: { overnight: LODGE } },
    ]);
    expect(bookingEdits(plan((s) => (s.days.find((d) => d.name === "2027-02-10.md")!.data.overnight = "si-quinta-cottage")), LODGE, "2026-12-08")).toBeNull();
    expect(bookingEdits(plan((s) => (s.items.hotels.rows.find((r) => r.id === LODGE)!.check_out = "")), LODGE, "2026-12-08")).toBeNull();
    expect(bookingEdits(plan((s) => (s.items.hotels.rows.find((r) => r.id === LODGE)!.status = "rejected")), LODGE, "2026-12-08")).toBeNull();
    expect(bookingEdits(plan(), "no-such-item", "2026-12-08")).toBeNull();
  });

  it("leaves a booking whose choice would leave the draft failing its checks (a chosen stay no Prepare task lists)", async () => {
    await start(
      unbookedPlan((s) => {
        for (const t of s.prepTasks.rows) t.items = (t.items ?? "").split(/\s+/).filter((x) => x !== LODGE).join(" ");
      }),
    );
    await booking("bk-nolist", LODGE);
    expect(await tick()).toBe(0);
    expect(await synced("bk-nolist")).toBeNull();
    expect((await draft()).unpublished).toBe(0);
  });

  it("works in the draft only while it holds nobody else's unpublished work", async () => {
    await start(unbookedPlan());
    await booking("bk-3", LODGE);
    const other = (await draft()).source.items.restaurants.rows[0];
    expect((await h.call("PUT", `/api/plan/items/${other.id}`, { kind: "restaurant", data: { ...other, notes: "A person's own edit" } }, ALEX)).status).toBe(200);
    expect(await tick()).toBe(0);
    expect(await synced("bk-3")).toBeNull();
    expect((await draft()).source.items.hotels.rows.find((r) => r.id === LODGE)!.status).toBe("suggested");
  });

  it("does nothing while a run holds the trip's lock", async () => {
    await start(unbookedPlan());
    await booking("bk-4", LODGE);
    await h.inTrip(() => acquireLock("run-held"));
    expect(await tick()).toBe(0);
    expect(await synced("bk-4")).toBeNull();
  });

  it("works through the cron tick, with no routine configured", async () => {
    await start(unbookedPlan());
    await booking("bk-5", LODGE);
    await h.scheduled();
    expect(await synced("bk-5")).not.toBeNull();
  });
});

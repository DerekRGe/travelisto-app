/**
 * The timer's first job (roadmap O.10a): it closes a proposal that changes nothing in the plan, as the routine's skill says
 * (`trip-triage/references/proposals.md`), and leaves what takes judgment for the routine.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { timerTick } from "./timer";
import { acquireLock, currentLock } from "./triage";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" };
const AT = "2026-12-05T02:00:00.000Z";

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  await h.call("PUT", "/api/plan/source", readPlanFolder(FIXTURE_ROOT), ALEX);
});

const changeset = (id: string, over: Record<string, unknown> = {}) =>
  h.call("PUT", `/api/plan/changesets/${id}`, { data: { id, date: "2026-12-05", title: "A change", proposed_by: "triage", backlog_ids: [], affects: [], published: AT, ...over }, body: "Why.\n" }, ALEX);

/** A closed proposal's record, as the cron leaves it. */
const closed = (id: string, outcome: string, answers: unknown[] = []) =>
  h.tripDb.prepare("INSERT INTO proposal_outcomes (changeset_id, first_seen_at, outcome, closed_at, recorded_at, answers) VALUES (?,?,?,?,?,?)").bind(id, AT, outcome, AT, AT, JSON.stringify(answers)).run();
const idea = (id: string, changeset: string) =>
  h.tripDb.prepare("INSERT INTO backlog (id,type,title,created_by_id,created_at,status,changeset_id,updated_at) VALUES (?,?,?,?,?,?,?,?)").bind(id, "idea", "An idea", h.id("Alex"), AT, "in-changeset", changeset, AT).run();
const outcomeRow = (id: string) => h.tripDb.prepare("SELECT applied_at FROM proposal_outcomes WHERE changeset_id=?").bind(id).first<{ applied_at: string | null }>();
const ideaRow = (id: string) => h.tripDb.prepare("SELECT status, resolution_note, resolution_note_by_id FROM backlog WHERE id=?").bind(id).first<{ status: string; resolution_note: string | null; resolution_note_by_id: string | null }>();
const tick = () => h.inTrip(() => timerTick(h.env));
const asked = (user = "Alex") => [{ user_id: h.id(user), decision: "changes", note: null, created_at: AT }];

describe("timer: closing proposals that change nothing in the plan", () => {
  it("an owner's decline: its ideas are declined with the app's own sentence, written as the assistant, and the proposal is archived", async () => {
    await changeset("2026-12-05-01", { decider: "owner" });
    await closed("2026-12-05-01", "expired", asked());
    await idea("bl-a", "2026-12-05-01");
    expect(await tick()).toBe(1);
    expect(await ideaRow("bl-a")).toEqual({ status: "declined", resolution_note: "The trip owner asked for changes, so this was not added to the plan.", resolution_note_by_id: "triage" });
    expect((await outcomeRow("2026-12-05-01"))!.applied_at).not.toBeNull();
  });

  it("an expired proposal that no idea waits on is archived", async () => {
    await changeset("2026-12-05-02");
    await closed("2026-12-05-02", "expired");
    expect(await tick()).toBe(1);
    expect((await outcomeRow("2026-12-05-02"))!.applied_at).not.toBeNull();
  });

  it("an owner-approved look or icon is already set: its ideas are done and the proposal is archived", async () => {
    await changeset("2026-12-05-03", { decider: "owner", look: "gallery-look" });
    await closed("2026-12-05-03", "passed-by-all", asked());
    await idea("bl-b", "2026-12-05-03");
    expect(await tick()).toBe(1);
    expect(await ideaRow("bl-b")).toMatchObject({ status: "done", resolution_note: "The trip owner approved it, and it is already set up." });
    expect((await outcomeRow("2026-12-05-03"))!.applied_at).not.toBeNull();
  });

  it("leaves what takes judgment: a passed proposal to write into the plan, an expired one an idea waits on, and a declined icon with the owner's words", async () => {
    await changeset("2026-12-05-04");
    await closed("2026-12-05-04", "passed-by-all");
    await changeset("2026-12-05-05");
    await closed("2026-12-05-05", "expired");
    await idea("bl-c", "2026-12-05-05");
    await changeset("2026-12-05-06", { decider: "owner", icon: "ic-1" });
    await closed("2026-12-05-06", "expired", [{ user_id: h.id("Alex"), decision: "changes", note: "More blue", created_at: AT }]);
    expect(await tick()).toBe(0);
    for (const id of ["2026-12-05-04", "2026-12-05-05", "2026-12-05-06"]) expect((await outcomeRow(id))!.applied_at).toBeNull();
    expect((await ideaRow("bl-c"))!.status).toBe("in-changeset");
  });

  it("leaves an owner's decline with words, whatever it proposed: the note says what to propose instead", async () => {
    await changeset("2026-12-05-10", { decider: "owner" });
    await closed("2026-12-05-10", "expired", [{ user_id: h.id("Alex"), decision: "changes", note: "Two nights, not three", created_at: AT }]);
    await idea("bl-d", "2026-12-05-10");
    expect(await tick()).toBe(0);
    expect((await outcomeRow("2026-12-05-10"))!.applied_at).toBeNull();
    expect((await ideaRow("bl-d"))!.status).toBe("in-changeset");
  });

  it("an owner's decline with no words is archived though another owner's earlier approval had a note", async () => {
    await changeset("2026-12-05-11", { decider: "owner" });
    const later = { user_id: h.id("Alex"), decision: "changes", note: null, created_at: "2026-12-05T03:00:00.000Z" };
    await closed("2026-12-05-11", "expired", [later, { user_id: h.id("Blair"), decision: "approve", note: "Lovely", created_at: AT }]);
    expect(await tick()).toBe(1);
    expect((await outcomeRow("2026-12-05-11"))!.applied_at).not.toBeNull();
  });

  it("does nothing while a run holds the trip's lock, and does not disturb that lock", async () => {
    await changeset("2026-12-05-07");
    await closed("2026-12-05-07", "expired");
    await h.inTrip(() => acquireLock("run-held"));
    expect(await tick()).toBe(0);
    expect((await outcomeRow("2026-12-05-07"))!.applied_at).toBeNull();
    expect((await h.inTrip(() => currentLock()))?.run).toBe("run-held");
  });

  it("holds the lock only while it works: afterwards the routine can claim the trip, and the run's start time is not touched", async () => {
    await changeset("2026-12-05-08");
    await closed("2026-12-05-08", "expired");
    await tick();
    expect(await h.inTrip(() => currentLock())).toBeNull();
    expect(await h.tripDb.prepare("SELECT value FROM meta WHERE key='triage_started_at'").first()).toBeNull();
  });

  it("works through the cron tick, with no routine configured", async () => {
    await changeset("2026-12-05-09");
    await closed("2026-12-05-09", "expired");
    await h.scheduled();
    expect((await outcomeRow("2026-12-05-09"))!.applied_at).not.toBeNull();
  });

  it("an outcome corrected after the timer read it: its ideas are not declined and the proposal is not archived", async () => {
    await changeset("2026-12-05-40", { decider: "owner" });
    await closed("2026-12-05-40", "expired", asked());
    await idea("bl-x", "2026-12-05-40");
    const correct = () => h.tripDb.prepare("UPDATE proposal_outcomes SET outcome='passed-by-all', applied_at=NULL WHERE changeset_id=?").bind("2026-12-05-40").run().then(() => undefined);
    expect(await h.inTrip(() => timerTick(h.env, { afterRead: correct }))).toBe(0);
    expect((await ideaRow("bl-x"))!.status).toBe("in-changeset");
    expect((await outcomeRow("2026-12-05-40"))!.applied_at).toBeNull();
    // Judged again on the next tick: a passed proposal to write into the plan is the routine's.
    expect(await tick()).toBe(0);
    expect((await ideaRow("bl-x"))!.status).toBe("in-changeset");
  });

  it("an idea that joins a proposal after the timer read it keeps the proposal open for the routine", async () => {
    await changeset("2026-12-05-41");
    await closed("2026-12-05-41", "expired");
    expect(await h.inTrip(() => timerTick(h.env, { afterRead: () => idea("bl-y", "2026-12-05-41").then(() => undefined) }))).toBe(0);
    expect((await outcomeRow("2026-12-05-41"))!.applied_at).toBeNull();
    expect((await ideaRow("bl-y"))!.status).toBe("in-changeset");
  });

  it("does at most a bounded number per tick", async () => {
    for (let i = 10; i < 34; i++) {
      await changeset(`2026-12-05-${i}`);
      await closed(`2026-12-05-${i}`, "expired");
    }
    expect(await tick()).toBe(20);
    expect(await tick()).toBe(4);
  });
});

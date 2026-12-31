import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/people", () => ({ usePeople: () => ({} satisfies PeopleData) } satisfies PeopleMock));
import { wentCheckInUndoWrite, wentCheckInWrite } from "@/lib/people-writes";
import type { PeopleState } from "@/shared/api";
import { wentCheckIns, wentChecksIn } from "./went";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const KEY = "2026-11-13~x-temple";
const ctx = { user: "Alex" };
const empty = { stop_outcomes: [], checkins: [] } as unknown as PeopleState;

describe("Went that tells family", () => {
  it("only for a stop of today, not hours past, with no check-in yet", () => {
    const opts = { today: "2026-11-13", minutes: 11 * 60, checkins: [] };
    expect(wentChecksIn({ key: KEY, date: "2026-11-13", time: "10:30" }, opts)).toBe(true);
    expect(wentChecksIn({ key: KEY, date: "2026-11-13" }, opts)).toBe(true);
    expect(wentChecksIn({ key: KEY, date: "2026-11-13", time: "07:00" }, opts)).toBe(false);
    expect(wentChecksIn({ key: KEY, date: "2026-11-12", time: "10:30" }, opts)).toBe(false);
    expect(wentChecksIn({ key: KEY, date: "2026-11-13", time: "10:30" }, { ...opts, checkins: [{ date: "2026-11-13", stop_key: KEY }] })).toBe(false);
  });

  it("is one write: the stop is Went and family see a check-in at it", () => {
    const checkin = { id: "ci_abc", date: "2026-11-13", stop_key: KEY, note: null, at: "2026-11-13T03:00:00Z" };
    const after = wentCheckInWrite.def.apply(empty, { stop_key: KEY, checkin }, ctx);
    expect(after.stop_outcomes).toEqual([expect.objectContaining({ stop_key: KEY, outcome: "done", set_by: "Alex" })]);
    expect(after.checkins).toEqual([expect.objectContaining({ id: "ci_abc", stop_key: KEY, user: "Alex", travelers: ["Alex"] })]);
  });

  it("one Undo takes back both, back to what the stop was before", () => {
    const checkin = { id: "ci_abc", date: "2026-11-13", stop_key: KEY, note: null, at: "2026-11-13T03:00:00Z" };
    const after = wentCheckInWrite.def.apply(empty, { stop_key: KEY, checkin }, ctx);
    const inverse = wentCheckInWrite.def.inverse!({ stop_key: KEY, checkin }, empty, ctx)!;
    expect(inverse.write).toBe(wentCheckInUndoWrite);
    expect(inverse.args).toEqual({ stop_key: KEY, outcome: null, checkin_id: "ci_abc" });
    const undone = wentCheckInUndoWrite.def.apply(after, inverse.args as never, ctx);
    expect(undone.stop_outcomes).toEqual([]);
    expect(undone.checkins).toEqual([]);
  });
});

describe("Went taken back", () => {
  const byWent = { id: "ci_went_1", stop_key: KEY };
  it("withdraws the check-in Went made, never one a person sent themselves", () => {
    expect(wentCheckIns(KEY, [byWent], [{ stop_key: KEY, outcome: "done" }])).toEqual([byWent]);
    expect(wentCheckIns(KEY, [{ id: "ci_abc12345", stop_key: KEY }], [])).toEqual([]);
    expect(wentCheckIns("2026-11-13~other", [byWent], [])).toEqual([]);
  });
  it("withdraws both when two people marked it at once", () => {
    const second = { id: "ci_went_2", stop_key: KEY };
    expect(wentCheckIns(KEY, [byWent, second], [{ stop_key: KEY, outcome: "done" }])).toEqual([byWent, second]);
  });
  it("a block's check-in stays while another of its places is still Went", () => {
    expect(wentCheckIns(`${KEY}#a`, [byWent], [{ stop_key: `${KEY}#a`, outcome: "done" }, { stop_key: `${KEY}#b`, outcome: "done" }])).toEqual([]);
    expect(wentCheckIns(`${KEY}#a`, [byWent], [{ stop_key: `${KEY}#a`, outcome: "done" }, { stop_key: `${KEY}#b`, outcome: "skipped" }])).toEqual([byWent]);
  });
  it("its Undo marks the stop and tells family again", () => {
    const checkin = { id: "ci_went_1", date: "2026-11-13", stop_key: KEY, note: null, at: "2026-11-13T03:00:00Z" };
    const went = wentCheckInWrite.def.apply(empty, { stop_key: KEY, checkin }, ctx);
    const inverse = wentCheckInUndoWrite.def.inverse!({ stop_key: KEY, outcome: null, checkin_id: checkin.id }, went, ctx)!;
    expect(inverse.write).toBe(wentCheckInWrite);
    expect(inverse.args).toEqual({ stop_key: KEY, checkin });
    // Someone else's cannot be sent again as theirs: no Undo that would put the wrong person there.
    expect(wentCheckInUndoWrite.def.inverse!({ stop_key: KEY, outcome: null, checkin_id: checkin.id }, went, { user: "Blair" })).toBeNull();
  });
});

describe("Went on a journey stop written in another place's clock", () => {
  it("uses the stop's moment on the trip's clock, not its written number", () => {
    const opts = { today: "2027-02-09", minutes: 14 * 60, checkins: [] };
    // Written 07:00 (hours ago by the number), happening at 14:00 on the trip's clock: Went tells family.
    expect(wentChecksIn({ key: "k", date: "2027-02-09", time: "07:00", minutes: 14 * 60 }, opts)).toBe(true);
    expect(wentChecksIn({ key: "k", date: "2027-02-09", time: "07:00" }, opts)).toBe(false);
  });
});

describe("Went after the trip's midnight on a stop filed under yesterday", () => {
  it("tells family when the stop happens today, though its plan day is yesterday", () => {
    const opts = { today: "2027-02-10", minutes: 30, checkins: [] };
    expect(wentChecksIn({ key: "k", date: "2027-02-09", on: "2027-02-10", time: "07:15", minutes: 15 }, opts)).toBe(true);
    expect(wentChecksIn({ key: "k", date: "2027-02-09", time: "07:15", minutes: 15 }, opts)).toBe(false);
  });
});

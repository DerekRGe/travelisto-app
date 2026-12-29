import { describe, expect, it } from "vitest";
import type { FamilyPresence } from "@/shared/api";
import { lastHeard, NO_PRESENCE, stopStatus } from "./family-presence";

const p = (over: Partial<FamilyPresence> = {}): FamilyPresence => ({ ...NO_PRESENCE, ...over });
const ci = (id: string, at: string, stop_key: string | null = null, note: string | null = null) => ({ id, at, date: "2026-11-18", stop_key, note, travelers: ["Alex"] });

describe("stopStatus", () => {
  const stop = { key: "2026-11-18~n2" };
  it("is only planned when nothing was confirmed", () => {
    expect(stopStatus(stop, p())).toEqual({ kind: "planned" });
    expect(stopStatus({}, p({ outcomes: [{ stop_key: "x", outcome: "done", at: "2026-11-18T01:00:00Z" }] }))).toEqual({ kind: "planned" });
  });
  it("reads Went, Skipped and a check-in", () => {
    expect(stopStatus(stop, p({ outcomes: [{ stop_key: stop.key, outcome: "done", at: "2026-11-18T01:00:00Z" }] })).kind).toBe("went");
    expect(stopStatus(stop, p({ outcomes: [{ stop_key: stop.key, outcome: "skipped", at: "2026-11-18T01:00:00Z" }] })).kind).toBe("skipped");
    expect(stopStatus(stop, p({ checkins: [ci("a", "2026-11-18T02:14:00Z", stop.key, "hi")] }))).toMatchObject({ kind: "checkin", note: "hi", at: Date.parse("2026-11-18T02:14:00Z") });
  });
  it("lets a later Skipped win over an earlier check-in, and a check-in over a bare Went", () => {
    const skipped = { stop_key: stop.key, outcome: "skipped" as const, at: "2026-11-18T03:00:00Z" };
    expect(stopStatus(stop, p({ checkins: [ci("a", "2026-11-18T02:00:00Z", stop.key)], outcomes: [skipped] })).kind).toBe("skipped");
    expect(stopStatus(stop, p({ checkins: [ci("a", "2026-11-18T02:00:00Z", stop.key)], outcomes: [{ ...skipped, outcome: "done" }] })).kind).toBe("checkin");
  });
});

describe("lastHeard", () => {
  it("is null when there is nothing", () => expect(lastHeard(p(), [])).toBeNull());
  it("takes the newest of check-in, outcome and post, and says which", () => {
    const presence = p({ checkins: [ci("a", "2026-11-18T02:00:00Z", "k1")], outcomes: [{ stop_key: "k2", outcome: "done", at: "2026-11-18T03:00:00Z" }] });
    expect(lastHeard(presence, [])?.source).toEqual({ kind: "outcome", stopKey: "k2", outcome: "done" });
    expect(lastHeard(presence, [{ created_at: "2026-11-18T04:00:00Z", travelers_only: false }])?.source).toEqual({ kind: "post" });
    expect(lastHeard(presence, [])?.at).toBe(Date.parse("2026-11-18T03:00:00Z"));
  });
  it("ignores travelers-only posts", () => {
    expect(lastHeard(p(), [{ created_at: "2026-11-18T04:00:00Z", travelers_only: true }])).toBeNull();
  });
  it("carries a check-in's note", () => {
    expect(lastHeard(p({ checkins: [ci("a", "2026-11-18T02:00:00Z", null, "noodles")] }), [])?.source).toEqual({ kind: "checkin", stopKey: null, note: "noodles" });
  });
});

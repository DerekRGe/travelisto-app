/**
 * What a hub row says, by phase (pages/HubPage.tsx hubNotes; navigation review F14): before and on the trip, what is left
 * to do there; after it, nothing about booking or getting ready, only what really is still open.
 */
import { describe, expect, it } from "vitest";
import { hubNotes } from "./HubPage";

const toBook = { all: 3, hotel: 1, restaurant: 1, experience: 1, transport: 0 } as Parameters<typeof hubNotes>[0]["toBook"];
const explore = { "/hotels": "2 nights to decide", "/food": "1 to book" };
const base = { hub: "trip" as const, left: 14, toBook, newIdeas: 2, awaiting: 0, toRecord: 0, toSettle: 0, explore };

describe("hub rows by phase", () => {
  it("before the trip: what is left before we go, what is to book, new ideas", () => {
    for (const mode of ["planning", "final-week"] as const)
      expect(hubNotes({ ...base, mode })).toMatchObject({ "/prepare": "14 left before we go", "/bookings": "3 to book", "/backlog": "2 new" });
    // On the trip what is still to book stays; "before we go" has passed.
    expect(hubNotes({ ...base, mode: "trip" })).toMatchObject({ "/bookings": "3 to book" });
    expect(hubNotes({ ...base, mode: "trip" })["/prepare"]).toBeUndefined();
    expect(hubNotes({ ...base, mode: "planning", hub: "explore" })).toMatchObject(explore);
    // On Trip the Explore rows are not listed, so their notes are not made.
    expect(hubNotes({ ...base, mode: "planning" })["/hotels"]).toBeUndefined();
  });

  it("after the trip: no row says anything is left before we go, to book or to decide, whatever the plan still holds", () => {
    for (const hub of ["trip", "more", "past", "explore"] as const) {
      const notes = hubNotes({ ...base, mode: "after", hub });
      expect(Object.values(notes).filter(Boolean), hub).toEqual([]);
      for (const stale of ["/prepare", "/bookings", "/backlog", "/hotels", "/food"]) expect(notes[stale], `${hub} ${stale}`).toBeUndefined();
    }
  });

  it("after the trip: money still to settle is said on Spend, then costs still to record", () => {
    expect(hubNotes({ ...base, mode: "after", toSettle: 2, toRecord: 1 })["/spend"]).toBe("2 payments to settle");
    expect(hubNotes({ ...base, mode: "after", toSettle: 1 })["/spend"]).toBe("1 payment to settle");
    expect(hubNotes({ ...base, mode: "after", toRecord: 3 })["/spend"]).toBe("3 to record");
  });

  it("an answer someone is waiting for is said in every phase: it is work this person can do", () => {
    for (const mode of ["planning", "final-week", "trip", "after"] as const) expect(hubNotes({ ...base, mode, awaiting: 2 })["/approvals"], mode).toBe("2 need your answer");
    expect(hubNotes({ ...base, mode: "trip" })["/approvals"]).toBeUndefined();
  });

  it("Documents says what is new since my last visit (roadmap F.7), else nothing (its blurb shows); after the trip, never", () => {
    for (const mode of ["planning", "final-week", "trip"] as const) {
      expect(hubNotes({ ...base, mode, documents: { added: 2, updated: 1 } })["/documents"], mode).toBe("2 new · 1 updated");
      expect(hubNotes({ ...base, mode, documents: { added: 0, updated: 3 } })["/documents"], mode).toBe("3 updated");
      expect(hubNotes({ ...base, mode, documents: { added: 1, updated: 0 } })["/documents"], mode).toBe("1 new");
      expect(hubNotes({ ...base, mode, documents: { added: 0, updated: 0 } })["/documents"], mode).toBeUndefined();
    }
    expect(hubNotes({ ...base, mode: "after", documents: { added: 2, updated: 1 } })["/documents"]).toBeUndefined();
  });
});

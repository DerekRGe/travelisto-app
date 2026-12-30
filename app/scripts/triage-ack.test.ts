import { describe, expect, it } from "vitest";
import { ackReport, sameDayToBook } from "./triage-ack";

describe("triage-client ack output", () => {
  it("says plainly when every ack matched", () => {
    expect(ackReport({ ok: true, bookings_unmatched: [] })).toEqual({ text: "Ack saved.", unmatched: 0 });
  });

  it("prints what the ack changed, so an empty ack shows as 0", () => {
    expect(ackReport({ ok: true, counts: { backlog: 1, bookings: 0, emails: 2 }, bookings_unmatched: [], backlog_unmatched: [] })).toEqual({
      text: "Ack saved: 1 backlog item, 0 bookings, 2 emails.",
      unmatched: 0,
    });
    expect(ackReport({ ok: true, counts: { backlog: 0, bookings: 0, emails: 0 } }).text).toBe("Ack saved: 0 backlog items, 0 bookings, 0 emails.");
  });

  it("lists bookings whose acked version matched nothing, with what to do", () => {
    const r = ackReport({ ok: true, bookings_unmatched: [{ id: "bk-1", version: 0 }, { id: "bk-2", version: 3 }] });
    expect(r.unmatched).toBe(2);
    expect(r.text).toContain("NOT acknowledged: 2 booking ack(s)");
    expect(r.text).toContain("bk-1 (version 0)");
    expect(r.text).toContain("bk-2 (version 3)");
    expect(r.text).toMatch(/re-read/i);
  });

  it("lists emails an owner finished by hand meanwhile, and says no booking came of them", () => {
    const r = ackReport({ ok: true, counts: { backlog: 0, bookings: 0, emails: 0 }, emails_unmatched: ["em-1"] });
    expect(r.unmatched).toBe(1);
    expect(r.text).toContain("NOT acknowledged: 1 email(s), and no booking was made from them");
    expect(r.text).toContain("em-1");
  });

  it("lists backlog ids that matched no item", () => {
    const r = ackReport({ ok: true, counts: { backlog: 0, bookings: 0, emails: 0 }, backlog_unmatched: ["bl-typo"] });
    expect(r.unmatched).toBe(1);
    expect(r.text).toContain("NOT acknowledged: 1 backlog item(s)");
    expect(r.text).toContain("bl-typo");
  });
});

describe("same-day to-book reminder", () => {
  const row = (id: string, date: string, needs_booking = "yes", status = "chosen") => ({ id, name_en: id, date, status, needs_booking });
  const rows = [row("tour", "2026-11-11"), row("wall", "2026-11-11"), row("palace", "2026-11-11", "no"), row("maybe", "2026-11-11", "yes", "shortlisted"), row("other", "2026-11-10")];

  it("names chosen rows on the booked day that have no booking", () => {
    const text = sameDayToBook(["tour"], new Set(["tour"]), rows);
    expect(text).toContain("wall (2026-11-11)");
    expect(text).not.toMatch(/palace|maybe|other/);
  });

  it("stays quiet when the day is covered or the target has no date", () => {
    expect(sameDayToBook(["tour"], new Set(["tour", "wall"]), rows)).toBe("");
    expect(sameDayToBook(["tr-flight"], new Set(), rows)).toBe("");
  });
});

import { describe, expect, it } from "vitest";
import type { BookingReport } from "@/shared/api";
import type { ContentBundle } from "@/shared/schema";
import { bookedRows, cancellationsEnding } from "./bookings";
import { toBook } from "@/lib/before-trip";
import { tripDayEnd } from "@/shared/deadline";

/** M10: the banner and booked rows use the exact cutoff when it's known. */
const content = {
  trip: { travelers: ["Alex", "Blair", "Casey"] },
  destinations: [],
  hotels: [
    { id: "h-1", status: "chosen", name_en: "Peking Yard", check_in: "2026-11-08" },
    { id: "h-2", status: "chosen", name_en: "Lagos hotel", check_in: "2026-11-12" },
  ],
  restaurants: [],
  shopping: [],
  experiences: [],
  transport: [],
  places: [],
} as unknown as ContentBundle;
const rep = (over: Partial<BookingReport>): BookingReport => ({ id: "bk-1", target_id: "h-1", user: "Alex", provider: "Trip.com", created_at: "2026-10-05T00:00:00Z", ...over });
const exact = rep({ cancel_by: "2026-11-07", cancel_at: "2026-11-07T10:00:00.000Z", cancel_tz: "Pacific/Apia" });
const dateOnly = rep({ id: "bk-2", target_id: "h-2", cancel_by: "2026-11-07" });

describe("cancellation deadlines with a time", () => {
  it("a booked row keeps the earliest cutoff with its time and zone", () => {
    const rows = bookedRows(content, [exact, rep({ id: "bk-3", cancel_by: "2026-11-07" })]);
    expect(rows[0].cancel).toMatchObject({ cancel_at: "2026-11-07T10:00:00.000Z", cancel_tz: "Pacific/Apia" });
  });

  it("drops an exact cutoff from the banner once its hour has passed, but keeps a date-only one that day", () => {
    const rows = bookedRows(content, [exact, dateOnly]);
    const before = cancellationsEnding(rows, Date.parse("2026-11-07T09:00:00Z"), 7);
    expect(before.map((r) => r.targetId)).toEqual(["h-1", "h-2"]);
    const after = cancellationsEnding(rows, tripDayEnd("2026-11-07") - 60_000, 7); // the last minute of the 14th on the trip
    expect(after.map((r) => r.targetId)).toEqual(["h-2"]);
  });

  it("only warns within the window", () => {
    const rows = bookedRows(content, [exact]);
    expect(cancellationsEnding(rows, Date.parse("2026-10-30T10:00:00Z"), 7)).toEqual([]);
    expect(cancellationsEnding(rows, Date.parse("2026-10-31T10:00:00Z"), 7)).toHaveLength(1);
  });
});

describe("a car hire and its drives", () => {
  const plan = {
    ...content,
    hotels: [],
    transport: [
      { id: "car", status: "chosen", kind: "car", travelers: "all", date: "2027-02-09", from_city: "lisbon", to_city: "lisbon" },
      { id: "drive", status: "chosen", kind: "car", travelers: "all", date: "2027-02-10", from_city: "lisbon", to_city: "porto", part_of: "car" },
    ],
  } as unknown as ContentBundle;

  it("only the hire is to book, and it lists its drives", () => {
    const list = toBook(plan, [], "2026-11-26");
    expect(list.map((x) => x.entry.id)).toEqual(["car"]);
    expect(list[0].parts?.map((l) => l.id)).toEqual(["drive"]);
  });

  it("the booked hire keeps its drives", () => {
    const rows = bookedRows(plan, [rep({ target_id: "car", provider: "Avis" })]);
    expect(rows.map((r) => r.targetId)).toEqual(["car"]);
    expect(rows[0].parts?.map((l) => l.id)).toEqual(["drive"]);
  });
});

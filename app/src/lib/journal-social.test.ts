/** Pure parts of the journal conversation: reader language, "posted later", day counts and the seen marker. */
import { expect, it } from "vitest";
import { countsByDay, lastSeen, postedLater, readerText } from "./journal-social";
import { inFarEastZone } from "../test/trip-settings";

inFarEastZone();

it("shows the reader's translation unless they asked for the original, and only when it says something different", () => {
  expect(readerText("Great duck", "en", { "es-MX": "Gran pato" }, "es-MX", false)).toMatchObject({ text: "Gran pato", translated: true, available: true });
  expect(readerText("Great duck", "en", { "es-MX": "Gran pato" }, "es-MX", true)).toMatchObject({ text: "Great duck", translated: false, available: true });
  expect(readerText("Great duck", "en", { "es-MX": "Gran pato" }, "en", false)).toMatchObject({ text: "Great duck", available: false });
  expect(readerText("OK", null, { "es-MX": "OK" }, "es-MX", false)).toMatchObject({ text: "OK", available: false });
  expect(readerText("Great duck", "en", undefined, "es-MX", false)).toMatchObject({ text: "Great duck", available: false });
});

it("says how many trip days after the day it was posted", () => {
  expect(postedLater({ trip_date: "2027-02-09", created_at: "2027-02-09T10:00:00Z" })).toBe(0);
  // 11:00 UTC on the 16th is already the 17th on the trip's clock (UTC+13).
  expect(postedLater({ trip_date: "2027-02-09", created_at: "2027-02-09T11:00:00Z" })).toBe(1);
  expect(postedLater({ trip_date: "2027-02-09", created_at: "2027-02-11T09:00:00Z" })).toBe(2);
  expect(postedLater({ trip_date: "2027-02-12", created_at: "2027-02-11T09:00:00Z" })).toBe(0);
});

it("counts posts and photos per day", () => {
  const p = (trip_date: string, photos: string[]) => ({ trip_date, photos }) as never;
  expect(countsByDay([p("2027-02-09", ["a", "b"]), p("2027-02-09", []), p("2027-02-10", ["c"])])).toEqual(
    new Map([
      ["2027-02-09", { posts: 2, photos: 2 }],
      ["2027-02-10", { posts: 1, photos: 1 }],
    ]),
  );
});

it("the later of the server's marker and this phone's", () => {
  expect(lastSeen(null, { feed: "2027-02-09T00:00:00Z", activity: null })).toEqual({ feed: "2027-02-09T00:00:00Z", activity: null });
  expect(lastSeen(undefined, undefined)).toEqual({ feed: null, activity: null });
});

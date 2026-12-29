import { describe, expect, it } from "vitest";
import type { JournalPost } from "@/shared/api";
import type { ContentBundle, Day } from "@/shared/schema";
import type { PlanEvent } from "./family-time";
import { leadRef, legBetween, photoRefs, placeDayPosts, tripChapters } from "./family-chapters";

const day = (date: string, city: string, overnight: string | undefined, stops: Partial<Day["stops"][number]>[] = []) => ({ date, city, overnight, stops }) as unknown as Day;
const days = [
  day("2026-11-11", "lisbon", "bj", [{ ref: "wall", kind: "sight" }]),
  day("2026-11-12", "lagos", "xa", [{ ref: "temple", kind: "sight" }, { ref: "xa", kind: "hotel" }, { ref: "soldiers", kind: "sight" }]),
  day("2026-11-18", "seacliff", "xa"),
  day("2026-11-20", "lagos", "in-flight"),
  day("2026-11-21", "transit", undefined),
];
const data = {
  images: { wall: {}, temple: {}, xa: {}, soldiers: {} },
  experiences: [{ id: "wall", city: "lisbon" }, { id: "temple", city: "lisbon" }, { id: "soldiers", city: "lagos" }],
  restaurants: [],
  shopping: [],
  places: [],
  transport: [{ date: "2026-11-12", from_city: "lisbon", to_city: "lagos", number: "G367" }],
} as unknown as ContentBundle;
const plan = { ...data, days, hotels: [{ id: "bj", city: "Lisbon" }, { id: "xa", city: "Lagos" }] } as unknown as ContentBundle;

describe("family chapters", () => {
  it("keeps day trips and the way home inside the last hotel stay", () => {
    expect(tripChapters(plan).map((c) => [c.city, c.days.length])).toEqual([["lisbon", 1], ["lagos", 4]]);
  });
  it("leaves the hotel out of a day's photos", () => {
    expect(photoRefs(data, days[1])).toEqual(["temple", "soldiers"]);
  });
  it("leads a chapter with a sight in its own city, not the morning in the last one", () => {
    expect(leadRef(data, [days[1]], "lagos")).toEqual({ ref: "soldiers", city: "lagos" });
    expect(leadRef(data, [days[1]])).toEqual({ ref: "temple", city: "lisbon" });
  });
  it("finds the journey between two chapters", () => {
    const [a, b] = tripChapters(plan);
    expect(legBetween(data, a, b)?.number).toBe("G367");
  });
});

describe("placeDayPosts", () => {
  const stop = (ref?: string) => ({ ref }) as PlanEvent;
  const post = (id: string, trip_date: string, item?: string) => ({ id, trip_date, item: item ? { id: item } : null }) as unknown as JournalPost;
  it("puts each of the day's posts in one place, and none from another day", () => {
    const temple = stop("t");
    const again = stop("t");
    const none = stop();
    const { onStop, rest } = placeDayPosts([post("a", "2026-11-09", "t"), post("b", "2026-11-09"), post("c", "2026-11-08", "t"), post("d", "2026-11-09", "elsewhere")], [temple, none, again], "2026-11-09");
    expect(onStop.get(temple)?.map((p) => p.id)).toEqual(["a"]);
    expect(onStop.has(again)).toBe(false);
    expect(onStop.has(none)).toBe(false);
    expect(rest.map((p) => p.id)).toEqual(["b", "d"]);
  });

  it("puts a post about several stops once, on the earliest of them that day", () => {
    const dinner = stop("dinner");
    const show = stop("show");
    const multi = { id: "m", trip_date: "2026-11-09", items: [{ id: "show" }, { id: "dinner" }] } as unknown as JournalPost;
    const { onStop, rest } = placeDayPosts([multi], [dinner, show], "2026-11-09");
    expect(onStop.get(dinner)?.map((p) => p.id)).toEqual(["m"]);
    expect(onStop.has(show)).toBe(false);
    expect(rest).toEqual([]);
  });
});

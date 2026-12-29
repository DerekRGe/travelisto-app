import { describe, expect, it } from "vitest";
import { legRoute } from "@/lib/items";
import type { TransportLeg } from "@/shared/schema";

const leg = (over: Partial<TransportLeg>) => ({ id: "t", kind: "car", date: "2026-11-08", travelers: "all", from_city: "lakehouse", to_city: "lakehouse", ...over }) as TransportLeg;

describe("legRoute", () => {
  it("names one place, not 'X → X', for a hire or a drive that ends where it began", () => {
    expect(legRoute(leg({}))).toBe("Lakehouse");
  });
  it("keeps 'A → B' between two places, and the named places of a same-city transfer", () => {
    expect(legRoute(leg({ to_city: "faraway" }))).toBe("Lakehouse → Faraway");
    expect(legRoute(leg({ kind: "transfer", from_place: "Airport (T1)", to_place: "Hotel" }))).toBe("Airport → Hotel");
  });
});

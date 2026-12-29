// @vitest-environment jsdom
/** Tonight on a night only some fly: a line per group, on the family Now and Day pages alike, the others at the day's hotel when it has one. */
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ContentBundle, Day } from "@/shared/schema";
import type { NightSplit } from "@/lib/night-split";

let split: NightSplit | undefined;
let night: { hotel?: { name_en: string; address_local?: string }; inFlight: boolean } = { inFlight: true };
vi.mock("@/lib/night-split", () => ({ useNightSplit: () => split }));
vi.mock("@/lib/nights", () => ({ nightOf: () => night }));
vi.mock("@/components/family/When", () => ({ usePlaceName: () => (slug?: string) => (slug === "lagos" ? "Lagos" : slug) }));
vi.mock("@/components/itinerary/Weather", () => ({ DayWeather: () => null }));

const { Tonight } = await import("./Tonight");
const data = {} as ContentBundle;
const day = { date: "2027-02-08", stops: [] } as unknown as Day;

beforeEach(() => {
  split = undefined;
  night = { inFlight: true };
});

it("one flying, the others where they are: never 'on the plane' for everyone", () => {
  split = { flying: ["Casey"], staying: ["Alex", "Blair"], place: "lagos" };
  render(<Tonight data={data} day={day} />);
  expect(screen.getByText("Casey: on the plane")).toBeTruthy();
  expect(screen.getByText("Alex and Blair: in Lagos")).toBeTruthy();
  expect(screen.queryByText("Tonight: on the plane")).toBeNull();
});

it("the day names a hotel: those staying are at it, and the one flying is still on the plane", () => {
  split = { flying: ["Casey"], staying: ["Alex", "Blair"], place: "lagos" };
  night = { inFlight: false, hotel: { name_en: "Harbour Inn", address_local: "1 Quay Road" } };
  render(<Tonight data={data} day={day} />);
  expect(screen.getByText("Casey: on the plane")).toBeTruthy();
  expect(screen.getByText("Alex and Blair: Harbour Inn")).toBeTruthy();
  // The address to show a driver stays with the hotel.
  expect(screen.getByText("1 Quay Road")).toBeTruthy();
});

it("everyone flying: the one line", () => {
  render(<Tonight data={data} day={day} />);
  expect(screen.getByText("Tonight: on the plane")).toBeTruthy();
});

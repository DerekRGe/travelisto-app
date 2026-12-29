// @vitest-environment jsdom
/**
 * A journey's timeline (components/transport/Journey.tsx): every time is the clock at its own airport, named with that
 * airport's zone; the day mark and each flight's length come from the exact moments; nothing is guessed.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { journeyTimes, type ZoneAt } from "@/shared/journey-times";
import type { TransportLeg } from "@/shared/schema";

// Real zones for the arithmetic; the airports are made up. XXX has no zone (it is not in the airport table).
const ZONES: Record<string, string> = { ORD: "America/Chicago", LAX: "America/Los_Angeles", SYD: "Australia/Sydney", TBU: "Pacific/Tongatapu", HNL: "Pacific/Honolulu" };
const zoneAt: ZoneAt = ({ code }) => (code ? ZONES[code] : undefined);
vi.mock("@/lib/journey-zones", () => ({ useJourneyTimes: () => (leg: Parameters<typeof journeyTimes>[0]) => journeyTimes(leg, zoneAt) }));

import { Journey } from "./Journey";

const leg = (over: Partial<TransportLeg>): TransportLeg => ({ id: "tr-x", status: "chosen", kind: "flight", travelers: "all", date: "2027-01-08", from_city: "faraway", to_city: "lisbon", ...over }) as TransportLeg;
const stops = () => within(screen.getByRole("list", { name: "Journey" })).getAllByRole("listitem");

afterEach(cleanup);

describe("Journey", () => {
  it("labels each end of a flight across two zones with its own zone and keeps the airport-local times", () => {
    render(<Journey leg={leg({ segments: "TT101 ORD 07:15 → LAX 10:45" })} />);
    const [from, ride, to] = stops();
    expect(from.textContent).toContain("07:15");
    expect(from.textContent).toContain("CST");
    expect(from.textContent).toContain("Central Standard Time, UTC-6");
    expect(to.textContent).toContain("10:45");
    expect(to.textContent).toContain("PST");
    expect(to.textContent).toContain("Pacific Standard Time, UTC-8");
    // The flight's length, from the two moments: 07:15 CST to 10:45 PST is 5h30.
    expect(ride.textContent).toContain("TT101");
    expect(ride.textContent).toContain("5h30");
    expect(screen.queryByText(/not known/)).toBeNull();
  });

  it("shows both flights of a connection, the wait and each flight's length", () => {
    render(<Journey leg={leg({ segments: "TT1 ORD 07:15 → LAX 10:45; TT2 LAX 13:00 → SYD 21:30 +1" })} />);
    const items = stops();
    expect(items).toHaveLength(7);
    expect(items[1].textContent).toContain("5h30");
    expect(items[3].textContent).toContain("2h15 connection in LAX");
    expect(items[5].textContent).toContain("TT2");
    expect(items[5].textContent).toContain("13h30");
    expect(items[6].textContent).toMatch(/AEDT|GMT\+11/);
  });

  it("marks an eastward date-line flight with the day it really lands on, not +1", () => {
    // Leaves Tonga just after midnight, lands in Hawaii on the clock of the day before.
    render(<Journey leg={leg({ segments: "TT3 TBU 00:30 → HNL 10:45" })} />);
    expect(within(stops()[2]).getByLabelText("1 day earlier").textContent).toBe("−1");
    expect(screen.queryByText("+1")).toBeNull();
  });

  it("marks a later landing with the number of days", () => {
    render(<Journey leg={leg({ segments: "TT5 LAX 22:00 → SYD 08:30" })} />);
    expect(within(stops()[2]).getByLabelText("2 days later").textContent).toBe("+2");
  });

  it("keeps the local times, drops the zone label and the duration, and says so once when a zone is missing", () => {
    render(<Journey leg={leg({ segments: "TT12 ORD 22:00 → XXX 06:10" })} />);
    const [from, ride, to] = stops();
    expect(from.textContent).toContain("22:00");
    expect(from.textContent).toContain("CST");
    expect(to.textContent).toContain("06:10");
    expect(to.querySelector("[title]")).toBeNull();
    expect(ride.textContent?.trim()).toBe("TT12");
    expect(screen.getAllByText(/How long each flight takes is not known/)).toHaveLength(1);
  });

  it("draws a leg with no segments from its own times only with the fallback", () => {
    const l = leg({ depart_time: "07:15", arrive_time: "10:45", from_place: "Faraway Airport (ORD)", to_place: "Test Airport (LAX)", number: "TT101" });
    const { container } = render(<Journey leg={l} />);
    expect(container.textContent).toBe("");
    cleanup();
    render(<Journey leg={l} fallback />);
    expect(stops()[0].textContent).toContain("CST");
    expect(stops()[1].textContent).toContain("5h30");
  });
});

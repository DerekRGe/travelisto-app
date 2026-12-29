// @vitest-environment jsdom
/**
 * The line under a day's heading that says which clock its times are on: shown for a reader in another zone and for a plan
 * with two zones, left out otherwise (the decision is lib/day-zone.ts; here the plan's zones are gathered and the words drawn).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { journeyTimes, type ZoneAt } from "@/shared/journey-times";
import { installFixtureSettings } from "../../test/trip-settings";

const s = vi.hoisted(() => ({ device: "Europe/Lisbon" as string | undefined, transport: [] as ContentData["transport"] }));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { transport: s.transport } } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/zone-names", async (orig) => ({ ...(await orig<typeof import("@/lib/zone-names")>()), deviceZone: () => s.device }));
const zoneAt: ZoneAt = ({ code }) => (code === "AAA" ? "Europe/Lisbon" : code === "ORD" ? "America/Chicago" : undefined);
vi.mock("@/lib/journey-zones", () => ({ useJourneyTimes: () => (leg: Parameters<typeof journeyTimes>[0]) => journeyTimes(leg, zoneAt) }));

import { DayZoneLine } from "./DayZoneLine";
import type { ContentData, ContentMock, ContentResult } from "@/test/typed-mocks";

const flight = (segments: string) => ({ id: "tr-x", status: "chosen" as const, kind: "flight" as const, date: "2027-02-09", from_city: "a", to_city: "b", segments });

afterEach(cleanup);

describe("DayZoneLine", () => {
  it("names the day's zone for a reader whose clock is elsewhere", () => {
    installFixtureSettings({ timeZone: "Europe/Lisbon", cityZones: {} });
    s.device = "America/Chicago";
    s.transport = [];
    render(<DayZoneLine date="2027-02-09" />);
    expect(screen.getByText(/Times on this day are Lisbon time \((WET|GMT\+?0?), UTC\)/)).toBeTruthy();
  });

  it("uses the zone settings give the day's city", () => {
    installFixtureSettings({ timeZone: "Europe/Lisbon", cityZones: { faraway: "Atlantic/Azores" } });
    s.device = "Europe/Lisbon";
    render(<DayZoneLine date="2027-02-09" city="faraway" />);
    expect(screen.getByText(/Azores time \(.+, UTC-1\)/)).toBeTruthy();
  });

  it("is shown for a plan with two zones even for a reader in the trip's own zone", () => {
    installFixtureSettings({ timeZone: "Europe/Lisbon", cityZones: { faraway: "Atlantic/Azores" } });
    s.device = "Europe/Lisbon";
    render(<DayZoneLine date="2027-02-09" city="lisbon" />);
    expect(screen.getByText(/Lisbon time/)).toBeTruthy();
  });

  it("is shown when a decided journey ends in another zone", () => {
    installFixtureSettings({ timeZone: "Europe/Lisbon", cityZones: {} });
    s.device = "Europe/Lisbon";
    s.transport = [flight("TT1 ORD 07:15 → AAA 22:00")];
    render(<DayZoneLine date="2027-02-09" />);
    expect(screen.getByText(/Lisbon time/)).toBeTruthy();
  });

  it("is left out for a reader in the day's zone on a one-zone plan", () => {
    installFixtureSettings({ timeZone: "Europe/Lisbon", cityZones: {} });
    s.device = "Europe/Lisbon";
    s.transport = [flight("TT1 AAA 07:15 → AAA 08:00")];
    const { container } = render(<DayZoneLine date="2027-02-09" />);
    expect(container.textContent).toBe("");
  });
});

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PlanEvent } from "@/lib/family-time";

vi.mock("@/components/OptionalPhotos", () => ({ OptionalPhotos: () => null, usePhotoAvailability: () => ({ gone: new Set() }) }));
vi.mock("@/components/Photo", () => ({ PhotoCredits: () => null }));
vi.mock("@/components/family/JournalPostCard", () => ({ JournalPostCard: () => null }));
vi.mock("@/lib/items", () => ({ useCities: () => [], cityName: () => ({ en: "" }) } satisfies ItemsMock));

import { clockTime } from "@/lib/family-time";
import { DayThread } from "./Thread";
import type { ItemsMock } from "@/test/typed-mocks";

// 14:00 and 15:00, 16:00 trip time; the clock below is after all three.
const ev = (hour: number, title: string, key: string): PlanEvent => ({ at: Date.UTC(2026, 10, 18, hour - 8), zone: "Pacific/Apia", day: "2026-11-18", title, key, who: ["Alex"] });
const stops = [ev(14, "Museum", "2026-11-18~n0"), ev(15, "Garden", "2026-11-18~n1"), ev(16, "Dinner", "2026-11-18~n2")];

describe("DayThread's three states", () => {
  it("shows a stop the clock has passed as only planned, never done: its time once, and no status line", () => {
    const { container } = render(<DayThread stops={stops} />);
    expect(container.querySelectorAll("[data-status]")).toHaveLength(0);
    expect(screen.queryByText(/They went|Checked in|Didn.t go|Planned/)).toBeNull();
    // Each stop says its time once in the trip's clock (O-F29); the viewer's own time is in the same column.
    for (const s of stops) expect(screen.getAllByText(clockTime(s.at, s.zone))).toHaveLength(1);
  });

  it("never shows the travelers' bracketed note, even on a traveler's own plan viewed as family", () => {
    render(<DayThread stops={[ev(14, "Dinner at Kai (to book)", "2026-11-18~n0")]} />);
    expect(screen.getByText("Dinner at Kai")).toBeTruthy();
    expect(screen.queryByText(/to book/)).toBeNull();
  });
  it("shows what a traveler confirmed: went, skipped, and a check-in with its note", () => {
    render(
      <DayThread
        stops={stops}
        presence={{
          outcomes: [
            { stop_key: "2026-11-18~n0", outcome: "done", at: "2026-11-18T06:10:00Z" },
            { stop_key: "2026-11-18~n1", outcome: "skipped", at: "2026-11-18T07:00:00Z" },
          ],
          checkins: [{ id: "c", at: "2026-11-18T08:14:00Z", date: "2026-11-18", stop_key: "2026-11-18~n2", note: "Hotpot!", travelers: ["Alex"] }],
        }}
      />,
    );
    expect(screen.getByText("They went").getAttribute("data-status")).toBe("went");
    expect(screen.getByText("Didn't go").getAttribute("data-status")).toBe("skipped");
    expect(screen.getByText(/^Checked in/).textContent).toContain("Hotpot!");
    expect(screen.queryByText(/Planned/)).toBeNull();
  });
});

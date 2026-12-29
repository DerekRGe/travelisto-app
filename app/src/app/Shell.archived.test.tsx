// @vitest-environment jsdom
/**
 * An archived trip (roadmap U.5c) in the app: /api/me says `archived`, every page shows one calm line saying the trip can be read but
 * not changed, and the write controls a preview hides are hidden the same way (`tripReadOnly`, src/shared/api.ts).
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { tripReadOnly } from "@/shared/api";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const m = vi.hoisted(() => ({ people: {} as PeopleData }));
vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => m.people } satisfies PeopleMock));

const { OfflineBanner } = await import("./Shell");
const { CaptureButton } = await import("@/components/capture/CaptureButton");

const traveler = (extra: Record<string, unknown>) => {
  const me: { archived?: boolean; preview?: boolean } & Record<string, unknown> = { id: "u-1", name: "Blair", email: "blair@example.com", role: "traveler", travelers: [], ...extra };
  return { connection: "online" as const, me, viewer: me, isFamily: false, isTraveler: true, readOnly: tripReadOnly(me), parkedWrites: [], needsUpdateWrites: [], pendingWrites: 0, pendingExpenseIds: new Set<string>() } satisfies PeopleData;
};

describe("an archived trip", () => {
  it("shows the archived line on the page, and an active trip does not", () => {
    m.people = traveler({ archived: true });
    const { unmount } = render(<OfflineBanner />);
    expect(screen.getByTestId("archived-banner")).toHaveTextContent("This trip is archived: you can read it, but nothing can be changed.");
    unmount();
    m.people = traveler({});
    render(<OfflineBanner />);
    expect(screen.queryByTestId("archived-banner")).toBeNull();
  });

  it("hides a write control a preview hides (the quick-add button)", () => {
    m.people = traveler({});
    const { container, rerender } = render(<CaptureButton variant="header" />);
    expect(container.innerHTML).not.toBe("");
    m.people = traveler({ archived: true });
    rerender(<CaptureButton variant="header" />);
    expect(container.innerHTML).toBe("");
  });

  it("is read-only by the one test the write queue and the journal sender use", () => {
    expect(tripReadOnly({ archived: true })).toBe(true);
    expect(tripReadOnly({ preview: true })).toBe(true);
    expect(tripReadOnly({})).toBe(false);
    expect(tripReadOnly(null)).toBe(false);
  });
});

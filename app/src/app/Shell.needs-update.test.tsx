// @vitest-environment jsdom
/** The "needs an update" line (lib/write-queue.ts, A14): it offers Discard, which drops those writes and says so. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QueuedWrite } from "@/lib/write-queue";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const discard = vi.fn(async () => {});
const held: QueuedWrite = { id: "w-unknown-001", kind: "future.thing", args: {}, user: "Alex", at: "2026-11-13T00:00:00.000Z" };
vi.mock("@/lib/people", async (orig) => ({
  ...(await orig<typeof import("@/lib/people")>()),
  usePeople: () => ({ connection: "online", me: null, parkedWrites: [], needsUpdateWrites: [held], discardNeedsUpdateWrites: discard } satisfies PeopleData),
} satisfies PeopleMock));
const success = vi.fn();
vi.mock("@/lib/toast", async (orig) => {
  const real = await orig<typeof import("@/lib/toast")>();
  return { ...real, toast: Object.assign(real.toast, { success }) };
});

const { OfflineBanner } = await import("./Shell");

afterEach(() => vi.clearAllMocks());

describe("the needs-an-update line", () => {
  it("offers Discard, which drops those writes and says they won't be sent", async () => {
    render(<OfflineBanner />);
    expect(screen.getByText(/1 change on this phone needs an app update/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    });
    expect(discard).toHaveBeenCalledTimes(1);
    expect(success).toHaveBeenCalledWith("Discarded. Those changes won't be sent.");
  });
});

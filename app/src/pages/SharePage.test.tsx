// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ track: vi.fn(), journal: vi.fn(), initial: "", mode: "planning" as "planning" | "trip" | "after" }));
vi.mock("@/lib/phase", () => ({ usePhase: () => ({ mode: m.mode }) }));
vi.mock("@/lib/track", () => ({ track: m.track }));
vi.mock("@/components/journal/PhotoButton", () => ({ openJournalComposer: m.journal }));
vi.mock("@/components/collab/BacklogComposer", () => ({
  BacklogComposer: ({ initialText, heading }: { initialText?: string; heading?: string }) => (
    <div data-testid="composer" aria-label={heading}>
      {initialText}
    </div>
  ),
}));

import SharePage from "./SharePage";

const at = (qs: string) => render(<MemoryRouter initialEntries={[`/share${qs}`]}><SharePage /></MemoryRouter>);
beforeEach(() => {
  m.track.mockReset();
  m.journal.mockReset();
  m.mode = "planning";
  (globalThis as { URL: typeof URL }).URL.createObjectURL = () => "blob:x";
  (globalThis as { URL: typeof URL }).URL.revokeObjectURL = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("/share", () => {
  it("pre-fills the idea composer with a shared link and tracks it", () => {
    at("?title=Duck&url=https%3A%2F%2Fwww.instagram.com%2Freel%2Fx");
    expect(screen.getByTestId("composer").textContent).toBe("Duck\nhttps://www.instagram.com/reel/x");
    expect(m.track).toHaveBeenCalledWith("share.receive", { detail: "link" });
  });

  it("says so when nothing was shared", () => {
    at("");
    expect(screen.getByText(/Nothing was shared/)).toBeTruthy();
  });

  it("offers the journal for shared pictures and hands them over", async () => {
    // Stored the way sw-share.js stores it: the picture's type in content-type. The body is a string, not a jsdom
    // Blob: Node 22's fetch Response doesn't accept jsdom's Blob (it has no stream()), a browser's own Blob it does.
    const res = new Response("x", { headers: { "content-type": "image/jpeg", "x-file-name": "a.jpg" } });
    const cache = { match: vi.fn(async () => res), keys: vi.fn(async () => []), delete: vi.fn() };
    vi.stubGlobal("caches", { open: async () => cache });
    at("?files=1");
    const btn = await screen.findByRole("button", { name: /Add to the journal/ });
    btn.click();
    await waitFor(() => expect(m.journal).toHaveBeenCalled());
    const files = m.journal.mock.calls[0][0].files as File[];
    expect(files[0].name).toBe("a.jpg");
    expect(files[0].type).toBe("image/jpeg");
    expect(m.track).toHaveBeenCalledWith("share.receive", { detail: "image" });
  });

  it("explains pictures that didn't arrive", async () => {
    vi.stubGlobal("caches", { open: async () => ({ match: async () => undefined, keys: async () => [], delete: async () => true }) });
    at("?files=2");
    expect(await screen.findByText(/didn't make it/)).toBeTruthy();
  });

  it("after the trip, keeps a link only on purpose, as an idea for next time, or lets it go", () => {
    m.mode = "after";
    at("?url=https%3A%2F%2Fwww.instagram.com%2Freel%2Fx");
    expect(screen.queryByTestId("composer")).toBeNull();
    expect(screen.getByText(/The trip is over/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep as an idea for next time" }));
    expect(screen.getByTestId("composer").getAttribute("aria-label")).toBe("Keep as an idea for next time");
  });
});

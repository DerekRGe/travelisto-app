// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotifyState } from "@/shared/notify";

const m = vi.hoisted(() => ({
  state: null as NotifyState | null,
  support: "supported" as "supported" | "needs-install" | "unsupported",
  perm: "default" as NotificationPermission,
  family: false,
  waiting: 0,
  subscribe: vi.fn(),
  save: vi.fn(),
  savePrompt: vi.fn(async (_n: number) => ({ prompt_dismissals: 1 })),
}));
vi.mock("@/lib/people", () => ({
  usePeople: () => ({ viewer: { name: "Blair", email: "blair@example.com", role: m.family ? "family" : "traveler" }, isFamily: m.family } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/components/collab/NavBadge", () => ({ usePendingApprovals: () => m.waiting }));
vi.mock("@/lib/notify", () => ({
  pushSupport: () => m.support,
  permission: () => m.perm,
  loadNotify: async () => m.state,
  subscribeDevice: m.subscribe,
  saveNotifyPrefs: m.save,
  saveNotifyPromptDismissals: m.savePrompt,
}));

import { NotifyPrompt } from "./NotifyPrompt";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const base = (over: Partial<NotifyState> = {}): NotifyState => ({
  configured: true,
  public_key: "BPUB",
  email_fallback: false,
  kinds: ["approval", "journal-post"],
  prefs: { enabled: false, kinds: {} },
  subscriptions: [],
  prompt_dismissals: 0,
  ...over,
});
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  m.state = base();
  m.support = "supported";
  m.perm = "default";
  m.family = false;
  m.waiting = 0;
  m.subscribe.mockReset();
  m.save.mockReset();
  m.savePrompt.mockClear();
});

describe("NotifyPrompt", () => {
  it("renders nothing when the server has no push keys", async () => {
    m.state = base({ configured: false, public_key: null });
    const { container } = render(<NotifyPrompt />);
    await settle();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing once notifications are on", async () => {
    m.state = base({ prefs: { enabled: true, kinds: {} } });
    const { container } = render(<NotifyPrompt />);
    await settle();
    expect(container).toBeEmptyDOMElement();
  });

  it("asks for permission only on Turn on, then goes away", async () => {
    m.subscribe.mockResolvedValue("granted");
    m.save.mockResolvedValue({ enabled: true, kinds: {} });
    render(<NotifyPrompt />);
    expect(await screen.findByText(/proposal needs you, a booking deadline is near/)).toBeInTheDocument();
    expect(m.subscribe).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(m.save).toHaveBeenCalledWith({ enabled: true }));
    expect(m.subscribe).toHaveBeenCalledWith("BPUB");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull());
  });

  it("family get the journal wording", async () => {
    m.family = true;
    render(<NotifyPrompt />);
    expect(await screen.findByText("Get told when there's a new post")).toBeInTheDocument();
  });

  it("on an iPhone browser tab, Turn on shows the Add to Home Screen steps instead of asking", async () => {
    m.support = "needs-install";
    render(<NotifyPrompt />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));
    expect(await screen.findByText(/add the app to your Home Screen first/i)).toBeInTheDocument();
    expect(m.subscribe).not.toHaveBeenCalled();
  });

  it("stays gone once dismissed, and comes back once when a proposal is waiting on me", async () => {
    const first = render(<NotifyPrompt />);
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
    first.unmount();

    const again = render(<NotifyPrompt />);
    await settle();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
    again.unmount();

    m.waiting = 1;
    const reoffer = render(<NotifyPrompt />);
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    reoffer.unmount();

    render(<NotifyPrompt />);
    await settle();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });

  it("Not now is kept for the person: sent to the server, and a dismissal made on another device hides it here", async () => {
    render(<NotifyPrompt />);
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(m.savePrompt).toHaveBeenCalledWith(1);
    cleanup();
    localStorage.clear(); // another device: nothing remembered locally
    m.state = base({ prompt_dismissals: 1 });
    const { container } = render(<NotifyPrompt />);
    await settle();
    expect(container).toBeEmptyDOMElement();
    cleanup();
    // It still comes back once when a proposal waits on them, and the second Not now is final everywhere.
    m.waiting = 1;
    render(<NotifyPrompt />);
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(m.savePrompt).toHaveBeenLastCalledWith(2);
  });
});

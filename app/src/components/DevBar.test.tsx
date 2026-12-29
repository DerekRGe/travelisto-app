// @vitest-environment jsdom
/** The local preview's bar (roadmap O.3): one line when closed, the controls when opened, never inside the device frame. */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { transport: [] } } satisfies ContentResult) } satisfies ContentMock));
const framed = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/dev-devices", async (orig) => ({ ...(await orig<typeof import("@/lib/dev-devices")>()), inPreviewFrame: () => framed.value }));

import { ThemeProvider } from "@/lib/theme";
import { DevFrameHost } from "./DevBar";
import { chooseDevice } from "@/lib/dev-devices";
import { bootDevTools, tripHandoff } from "@/lib/dev-tools";
import type { ContentMock, ContentResult } from "@/test/typed-mocks";

const state = {
  today: null,
  as: "a@example.test",
  accounts: [
    { email: "a@example.test", name: "Blair", role: "traveler", admin: false },
    { email: "b@example.test", name: "Sam", role: null, admin: true },
  ],
};

const host = (ui: React.ReactElement) => render(<ThemeProvider>{ui}</ThemeProvider>);

beforeEach(async () => {
  framed.value = false;
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(state))));
  await bootDevTools("localhost");
});
afterEach(() => {
  chooseDevice(null);
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("DevFrameHost", () => {
  it("shows one summary line when closed, and the controls once opened", () => {
    host(<DevFrameHost><p>the app</p></DevFrameHost>);
    const bar = screen.getByTestId("dev-bar");
    expect(bar).toHaveTextContent("Preview · Day: Real day · Device: This window · Signed in as: Blair (Traveler) · Theme: System");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("the app")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getAllByRole("combobox")).toHaveLength(3); // device, account, colour vision
    for (const name of ["Real day", "System"]) expect(screen.getByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "150%" }));
    expect(screen.getByRole("button", { name: "150%" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(bar).toHaveTextContent("Theme: Dark · Text 150%");
  });

  it("shows the app in a frame of the device's size, with the bar above it", () => {
    chooseDevice({ id: "iphone-17-pro", landscape: false });
    host(<DevFrameHost><p>the app</p></DevFrameHost>);
    expect(screen.queryByText("the app")).toBeNull();
    const frame = screen.getByTitle("The app as it looks on iPhone 17 Pro");
    expect(frame).toHaveStyle({ width: "402px", height: "681px" });
    expect(screen.getByTestId("dev-frame-caption")).toHaveTextContent("iPhone 17 Pro · 402×681");
    expect(screen.getByTestId("dev-bar")).toHaveTextContent("Device: iPhone 17 Pro 402×681");
  });

  it("draws no bar and no frame inside a frame, only the app", () => {
    framed.value = true;
    chooseDevice({ id: "iphone-17-pro", landscape: false });
    host(<DevFrameHost><p>the app</p></DevFrameHost>);
    expect(screen.queryByTestId("dev-bar")).toBeNull();
    expect(screen.queryByTitle(/The app as it looks on/)).toBeNull();
    expect(screen.getByText("the app")).toBeInTheDocument();
  });
});

describe("the trip switch (roadmap O.16f)", () => {
  const trips = [
    { name: "First Fixture", host: "localhost", here: true },
    { name: "Other Fixture", host: "other.localhost", here: false },
  ];

  it("opens another seeded trip as the account chosen in the bar, through that trip's own handoff", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...state, trips }))));
    await bootDevTools("localhost");
    const assign = vi.fn();
    vi.stubGlobal("location", { protocol: "http:", port: "5199", hostname: "localhost", pathname: "/", search: "", hash: "", assign });
    host(<DevFrameHost><p>the app</p></DevFrameHost>);
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    const pick = screen.getByRole("combobox", { name: "Trip" }) as HTMLSelectElement;
    expect([...pick.options].map((o) => o.textContent)).toEqual(["First Fixture", "Other Fixture"]);
    expect(pick.value).toBe("localhost");
    fireEvent.change(pick, { target: { value: "other.localhost" } });
    expect(assign).toHaveBeenCalledWith("http://other.localhost:5199/api/dev/adopt?email=a%40example.test&to=%2F");
  });

  it("has no switch when the preview serves one trip", () => {
    host(<DevFrameHost><p>the app</p></DevFrameHost>);
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.queryByRole("combobox", { name: "Trip" })).toBeNull();
  });
});

describe("tripHandoff", () => {
  const here = new URL("http://localhost:5199/itinerary");
  it("carries the chosen account to the other trip's front page", () => {
    expect(tripHandoff("other.localhost", { today: null, as: "b@example.test", accounts: [] }, here)).toBe("http://other.localhost:5199/api/dev/adopt?email=b%40example.test&to=%2F");
  });
  it("is the plain front page with no account chosen", () => {
    expect(tripHandoff("other.localhost", { today: null, as: null, accounts: [] }, here)).toBe("http://other.localhost:5199/");
  });
});

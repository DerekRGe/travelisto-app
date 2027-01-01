// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NAV } from "@/app/nav";
import { PAGE_WORD_KEYS, PageWordsSchema } from "@/shared/page-words";
import { installFixtureSettings } from "@/test/trip-settings";
import type { ContentMock, ContentResult } from "@/test/typed-mocks";
import { FeatureScaffold } from "./FeatureScaffold";
import { PageHeader } from "./PageHeader";
import { PageWord } from "./PageWord";

const on = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/switches", () => ({ useSwitch: (name: string) => (name === "page-words" ? on.value : false) }));
vi.mock("@/lib/content", async (orig) => ({ ...(await orig<typeof import("@/lib/content")>()), useContent: () => ({ status: "loading", reload: () => {} } satisfies ContentResult) } satisfies ContentMock));

const script = { lang: "ja", driverPhrase: "x", pageWords: { hotels: "宿", "home-after": "ただいま" } };
beforeEach(() => {
  on.value = true;
  installFixtureSettings({ localScript: script });
});
afterEach(() => {
  cleanup();
  installFixtureSettings();
});

describe("the word beside a page's title", () => {
  it("stands beside the title in the trip's script, and is not part of the title's name", () => {
    render(<PageHeader word="hotels" title="Hotels" />);
    expect(screen.getByRole("heading", { level: 1, name: "Hotels" })).toHaveTextContent("宿Hotels");
    expect(screen.getByText("宿")).toHaveAttribute("lang", "ja");
  });

  it("is found by a page's group", () => {
    render(<MemoryRouter><FeatureScaffold group="hotels" /></MemoryRouter>);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^宿/);
  });

  it("leaves the title alone for a page with no word", () => {
    render(<PageHeader word="food" title="Food" />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Food");
  });

  it("gives way to a name the page passes itself, such as a town's", () => {
    render(<PageHeader word="hotels" zh="京都" title="Kyoto" />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("京都Kyoto");
  });

  it("is absent on a trip with no local script, and while the switch is off; a town's own name stays", () => {
    installFixtureSettings({ localScript: null });
    const { container } = render(<PageWord page="home-after" />);
    expect(container).toBeEmptyDOMElement();
    cleanup();
    installFixtureSettings({ localScript: script });
    on.value = false;
    render(<><PageHeader word="hotels" title="Hotels" /><PageHeader zh="京都" title="Kyoto" /></>);
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["Hotels", "京都Kyoto"]);
  });
});

describe("the words a trip may hold", () => {
  it("refuses a page that does not exist, an empty word and a long one", () => {
    expect(PageWordsSchema.safeParse({ hotels: "宿" }).success).toBe(true);
    for (const bad of [{ hotel: "宿" }, { hotels: " " }, { hotels: "x".repeat(13) }]) expect(PageWordsSchema.safeParse(bad).success).toBe(false);
  });

  it("names only pages the app has", () => {
    const pages = new Set(["home-after", ...NAV.map((s) => s.id as string), ...NAV.flatMap((s) => s.items.map((i) => i.group))]);
    expect(PAGE_WORD_KEYS.filter((k) => !pages.has(k))).toEqual([]);
  });
});

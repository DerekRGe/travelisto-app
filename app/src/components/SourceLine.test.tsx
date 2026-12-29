// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { SourceChip, SourceLine } from "./SourceLine";
import type { ContentMock, ContentResult } from "@/test/typed-mocks";

vi.mock("@/lib/content", async () => {
  const actual = await vi.importActual<typeof import("@/lib/content")>("@/lib/content");
  return { ...actual, useContent: () => ({ data: { pages: [{ slug: "research/food/michelin-guide", path: "research/food/michelin-guide.md", title: "Michelin guide" }] } } satisfies ContentResult) } satisfies ContentMock;
});

const view = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);
/** The "who and when" sentence as read, whatever it is made of (the assistant's name is a button inside it). */
const sentence = (root: ParentNode = document) => root.querySelector("[aria-label='Where this idea came from'] > span")?.textContent;

describe("SourceLine", () => {
  it("names the type and sender and opens the original in a new tab", () => {
    view(<SourceLine item={{ source: "bl-abc12345", source_type: "tiktok", source_url: "https://vt.tiktok.com/ZSabc/", suggested_by: "Blair", added_on: "2026-11-14", reason: "Locals queue here." }} />);
    expect(screen.getByText("Added by Blair on Sat 14 Nov via TikTok")).toBeTruthy();
    const open = screen.getByRole("link", { name: /Open TikTok/ });
    expect(open.getAttribute("href")).toBe("https://vt.tiktok.com/ZSabc/");
    expect(open.getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("link", { name: "See in Ideas" }).getAttribute("href")).toBe("/backlog#bl-abc12345");
    expect(screen.getByText("Locals queue here.")).toBeTruthy();
  });

  it("names the assistant (Robotita) for desk research, as a name to tap, and links the research page", () => {
    view(<SourceLine item={{ source: "research/food/michelin-guide.md", source_type: "research", suggested_by: "Robotita" }} />);
    expect(sentence()).toBe("Added by Robotita from research");
    expect(screen.getByRole("button", { name: "Robotita" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Michelin guide" }).getAttribute("href")).toBe("/research/food/michelin-guide");
    expect(screen.queryByRole("link", { name: /Open/ })).toBeNull();
  });

  it("falls back to what `source` says for rows with no source_type, and renders nothing for a bare row", () => {
    view(<SourceLine item={{ source: "bl-zzz00000", suggested_by: "Casey" }} />);
    expect(screen.getByText("Idea from Casey")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Open/ })).toBeNull();
    const { container } = view(<SourceLine item={{}} />);
    expect(container.querySelector("[data-testid=source-line]")).toBeNull();
  });

  it("can hold back the reason, and ignores a source_url that isn't http(s)", () => {
    view(<SourceLine item={{ source_type: "blog", source_url: "javascript:alert(1)", reason: "Because." }} showWhy={false} />);
    expect(screen.queryByText("Because.")).toBeNull();
    expect(screen.queryByRole("link", { name: /Open/ })).toBeNull();
  });
});

describe("SourceLine wording", () => {
  it("never hides the line for the assistant, and words official sources and dates", () => {
    const a = view(<SourceLine item={{ source_type: "idea", suggested_by: "Robotita", added_on: "2026-10-12" }} />);
    expect(sentence(a.container)).toBe("Idea from Robotita on Mon 12 Oct");
    const b = view(<SourceLine item={{ source_type: "official", source_url: "https://guide.michelin.com/en/x", source: "research/food/michelin-guide.md", suggested_by: "Robotita", added_on: "2026-10-01" }} />);
    expect(sentence(b.container)).toBe("Added by Robotita on Thu 1 Oct from the MICHELIN Guide");
  });
});

describe("SourceChip", () => {
  it("is short and not a link", () => {
    view(<SourceChip item={{ source_type: "instagram", source_url: "https://instagram.com/p/x/", suggested_by: "Blair" }} />);
    expect(screen.getByText("Instagram · Blair")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

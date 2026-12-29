// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JournalPost } from "@/shared/api";

vi.mock("@/components/family/JournalPostCard", () => ({ JournalPostCard: ({ post }: { post: JournalPost }) => <div data-testid="post">{post.id}</div> }));
import { FamilyAfter } from "./FamilyAfter";

const post = (id: string, created_at: string, travelers_only = false) => ({ id, created_at, travelers_only }) as JournalPost;
afterEach(cleanup);

describe("FamilyAfter", () => {
  it("leads with they're home and the Keepsake, then the latest shared posts, newest first", () => {
    render(
      <MemoryRouter>
        <FamilyAfter posts={[post("old", "2026-11-09T00:00:00Z"), post("private", "2026-11-21T00:00:00Z", true), post("new", "2026-11-20T00:00:00Z")]} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { name: "They're home" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the Keepsake" }).getAttribute("href")).toBe("/keepsake");
    expect(screen.getAllByTestId("post").map((p) => p.textContent)).toEqual(["new", "old"]);
    expect(screen.getByText(/Tap a heart or leave a reply/)).toBeTruthy();
    // Not a schedule.
    expect(screen.queryByText(/Planned|Today's plan|Next/)).toBeNull();
  });
});

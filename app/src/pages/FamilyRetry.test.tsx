// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

const reload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: undefined, status: "error", reload } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/items", () => ({ useCities: () => [], cityName: () => ({ en: "" }), citySlug: (s?: string) => s ?? "" } satisfies ItemsMock));
vi.mock("@/lib/journal", () => ({ useJournal: () => ({ posts: [] }) }));
vi.mock("@/lib/people", () => ({ usePeople: () => ({ viewer: {}, accountGeneration: 0 } satisfies PeopleData), useOptionalPeople: () => ({ isFamily: true } satisfies PeopleData) } satisfies PeopleMock));

import FamilyDaysPage from "./FamilyDaysPage";
import FamilyNowPage from "./FamilyNowPage";
import type { ContentMock, ContentResult, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

describe.each([["Days", FamilyDaysPage], ["Now", FamilyNowPage]])("Family %s when the plan fails to load", (_, Page) => {
  it("offers Retry, not an endless skeleton", () => {
    reload.mockClear();
    render(
      <MemoryRouter>
        <Page />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(reload).toHaveBeenCalledOnce();
  });
});

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { useNotFoundShown } from "@/lib/not-found";
import NotFoundPage from "./NotFoundPage";

function Probe() {
  return <output data-testid="lost">{String(useNotFoundShown())}</output>;
}

describe("the trip's not-found page (roadmap D.5, S-F28)", () => {
  it("has the page's one heading, and tells the shell to light no tab while it shows", () => {
    const view = render(
      <MemoryRouter>
        <Probe />
        <NotFoundPage />
      </MemoryRouter>,
    );
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["This page isn't on the map"]);
    expect(screen.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");
    expect(screen.getByTestId("lost")).toHaveTextContent("true");
    view.rerender(
      <MemoryRouter>
        <Probe />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("lost")).toHaveTextContent("false");
  });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Segmented } from "./Segmented";

afterEach(cleanup);

const OPTS = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
  { id: "c", label: "Gamma" },
];
function Harness({ start = "a" }: { start?: string }) {
  const [v, setV] = useState(start);
  return <Segmented label="Pick" value={v} onChange={setV} options={OPTS} />;
}

describe("Segmented", () => {
  it("is a named radiogroup with one checked radio", () => {
    render(<Harness />);
    expect(screen.getByRole("radiogroup", { name: "Pick" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Alpha" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Beta" }).getAttribute("aria-checked")).toBe("false");
  });

  it("only the checked radio is in the tab order", () => {
    render(<Harness start="b" />);
    expect(screen.getByRole("radio", { name: "Beta" }).tabIndex).toBe(0);
    expect(screen.getByRole("radio", { name: "Alpha" }).tabIndex).toBe(-1);
  });

  it("clicking chooses", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("radio", { name: "Gamma" }));
    expect(screen.getByRole("radio", { name: "Gamma" }).getAttribute("aria-checked")).toBe("true");
  });

  it("arrow keys move the choice and the focus, wrapping; Home and End jump", () => {
    render(<Harness />);
    const group = screen.getByRole("radiogroup");
    fireEvent.keyDown(group, { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Beta" }).getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Beta" }));
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    expect(screen.getByRole("radio", { name: "Gamma" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(group, { key: "Home" });
    expect(screen.getByRole("radio", { name: "Alpha" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(group, { key: "End" });
    expect(screen.getByRole("radio", { name: "Gamma" }).getAttribute("aria-checked")).toBe("true");
  });
});

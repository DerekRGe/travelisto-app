// @vitest-environment jsdom
/** F20: the full-size viewer works by keyboard and touch, and describes the photo. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { JournalPhotoViewer } from "./JournalPhotoViewer";

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    },
  });
});
afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function Harness({ onClose = () => {} }: { onClose?: () => void }) {
  const [i, setI] = useState<number | null>(0);
  return (
    <JournalPhotoViewer
      photos={["p-1", "p-2", "p-3"]}
      captions={{ "p-1": "Duck on a plate" }}
      author="Blair"
      index={i}
      onChange={setI}
      onClose={() => {
        setI(null);
        onClose();
      }}
    />
  );
}
const src = () => (document.querySelector("dialog img") as HTMLImageElement).getAttribute("src");

afterEach(cleanup);
describe("the journal photo viewer", () => {
  it("uses the caption as the description, and a meaningful fallback without one", () => {
    render(<Harness />);
    expect(screen.getByRole("img", { hidden: true, name: "Duck on a plate" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByRole("img", { hidden: true, name: "Photo 2 of 3 from Blair" })).toBeTruthy();
  });

  it("moves with the arrow keys and stops at the ends", () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(src()).toContain("p-1");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(src()).toContain("p-3");
  });

  it("moves with a swipe; a small drag is ignored", () => {
    render(<Harness />);
    const fig = document.querySelector("figure")!;
    const swipe = (dx: number) => {
      fireEvent.touchStart(fig, { touches: [{ clientX: 200 }] });
      fireEvent.touchEnd(fig, { changedTouches: [{ clientX: 200 + dx }] });
    };
    swipe(-20);
    expect(src()).toContain("p-1");
    swipe(-80);
    expect(src()).toContain("p-2");
    swipe(80);
    expect(src()).toContain("p-1");
  });

  it("keeps focus on Next at the last photo, and announces each photo", () => {
    render(<Harness />);
    const next = screen.getByRole("button", { hidden: true, name: /Next/ });
    next.focus();
    fireEvent.click(next);
    expect(document.querySelector("[aria-live]")?.textContent).toBe("Photo 2 of 3. Photo 2 of 3 from Blair");
    fireEvent.click(next);
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(next);
    fireEvent.click(next);
    expect(src()).toContain("p-3");
  });

  it("a photo that failed can be tried again", () => {
    render(<Harness />);
    fireEvent.error(document.querySelector("dialog img")!);
    fireEvent.click(screen.getByRole("button", { hidden: true, name: "Try again" }));
    expect(src()).toContain("p-1");
  });

  it("closes from the close button", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { hidden: true, name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("says so when a photo can't load", () => {
    render(<Harness />);
    fireEvent.error(document.querySelector("dialog img")!);
    expect(screen.getByText("This photo couldn't be loaded.")).toBeTruthy();
  });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backShouldCloseSheet, closeTopSheet, Dialog, DialogCancel, useDirtyForm } from "./Dialog";

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function Form({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const [text, setText] = useState("start");
  const { dirty, markClean } = useDirtyForm([text]);
  useEffect(() => {
    markClean();
  }, [markClean]);
  const close = () => {
    setOpen(false);
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} dirty={dirty} title="T" footer={<DialogCancel />}>
      <input aria-label="text" value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" onClick={close}>
        save
      </button>
    </Dialog>
  );
}
const sheet = () => document.querySelector("dialog") as HTMLDialogElement;
const edit = (value: string) => fireEvent.change(screen.getByLabelText("text"), { target: { value } });

describe("Dialog with unsaved edits", () => {
  it("closes straight away while the form is untouched, and when an edit is undone", () => {
    const onClose = vi.fn();
    render(<Form onClose={onClose} />);
    edit("x");
    edit("start");
    fireEvent.click(sheet());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("ignores backdrop taps", () => {
    const onClose = vi.fn();
    render(<Form onClose={onClose} />);
    edit("x");
    fireEvent.click(sheet());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText("Discard changes?")).toBeNull();
  });

  it("asks on Esc and Cancel; Keep editing stays, Discard closes", () => {
    const onClose = vi.fn();
    render(<Form onClose={onClose} />);
    edit("x");
    const esc = new Event("cancel", { cancelable: true });
    fireEvent(sheet(), esc);
    expect(esc.defaultPrevented).toBe(true);
    screen.getByText("Discard changes?");
    fireEvent.click(screen.getByText("Keep editing"));
    expect(screen.queryByText("Discard changes?")).toBeNull();
    fireEvent.click(screen.getByText("Cancel"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Discard"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("reopens and asks when the browser closes it anyway (second Esc in Chromium)", () => {
    const onClose = vi.fn();
    render(<Form onClose={onClose} />);
    edit("x");
    sheet().removeAttribute("open");
    fireEvent(sheet(), new Event("close"));
    expect(sheet().hasAttribute("open")).toBe(true);
    screen.getByText("Discard changes?");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a successful save closes without asking", () => {
    const onClose = vi.fn();
    render(<Form onClose={onClose} />);
    edit("x");
    fireEvent.click(screen.getByText("save"));
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByText("Discard changes?")).toBeNull();
  });
});

describe("browser Back with a sheet open", () => {
  afterEach(cleanup);

  it("closes the top sheet, except a lone clean sheet the URL already closes", () => {
    const onClose = vi.fn();
    render(<Dialog open onClose={onClose} title="Sheet"><p>body</p></Dialog>);
    expect(backShouldCloseSheet(false)).toBe(true);
    expect(backShouldCloseSheet(true)).toBe(false);
    closeTopSheet();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("holds a dirty sheet even when the URL would close it", () => {
    render(<Dialog open dirty onClose={() => {}} title="Sheet"><p>body</p></Dialog>);
    expect(backShouldCloseSheet(true)).toBe(true);
  });

  it("does nothing with no sheet open", () => {
    expect(backShouldCloseSheet(false)).toBe(false);
  });
});

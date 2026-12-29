// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keyboardInset, opensKeyboard, useSoftKeyboard } from "./keyboard";

describe("opensKeyboard", () => {
  const el = (html: string) => {
    document.body.innerHTML = html;
    return document.body.firstElementChild;
  };
  it("is true for text fields and false for buttons, checkboxes, files and read-only fields", () => {
    expect(opensKeyboard(el("<textarea></textarea>"))).toBe(true);
    expect(opensKeyboard(el("<input>"))).toBe(true);
    expect(opensKeyboard(el('<input type="search">'))).toBe(true);
    expect(opensKeyboard(el('<input type="checkbox">'))).toBe(false);
    expect(opensKeyboard(el('<input type="file">'))).toBe(false);
    expect(opensKeyboard(el("<input readonly>"))).toBe(false);
    expect(opensKeyboard(el("<button>x</button>"))).toBe(false);
    expect(opensKeyboard(null)).toBe(false);
  });
});

describe("keyboardInset", () => {
  const win = (innerHeight: number, height: number, offsetTop = 0, scale = 1) => ({ innerHeight, visualViewport: { height, offsetTop, scale } });
  it("measures what the keyboard covers, allowing for a panned page", () => {
    expect(keyboardInset(win(844, 500))).toBe(344);
    expect(keyboardInset(win(844, 500, 100))).toBe(244);
  });
  it("ignores a toolbar collapsing, a pinch zoom, and browsers without visualViewport", () => {
    expect(keyboardInset(win(844, 790))).toBe(0);
    expect(keyboardInset(win(844, 400, 0, 2))).toBe(0);
    expect(keyboardInset({ innerHeight: 844 })).toBe(0);
  });
});

describe("useSoftKeyboard", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });
  const setup = () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(pointer: coarse)", media: q }));
    document.body.innerHTML = '<input id="f"><button id="b">Send</button>';
    const hook = renderHook(() => useSoftKeyboard());
    const frame = () => vi.advanceTimersByTime(20);
    const typing = () => document.documentElement.hasAttribute("data-keyboard");
    const field = document.getElementById("f") as HTMLInputElement;
    return { hook, frame, typing, field };
  };
  const press = (type: string) => document.getElementById("b")!.dispatchEvent(new Event(type, { bubbles: true }));

  it("steps the tab bar aside while a field on a touch screen has focus, and brings it back after", () => {
    const { hook, frame, typing, field } = setup();
    field.focus();
    frame();
    expect(typing()).toBe(true);
    field.blur();
    frame();
    expect(typing()).toBe(false);
    hook.unmount();
  });

  // H.13b: a press on a button under where the tab bar sits took the focus out of the field, the bar came back within the
  // press, the release landed on the bar and the button never got its click.
  it("does not bring the tab bar back under a press: it waits for the release", () => {
    const { hook, frame, typing, field } = setup();
    field.focus();
    frame();
    press("pointerdown");
    field.blur(); // the press moves the focus out of the field
    frame();
    frame();
    expect(typing()).toBe(true);
    press("pointerup");
    expect(typing()).toBe(true); // the click follows the release in the same task, before the next frame
    frame();
    expect(typing()).toBe(false);
    hook.unmount();
  });

  it("a cancelled press (a scroll) lets the change through too", () => {
    const { hook, frame, typing, field } = setup();
    field.focus();
    frame();
    press("pointerdown");
    field.blur();
    press("pointercancel");
    frame();
    expect(typing()).toBe(false);
    hook.unmount();
  });
});

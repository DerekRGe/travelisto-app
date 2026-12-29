// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ADD_BUTTON_KEY, readShowAddButton, setShowAddButton } from "./add-button";

afterEach(() => localStorage.clear());

it("is on by default, off once switched off, and on again when switched back", () => {
  expect(readShowAddButton()).toBe(true);
  setShowAddButton(false);
  expect(localStorage.getItem(ADD_BUTTON_KEY)).toBe("0");
  expect(readShowAddButton()).toBe(false);
  setShowAddButton(true);
  expect(localStorage.getItem(ADD_BUTTON_KEY)).toBeNull();
  expect(readShowAddButton()).toBe(true);
});

it("stays on when storage is blocked", () => {
  const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  expect(readShowAddButton()).toBe(true);
  spy.mockRestore();
});

// @vitest-environment jsdom
/**
 * Roadmap 5.6a: Enter in a list field (the setup form's "Hard no's", "Where people leave from"; the profile page's) adds the typed
 * answer even when the key arrives before React has rendered the last letters, as a phone's keyboard can do. The browser journey
 * (e2e/trip-create.spec.ts) presses Enter on both projects; this is the cheap check of the reason.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { profile } from "@/i18n/en/profile";
import { emptyProfileFields } from "@/shared/trip-profile";
import { ListField, ProfileFields } from "./ProfileFields";

afterEach(cleanup);

function setup(items: string[] = []) {
  const onChange = vi.fn();
  render(<ListField id="no" label="Hard no's" items={items} max={3} each={60} onChange={onChange} text={profile} />);
  return { onChange, input: screen.getByRole("textbox") as HTMLInputElement };
}

/** Text in the field that React has not seen yet: the value is set, and no input event is sent. */
const typedAhead = (input: HTMLInputElement, text: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
};

describe("ListField and Enter", () => {
  it("adds what the field holds, not only what the last render saw", () => {
    const { onChange, input } = setup();
    typedAhead(input, "  Night buses ");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(["Night buses"]);
  });

  it("an Enter that ends a keyboard composition adds nothing; the next one does", () => {
    const { onChange, input } = setup();
    fireEvent.change(input, { target: { value: "Night buses" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(["Night buses"]);
  });

  it("the Add button still adds, and a repeat is not added twice", () => {
    const { onChange, input } = setup(["Night buses"]);
    fireEvent.change(input, { target: { value: "night BUSES" } });
    fireEvent.click(screen.getByRole("button", { name: "Add: Hard no's" }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "Long drives" } });
    fireEvent.click(screen.getByRole("button", { name: "Add: Hard no's" }));
    expect(onChange).toHaveBeenCalledWith(["Night buses", "Long drives"]);
  });
});

describe("ProfileFields and questions that depend on earlier answers (roadmap 5.11)", () => {
  const view = (driving: "one" | null, gettingAround: "tours" | null, showAnswered = true) => {
    const v = emptyProfileFields();
    render(<ProfileFields text={profile} value={{ ...v, essentials: { ...v.essentials, driving }, style: { ...v.style, gettingAround } }} onChange={() => {}} sections={["essentials", "style"]} currency="USD" showAnswered={showAnswered} />);
  };
  it("shows an existing who-drives answer while getting around is empty, so the owner can see and change it", () => {
    view("one", null);
    expect(screen.getByLabelText(/^Who drives/)).toBeTruthy();
  });
  it("hides who drives with no answer and getting around empty, or when getting around rules it out", () => {
    view(null, null);
    expect(screen.queryByLabelText(/^Who drives/)).toBeNull();
    cleanup();
    view("one", "tours", false); // a setup
    expect(screen.queryByLabelText(/^Who drives/)).toBeNull();
  });
  it("on the Profile page, shows an answer even when getting around rules it out, so the owner can clear it", () => {
    view("one", "tours");
    expect(screen.getByLabelText(/^Who drives/)).toBeTruthy();
  });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LanguagePicker } from "./LanguagePicker";
import type { Lang } from "@/shared/languages";

afterEach(cleanup);

// The picker only cares how many languages it is given; extra tags stand in for languages that gain a catalogue later (a tag with no name shows as itself).
const L = (n: number) => (["en", "es-MX", "fr", "de"] as unknown as Lang[]).slice(0, n);

describe("LanguagePicker", () => {
  it("is buttons (a radiogroup) for up to three languages, labelled with native names", () => {
    for (const n of [1, 2, 3]) {
      render(<LanguagePicker label="Language" langs={L(n)} value="en" onChange={() => {}} />);
      expect(screen.getByRole("radiogroup", { name: "Language" })).toBeTruthy();
      expect(screen.queryByRole("combobox")).toBeNull();
      cleanup();
    }
    render(<LanguagePicker label="Language" langs={L(2)} value="en" onChange={() => {}} />);
    expect(screen.getByRole("radio", { name: "English" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Español (México)" })).toBeTruthy();
  });

  it("compact shows each name without its region and keeps the full name as the button's name", () => {
    render(<LanguagePicker label="Language" langs={L(2)} value="en" onChange={() => {}} compact />);
    expect(screen.getByRole("radio", { name: "Español (México)" }).textContent).toBe("Español");
  });

  it("switches to a dropdown of native names at four languages, and reports the choice", () => {
    const onChange = vi.fn();
    render(<LanguagePicker label="Language" langs={L(4)} value="en" onChange={onChange} />);
    expect(screen.queryByRole("radiogroup")).toBeNull();
    const select = screen.getByRole("combobox", { name: "Language" }) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(["English", "Español (México)", "fr", "de"]);
    expect(select.value).toBe("en");
    fireEvent.change(select, { target: { value: "es-MX" } });
    expect(onChange).toHaveBeenCalledWith("es-MX");
  });
});

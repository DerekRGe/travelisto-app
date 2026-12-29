// @vitest-environment jsdom
/** The Trip profile page's "Sites to search" part (decided 2026-12-10): an owner adds, names, orders and removes sites; everyone else reads them. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { profile } from "@/i18n/en/profile";
import { SOURCES_MAX, type TripSource } from "@/shared/trip-sources";
import { SourcesField } from "./Sources";

afterEach(cleanup);

const GUIDE: TripSource = { url: "https://example.org/eat", label: "The city guide", kinds: ["food"] };
const LISTINGS: TripSource = { url: "https://listings.example.com", label: null, kinds: ["food", "things", "shops"] };

/** The field with the list held as the page holds it; `seen` gets every change. */
function Held({ start, seen, errorAt }: { start: TripSource[]; seen: (v: TripSource[]) => void; errorAt?: (p: string) => string | undefined }) {
  const [value, setValue] = useState(start);
  return (
    <SourcesField
      text={profile}
      value={value}
      canEdit
      errorAt={errorAt}
      onChange={(v) => {
        seen(v);
        setValue(v);
      }}
    />
  );
}
const owner = (start: TripSource[] = [], errorAt?: (p: string) => string | undefined) => {
  const seen = vi.fn();
  render(<Held start={start} seen={seen} errorAt={errorAt} />);
  return seen;
};
const rows = () => screen.queryAllByTestId("source-row");

describe("Sites to search", () => {
  it("an owner adds a bare domain: it is stored as https, good for everything but hotels", () => {
    const seen = owner();
    expect(screen.getByText(profile.sources.noneOwner)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(profile.sources.addTitle), { target: { value: "Example.org/Eat/" } });
    fireEvent.change(screen.getAllByLabelText(new RegExp(profile.sources.label))[0], { target: { value: " The city guide " } });
    fireEvent.click(screen.getByRole("button", { name: profile.sources.add }));
    expect(seen).toHaveBeenLastCalledWith([{ url: "https://example.org/Eat", label: "The city guide", kinds: ["food", "things", "shops"] }]);
    expect(rows()).toHaveLength(1);
    // The form is empty again, and the count says how many there are.
    expect((screen.getByLabelText(profile.sources.addTitle) as HTMLInputElement).value).toBe("");
    expect(screen.getByText(profile.sources.count(1, SOURCES_MAX))).toBeTruthy();
  });

  it("Enter adds the site without submitting the form around it", () => {
    const submit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const seen = vi.fn();
    render(
      <form onSubmit={submit}>
        <Held start={[]} seen={seen} />
      </form>,
    );
    const input = screen.getByLabelText(profile.sources.addTitle);
    fireEvent.change(input, { target: { value: "example.org" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(seen).toHaveBeenCalledWith([{ url: "https://example.org", label: null, kinds: ["food", "things", "shops"] }]);
    expect(submit).not.toHaveBeenCalled();
  });

  it("says what is wrong with an address beside the field, and adds nothing", () => {
    const seen = owner([GUIDE]);
    const add = (v: string) => {
      fireEvent.change(screen.getByLabelText(profile.sources.addTitle), { target: { value: v } });
      fireEvent.click(screen.getByRole("button", { name: profile.sources.add }));
      return screen.getByRole("alert").textContent;
    };
    expect(add("ftp://example.org")).toBe(profile.errors.source_https);
    expect(add("http://192.168.0.1")).toBe(profile.errors.source_private);
    expect(add("https://me:pw@example.org")).toBe(profile.errors.source_credentials);
    expect(add("not a site")).toBe(profile.errors.source_url);
    expect(add("EXAMPLE.org/eat/")).toBe(profile.errors.duplicate);
    expect(seen).not.toHaveBeenCalled();
  });

  it("an owner renames one, says what it is good for, moves it and removes it", () => {
    const seen = owner([GUIDE, LISTINGS]);
    const second = within(rows()[1]);
    fireEvent.change(second.getByLabelText(new RegExp(profile.sources.label)), { target: { value: "Listings" } });
    expect(seen).toHaveBeenLastCalledWith([GUIDE, { ...LISTINGS, label: "Listings" }]);
    fireEvent.click(within(rows()[1]).getByLabelText(profile.sources.kinds.hotels));
    fireEvent.click(within(rows()[1]).getByLabelText(profile.sources.kinds.food));
    expect(seen).toHaveBeenLastCalledWith([GUIDE, { ...LISTINGS, label: "Listings", kinds: ["things", "shops", "hotels"] }]);

    fireEvent.click(screen.getByRole("button", { name: profile.sources.moveUp("Listings") }));
    expect(seen.mock.lastCall![0].map((s: TripSource) => s.url)).toEqual([LISTINGS.url, GUIDE.url]);
    // The first cannot go further up, nor the last further down.
    expect((screen.getByRole("button", { name: profile.sources.moveUp("Listings") }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: profile.sources.moveDown("The city guide") }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: profile.sources.remove("Listings") }));
    expect(seen).toHaveBeenLastCalledWith([GUIDE]);
    expect(rows()).toHaveLength(1);
  });

  it("an address edited in the list is tidied when the field is left, or its problem is said", () => {
    const seen = owner([GUIDE, LISTINGS]);
    const field = within(rows()[1]).getByLabelText(profile.sources.address);
    fireEvent.change(field, { target: { value: "Listings.example.com/Whats-On/" } });
    fireEvent.blur(field);
    expect(seen.mock.lastCall![0][1].url).toBe("https://listings.example.com/Whats-On");
    fireEvent.change(field, { target: { value: "example.org/eat" } });
    fireEvent.blur(field);
    expect(within(rows()[1]).getByRole("alert").textContent).toBe(profile.errors.duplicate);
  });

  it("shows the Worker's refusal beside the row it names, and asks for a kind when none is ticked", () => {
    owner([{ ...GUIDE, kinds: [] }], (p) => (p === "sources.0.url" ? profile.errors.source_private : undefined));
    const alerts = within(rows()[0]).getAllByRole("alert").map((a) => a.textContent);
    expect(alerts).toEqual([profile.errors.source_private, profile.sources.pickOne]);
  });

  it("stops at the cap", () => {
    owner(Array.from({ length: SOURCES_MAX }, (_, i) => ({ url: `https://example.org/s${i}`, label: null, kinds: ["food" as const] })));
    expect((screen.getByRole("button", { name: profile.sources.add }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(profile.sources.full(SOURCES_MAX))).toBeTruthy();
  });

  it("a traveler reads the list: each site a link, what it is good for, and nothing to change", () => {
    render(<SourcesField text={profile} value={[GUIDE, LISTINGS]} onChange={() => {}} canEdit={false} />);
    const link = screen.getByRole("link", { name: /The city guide/ });
    expect(link.getAttribute("href")).toBe(GUIDE.url);
    expect(link.getAttribute("rel")).toBe("noreferrer");
    expect(screen.getByRole("link", { name: /listings\.example\.com/ })).toBeTruthy();
    expect(screen.getByText(`${profile.sources.goodFor}: ${profile.sources.kinds.food}`)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("with none, a traveler is told an owner can add some", () => {
    render(<SourcesField text={profile} value={[]} onChange={() => {}} canEdit={false} />);
    expect(screen.getByText(profile.sources.none)).toBeTruthy();
  });
});

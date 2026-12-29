// @vitest-environment jsdom
/**
 * The new-trip form keeps every question it asks (decided 2026-12-04; roadmap D.13 changes how they are shown, not how many). The list
 * below was taken from the form on the `phase-d` branch before D.13, by walking every step and reading each control's label: 77
 * questions on twelve steps. Each is named here by the catalogue words it is asked in, so a question may be reworded or moved to another
 * step ("Passport of You" became "Your passport", the languages moved from Who to The trip), but it cannot disappear without this
 * test failing. A question shown only after another answer is reached the way a person would reach it.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { look } from "@/i18n/en/look";
import { newtrip } from "@/i18n/en/newtrip";
import { profile } from "@/i18n/en/profile";
import { EDIT_ROLES } from "@/shared/theme-edit";
import { INTERESTS } from "@/shared/trip-profile";

vi.mock("./api", () => ({ ApiError: class extends Error {}, portalApi: { addressCheck: async () => ({ status: "free" }) } }));
import { SetupForm } from "./SetupForm";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const nt = newtrip;
const p = profile;
/** The questions on `phase-d` before D.13, step by step, by the words that ask them. */
const QUESTIONS: Record<string, string[]> = {
  trip: [nt.name, nt.shortName, nt.country, nt.places],
  when: [nt.whenDates, nt.whenUnsure, nt.start, nt.end, nt.windowStart, nt.windowEnd, nt.timeZone],
  who: [p.yourPassport, nt.personName, nt.personEmail, p.nationality, nt.personRole, ...["English", "Español (México)"], nt.hoursQuestion],
  money: [nt.currency, nt.currenciesLegend, nt.currencyAnother],
  essentials: [p.region, p.lengthDays, p.budget, p.budgetNote, p.departureCities, p.bigChange],
  interests: [...INTERESTS.map((k) => p.interests[k]), p.extra],
  style: [p.pace, p.bases, p.lodging, p.gettingAround, p.rooms, p.driving, p.styleNote],
  constraints: [p.mobility, p.mobilityNote, p.food, p.mustDos, p.hardNos, p.notes],
  resources: [p.resources.link, p.resources.linkNote, p.resources.addFiles],
  look: ["Plain default", ...EDIT_ROLES.map((r) => look.colourOf(look.roles[r])), look.headingFont, look.bodyFont, look.backdrop, look.hero, look.seal, look.galleryName],
  address: [nt.address],
};

const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
/** Every control on the screen with the words that ask it: its label, its aria-label, and the legend of the group it is in. */
const asked = () =>
  [...document.querySelectorAll("input, select, textarea")].map((el) => {
    const label = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent) || el.closest("label")?.textContent || "";
    return squash([label, el.getAttribute("aria-label"), el.closest("fieldset")?.querySelector("legend")?.textContent].join(" | "));
  });

describe("the new-trip form's questions", () => {
  it("asks every question it asked before D.13", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<SetupForm setup={{ looks: [], parent: "example.test", rateCurrencies: null } as never} looksFailed={false} onCreated={() => {}} />);
    const seen: string[] = [];
    const heading = () => document.querySelector("form h2")?.firstChild?.textContent;
    fireEvent.change(screen.getByLabelText(nt.name), { target: { value: "Test" } });
    fireEvent.change(screen.getByLabelText(nt.country), { target: { value: "Portugal" } });
    for (let i = 0; i < 20 && heading() !== nt.steps.review; i++) {
      const h = heading();
      if (h === nt.steps.when) {
        fireEvent.change(screen.getByLabelText(nt.start), { target: { value: "2027-05-01" } });
        fireEvent.change(screen.getByLabelText(nt.end), { target: { value: "2027-05-05" } });
        seen.push(...asked());
        // "How many days" is asked only while the dates are open (P-F18): reached through "Not sure yet", which also asks the window.
        fireEvent.click(screen.getByText(nt.whenUnsure));
        fireEvent.change(screen.getByLabelText(nt.windowStart), { target: { value: "2027-05-01" } });
        fireEvent.change(screen.getByLabelText(nt.windowEnd), { target: { value: "2027-06-01" } });
      }
      if (h === nt.steps.who) {
        // A second person going: their questions, and the rooms question on Style.
        fireEvent.click(screen.getByRole("button", { name: nt.addPerson }));
        fireEvent.change(screen.getByLabelText(nt.personName), { target: { value: "Dana" } });
        fireEvent.change(screen.getByLabelText(nt.personEmail), { target: { value: "dana@example.test" } });
      }
      // Who drives: only when the group gets around in its own car.
      if (h === nt.steps.style) fireEvent.change(screen.getByLabelText(new RegExp(`^${p.gettingAround}`)), { target: { value: "drive" } });
      // The colours, fonts and the rest open on request (P-F15).
      if (h === nt.steps.look) fireEvent.click(screen.getByRole("button", { name: look.edit }));
      if (h === nt.steps.address)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(600);
        });
      seen.push(...asked());
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: nt.next }));
      });
    }
    vi.useRealTimers();
    expect(heading()).toBe(nt.steps.review);
    const missing = Object.entries(QUESTIONS).flatMap(([step, qs]) => qs.filter((q) => !seen.some((s) => s.includes(q))).map((q) => `${step}: ${q}`));
    expect(missing, "questions the form no longer asks").toEqual([]);
    // 77 before D.13, and the unavailable-hours question since 2026-12-02.
    expect(Object.values(QUESTIONS).flat()).toHaveLength(78);
  });
});

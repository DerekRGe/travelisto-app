// @vitest-environment jsdom
/** D.1 (W-F3): the budget names the date of the rates it uses whenever they are not today's. D.3: with none at all, it says so. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { planningRates, ratesFreshness } from "@/components/budget/model";
import { installFixtureSettings, fixtureSettings } from "@/test/trip-settings";
import { RatesNotice } from "./BudgetPage";

afterEach(cleanup);
const stored = { date: "2027-01-04", rate_date: "2027-01-02", rates: { AUD: 4.6, USD: 6.6, CAD: 4.7 }, source: "ecb" as const };
/** Monday 4 January 2027, evening in Frankfurt: the day's rates are due. */
const MONDAY = Date.parse("2027-01-04T19:00:00Z");
/** The Friday after, evening: a week of working days since 2 January (Q.20: old). */
const FRIDAY_AFTER = Date.parse("2027-01-08T19:00:00Z");

describe("the budget's exchange-rate notice", () => {
  it("says nothing when the rates are the newest the source could have published", () => {
    const { container } = render(<RatesNotice rates={planningRates({ ...stored, rate_date: "2027-01-04" })} now={MONDAY} />);
    expect(container.innerHTML).toBe("");
  });

  it("names the date of stored rates when newer ones are missing", () => {
    render(<RatesNotice rates={planningRates(stored)} now={FRIDAY_AFTER} />);
    const note = screen.getByTestId("rates-notice");
    expect(note).toHaveAttribute("data-kind", "old");
    expect(note.textContent).toContain("2 Jan 2027");
  });

  it("names the date of older rates the Worker fell back on, and says they may be off", () => {
    render(<RatesNotice rates={planningRates({ ...stored, source: "fallback" })} now={MONDAY} />);
    const note = screen.getByTestId("rates-notice");
    expect(note).toHaveAttribute("data-kind", "fallback");
    expect(note.textContent).toContain("2 Jan 2027");
    expect(note.textContent).toContain("may be off");
  });

  it("with no rates at all, says prices show in the trip's own currency only (no built-in rates in the engine)", () => {
    render(<RatesNotice rates={planningRates(null)} now={MONDAY} />);
    const note = screen.getByTestId("rates-notice");
    expect(note).toHaveAttribute("data-kind", "none");
    expect(note.textContent).toContain(`in ${fixtureSettings().money.localCurrency} only`);
    expect(ratesFreshness(planningRates(null), MONDAY)).toBe("none");
  });

  it("says nothing about missing rates on a trip with one currency", () => {
    installFixtureSettings({ money: { ...fixtureSettings().money, currencies: [] } });
    const { container } = render(<RatesNotice rates={planningRates(null)} now={MONDAY} />);
    expect(container.innerHTML).toBe("");
  });
});

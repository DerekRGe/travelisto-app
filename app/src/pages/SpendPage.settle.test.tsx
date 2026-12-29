// @vitest-environment jsdom
/**
 * Q.3 (N4): Spend's Settle up panel with figures that cannot be worked out. It says so, in words, and never "Everyone is square";
 * figures that can be worked out still show their payments.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CATALOGS } from "@/i18n";
import { SettleUp } from "./SpendPage";

afterEach(cleanup);

const props = { rows: [], me: "A", label: (x: string) => x, paidBack: false, pairNotes: [], squareAt: 0.1, fmt: (v: number) => `XS${Math.round(v)}`, owe: (v: number) => `XS${v.toFixed(2)}`, onMarkPaid: vi.fn() };

describe("Spend: Settle up when who owes whom cannot be worked out (Q.3)", () => {
  it("says it cannot be worked out yet, never that everyone is square", () => {
    render(<SettleUp {...props} transfers={null} />);
    expect(screen.getByTestId("settle-unavailable")).toHaveTextContent(CATALOGS.en.money.dash.settleUnavailable);
    expect(screen.queryByText(CATALOGS.en.money.dash.everyoneSquare)).toBeNull();
    expect(screen.queryByRole("button", { name: /Mark as paid/ })).toBeNull();
  });
  it("with figures, shows the payment to make", () => {
    render(<SettleUp {...props} transfers={[{ from: "B", to: "A", amount: 30 }]} />);
    expect(screen.queryByTestId("settle-unavailable")).toBeNull();
    expect(screen.getByText("XS30.00")).toBeInTheDocument();
  });
  it("the words exist in both languages and never say square", () => {
    for (const lang of ["en", "es-MX"] as const) {
      const w = CATALOGS[lang].money;
      expect(w.dash.settleUnavailable).not.toBe(w.dash.everyoneSquare);
      expect(w.statement.spend.unavailable).not.toBe(w.statement.spend.square);
      expect(w.spend.shownInOwn("XO", "XN")).toContain("XN");
    }
    expect(CATALOGS.en.money.dash.settleUnavailable).not.toMatch(/square/i);
  });
});

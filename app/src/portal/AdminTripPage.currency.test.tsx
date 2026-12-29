// @vitest-environment jsdom
/**
 * Q.3 (N5): the admin page's currency setting. A trip that holds money keeps its own currency: picking another asks the Worker, and the
 * setting then says why it is fixed and goes back, before anyone saves; a save refused for that reason says so in words. A trip with no
 * money may change it. English and Spanish.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminTripDetail } from "@/shared/portal";
import { admin as adminEn } from "@/i18n/en/admin";
import { admin as adminEs } from "@/i18n/es-MX/admin";
import { SettingsForm } from "./AdminTripPage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.lang = "";
});

const trip = {
  id: "t-1",
  settings: { name: "Test Trip", shortName: "Test", dates: { start: "2027-01-25", end: "2027-02-03" }, timeZone: "Europe/Lisbon", currency: { code: "EUR", symbol: "€" }, languages: ["en"] },
} as unknown as AdminTripDetail;

function server(locked: boolean, save: { status: number; body: unknown } = { status: 200, body: trip }) {
  const calls: { method: string; url: string }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, req) => {
    const url = String(input);
    calls.push({ method: req?.method ?? "GET", url });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("/currency-lock")) return json({ locked, held: locked ? ["spends"] : [] });
    if (url.endsWith("/settings")) return json(save.body, save.status);
    return json({}, 404);
  });
  return calls;
}
const select = () => screen.getByLabelText(adminEn.trip.currency) as HTMLSelectElement;

describe("the admin page's currency setting (Q.3)", () => {
  it("a trip with money: picking another currency says why it is fixed and puts the trip's own back, before any save", async () => {
    const calls = server(true);
    render(<SettingsForm trip={trip} onSaved={() => {}} />);
    expect(screen.getByTestId("currency-help")).toHaveTextContent(adminEn.trip.currencyHelp);
    fireEvent.change(select(), { target: { value: "USD" } });
    await waitFor(() => expect(screen.getByTestId("currency-help")).toHaveTextContent(adminEn.trip.currencyLocked));
    expect(select().value).toBe("EUR");
    expect(select()).toBeDisabled();
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("a trip with no money: the currency may change", async () => {
    server(false);
    render(<SettingsForm trip={trip} onSaved={() => {}} />);
    fireEvent.change(select(), { target: { value: "USD" } });
    await waitFor(() => expect(select().value).toBe("USD"));
    expect(select()).not.toBeDisabled();
    expect(screen.getByTestId("currency-help")).toHaveTextContent(adminEn.trip.currencyHelp);
  });

  it("a save refused because the trip got money meanwhile says so in words, and nothing is called saved", async () => {
    server(false, { status: 409, body: { error: "x", code: "currency_locked", held: ["spends"], fields: { currency: "locked" } } });
    render(<SettingsForm trip={trip} onSaved={() => {}} />);
    fireEvent.change(select(), { target: { value: "USD" } });
    await waitFor(() => expect(select().value).toBe("USD"));
    fireEvent.click(screen.getByRole("button", { name: adminEn.trip.save }));
    await waitFor(() => expect(screen.getByText(adminEn.trip.currencyLockedSave)).toBeInTheDocument());
    expect(screen.queryByText(adminEn.trip.saved)).toBeNull();
    expect(screen.getByTestId("currency-help")).toHaveTextContent(adminEn.trip.currencyLocked);
  });

  it("says it in Spanish too", async () => {
    document.documentElement.lang = "es-MX";
    server(true);
    render(<SettingsForm trip={trip} onSaved={() => {}} />);
    fireEvent.change(screen.getByLabelText(adminEs.trip.currency), { target: { value: "USD" } });
    await waitFor(() => expect(screen.getByTestId("currency-help")).toHaveTextContent(adminEs.trip.currencyLocked));
  });
});

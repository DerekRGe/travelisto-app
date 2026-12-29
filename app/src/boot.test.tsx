// @vitest-environment jsdom
/**
 * Boot installs the trip's settings from what the Worker sends, before the app is loaded, and the same bundle shows a
 * different trip when the Worker sends different settings. (Roadmap 1.3.)
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installTripSettings, tripSettings, type TripSettings } from "@/shared/trip-settings";
import { fixtureSettings } from "@/test/trip-settings";
import { bootTripSettings, loadTripSettings, SETTINGS_MIRROR_KEY, SETTINGS_PATH } from "./boot";

/** Two trips that differ in everything a person sees: name, country, dates, currency and symbol, time zone, travelers. */
const alpha = (): TripSettings => ({
  ...fixtureSettings(),
  name: "Alpha Trip 2027",
  shortName: "Alpha 27",
  country: "Alphaland",
  dates: { start: "2027-02-09", end: "2027-02-14", windowStart: "2027-01-29", windowEnd: "2027-02-25" },
  timeZone: "Pacific/Apia",
  money: { localCurrency: "NZD", localSymbol: "NZ$", defaultDisplayCurrency: "CAD" },
});
const beta = (): TripSettings => ({
  ...fixtureSettings(),
  name: "Beta Trip 2028",
  shortName: "Beta 28",
  country: "Betaland",
  dates: { start: "2028-09-03", end: "2028-09-10", windowStart: "2028-08-25", windowEnd: "2028-09-15" },
  timeZone: "Europe/Lisbon",
  money: { localCurrency: "EUR", localSymbol: "€", defaultDisplayCurrency: "USD" },
});

const answering = (payload: unknown, status = 200) => vi.fn(async () => Response.json(payload, { status })) as unknown as typeof fetch;
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

beforeEach(() => installTripSettings(null));

describe("reading settings before boot", () => {
  it("throws a clear error rather than guessing a trip", () => {
    expect(() => tripSettings()).toThrow(/Trip settings are not set/);
  });
});

describe("boot", () => {
  it("fetches the Worker's settings, installs them and names the page", async () => {
    const f = answering(alpha());
    const storage = memory();
    await bootTripSettings({ fetch: f, storage });
    expect(f).toHaveBeenCalledWith(SETTINGS_PATH, expect.objectContaining({ credentials: "same-origin" }));
    expect(tripSettings().name).toBe("Alpha Trip 2027");
    expect(document.title).toBe("Alpha 27");
    expect(JSON.parse(storage.m.get(SETTINGS_MIRROR_KEY) as string).country).toBe("Alphaland");
  });

  it("starts offline from the copy saved by the last successful start", async () => {
    const storage = memory();
    await loadTripSettings({ fetch: answering(alpha()), storage });
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect((await loadTripSettings({ fetch: offline, storage })).name).toBe("Alpha Trip 2027");
  });

  it("starts from the saved copy when the Worker answers with an error or something that is not settings", async () => {
    const storage = memory();
    await loadTripSettings({ fetch: answering(beta()), storage });
    expect((await loadTripSettings({ fetch: answering({ error: "nope" }, 403), storage })).country).toBe("Betaland");
    expect((await loadTripSettings({ fetch: answering({ name: "half a record" }), storage })).country).toBe("Betaland");
  });

  it("fails, rather than showing some other trip, when there is no answer and no saved copy", async () => {
    await expect(loadTripSettings({ fetch: answering({ error: "nope" }, 401), storage: memory() })).rejects.toThrow();
    expect(() => tripSettings()).toThrow(/not set/);
  });
});

describe("the same bundle, two payloads", () => {
  /** What a person sees, rendered by the app's own modules loaded after boot (as main.tsx does). */
  async function pageFor(payload: TripSettings) {
    vi.resetModules();
    await bootTripSettings({ fetch: answering(payload), storage: memory() });
    const [{ t }, { fmtLocal }, { fmtDay }] = await Promise.all([import("@/i18n"), import("@/lib/quotes"), import("@/lib/dates")]);
    return function Page() {
      return (
        <main>
          <h1>{t.shell.brand}</h1>
          <p data-testid="dates">{t.shell.brandDates}</p>
          <p data-testid="price">{fmtLocal(120)}</p>
          <p data-testid="start">{fmtDay(tripSettings().dates.start)}</p>
          <p data-testid="country">{t.family.inCountry}</p>
          <p data-testid="zone">{tripSettings().timeZone}</p>
        </main>
      );
    };
  }

  it("shows the first trip's name, dates, currency symbol and country", async () => {
    const Page = await pageFor(alpha());
    render(<Page />);
    expect(screen.getByRole("heading").textContent).toBe("Alpha 27");
    expect(screen.getByTestId("dates").textContent).toBe("9–14 February 2027");
    expect(screen.getByTestId("price").textContent).toBe("NZ$120");
    expect(screen.getByTestId("country").textContent).toContain("Alphaland");
  });

  it("shows a second trip's, from the same modules, when the Worker sends different settings", async () => {
    const Page = await pageFor(beta());
    render(<Page />);
    expect(screen.getByRole("heading").textContent).toBe("Beta 28");
    expect(screen.getByTestId("dates").textContent).toBe("3–10 September 2028");
    expect(screen.getByTestId("price").textContent).toBe("€120");
    expect(screen.getByTestId("country").textContent).toContain("Betaland");
    expect(screen.getByTestId("zone").textContent).toBe("Europe/Lisbon");
  });
});

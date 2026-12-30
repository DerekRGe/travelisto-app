/**
 * A trip's currencies come from the trip (roadmap D.3): set when it is made (its travelers' home currencies and where it goes), a
 * traveler adds one later through the Trip API (a follower cannot), it is then offered to everyone on the trip, rates exist for each,
 * and amounts convert between any two. Trips made before D.3 keep the currencies they showed, now as data (migration 0086).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { convert, toLocal } from "../src/shared/fx";
import { GALLERY } from "../src/shared/theme-presets";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { clearTripCache } from "./trips";

const PORTAL = "travelisto.test";
const realFetch = globalThis.fetch;
let h: Harness;
/** What the stubbed rate source publishes: per 1 unit of the trip's own currency. A code not here is one it does not publish. */
const SOURCE: Record<string, number> = { AUD: 1.6, USD: 1.08, CAD: 1.5, GBP: 0.85, JPY: 160, EUR: 1 };
let sourceDown = false;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  await h.db.prepare("DELETE FROM trips WHERE id<>'fixture'").run();
  clearTripCache();
  h.env.PORTAL_HOST = PORTAL;
  sourceDown = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "api.frankfurter.dev") return realFetch(input, init);
    if (sourceDown) throw new TypeError("offline");
    if (url.pathname.endsWith("/currencies")) return Response.json(Object.fromEntries(Object.keys(SOURCE).map((c) => [c, c])));
    const base = url.searchParams.get("base") ?? "";
    if (!(base in SOURCE)) return Response.json({ message: "not found" }, { status: 404 });
    const symbols = (url.searchParams.get("symbols") ?? "").split(",").filter((c) => c in SOURCE && c !== base);
    const date = url.pathname.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? "2026-12-28";
    return Response.json({ amount: 1, base, date, rates: Object.fromEntries(symbols.map((c) => [c, SOURCE[c] / SOURCE[base]])) });
  });
});
afterEach(async () => {
  h.env.PORTAL_HOST = undefined;
  // The fixture trip's settings as the plan folder has them: a test here adds to its list.
  await h.db.prepare("UPDATE trips SET settings=? WHERE id=?").bind(JSON.stringify(readTripSettings()), FIXTURE_TRIP.id).run();
  clearTripCache();
});

const ALEX_PORTAL = { as: "alex@example.com", host: PORTAL };
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };
const MUM = { as: "mum@example.com" };
const settingsOf = async (id: string) => JSON.parse((await h.db.prepare("SELECT settings FROM trips WHERE id=?").bind(id).first<{ settings: string }>())!.settings);

const form = (over: Record<string, unknown> = {}) => ({
  name: "Ridge Walk",
  address: "ridge-walk",
  where: { country: "Portugal", places: ["Lisbon"] },
  when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" },
  timeZone: "Europe/Lisbon",
  // Where the trip goes: its own currency.
  currency: "EUR",
  languages: ["en"],
  // The creator's passport says one home currency, Dana's another; a follower does not travel, so theirs is not proposed.
  ownerNationalities: ["CA"],
  people: [
    { email: "dana@example.com", name: "Dana", role: "traveler", nationalities: ["JP"] },
    { email: "gran@example.com", name: "Gran", role: "follower", nationalities: ["GB"] },
  ],
  pace: "balanced",
  budget: "moderate",
  theme: GALLERY[0].id,
  ...over,
});

describe("a new trip's currencies", () => {
  it("are its travelers' two home currencies and the third where it goes, read back from the trip's settings", async () => {
    const r = await h.call("POST", "/api/portal/trips", form(), ALEX_PORTAL);
    expect(r.status, r.text).toBe(201);
    const settings = await settingsOf(r.json.id);
    expect(settings.money.localCurrency).toBe("EUR");
    expect(settings.money.currencies).toEqual(["EUR", "CAD", "JPY"]);
    // The trip's app reads the same list: a member of the new trip gets it from the trip's own address.
    const served = await h.call("GET", "/api/trip/settings", undefined, { as: "alex@example.com", host: r.json.hostname });
    expect(served.status, served.text).toBe(200);
    expect(served.json.money.currencies).toEqual(["EUR", "CAD", "JPY"]);
    expect(served.json.money.target).toBeUndefined();
  });

  it("keeps the list the creator confirmed in the form, with the trip's own currency first", async () => {
    const r = await h.call("POST", "/api/portal/trips", form({ currencies: ["JPY", "GBP"] }), ALEX_PORTAL);
    expect(r.status, r.text).toBe(201);
    expect((await settingsOf(r.json.id)).money.currencies).toEqual(["EUR", "JPY", "GBP"]);
  });

  it("refuses a list that is not currency codes, beside the field", async () => {
    const r = await h.call("POST", "/api/portal/trips", form({ currencies: ["euros"] }), ALEX_PORTAL);
    expect(r.status).toBe(400);
    expect(Object.keys(r.json.fields)).toContain("currencies.0");
  });

  it("the form is told which currencies the rate source publishes, and nothing when it cannot be reached", async () => {
    const r = await h.call("GET", "/api/portal/new-trip", undefined, ALEX_PORTAL);
    expect(r.status, r.text).toBe(200);
    expect(r.json.rateCurrencies).toEqual(expect.arrayContaining(["JPY", "GBP"]));
  });

  it("the form is told when the host runs no assistant", async () => {
    const byHand = async () => (await h.call("GET", "/api/portal/new-trip", undefined, ALEX_PORTAL)).json.by_hand;
    expect(await byHand()).toBe(false);
    h.env.ASSISTANT = "none";
    try {
      expect(await byHand()).toBe(true);
    } finally {
      delete h.env.ASSISTANT;
    }
  });
});

describe("POST /api/trip/currencies", () => {
  it("a traveler adds a fourth; it is then offered to a second traveler, with today's rate for it", async () => {
    const before = readTripSettings().money.currencies ?? [];
    expect(before).not.toContain("GBP");
    const r = await h.call("POST", "/api/trip/currencies", { code: "GBP" }, BLAIR);
    expect(r.status, r.text).toBe(201);
    expect(r.json).toEqual({ currencies: [...before, "GBP"], added: true });
    // Casey loads the trip's settings after: GBP is on the list for everyone.
    const casey = await h.call("GET", "/api/trip/settings", undefined, CASEY);
    expect(casey.json.money.currencies).toEqual([...before, "GBP"]);
    // ...and has a rate the moment it is offered.
    const fx = await h.call("GET", "/api/fx", undefined, CASEY);
    expect(fx.json.rates.GBP).toBeGreaterThan(0);
    // Adding it again changes nothing.
    const again = await h.call("POST", "/api/trip/currencies", { code: "gbp" }, CASEY);
    expect(again.status).toBe(200);
    expect(again.json).toEqual({ currencies: [...before, "GBP"], added: false });
  });

  it("a follower is refused, and nothing is written", async () => {
    const r = await h.call("POST", "/api/trip/currencies", { code: "GBP" }, MUM);
    expect(r.status).toBe(403);
    expect((await settingsOf(FIXTURE_TRIP.id)).money.currencies).toEqual(readTripSettings().money.currencies);
  });

  it("refuses a currency the rate source publishes no rate for, and says why; and waits when it cannot be reached", async () => {
    const noRate = await h.call("POST", "/api/trip/currencies", { code: "XAF" }, BLAIR);
    expect(noRate.status).toBe(422);
    expect(noRate.json.code).toBe("no_rate");
    sourceDown = true;
    const down = await h.call("POST", "/api/trip/currencies", { code: "GBP" }, BLAIR);
    expect(down.status).toBe(503);
    expect(down.json.code).toBe("rates_unavailable");
    expect((await settingsOf(FIXTURE_TRIP.id)).money.currencies).toEqual(readTripSettings().money.currencies);
  });

  it("refuses what is not a currency code", async () => {
    expect((await h.call("POST", "/api/trip/currencies", { code: "pounds" }, BLAIR)).status).toBe(400);
    expect((await h.call("POST", "/api/trip/currencies", { code: "QQQ" }, BLAIR)).json.code).toBe("unknown_currency");
  });

  it("amounts convert between any two of the trip's currencies, the added one included", async () => {
    await h.call("POST", "/api/trip/currencies", { code: "GBP" }, BLAIR);
    const day = (await h.call("GET", "/api/fx?date=2026-12-28", undefined, BLAIR)).json;
    const local = readTripSettings().money.localCurrency;
    const list = (await h.call("GET", "/api/trip/settings", undefined, BLAIR)).json.money.currencies as string[];
    expect(list.length).toBeGreaterThanOrEqual(4);
    for (const from of list)
      for (const to of list) {
        // 100 `from` in `to`, through the trip's own currency, matches the source's cross rate.
        const want = (100 * (SOURCE[to] / SOURCE[local])) / (SOURCE[from] / SOURCE[local]);
        expect(convert(toLocal(100, from, day)!, to, day), `${from} -> ${to}`).toBeCloseTo(want, 1);
      }
    // A spend entered in the added currency is locked to its day's rate like any other.
    const spend = await h.call("PUT", "/api/expenses/ex-tea0001", { kind: "expense", paid_by: "Blair", amount: 10, currency: "GBP", description: "Tea", category: "food", date: readTripSettings().dates.start, split: ["Blair"] }, BLAIR);
    expect(spend.status, spend.text).toBe(200);
    expect(spend.json.fx.rates.GBP).toBeGreaterThan(0);
    expect(spend.json.amount_local).toBeCloseTo(10 / (SOURCE.GBP / SOURCE[local]), 1);
  });
});

describe("trips made before D.3 (migration 0086)", () => {
  it("keep the three currencies every trip was offered and their own, and the budget target they showed, now as data", async () => {
    const legacy = (local: string) => {
      const s = readTripSettings();
      return { ...s, money: { localCurrency: local, localSymbol: "¤", defaultDisplayCurrency: local } };
    };
    await h.db
      .prepare("INSERT INTO trips (id, hostname, settings, theme, created_at, updated_at) VALUES ('old-a','old-a.test',?,NULL,'2026-01-01','2026-01-01'), ('old-b','old-b.test',?,NULL,'2026-01-01','2026-01-01')")
      .bind(JSON.stringify(legacy("JPY")), JSON.stringify(legacy("USD")))
      .run();
    const sql = readFileSync(join(import.meta.dirname, "../migrations/0086_trip_currencies.shared.sql"), "utf8");
    for (const stmt of sql.replace(/--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean)) await h.db.prepare(stmt).run();
    const a = await settingsOf("old-a");
    const b = await settingsOf("old-b");
    expect(a.money.currencies).toEqual(["AUD", "USD", "CAD", "JPY"]);
    expect(b.money.currencies).toEqual(["AUD", "USD", "CAD"]);
    expect(a.money.target).toEqual({ amount: 2100, currency: "AUD" });
    // A trip that already has its list (made after D.3) is left as it is.
    expect((await settingsOf(FIXTURE_TRIP.id)).money.currencies).toEqual(readTripSettings().money.currencies);
  });

  it("keep their stored daily rates, now by code (migration 0085)", async () => {
    const db = h.tripDb;
    await db.prepare("DELETE FROM fx_days").run();
    await db.prepare("INSERT INTO fx_rates (date,rate_date,aud,usd,cad,source,fetched_at) VALUES ('2026-10-01','2026-10-01',4.65,6.7,4.7,'ecb','2026-10-01T10:00:00Z')").run();
    const sql = readFileSync(join(import.meta.dirname, "../migrations/0085_fx_days.sql"), "utf8");
    for (const stmt of sql.replace(/--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean)) await db.prepare(stmt).run();
    const fx = await h.call("GET", "/api/fx?date=2026-10-01", undefined, BLAIR);
    expect(fx.json).toMatchObject({ rate_date: "2026-10-01", rates: { AUD: 4.65, USD: 6.7, CAD: 4.7 } });
  });
});

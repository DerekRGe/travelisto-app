/**
 * Roadmap Q.3 (N5): a trip's own currency (its base) is fixed once the trip holds money. Every `*_local` amount, every lock's rates and
 * every cached rate day are in it, and nothing rebases them, so a change of base on a trip with money is refused with nothing written,
 * by the owner's route and the platform admin's route alike (both go through worker/trip-settings-change.ts). A trip with no money may
 * still change it, and then never reads a rate day cached for the old base. Changing only the symbol, or adding a currency to show
 * prices in, stays allowed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ROOT, readTripSettings } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import type { PlanSource } from "../src/shared/plan/source";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { clearTripCache } from "./trips";

let h: Harness;
const PORTAL = "portal.test";
const OWNER = { as: "alex@example.com" }; // the fixture trip's owner, at its own address
const ADMIN = { as: "alex@example.com", host: PORTAL }; // the same account is the platform admin, at the portal
const realFetch = globalThis.fetch;
/** The stubbed rate source: per 1 unit of the base asked for. */
const SOURCE: Record<string, number> = { AUD: 1.6, USD: 1.08, CAD: 1.5, GBP: 0.85, EUR: 1 };
const own = readTripSettings().money.localCurrency;
const other = own === "USD" ? "CAD" : "USD";
const NEW_BASE = { currency: { code: other, symbol: "$" } };
const t = "2026-12-28T10:00:00.000Z";

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  clearTripCache();
  h.env.PORTAL_HOST = PORTAL;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "api.frankfurter.dev") return realFetch(input, init);
    if (url.pathname.endsWith("/currencies")) return Response.json(Object.fromEntries(Object.keys(SOURCE).map((c) => [c, c])));
    const base = url.searchParams.get("base") ?? "";
    const symbols = (url.searchParams.get("symbols") ?? "").split(",").filter((c) => c in SOURCE && c !== base);
    const date = url.pathname.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? "2026-12-28";
    return Response.json({ amount: 1, base, date, rates: Object.fromEntries(symbols.map((c) => [c, SOURCE[c] / SOURCE[base]])) });
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  h.env.PORTAL_HOST = undefined;
  await h.db.prepare("UPDATE trips SET settings=? WHERE id=?").bind(JSON.stringify(readTripSettings()), FIXTURE_TRIP.id).run();
  clearTripCache();
});

/** One kind of money a trip can hold, as the trip's database stores it. */
const MONEY: Record<string, string[]> = {
  spends: [
    `INSERT INTO expenses (id,paid_by_id,amount,currency,description,category,date,split_ids,created_by_id,created_at,amount_local,fx) VALUES ('ex-1','seed-alex',50,'AUD','Lunch','food','2026-12-28','["seed-alex","seed-blair"]','seed-alex','${t}',80,'{"rates":{"AUD":1.6}}')`,
  ],
  bookings: [
    `INSERT INTO booking_reports (id,target_id,user_id,provider,cost,currency,cost_local,is_deposit,total_cost,created_at) VALUES ('bk-1','h-1','seed-alex','Hotel',100,'AUD',160,1,1000,'${t}')`,
  ],
  budget: [`INSERT INTO plan_budget_rows (position,data,updated_at,updated_by_id) VALUES (0,'{"category":"Food","item":"Lunch","est_local":30}','${t}','seed-alex')`],
  // A budget line that was published and then taken out of the draft: only the plan's history still has it.
  published: [`INSERT INTO plan_changes (at,by_id,tbl,row_id,action,before,after,version) VALUES ('${t}','seed-alex','plan_budget_rows','1','remove','{"data":{"item":"Lunch","est_local":30}}',NULL,2)`],
  plan_prices: [`INSERT INTO plan_items (id,kind,status,position,data,updated_at,updated_by_id) VALUES ('ex-tower','experience','chosen',0,'{"id":"ex-tower","price_local_pp":"25"}','${t}','seed-alex')`],
  prices: [`INSERT INTO price_quotes (id,target_id,user_id,amount,currency,basis,created_at) VALUES ('pq-1','h-1','seed-alex',900,'AUD','per_night','${t}')`],
  refunds: [`INSERT INTO booking_refunds (id,booking_id,status,amount,currency,amount_local,user_id,created_at) VALUES ('rf-1','bk-1','pending',10,'AUD',16,'seed-alex','${t}')`],
};
/** Rates cached for the trip's own currency: not money, but they must survive a refused change untouched. */
const CACHED = `INSERT INTO fx_days (date,rate_date,rates,source,fetched_at) VALUES ('2026-12-28','2026-12-28','{"AUD":0.625,"USD":0.9259}','ecb','${t}')`;
const TABLES = ["expenses", "booking_reports", "booking_refunds", "price_quotes", "plan_budget_rows", "plan_items", "plan_changes", "fx_days", "fx_rates"];

async function seed(sql: string[]) {
  for (const s of sql) await h.tripDb.prepare(s).run();
}
/** Everything a change of base could touch: the settings row and every money table, row by row. */
async function dump() {
  const settings = (await h.db.prepare("SELECT settings FROM trips WHERE id=?").bind(FIXTURE_TRIP.id).first<{ settings: string }>())!.settings;
  const rows: Record<string, unknown[]> = {};
  for (const table of TABLES) rows[table] = (await h.tripDb.prepare(`SELECT * FROM ${table}`).all()).results;
  return { settings, rows };
}
const baseNow = async () => JSON.parse((await dump()).settings).money.localCurrency as string;

describe("a trip that holds money keeps its own currency (Q.3, N5)", () => {
  for (const [kind, sql] of Object.entries(MONEY)) {
    it(`${kind}: the owner's change of base is refused, and nothing changes`, async () => {
      await seed([...sql, CACHED]);
      const before = await dump();
      const r = await h.call("PATCH", "/api/trip/settings", NEW_BASE, OWNER);
      expect(r.status).toBe(409);
      expect(r.json).toMatchObject({ code: "currency_locked", fields: { currency: "locked" } });
      expect(r.json.held).toContain(kind);
      expect(await dump()).toEqual(before);
    });
  }

  it("the platform admin's route refuses it the same way, and its page says the currency is fixed before anyone tries", async () => {
    await seed([...MONEY.spends, ...MONEY.bookings, ...MONEY.budget, CACHED]);
    const before = await dump();
    const owner = await h.call("PATCH", "/api/trip/settings", NEW_BASE, OWNER);
    const admin = await h.call("PATCH", `/api/admin/trips/${FIXTURE_TRIP.id}/settings`, NEW_BASE, ADMIN);
    expect(admin.status).toBe(409);
    expect(admin.json).toEqual(owner.json);
    expect(admin.json.held).toEqual(["spends", "bookings", "budget"]);
    expect(await dump()).toEqual(before);
    // The admin page asks before anyone saves: the kinds of money, never a row of it.
    const lock = await h.call("GET", `/api/admin/trips/${FIXTURE_TRIP.id}/currency-lock`, undefined, ADMIN);
    expect(lock.json).toEqual({ locked: true, held: ["spends", "bookings", "budget"] });
    // Only for a platform admin: the trip's owner who is not one is refused.
    expect((await h.call("GET", `/api/admin/trips/${FIXTURE_TRIP.id}/currency-lock`, undefined, { as: "blair@example.com", host: PORTAL })).status).toBe(403);
  });

  it("a request that changes the base and something else changes nothing at all", async () => {
    await seed(MONEY.spends);
    const before = await dump();
    const r = await h.call("PATCH", "/api/trip/settings", { ...NEW_BASE, name: "Renamed" }, OWNER);
    expect(r.status).toBe(409);
    expect(await dump()).toEqual(before);
  });

  it("the symbol alone may still change, and a traveler may still add a currency to show prices in", async () => {
    await seed([...MONEY.spends, CACHED]);
    const symbol = await h.call("PATCH", "/api/trip/settings", { currency: { code: own, symbol: "E" } }, OWNER);
    expect(symbol.status).toBe(200);
    expect(symbol.json.money).toMatchObject({ localCurrency: own, localSymbol: "E" });
    const added = await h.call("POST", "/api/trip/currencies", { code: "GBP" }, { as: "blair@example.com" });
    expect(added.status).toBe(201);
    expect(added.json.currencies).toContain("GBP");
    expect(await baseNow()).toBe(own);
  });

  it("money that arrives while the change is being written puts the old settings back, and the change is refused", async () => {
    const before = (await dump()).settings;
    const hold = h.hold(/^UPDATE trips SET settings=\?1, updated_at=\?2 WHERE id=\?3 AND settings=\?4/);
    const pending = h.call("PATCH", `/api/admin/trips/${FIXTURE_TRIP.id}/settings`, NEW_BASE, ADMIN);
    await hold.reached;
    // Between the first read of the money and the write of the settings, a spend is saved.
    await seed(MONEY.spends);
    hold.release();
    const r = await pending;
    expect(r.status).toBe(409);
    expect(r.json.held).toEqual(["spends"]);
    expect((await dump()).settings).toBe(before);
  });
});

describe("a trip with no money may change its own currency (Q.3, N5)", () => {
  it("is allowed from either route, and the admin page says the currency is not fixed", async () => {
    const lock = await h.call("GET", `/api/admin/trips/${FIXTURE_TRIP.id}/currency-lock`, undefined, ADMIN);
    expect(lock.json).toEqual({ locked: false, held: [] });
    const r = await h.call("PATCH", `/api/admin/trips/${FIXTURE_TRIP.id}/settings`, NEW_BASE, ADMIN);
    expect(r.status).toBe(200);
    expect(await baseNow()).toBe(other);
    const back = await h.call("PATCH", "/api/trip/settings", { currency: { code: own, symbol: readTripSettings().money.localSymbol } }, OWNER);
    expect(back.status).toBe(200);
    expect(await baseNow()).toBe(own);
  });

  it("never reads a rate day cached for the old base: the change clears them, and a day written for the old base afterwards is ignored", async () => {
    await seed([CACHED]);
    const r = await h.call("PATCH", "/api/trip/settings", NEW_BASE, OWNER);
    expect(r.status).toBe(200);
    expect((await dump()).rows.fx_days).toEqual([]);
    // A Worker still holding the old settings writes the old base's day after the change.
    await h.tripDb.prepare(`INSERT INTO fx_days (date,rate_date,rates,source,fetched_at) VALUES ('2026-11-23','2026-11-23','{"AUD":9.99,"CAD":9.99,"EUR":9.99,"USD":9.99,"_base":"${own}"}','ecb','${new Date().toISOString()}')`).run();
    clearTripCache();
    const fx = await h.call("GET", "/api/fx?date=2026-11-23", undefined, OWNER);
    expect(fx.status).toBe(200);
    // The day is asked of the source again, against the new base (new base per 1 AUD), not the old base's 9.99.
    expect(fx.json.rates.AUD).toBeCloseTo(SOURCE[other] / SOURCE.AUD, 3);
    expect(Object.values(fx.json.rates)).not.toContain(9.99);
    const stored = await h.tripDb.prepare("SELECT rates FROM fx_days WHERE date='2026-11-23'").first<{ rates: string }>();
    expect(JSON.parse(stored!.rates)._base).toBe(other);
  });
});

/** A published version's own content is what decides (Q.17 review of Q.3): a whole-plan replace or a restore logs only counts. */
describe("a published plan that once carried money fixes the currency, even after it left the draft (Q.3, Q.17 review)", () => {
  const ALEX = { as: "alex@example.com" };
  const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
  const replacedWithout = (strip: { budget: boolean; prices: boolean }): PlanSource => {
    const s: PlanSource = structuredClone(fixture);
    if (strip.budget) s.budget = { ...s.budget, rows: [] };
    if (strip.prices)
      for (const c of Object.keys(s.items) as (keyof PlanSource["items"])[]) s.items[c].rows = s.items[c].rows.map((r) => ({ ...r, ...("est_local_night" in r ? { est_local_night: "" } : {}), ...("price_local_pp" in r ? { price_local_pp: "" } : {}) }));
    return s;
  };
  const refused = async () => {
    const before = await dump();
    const r = await h.call("PATCH", "/api/trip/settings", NEW_BASE, OWNER);
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "currency_locked", fields: { currency: "locked" } });
    expect(await dump()).toEqual(before);
    return r;
  };
  const publish = async (src: PlanSource) => {
    expect((await h.call("PUT", "/api/plan/source", src, ALEX)).status).toBe(200);
    const p = await h.call("POST", "/api/plan/publish", { summary: "v" }, ALEX);
    expect(p.status, p.text).toBe(200);
  };

  it("a budget published, then the whole plan replaced without it: refused, nothing changes", async () => {
    await publish(fixture);
    expect((await h.call("PUT", "/api/plan/source", replacedWithout({ budget: true, prices: true }), ALEX)).status).toBe(200);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM plan_budget_rows").first<{ n: number }>())?.n).toBe(0);
    expect((await refused()).json.held).toContain("published");
  });

  it("local prices on items only (no budget rows), published, then replaced without them: refused", async () => {
    await publish(replacedWithout({ budget: true, prices: false }));
    expect((await h.call("PUT", "/api/plan/source", replacedWithout({ budget: true, prices: true }), ALEX)).status).toBe(200);
    expect((await refused()).json.held).toContain("published");
  });

  it("a version restored, then the draft replaced without its money: refused (the restored version carries it)", async () => {
    await publish(fixture);
    await publish(replacedWithout({ budget: true, prices: true }));
    expect((await h.call("POST", "/api/plan/versions/1/restore", { discard: true }, ALEX)).status).toBe(200);
    expect((await h.call("PUT", "/api/plan/source", replacedWithout({ budget: true, prices: true }), ALEX)).status).toBe(200);
    await h.tripDb.prepare("DELETE FROM plan_changes WHERE tbl='plan_budget_rows' OR tbl='plan_items'").run();
    await refused();
  });

  it("a version recorded before the marker existed is judged from its stored source: none in it allows, money in it refuses", async () => {
    await publish(replacedWithout({ budget: true, prices: true }));
    await h.tripDb.prepare("UPDATE plan_versions SET counts=json_remove(counts,'$.money') WHERE version=1").run();
    const r = await h.call("PATCH", "/api/trip/settings", NEW_BASE, OWNER);
    expect(r.status).toBe(200);
    await h.db.prepare("UPDATE trips SET settings=? WHERE id=?").bind(JSON.stringify(readTripSettings()), FIXTURE_TRIP.id).run();
    clearTripCache();
    await publish(fixture);
    await h.tripDb.prepare("UPDATE plan_versions SET counts=json_remove(counts,'$.money') WHERE version=2").run();
    await refused();
  });

  it("a version recorded before the marker whose source cannot be read cannot be proved empty: refused", async () => {
    await publish(replacedWithout({ budget: true, prices: true }));
    await h.tripDb.prepare("UPDATE plan_versions SET counts=json_remove(counts,'$.money'), files='{}' WHERE version=1").run();
    await h.env.FILES!.delete(`trips/${FIXTURE_TRIP.id}/plan/v1/source.json`);
    await refused();
  });

  it("a whole-plan replace logged as counts with a budget in them is money, with no version at all", async () => {
    await seed([`INSERT INTO plan_changes (at,by_id,tbl,row_id,action,before,after,version) VALUES ('${t}','seed-alex','plan','*','change','{"items":34,"budget":8}','{"budget":0}',NULL)`]);
    await refused();
  });

  it("a trip whose published version 1 is empty may still change its base", async () => {
    await publish(replacedWithout({ budget: true, prices: true }));
    const r = await h.call("PATCH", "/api/trip/settings", NEW_BASE, OWNER);
    expect(r.status).toBe(200);
    expect(await baseNow()).toBe(other);
  });
});

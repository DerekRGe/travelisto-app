/** Optional stops marked Went or Skipped (migration 0029), and what family get of them. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };
const MUM = { as: "mum@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

const outcomes = async (who: { as: string }) => (await h.call("GET", "/api/state", undefined, who)).json.stop_outcomes as { stop_key: string; outcome: string; set_by: string }[];
const familyStops = async () => (await h.call("GET", "/content/content.json", undefined, MUM)).json.days[0].stops as Record<string, unknown>[];

describe("stop outcomes", () => {
  it("is one answer for the whole group, changeable and clearable by anyone", async () => {
    const put = await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~sh-the-roof", outcome: "skipped" }, BLAIR);
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ stop_key: "2027-02-11~sh-the-roof", outcome: "skipped", set_by: "Blair" });
    await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~sh-the-roof", outcome: "done" }, CASEY);
    expect(await outcomes(BLAIR)).toEqual([expect.objectContaining({ outcome: "done", set_by: "Casey" })]);
    expect((await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~sh-the-roof", outcome: null }, BLAIR)).json).toEqual({ ok: true });
    expect(await outcomes(CASEY)).toEqual([]);
  });

  it("rejects bad keys and outcomes, and family members", async () => {
    expect((await h.call("PUT", "/api/stops/outcome", { stop_key: "the roof", outcome: "done" }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~n2", outcome: "maybe" }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~n2", outcome: "done" }, MUM)).status).toBe(403);
  });

  it("family see an optional stop only once it's marked Went, without its key", async () => {
    expect((await familyStops()).map((s) => s.title)).toEqual(["Lunch", "Drinks"]);
    await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~sh-the-roof", outcome: "done" }, BLAIR);
    await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~n2", outcome: "skipped" }, BLAIR);
    expect(await familyStops()).toEqual([
      { time: "12:00", title: "Lunch" },
      { time: "13:00", title: "The Roof" },
      { time: "evening", title: "Drinks" },
    ]);
  });
});

describe("Went / Skip on any stop", () => {
  it("family stop seeing a regular stop once it's marked Skipped, and see it again on Undo", async () => {
    await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~sh-pony-up", outcome: "skipped" }, CASEY);
    expect((await familyStops()).map((s) => s.title)).toEqual(["Lunch"]);
    await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~sh-pony-up", outcome: "done" }, CASEY);
    expect((await familyStops()).map((s) => s.title)).toEqual(["Lunch", "Drinks"]);
  });
});

const DAY = "2027-02-11";
const ORDER = [`${DAY}~n0`, `${DAY}~sh-pony-up`, `${DAY}~sh-the-roof`, `${DAY}~n2`];
const orders = async (who: { as: string }) => (await h.call("GET", "/api/state", undefined, who)).json.stop_orders as { date: string; stop_keys: string[]; set_by: string; set_at: string; applied_at: string | null }[];
const TRIAGE = { triage: true };

describe("stop orders", () => {
  it("is one order per day for the whole group, replaceable and resettable by anyone", async () => {
    const put = await h.call("PUT", "/api/stops/order", { date: DAY, order: ORDER }, BLAIR);
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ date: DAY, stop_keys: ORDER, set_by: "Blair" });
    expect(await orders(CASEY)).toEqual([expect.objectContaining({ date: DAY, stop_keys: ORDER, set_by: "Blair", applied_at: null })]);
    await h.call("PUT", "/api/stops/order", { date: DAY, order: [...ORDER].reverse() }, CASEY);
    expect((await orders(BLAIR))[0]).toMatchObject({ stop_keys: [...ORDER].reverse(), set_by: "Casey" });
    expect((await h.call("PUT", "/api/stops/order", { date: DAY, order: null }, BLAIR)).json).toEqual({ ok: true });
    expect(await orders(BLAIR)).toEqual([]);
  });

  it("rejects another day's keys, repeats, bad keys and family members", async () => {
    expect((await h.call("PUT", "/api/stops/order", { date: DAY, order: [`${DAY}~n0`, "2027-02-12~n1"] }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/stops/order", { date: DAY, order: [`${DAY}~n0`, `${DAY}~n0`] }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/stops/order", { date: DAY, order: ["lunch", "drinks"] }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/stops/order", { date: DAY, order: ORDER }, MUM)).status).toBe(403);
  });

  it("family get the day in the saved order, with the times re-dealt, and without the keys", async () => {
    await h.call("PUT", "/api/stops/outcome", { stop_key: `${DAY}~sh-the-roof`, outcome: "done" }, BLAIR);
    await h.call("PUT", "/api/stops/order", { date: DAY, order: ORDER }, BLAIR);
    expect(await familyStops()).toEqual([
      { time: "12:00", title: "Lunch" },
      { time: "13:00", title: "Drinks" },
      { time: "evening", title: "The Roof" },
    ]);
  });

  it("reaches triage, which marks it applied and carries outcomes over to renamed keys", async () => {
    await h.call("PUT", "/api/stops/outcome", { stop_key: `${DAY}~n2`, outcome: "skipped" }, BLAIR);
    await h.call("PUT", "/api/stops/order", { date: DAY, order: ORDER }, BLAIR);
    const pending = await h.call("GET", "/api/triage/pending", undefined, TRIAGE);
    const [o] = pending.json.stop_orders;
    expect(o).toMatchObject({ date: DAY, stop_keys: ORDER });
    // A stale read (someone moved a stop again) matches nothing.
    const stale = await h.call("POST", "/api/triage/ack", { stop_orders_applied: [{ date: DAY, set_at: "2026-01-01T00:00:00.000Z" }] }, TRIAGE);
    expect(stale.json).toMatchObject({ counts: { stop_orders: 0 }, stop_orders_unmatched: [DAY] });
    const ack = await h.call("POST", "/api/triage/ack", { stop_orders_applied: [{ date: DAY, set_at: o.set_at, renames: { [`${DAY}~n2`]: `${DAY}~n3` } }] }, TRIAGE);
    expect(ack.json).toMatchObject({ counts: { stop_orders: 1 }, stop_orders_unmatched: [] });
    expect((await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_orders).toEqual([]);
    expect((await orders(BLAIR))[0].applied_at).toBeTruthy();
    expect(await outcomes(BLAIR)).toEqual([expect.objectContaining({ stop_key: `${DAY}~n3`, outcome: "skipped" })]);
    // The family file in this harness was built before the ack, so the order still applies to it.
    expect((await familyStops()).map((s) => s.title)).toEqual(["Lunch", "Drinks"]);
  });
});

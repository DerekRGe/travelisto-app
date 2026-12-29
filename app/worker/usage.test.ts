/**
 * The admin's usage dashboard (roadmap U.5d), through the real Worker in the Node harness: for two test trips, the numbers match their
 * seeded storage (database size and the bytes under trips/<id>/, counted by the timer), requests per day (the trip's own one-row-a-day
 * table) and the routine's runs (count and minutes, last 30 days); the page view never lists the bucket; nothing is per person.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { flushRequestCounts } from "./request-count";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { tripAdmin } from "./trip-db/remote-d1";

let h: Harness;
const PORTAL = "portal.test";
const ADMIN = "alex@example.com";
const ONE = { id: "usage-one", host: "usage-one.test" };
const TWO = { id: "usage-two", host: "usage-two.test" };
const DAY = 86_400_000;
const day = (ago: number) => new Date(Date.now() - ago * DAY).toISOString().slice(0, 10);
const at = (ago: number, plusMin = 0) => new Date(Date.now() - ago * DAY + plusMin * 60_000).toISOString();

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip(ONE.id, ONE.host, { ...readTripSettings(), name: "Usage One" });
  await h.addTrip(TWO.id, TWO.host, { ...readTripSettings(), name: "Usage Two" });
}, 60_000);
afterAll(() => h?.dispose());
beforeEach(async () => {
  await h.reset();
  h.env.PORTAL_HOST = PORTAL;
  await flushRequestCounts(h.env, true); // nothing left over from another test
  for (const t of [ONE, TWO, FIXTURE_TRIP]) {
    const list = await h.files.list({ prefix: `trips/${t.id}/` });
    if (list.objects.length) await h.files.delete(list.objects.map((o) => o.key));
  }
});

describe("the usage dashboard", () => {
  it("shows, for two trips and in total, their storage, requests per day and the routine's runs, as seeded", async () => {
    // Storage: files of known sizes; the databases are what they are (their size is read from each).
    await h.files.put(`trips/${ONE.id}/uploads/a.pdf`, new Uint8Array(1000));
    await h.files.put(`trips/${ONE.id}/journal/b.jpg`, new Uint8Array(234));
    await h.files.put(`trips/${TWO.id}/uploads/c.pdf`, new Uint8Array(50));
    // Requests: one row a day in each trip's own database.
    await h.tripDbFor(ONE.id).batch([h.tripDbFor(ONE.id).prepare("INSERT INTO request_days (day,n) VALUES (?,?)").bind(day(0), 40), h.tripDbFor(ONE.id).prepare("INSERT INTO request_days (day,n) VALUES (?,?)").bind(day(3), 7), h.tripDbFor(ONE.id).prepare("INSERT INTO request_days (day,n) VALUES (?,?)").bind(day(45), 999)]);
    await h.tripDbFor(TWO.id).prepare("INSERT INTO request_days (day,n) VALUES (?,?)").bind(day(1), 5).run();
    // Runs: two for ONE (12 and 30 minutes), one for TWO never released (counted to its expiry, 20 minutes), one too old to count.
    await h.db.batch(
      [
        ["r1", ONE.id, at(2), at(2, 12), at(2, 60)],
        ["r2", ONE.id, at(5), at(5, 30), at(5, 60)],
        ["r3", TWO.id, at(4), null, at(4, 20)],
        ["r4", TWO.id, at(40), at(40, 50), at(40, 60)],
      ].map(([id, trip, created, released, expires]) => h.db.prepare("INSERT INTO agent_runs (id,trip_id,token_hash,created_at,expires_at,released_at) VALUES (?,?,?,?,?,?)").bind(id, trip, `h-${id}`, created, expires, released)),
    );
    // The timer counts one trip's storage a tick; three trips, three ticks.
    for (let i = 0; i < 3; i++) await h.scheduled();

    // The page view: no bucket listing.
    const real = h.env.FILES!;
    let lists = 0;
    h.env.FILES = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === "list") lists++;
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    let r: Awaited<ReturnType<Harness["call"]>>;
    try {
      r = await h.call("GET", "/api/admin/usage", undefined, { as: ADMIN, host: PORTAL });
    } finally {
      h.env.FILES = real;
    }
    expect(r.status, r.text).toBe(200);
    expect(lists).toBe(0);

    const one = r.json.trips.find((t: { id: string }) => t.id === ONE.id);
    const two = r.json.trips.find((t: { id: string }) => t.id === TWO.id);
    const size = async (id: string) => (await tripAdmin(h.env, id).stats()).databaseSizeBytes;
    expect(one.storage).toMatchObject({ db_bytes: await size(ONE.id), file_bytes: 1234, file_count: 2, partial: false });
    expect(two.storage).toMatchObject({ db_bytes: await size(TWO.id), file_bytes: 50, file_count: 1 });
    expect(r.json.days).toHaveLength(30);
    expect(r.json.days.at(-1)).toBe(day(0));
    expect(one.requests.at(-1)).toBe(40);
    expect(one.requests.at(-4)).toBe(7);
    expect(one.requests.reduce((a: number, b: number) => a + b, 0)).toBe(47); // the day 45 days ago is outside the 30
    expect(two.requests.at(-2)).toBe(5);
    expect(one.runs).toMatchObject({ count: 2, minutes: 42 });
    expect(one.runs.by_day).toHaveLength(30);
    expect(one.runs.by_day.reduce((a: number, b: number) => a + b, 0)).toBe(42);
    expect(two.runs).toMatchObject({ count: 1, minutes: 20 });
    // Totals are the sums of every trip; the free plan's limits are beside them.
    const all = r.json.trips as { storage: { db_bytes: number; file_bytes: number } | null; requests: number[]; runs: { count: number; minutes: number } }[];
    expect(r.json.total.file_bytes).toBe(all.reduce((a, t) => a + (t.storage?.file_bytes ?? 0), 0));
    expect(r.json.total.db_bytes).toBe(all.reduce((a, t) => a + (t.storage?.db_bytes ?? 0), 0));
    expect(r.json.total.requests.at(-1)).toBe(all.reduce((a, t) => a + t.requests.at(-1)!, 0));
    expect(r.json.total.runs).toMatchObject({ count: 3, minutes: 62 });
    expect(r.json.limits).toMatchObject({ requests_per_day: 100_000 });
    // Per trip only: no account, name or address of a person anywhere in it.
    for (const id of ["seed-alex", "seed-blair", "alex@example.com", "Blair"]) expect(r.text).not.toContain(id);
  });

  it("counts a trip's requests in memory and writes them to the trip's own database together", async () => {
    for (let i = 0; i < 5; i++) await h.call("GET", "/api/trip/settings", undefined, { as: ADMIN, host: TWO.host });
    expect((await h.tripDbFor(TWO.id).prepare("SELECT n FROM request_days WHERE day=?").bind(day(0)).first<{ n: number }>())?.n ?? 0).toBe(0); // not one write per request
    expect(await flushRequestCounts(h.env, true)).toBe(5);
    expect((await h.tripDbFor(TWO.id).prepare("SELECT n FROM request_days WHERE day=?").bind(day(0)).first<{ n: number }>())?.n).toBe(5);
  });

  it("drops the counts waiting for a trip that is gone, opens no database for it, and writes a live trip's in the same batch", async () => {
    await h.addTrip("usage-gone", "usage-gone.test", { ...readTripSettings(), name: "Usage Gone" });
    for (const host of ["usage-gone.test", "usage-gone.test", TWO.host]) await h.call("GET", "/api/trip/settings", undefined, { as: ADMIN, host });
    // Deleted meanwhile (by another isolate): its index row is gone.
    await h.db.batch([h.db.prepare("DELETE FROM trip_members WHERE trip_id='usage-gone'"), h.db.prepare("DELETE FROM trips WHERE id='usage-gone'")]);
    const touched = h.tripDbsTouched().length;
    expect(await flushRequestCounts(h.env, true)).toBe(1);
    expect(h.tripDbsTouched().slice(touched)).not.toContain("usage-gone");
    expect((await h.tripDbFor(TWO.id).prepare("SELECT n FROM request_days WHERE day=?").bind(day(0)).first<{ n: number }>())?.n).toBe(1);
  });

  it("is a platform admin's only", async () => {
    for (const as of ["blair@example.com", "mum@example.com"]) expect((await h.call("GET", "/api/admin/usage", undefined, { as, host: PORTAL })).status).toBe(403);
  });
});

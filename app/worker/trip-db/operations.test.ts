/**
 * Operations on the real path, in workerd (docs/development/architecture.md §6, "Operations"; roadmap H.6): the REAL Worker and the REAL TripDatabase
 * Durable Object, so the body read once (`keepBody` rebuilds the request in workerd) and the receipt written in the change's own
 * transaction (`transactionSync`) are shown with nothing standing in. The races and interruptions are in worker/operations.test.ts.
 */
import { applyD1Migrations, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import fixtureTrip from "../../../fixtures/trips/lisbon-porto/trip.json";
import { seedPeopleStatements } from "../../src/test/seed-people";
import { tripDb } from "./remote-d1";
import { upsertTrip } from "../trips";

const HOST = "ops.test";
const BLAIR = { "x-dev-user": "blair@example.com" };
const key = (k: string) => ({ "x-idempotency-key": k });
const count = async (sql: string) => Number((await tripDb(env, "trip-ops").prepare(sql).first<{ n: number }>())?.n ?? 0);

let target = "";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.D1_MIGRATIONS);
  await upsertTrip(env, { id: "trip-ops", hostname: HOST, settings: { ...fixtureTrip, name: "Ops Trip", shortName: "Ops" } }, "2026-01-01T00:00:00.000Z");
  await env.DB.batch(seedPeopleStatements(["trip-ops"]).map((sql) => env.DB.prepare(sql)));
  const content = (await (await (env as unknown as { ASSETS: Fetcher }).ASSETS.fetch("https://assets.local/content/content.json")).json()) as { hotels: { id: string }[] };
  target = content.hotels[0].id;
}, 60_000);

describe("an operation in workerd", () => {
  it("a comment sent twice with one key is stored once, with its receipt, and the second gets the first answer", async () => {
    const send = () => SELF.fetch(`http://${HOST}/api/comments`, { method: "POST", headers: { ...BLAIR, "content-type": "application/json", ...key("w-workerd-0001") }, body: JSON.stringify({ target_id: target, body: "Sent twice" }) });
    const first = await send();
    expect(first.status, await first.clone().text()).toBe(201);
    const again = await send();
    expect(again.status).toBe(201);
    expect(again.headers.get("x-idempotent-replay")).toBe("1");
    expect(await again.json()).toEqual(await first.json());
    expect(await count("SELECT COUNT(*) AS n FROM comments")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM write_receipts WHERE key='w-workerd-0001' AND fingerprint IS NOT NULL")).toBe(1);
  });

  it("two at the same moment with one key make one comment", async () => {
    const send = () => SELF.fetch(`http://${HOST}/api/comments`, { method: "POST", headers: { ...BLAIR, "content-type": "application/json", ...key("w-workerd-0002") }, body: JSON.stringify({ target_id: target, body: "At once" }) });
    const answers = await Promise.all([send(), send(), send()]);
    const bodies = await Promise.all(answers.map((r) => r.json() as Promise<{ id: string }>));
    expect(answers.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(bodies.map((b) => b.id)).size).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM comments WHERE body='At once'")).toBe(1);
  });

  it("an upload with a key stores one row and one file; the same key at another target is refused", async () => {
    const upload = (to: string) =>
      SELF.fetch(`http://${HOST}/api/attachments?target_id=${encodeURIComponent(to)}&filename=ticket.pdf`, { method: "POST", headers: { ...BLAIR, "content-type": "application/pdf", ...key("w-workerd-0003") }, body: new Uint8Array([37, 80, 68, 70]) });
    const first = await upload(target);
    expect(first.status, await first.clone().text()).toBe(201);
    const again = await upload(target);
    expect(again.headers.get("x-idempotent-replay")).toBe("1");
    expect((await upload("another-target")).status).toBe(409);
    expect(await count("SELECT COUNT(*) AS n FROM attachments")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM pending_r2_deletions")).toBe(0);
    expect((await env.FILES.list({ prefix: "trips/trip-ops/uploads/" })).objects).toHaveLength(1);
  });
});

/** Roadmap G.10: where no assistant runs, a trip owner is done with a forwarded email: its body goes, its subject and files stay. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fixtureSettings } from "../src/test/trip-settings";
import { createHarness, type Harness } from "./test-harness";

const OWNER = { as: "alex@example.com" };
const key = (k: string) => ({ "x-idempotency-key": k });

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("beta", "beta.test", fixtureSettings());
});
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  h.env.ASSISTANT = "none";
  // A second waiting email, and another trip's email of the same id: neither is touched by closing the first.
  for (const [db, id] of [[h.tripDb, "em-1"], [h.tripDb, "em-2"], [h.tripDbFor("beta"), "em-1"]] as const)
    await db
      .prepare("INSERT INTO inbound_emails (id,user_id,subject,body,attachments,received_at,synced_at,result) VALUES (?,?,'Your stay','SECRET BODY','[\"stay.pdf\"]','2026-12-20T09:00:00Z',NULL,NULL)")
      .bind(id, h.id("Blair"))
      .run();
});

const row = () => h.tripDb.prepare("SELECT subject,body,attachments,synced_at,result FROM inbound_emails WHERE id='em-1'").first<Record<string, string | null>>();
const done = (opts: Parameters<Harness["call"]>[3] = OWNER, id = "em-1") => h.call("POST", `/api/emails/${id}/done`, undefined, opts);

describe("done with a forwarded email", () => {
  it("lets a trip owner close it: the body goes, the subject and files stay, and no words are stored in any language", async () => {
    const r = await done();
    expect(r.status).toBe(200);
    expect(await row()).toEqual({ subject: "Your stay", body: null, attachments: '["stay.pdf"]', synced_at: r.json.synced_at, result: null });
    const waiting = { body: "SECRET BODY", synced_at: null };
    for (const [db, id] of [[h.tripDb, "em-2"], [h.tripDbFor("beta"), "em-1"]] as const)
      expect(await db.prepare("SELECT body,synced_at FROM inbound_emails WHERE id=?").bind(id).first()).toEqual(waiting);
  });

  it.each([
    ["a traveler, the one who forwarded it included", "blair@example.com"],
    ["a follower", "mum@example.com"],
  ])("refuses %s", async (_who, as) => {
    expect((await done({ as })).status).toBe(403);
    expect((await row())?.body).toBe("SECRET BODY");
  });

  it("answers the same key again with its first answer, and refuses an email already done or unknown", async () => {
    const opts = { ...OWNER, headers: key("w-email-done-1") };
    const first = await done(opts);
    const again = await done(opts);
    expect([again.status, again.json]).toEqual([200, first.json]);
    expect((await done({ ...OWNER, headers: key("w-email-done-2") })).status).toBe(409);
    expect((await done()).status).toBe(409);
    expect((await row())?.synced_at).toBe(first.json.synced_at);
    expect((await done(OWNER, "em-none")).status).toBe(404);
  });

  it.each(["claude", "chatgpt", undefined])("is refused where an assistant runs (ASSISTANT=%s), and says why", async (assistant) => {
    h.env.ASSISTANT = assistant;
    const r = await done();
    expect(r.status).toBe(409);
    expect(r.json.error).toContain("ASSISTANT=none");
    expect((await row())?.body).toBe("SECRET BODY");
  });
});

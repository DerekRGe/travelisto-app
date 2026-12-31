/** F2/F5: check-ins, what family may read, the invite, and the admin's one-step add. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tripSettings } from "../src/shared/trip-settings";
import { createHarness, type Harness } from "./test-harness";

const notifyCalls: any[] = [];
vi.mock("./notify", async (orig) => ({
  ...(await orig<typeof import("./notify")>()),
  notify: vi.fn(async (_env: unknown, msg: unknown) => {
    notifyCalls.push(msg);
    return { sent: [], skipped: [] };
  }),
}));

let h: Harness;
const BLAIR = { as: "blair@example.com" };
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  notifyCalls.length = 0;
  delete (h.env as any).SEND_EMAIL;
  delete (h.env as any).NOTIFY_FROM;
});

const checkin = (over: Record<string, unknown> = {}, who = BLAIR) => h.call("POST", "/api/checkins", { id: "ci_aaaaaaaa", date: "2027-02-11", stop_key: "2027-02-11~n2", note: "At the Bund", ...over }, who);

describe("check-ins", () => {
  it("are written by travelers only, and are idempotent by id", async () => {
    expect((await checkin({}, { as: "mum@example.com" })).status).toBe(403);
    const first = await checkin();
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ user: "Blair", travelers: ["Blair"], stop_key: "2027-02-11~n2", note: "At the Bund" });
    expect((await checkin()).status).toBe(200);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM checkins").first<{ n: number }>())!.n).toBe(1);
  });
  it("refuses long notes, coordinates, other days' stops and strangers", async () => {
    expect((await checkin({ note: "x".repeat(141) })).status).toBe(400);
    expect((await checkin({ note: "here: 31.2397, 121.4998" })).status).toBe(400);
    expect((await checkin({ lat: 31.2 })).status).toBe(400);
    expect((await checkin({ stop_key: "2027-02-12~n2" })).status).toBe(400);
    expect((await checkin({ travelers: ["Mum"] })).status).toBe(400);
    expect((await checkin({ travelers: ["Blair", "Casey"], stop_key: null, note: null })).status).toBe(200);
  });
  it("can be taken back (Undo)", async () => {
    await checkin();
    expect((await h.call("DELETE", "/api/checkins/ci_aaaaaaaa", undefined, BLAIR)).status).toBe(200);
    expect((await h.call("GET", "/api/presence", undefined, BLAIR)).json.checkins).toEqual([]);
  });
});

describe("what family may read", () => {
  it("is check-ins and outcomes by key and time, with no private fields", async () => {
    await checkin();
    await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~n2", outcome: "done" }, BLAIR);
    const res = await h.call("GET", "/api/presence", undefined, { as: "mum@example.com" });
    expect(res.status).toBe(200);
    expect(Object.keys(res.json).sort()).toEqual(["checkins", "outcomes"]);
    expect(Object.keys(res.json.checkins[0]).sort()).toEqual(["at", "date", "id", "note", "stop_key", "travelers"]);
    expect(Object.keys(res.json.outcomes[0]).sort()).toEqual(["at", "outcome", "stop_key"]);
    expect(res.text).not.toContain("blair@");
  });
  it("names only stops the family plan still has: outcomes for hidden stops are left out, check-ins there lose their key (R2)", async () => {
    // The Roof is an optional stop nobody marked Went, so family's plan doesn't have it; Lunch was skipped, so it's gone too.
    await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~sh-the-roof", outcome: "skipped" }, BLAIR);
    await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~n0", outcome: "skipped" }, BLAIR);
    await h.call("PUT", "/api/stops/outcome", { stop_key: "2027-02-11~n2", outcome: "done" }, BLAIR);
    await checkin({ id: "ci_roofroof", stop_key: "2027-02-11~sh-the-roof", note: "Up top" });
    await checkin({ id: "ci_market1", stop_key: "2027-02-11~n2", note: null });
    const fam = await h.call("GET", "/api/presence", undefined, { as: "mum@example.com" });
    expect(fam.text).not.toContain("sh-the-roof");
    expect(fam.json.outcomes.map((o: { stop_key: string }) => o.stop_key)).toEqual(["2027-02-11~n2"]);
    const byId = Object.fromEntries(fam.json.checkins.map((c: { id: string; stop_key: string | null }) => [c.id, c.stop_key]));
    expect(byId).toEqual({ ci_roofroof: null, ci_market1: "2027-02-11~n2" });
    // Travelers still see everything.
    const own = await h.call("GET", "/api/presence", undefined, BLAIR);
    expect(own.json.outcomes).toHaveLength(3);
    expect(own.text).toContain("sh-the-roof");
  });

  it("the family file itself is served filtered to family, and unfiltered to travelers (R2)", async () => {
    const fam = await h.call("GET", "/content/family.json", undefined, { as: "mum@example.com" });
    expect(fam.status).toBe(200);
    expect(fam.text).not.toContain("The Roof");
    expect(fam.text).not.toContain("optional_key");
    expect(fam.headers.get("vary") ?? "").not.toMatch(/cookie/i); // still kept offline in content-family
    const es = await h.call("GET", "/content/es-MX/family.json", undefined, { as: "mum@example.com" });
    expect(es.text).not.toContain("The Roof");
    const trav = await h.call("GET", "/content/family.json", undefined, BLAIR);
    expect(trav.text).toContain("The Roof"); // travelers may read the whole file ("View as family")
  });

  it("is the only new door for family: they still can't write or read the state", async () => {
    for (const [m, p] of [["POST", "/api/checkins"], ["DELETE", "/api/checkins/x"], ["GET", "/api/state"], ["GET", "/api/stops/outcome"]] as const)
      expect((await h.call(m, p, m === "POST" ? {} : undefined, { as: "mum@example.com" })).status).toBe(403);
  });
});

describe("inviting a relative", () => {
  it("gives the adder a message in the relative's language (the link and its single-use rules are in worker/family.test.ts)", async () => {
    const res = await h.call("POST", "/api/family", { email: "abuela@example.com", name: "Abuela", lang: "es-MX" }, BLAIR);
    expect(res.status).toBe(200);
    expect(res.json.invite.lang).toBe("es-MX");
    const ok = await h.call("POST", `/api/family/${res.json.id}/approve`, undefined, { as: "casey@example.com" });
    expect(ok.status).toBe(200);
    const again = await h.call("POST", `/api/family/${res.json.id}/invite`, undefined, BLAIR);
    expect(again.json.lang).toBe("es-MX");
    expect(again.json.text).toContain("pantalla de inicio");
    expect(again.json.text).toContain(`${h.env.HELP_URL}#es`);
    expect(again.json.text).toMatch(/\/invite\//);
    expect((await h.call("POST", `/api/family/${res.json.id}/invite`, undefined, { as: "casey@example.com" })).status).toBe(403);
  });
  it("emails the invitation once they are approved, not before", async () => {
    const res = await h.call("POST", "/api/family", { email: "gran@example.com", name: "Gran" }, BLAIR);
    expect(res.status).toBe(200);
    expect(h.mail.all()).toHaveLength(0); // still pending
    await h.call("POST", `/api/family/${res.json.id}/approve`, undefined, { as: "casey@example.com" });
    expect(h.mail.all().map((m) => m.to)).toEqual(["gran@example.com"]);
  });
  it("is approved at once when Alex adds, tells nobody, and invites them", async () => {
    const res = await h.call("POST", "/api/family", { email: "tia@example.com", name: "Tia" }, { as: "alex@example.com" });
    expect(res.json).toMatchObject({ status: "active", approved_by: "Alex" });
    expect(notifyCalls).toEqual([]);
    expect(h.mail.link("tia@example.com")).not.toBeNull();
    expect((await h.joinAs("tia@example.com")).status).toBe(200);
    expect((await h.call("GET", "/api/me", undefined, { as: "tia@example.com" })).status).toBe(200);
  });
  it("tells the other two travelers when anyone else adds", async () => {
    await h.call("POST", "/api/family", { email: "tio@example.com", name: "Tio" }, BLAIR);
    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0]).toMatchObject({ kind: "family-request", to: [{ id: "seed-alex" }, { id: "seed-casey" }], url: "/family" });
    // What happened in the title; who asked and for whom in the body, in every language.
    expect(notifyCalls[0].title).toEqual({ en: "Someone is asking to see the trip", "es-MX": "Alguien pide ver el viaje" });
    expect(notifyCalls[0].body).toEqual({
      en: "Blair wants to add Tio. Approve them if you know them; they can't sign in until then.",
      "es-MX": "Blair quiere agregar a Tio. Aprueba su solicitud si sabes quién es; así podrá entrar.",
    });
  });
});

describe("the welcome", () => {
  it("is remembered per person on the server", async () => {
    const as = { as: "mum@example.com" };
    expect((await h.call("GET", "/api/me", undefined, as)).json.welcome_seen).toBeUndefined();
    expect((await h.call("PUT", "/api/me/prefs", { welcome_seen: true }, as)).status).toBe(200);
    expect((await h.call("GET", "/api/me", undefined, as)).json.welcome_seen).toBe(true);
    expect((await h.call("PUT", "/api/me/prefs", {}, as)).status).toBe(400);
  });
});

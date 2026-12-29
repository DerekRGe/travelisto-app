/**
 * The first owner that `npm run setup` makes (roadmap O.21a, `npm run accounts -- owner`), end to end on the real Worker: the
 * account the command writes, with no trip and no membership, signs in with an emailed code (no dev header) and makes the
 * deployment's first trip on the portal. The SQL is the command's own (scripts/account-admin.ts `main`), run on the harness's
 * shared database instead of through wrangler.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { main as accountAdmin } from "../scripts/account-admin";
import { GALLERY } from "../src/shared/theme-presets";
import { browser, lastCode, resendStub, type Sent } from "./test-browser";
import { createHarness, type Harness } from "./test-harness";
import { useHostnameAttacher as setAttacher } from "./trip-address";
import { clearTripCache } from "./trips";

const PARENT = "example.test";
const PORTAL = `travelisto.${PARENT}`;
const OWNER = "robin@example.com";

let h: Harness;
let sent: Sent[];

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  await h.db.prepare("DELETE FROM trips WHERE id<>'fixture'").run();
  clearTripCache();
  sent = [];
  // A real deployment's shape: a cookie domain, a portal host, a mail key, no development shortcuts.
  Object.assign(h.env, { COOKIE_DOMAIN: PARENT, PORTAL_HOST: PORTAL, BETTER_AUTH_SECRET: "test-only-secret-0123456789-abcdefghijklmnop", RESEND_API_KEY: "re_test_key", SIGN_IN_FROM: "Travelisto <signin@mail.example.test>", DEV_USER_EMAIL: undefined });
  vi.spyOn(globalThis, "fetch").mockImplementation(resendStub(sent) as typeof fetch);
});
afterEach(() => {
  vi.restoreAllMocks();
  setAttacher(null);
});

/** `npm run accounts -- owner <email> --name <name> --remote`, with the shared database of the harness in place of wrangler d1 execute. */
async function ownerCommand(email: string, name: string) {
  const sqls: string[] = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  const status = accountAdmin(["owner", email, "--name", name, "--remote"], {
    runSql: (sql: string) => {
      sqls.push(sql);
      return { status: 0, stdout: "" };
    },
  });
  expect(status).toBe(0);
  for (const sql of sqls) await h.env.DB.exec(sql);
}

const form = {
  name: "Ridge Walk",
  shortName: "Ridge",
  address: "ridge-walk",
  where: { country: "Portugal", places: ["Lisbon"] },
  when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" },
  timeZone: "Europe/Lisbon",
  currency: "EUR",
  languages: ["en"],
  people: [],
  pace: "balanced",
  budget: "moderate",
  notes: "",
  theme: GALLERY[0].id,
};

describe("the first owner, made by the owner command", () => {
  it("has no trip, signs in with an emailed code, and makes the first trip on the portal", async () => {
    await ownerCommand("Robin@Example.com", "Robin");
    const user = await h.db.prepare(`SELECT id FROM "user" WHERE email=?`).bind(OWNER).first<{ id: string }>();
    expect(user).not.toBeNull();
    const memberships = await h.db.prepare("SELECT COUNT(*) AS n FROM trip_members WHERE user_id=?").bind(user!.id).first<{ n: number }>();
    expect(memberships?.n).toBe(0);

    const b = browser(h);
    expect((await b.call("POST", "/api/auth/email-otp/send-verification-otp", { email: OWNER, type: "sign-in" }, { host: PORTAL })).status).toBe(200);
    const code = lastCode(sent, OWNER);
    expect(code, "a code was emailed").toMatch(/^\d{6}$/);
    const signedIn = await b.call("POST", "/api/auth/sign-in/email-otp", { email: OWNER, otp: code }, { host: PORTAL });
    expect(signedIn.status, signedIn.text).toBe(200);

    const before = await b.call("GET", "/api/portal/trips", undefined, { host: PORTAL });
    expect(before.status, before.text).toBe(200);
    expect(before.json.trips).toEqual([]);

    // The address cannot be attached from a test: the trip is made and waits for it, as on a fresh deployment.
    setAttacher({ attach: async () => ({ error: "not_configured" }) });
    const made = await b.call("POST", "/api/portal/trips", form, { host: PORTAL });
    expect(made.status, made.text).toBe(201);
    const member = await h.db.prepare("SELECT role FROM trip_members WHERE user_id=? AND trip_id=?").bind(user!.id, made.json.id).first<{ role: string }>();
    expect(member?.role).toBe("owner");
  });

  it("a second run of the command keeps the account it made, so sign-in still reaches the same one", async () => {
    await ownerCommand(OWNER, "Robin");
    await ownerCommand(OWNER, "Someone else");
    const rows = await h.db.prepare(`SELECT name FROM "user" WHERE email=?`).bind(OWNER).all<{ name: string }>();
    expect(rows.results).toEqual([{ name: "Robin" }]);
  });
});

import { expect, test, type Page } from "@playwright/test";
import { joinByInvitation } from "./sign-in";

/**
 * A traveler adds a family member, another traveler approves them, and the family member is invited by email, signs in with the
 * emailed code, accepts the invitation and then gets a read-only plan with no bookings, budget or prices. The travelers are the
 * seeded accounts (the dev_user cookie picks one: worker/dev.ts); the family member signs in for real (e2e/sign-in.ts).
 */
// Pages that are loaded for the first time on a cold dev server, with the other project running beside it, can take longer than 5 s.
const slow = expect.configure({ timeout: 20_000 });

const as = async (page: Page, email: string) => {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: "dev_user", value: email, url: page.url().startsWith("http") ? page.url() : test.info().project.use.baseURL! }]);
};

/** The family member each test added (by test id). Tests in this file run in parallel, so each removes only its own. */
const added = new Map<string, string>();
// A run that fails part way must not leave Gran behind: each traveler can add only a few people (FAMILY_CAP_PER_TRAVELER).
test.afterEach(async ({ page, baseURL }) => {
  const email = added.get(test.info().testId);
  if (!email) return;
  added.delete(test.info().testId);
  const headers = { "x-dev-user": "blair@example.com" };
  const fam = await (await page.request.get(`${baseURL}/api/family`, { headers })).json();
  for (const m of (fam.members ?? []) as { id: string; email: string }[]) if (m.email === email) await page.request.delete(`${baseURL}/api/family/${m.id}`, { headers });
});

test("a traveler adds family, another approves, and the family member reads the plan without money", { tag: "@core" }, async ({ page, baseURL }) => {
  test.setTimeout(90_000); // a real sign-in, a cold dev server and the other project running beside it
  // Both projects run at once against one database, and a display name is unique on a trip (pending invitations count): each adds its own relative.
  const gran = test.info().project.name === "mobile" ? "Nana" : "Gran";
  const email = `${gran.toLowerCase()}-${test.info().project.name}-${Date.now()}@example.com`;
  added.set(test.info().testId, email);
  const api = (who: string) => ({ headers: { "x-dev-user": who } });

  // After the trip, when relatives get added to see the Keepsake: approving still happens from Home.
  await page.clock.setFixedTime(new Date("2027-02-18T03:00:00Z"));
  // Blair adds Gran: pending, and Blair can't approve their own request.
  await page.goto("/");
  await as(page, "blair@example.com");
  await page.goto("/family"); // the old address redirects
  await expect(page).toHaveURL(/\/people$/);
  await expect(page.getByRole("heading", { name: "People", level: 1 })).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill(gran);
  await page.getByLabel("Email they'll sign in with").fill(email);
  await page.getByRole("button", { name: "Send invitation" }).click();
  const waiting = page.getByRole("region", { name: "Waiting for approval" });
  await expect(waiting.getByText(email)).toBeVisible();
  await expect(waiting.getByRole("button", { name: "Approve" })).toHaveCount(0);

  // Before approval Gran is nobody: no invitation, no account.
  expect((await page.request.get(`${baseURL}/api/me`, api(email))).status()).toBe(401);

  // Casey approves from Home.
  await as(page, "casey@example.com");
  await page.goto("/");
  const card = page.getByRole("region", { name: "Family to approve" }).getByRole("listitem").filter({ hasText: email });
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card).toHaveCount(0);

  // Gran is invited by email once approved, signs in with the emailed code and accepts: welcome, read-only, no money.
  await page.context().clearCookies();
  await joinByInvitation(page, baseURL!, email);
  // A family member's device never asks for the travelers' part (it waits for /api/me, which says family: H.3, A4);
  // the server refuses it anyway (below).
  const privateAsks: string[] = [];
  page.on("request", (r) => void (r.url().includes("/api/plan/private") && privateAsks.push(r.url())));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: `Welcome, ${gran}` })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Blair added you")).toBeVisible();
  expect(privateAsks).toEqual([]);

  const content = await (await page.request.get(`${baseURL}/content/content.json`)).text();
  expect(content).not.toContain('"est_local_night"');
  expect(content).not.toContain('"price_local_pp"');

  await page.goto("/budget");
  await slow(page.getByText("Just for the travelers")).toBeVisible();
  await page.goto("/bookings/log");
  await slow(page.getByText("Just for the travelers")).toBeVisible();
  await page.goto("/hotels");
  await slow(page.getByText("Just for the travelers")).toBeVisible();
  await expect(page.getByText(/Check price on/)).toHaveCount(0);
  expect(content).not.toContain('"room_type"');
  expect(content).not.toMatch(/€|\bbooked\b/i);
  expect(await (await page.request.get(`${baseURL}/content/pages.json`)).json()).toEqual([]);
  for (const path of ["/api/state", "/api/plan/private", "/api/family"])
    expect((await page.request.get(`${baseURL}${path}`)).status(), path).toBe(403);

  // Blair removes Gran; she's nobody again.
  const fam = await (await page.request.get(`${baseURL}/api/family`, api("blair@example.com"))).json();
  const made = fam.members.find((m: { email: string }) => m.email === email);
  expect((await page.request.delete(`${baseURL}/api/family/${made.id}`, api("blair@example.com"))).status()).toBe(200);
  // She has an account and no membership any more: the next request is refused.
  expect((await page.request.get(`${baseURL}/api/me`)).status()).toBe(403);
});

test("travelers still get the private part: budget and prices", { tag: "@core" }, async ({ page }) => {
  await page.goto("/");
  await as(page, "alex@example.com");
  const ok = page.waitForResponse((r) => r.url().endsWith("/api/plan/private")).then((r) => r.status());
  await page.goto("/budget");
  expect(await ok).toBe(200);
  await expect(page.getByText("Just for the travelers")).toHaveCount(0);
  await expect(page.locator("h1")).toBeVisible();
});

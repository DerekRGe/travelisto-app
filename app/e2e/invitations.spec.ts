import { expect, test } from "@playwright/test";
import { emailedCode, invitationLink, mailCount } from "./sign-in";

/**
 * The phase 2 journey (roadmap done-when): an owner invites a new person as a follower from the People page; the invitee opens
 * the emailed link in a browser with no account and no dev cookie, signs in with the emailed code (which creates the account),
 * and sees only that trip, in the follower role (no bookings, no budget); and the portal lists exactly that trip.
 *
 * Real sign-in, no dev header for the invitee. The owner is the seeded Alex (the dev_user cookie, worker/dev.ts). The Worker keeps
 * the mail it "sends" in memory and /api/dev/mail reads it: a route that exists only in local development (worker/dev.test.ts).
 */
const PORTAL = "portal.localhost";
// A page loaded for the first time on a cold dev server, beside the other project, can take longer than 5 s.
const slow = expect.configure({ timeout: 20_000 });

test("an owner invites a follower, who signs in with the emailed code and sees only that trip in that role", { tag: "@core" }, async ({ page, browser, baseURL }, info) => {
  // The two projects run at the same time against one database: each invites its own person, with a name of its own (names are unique on a trip).
  test.setTimeout(120_000); // two real sign-ins, a cold dev server and the other project running beside it
  const first = info.project.name === "mobile" ? "Dana" : "Dena";
  const email = `${first.toLowerCase()}-${info.project.name}-${Date.now()}@example.com`;
  const port = new URL(baseURL!).port;

  // The owner adds Dana on the People page: an owner's addition needs no second approval, so the invitation goes out at once.
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
  await page.clock.setFixedTime(new Date("2027-02-18T03:00:00Z"));
  await page.goto("/family"); // the old address redirects
  await expect(page).toHaveURL(/\/people$/);
  await expect(page.getByRole("heading", { name: "People", level: 1 })).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill(first);
  await page.getByLabel("Email they'll sign in with").fill(email);
  await page.getByRole("button", { name: "Send invitation" }).click();
  const card = page.locator("textarea[readonly]");
  await expect(card).toHaveValue(/\/invite\//); // the message the owner can pass on by hand carries the same link
  await expect(page.getByText("We also emailed it to them.")).toBeVisible();

  // Dana: a browser with no cookies at all. Nothing exists for her yet but the invitation.
  const dana = await browser.newContext({ ...info.project.use, baseURL: baseURL! });
  try {
    const p = await dana.newPage();
    expect((await dana.request.get(`${baseURL}/api/me`, { headers: { "x-dev-user": email } })).status()).toBe(401); // no account

    const { link } = await invitationLink(dana.request, baseURL!, email);
    expect(link).toContain(`127.0.0.1:${port}/invite/`);
    await p.goto(link);
    await expect(p.getByRole("heading", { name: "Invitation" })).toBeVisible();
    const before = await mailCount(dana.request, baseURL!, email);
    await p.getByLabel("Email").fill(email);
    await p.getByRole("button", { name: "Send code" }).click();
    await expect(p.getByRole("heading", { name: "Check your email" })).toBeVisible();
    // The code step is headed by its own heading only (roadmap D.5, P-F2).
    await expect(p.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect.poll(() => mailCount(dana.request, baseURL!, email)).toBe(before + 1);

    // "Send a new code" really sends a second one, and stays on the code step (P-F3).
    await p.getByRole("button", { name: "Send a new code" }).click();
    await expect(p.getByRole("status")).toContainText("a new code is on its way");
    await expect(p.getByRole("heading", { level: 1 })).toHaveText("Check your email");
    await expect.poll(() => mailCount(dana.request, baseURL!, email)).toBe(before + 2);

    // A wrong code is refused under the field, which is marked (P-F4); the newest emailed one signs her in and accepts the invitation.
    const code = p.getByLabel(/^6.digit code$/);
    await code.fill("000000");
    await p.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(p.getByRole("status")).toContainText("That code isn't right");
    await expect(code).toHaveAttribute("aria-invalid", "true");
    await code.fill(await emailedCode(dana.request, baseURL!, email, before + 1));
    await p.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(p.getByRole("heading", { name: `Welcome, ${first}` })).toBeVisible({ timeout: 20_000 });

    // The right role: the people layer and the money are not hers.
    expect((await dana.request.get(`${baseURL}/api/me`)).status()).toBe(200);
    expect(((await (await dana.request.get(`${baseURL}/api/me`)).json()) as { role: string }).role).toBe("family");
    for (const path of ["/api/state", "/api/plan/private", "/api/family", "/api/trip/members"]) expect((await dana.request.get(`${baseURL}${path}`)).status(), path).toBe(403);
    await p.goto("/budget");
    await slow(p.getByText("Just for the travelers")).toBeVisible();

    // Only that trip: the portal lists exactly one. (The other trip's refusal for a member of this one is proved with real sessions in
    // worker/membership-isolation.test.ts and worker/trip-db/isolation.test.ts: on this machine a cookie is per address.)
    const trips = (await (await dana.request.get(`${baseURL}/api/portal/trips`)).json()) as { trips: { hostname: string; role: string }[] };
    expect(trips.trips).toEqual([expect.objectContaining({ hostname: "127.0.0.1", role: "follower" })]);

    // The portal's own page. On this machine a cookie belongs to one address, so she signs in at the portal's address too (the same
    // two calls the sign-in page makes), and the page lists exactly that one trip. (Unsigned, a local portal shows the default dev
    // account's trips, as every local address does.)
    const portal = `http://${PORTAL}:${port}`;
    const again = await mailCount(dana.request, baseURL!, email);
    const asked = await dana.request.post(`${portal}/api/auth/email-otp/send-verification-otp`, { data: { email, type: "sign-in" }, headers: { origin: portal } });
    expect(asked.status(), await asked.text()).toBe(200);
    const verified = await dana.request.post(`${portal}/api/auth/sign-in/email-otp`, { data: { email, otp: await emailedCode(dana.request, baseURL!, email, again) }, headers: { origin: portal } });
    expect(verified.status(), await verified.text()).toBe(200);
    await p.goto(portal);
    await expect(p.getByRole("heading", { name: "Your trips" })).toBeVisible();
    // Exactly that trip, and no other, under Following (she follows it; with no trip of her own there is no switch).
    await expect(p.getByRole("region", { name: "Following" })).toBeVisible();
    await expect(p.getByRole("tablist")).toHaveCount(0);
    const tripLinks = p.getByRole("main").getByRole("link", { name: /^Open / });
    await expect(tripLinks).toHaveCount(1);
    await expect(tripLinks).toHaveAttribute("href", `http://127.0.0.1:${port}/`);
  } finally {
    await dana.close();
  }

  // Tidy: the owner removes Dana (a later run on the same server starts clean, and the follower cap is per traveler).
  const fam = (await (await page.request.get(`${baseURL}/api/family`, { headers: { "x-dev-user": "alex@example.com" } })).json()) as { members: { id: string; email: string }[] };
  const made = fam.members.find((m) => m.email === email);
  if (made) await page.request.delete(`${baseURL}/api/family/${made.id}`, { headers: { "x-dev-user": "alex@example.com" } });
});

/**
 * The portal journey (roadmap 2.4, 2.5, 2.6): an owner signs in at the portal, sees their trip under My trips, opens it, goes to People and
 * invites a traveler; the invitee accepts from the emailed link and appears as a traveler; the invitee's portal lists the trip under My trips
 * with no New trip button and no admin page, while the platform admin's portal has both. Mail is read through /api/dev/mail.
 * The owner is the seeded Alex (the default local account, also a platform admin with trips.create).
 */
test("an owner invites a traveler from People; the portal shows each person their trips, and the admin page only to the admin", { tag: "@core" }, async ({ page, browser, baseURL }, info) => {
  test.setTimeout(150_000); // two real sign-ins, a cold dev server and the other project running beside it
  const first = info.project.name === "mobile" ? "Tess" : "Terry";
  const email = `${first.toLowerCase()}-${info.project.name}-${Date.now()}@example.com`;
  const port = new URL(baseURL!).port;
  const portal = `http://${PORTAL}:${port}`;
  const tripUrl = `http://127.0.0.1:${port}/`;

  // The owner at the portal: the trip is listed (first, as the next trip, while it is still ahead), and a New trip button (Alex may create trips).
  await page.goto(portal);
  await slow(page.getByRole("heading", { name: "Your trips", level: 1 })).toBeVisible();
  const mine = page.getByRole("main");
  await slow(mine.locator(`a[href="${tripUrl}"]`)).toBeVisible();
  await expect(page.getByRole("link", { name: "New trip" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Following" })).toHaveCount(0); // Alex follows no trip, so no switch

  // Open the trip, then People, and invite a traveler.
  await mine.locator(`a[href="${tripUrl}"]`).click();
  await page.waitForURL(tripUrl);
  await page.goto("/people");
  await slow(page.getByRole("heading", { name: "People", level: 1 })).toBeVisible();
  const form = page.getByRole("form", { name: "Invite someone" });
  await form.getByLabel("Name", { exact: true }).fill(first);
  await form.getByLabel("Email they'll sign in with").fill(email);
  await form.getByLabel("Role").selectOption("traveler");
  await form.getByRole("button", { name: "Send invitation" }).click();
  const card = page.getByRole("region", { name: `Invitation for ${first}` });
  await expect(card.getByLabel("Invitation link")).toHaveValue(/\/invite\//);
  await expect(page.getByRole("region", { name: "Invitations sent" }).getByText(email)).toBeVisible();

  // The invitee: no cookies. The emailed link, a code, and the invitation is accepted.
  const invitee = await browser.newContext({ ...info.project.use, baseURL: baseURL! });
  try {
    const p = await invitee.newPage();
    const { link } = await invitationLink(invitee.request, baseURL!, email);
    await p.goto(link);
    const before = await mailCount(invitee.request, baseURL!, email);
    await p.getByLabel("Email").fill(email);
    await p.getByRole("button", { name: "Send code" }).click();
    await p.getByLabel(/^6.digit code$/).fill(await emailedCode(invitee.request, baseURL!, email, before));
    await p.getByRole("button", { name: "Sign in", exact: true }).click();
    await p.waitForURL(tripUrl, { timeout: 30_000 });
    const me = (await (await invitee.request.get(`${baseURL}/api/me`)).json()) as { role: string; name: string; admin?: boolean };
    expect(me).toMatchObject({ role: "traveler", name: first });
    expect(me.admin).toBeFalsy();

    // The owner's People page now lists them under Travelers, and the invitation is no longer waiting.
    await page.reload();
    const travelers = page.getByRole("region", { name: "Travelers" });
    await slow(travelers.getByText(first, { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Invitations sent" }).getByText(email)).toHaveCount(0);

    // The invitee's portal (a cookie is per address on this machine: sign in there with the same two calls the sign-in page makes).
    const headers = { origin: portal };
    const again = await mailCount(invitee.request, baseURL!, email);
    expect((await invitee.request.post(`${portal}/api/auth/email-otp/send-verification-otp`, { data: { email, type: "sign-in" }, headers })).status()).toBe(200);
    expect((await invitee.request.post(`${portal}/api/auth/sign-in/email-otp`, { data: { email, otp: await emailedCode(invitee.request, baseURL!, email, again) }, headers })).status()).toBe(200);
    await p.goto(portal);
    await slow(p.getByRole("heading", { name: "Your trips", level: 1 })).toBeVisible();
    // Their one trip, as a traveler, under My trips: first as the next trip while it is ahead.
    const shared = p.getByRole("main");
    await slow(shared.locator(`a[href="${tripUrl}"]`)).toContainText("Traveler");
    await expect(p.getByRole("tablist")).toHaveCount(0); // a traveler's trips are their own; nothing to switch to
    await expect(p.getByRole("link", { name: "New trip" })).toHaveCount(0); // no trips.create grant
    await p.getByRole("button", { name: /Account/ }).click();
    await expect(p.getByRole("group", { name: "Account" }).getByText(email)).toBeVisible();
    await expect(p.getByRole("link", { name: "Admin" })).toHaveCount(0);

    // The admin page: absent for them (the page says so, and the API refuses), reachable for the platform admin.
    expect((await invitee.request.get(`${portal}/api/admin/accounts`)).status()).toBe(403);
    expect((await invitee.request.get(`${portal}/api/admin/trips`)).status()).toBe(403);
    await p.goto(`${portal}/admin`);
    await expect(p.getByText("Only a platform admin can do that.")).toBeVisible();

    await page.goto(`${portal}/admin`);
    await slow(page.getByRole("heading", { name: "Admin", level: 1 })).toBeVisible();
    // Admin is a section now (roadmap U.5): accounts are on its People page, trips on its Trips page.
    await page.goto(`${portal}/admin/people`);
    await slow(page.getByRole("main").getByText(email)).toBeVisible();
    await page.goto(`${portal}/admin/trips`);
    await slow(page.getByRole("main").getByText("127.0.0.1").first()).toBeVisible();
  } finally {
    await invitee.close();
  }

  // Tidy: the owner removes the traveler (a later run on the same server starts clean).
  await page.goto(tripUrl + "people");
  const row = page.getByRole("region", { name: "Travelers" }).getByRole("listitem").filter({ hasText: first });
  await slow(row).toBeVisible();
  await row.getByRole("button", { name: `Remove ${first}` }).click();
  await row.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("region", { name: "Travelers" }).getByText(first, { exact: true })).toHaveCount(0);
});

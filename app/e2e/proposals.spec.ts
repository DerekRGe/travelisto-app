import { expect, test } from "@playwright/test";
import { NEUTRAL_THEME } from "../src/shared/theme-presets";

/**
 * Proposals (post-trip C2): every card says in one sentence when it goes into the plan and on what condition, so nobody waits on the last person
 * to open the app. The proposal is added to the plan file in the browser, so the test doesn't depend on which real
 * proposals are still open; its id is new, so the worker has no answers or outcome for it.
 */
// The phone is in the trip's zone, as on the trip: times read in trip time.
test.use({ timezoneId: "Pacific/Apia" });
// In order, one worker per project: with the config's fullyParallel, each test here would be its own browser loading a cold dev
// server at once (four at a time), and the first page was still blank when its first check gave up.
test.describe.configure({ mode: "default" });

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "casey@example.com", url: baseURL! }]);
});

// The rule itself (a proposal passes 48 hours after it went up when more approve than ask for changes, and what each group rule does) is the server's, and
// worker/proposals.test.ts holds it ("records a pass at 48 hours", "majority rule: ..."). This journey is not `@core` because it adds the change set in the
// browser (the route below); it checks only that the card says the rule the server gives, and how the sentence changes as the close comes near.
test("a proposal card states its rule: it passes 48 hours after it went up if more of us approve than ask for changes", async ({ page }) => {
  const me = await (await page.context().request.get("/api/me")).json();
  expect(me.group_rules.proposal_rule, "the sentence below is the majority rule's").toBe("majority");
  const id =`e2e-${test.info().project.name}-${Date.now()}`;
  const title = `Swap the tea house for the night market ${id}`;
  await page.clock.setFixedTime(new Date("2026-12-07T23:00:00Z")); // 12:00 on the trip's clock
  await page.route("**/content/content.json", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.changesets.push({ id, date: "2026-12-08", title, published: "2026-12-07T21:00:00Z", affects: [], backlog_ids: [], html: "<p>Both are in Sintra.</p>" });
    await route.fulfill({ response: res, json: body });
  });
  await page.goto("/approvals");
  const card = page.getByRole("article").filter({ hasText: title }).or(page.getByRole("listitem").filter({ hasText: title })).first();
  await expect(card).toBeVisible();
  // Published Tuesday 10:00, so it can go into the plan Thursday 10:00 if more of us approve than ask for changes. One plain sentence,
  // first on the card; more than a day out it gives the date only (a clock time appears inside the last 24 hours).
  await expect(card.getByText("If more of you approve than ask for changes by Thu 10 Dec, this goes into the draft. If nobody has answered, it waits.", { exact: true })).toBeVisible();
  await expect(card.getByText(/of 3 approved/)).toHaveCount(0);
  await page.clock.setFixedTime(new Date("2026-12-09T17:00:00Z")); // Thursday 06:00 on the trip's clock: 4 hours left
  await page.reload();
  await expect(card.getByText("If more of you approve than ask for changes by 10 am today, this goes into the draft. If nobody has answered, it waits.", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: /Approve/ })).toBeVisible();
  await expect(card.getByRole("button", { name: /Ask for changes/ })).toBeVisible();
});

test("a big change waits for the owner: travelers see it read-only, the owner opens its suggested look in the picker (roadmap 5.8)", async ({ page, baseURL }) => {
  const id = `e2e-owner-${test.info().project.name}-${Date.now()}`;
  const title = `A new look for the trip ${id}`;
  await page.clock.setFixedTime(new Date("2026-12-07T23:00:00Z"));
  await page.route("**/content/content.json", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const look = { ...NEUTRAL_THEME, light: { ...NEUTRAL_THEME.light, accent: "#7a2e8c" } };
    body.changesets.push({ id, date: "2026-12-08", title, published: "2026-12-07T21:00:00Z", affects: [], backlog_ids: [], decider: "owner", look, html: "<p>Plum for the evenings.</p>" });
    await route.fulfill({ response: res, json: body });
  });
  // Casey (a traveler): read-only, waiting for the owner.
  await page.goto("/approvals");
  let card = page.getByRole("article").filter({ hasText: title });
  await expect(card.getByText("Waiting for the owner")).toBeVisible();
  await expect(card.getByRole("button", { name: /Approve/ })).toHaveCount(0);
  await expect(card.getByRole("link", { name: "Open in the picker" })).toHaveCount(0);
  // Alex (the owner): first on the page, with the decision and the look.
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
  await page.goto("/approvals");
  await expect(page.getByText("For you to decide", { exact: true })).toBeVisible();
  card = page.getByRole("article").filter({ hasText: title });
  await expect(card.getByRole("button", { name: "Use this look and approve" })).toBeVisible();
  await expect(card.getByRole("button", { name: /Ask for changes/ })).toBeVisible();
  await card.getByRole("link", { name: "Open in the picker" }).click();
  await expect(page).toHaveURL(new RegExp(`/look\\?suggestion=${id}$`));
  await expect(page.getByRole("radio", { name: /Suggested look/ })).toBeChecked();
  await expect(page.getByRole("button", { name: "Save the look" })).toBeEnabled();
});

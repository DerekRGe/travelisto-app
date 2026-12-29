import { expect, test } from "@playwright/test";
import { joinByInvitation } from "./sign-in";

/**
 * Family can answer a post (post-trip F1): a reaction and a short reply that the travelers see. Reacting to a post is
 * the only new thing family can do; money, reactions to options and proposals stay out of reach.
 */
const as = (who: string) => ({ headers: { "x-dev-user": who } });
const BLAIR = "blair@example.com";
const CASEY = "casey@example.com";

test("a family member reacts to a post and replies; the travelers see both; still no money, reactions to options or proposals", async ({ page, baseURL }) => {
  test.setTimeout(90_000); // a real sign-in, as in family.spec.ts
  const stamp = `${test.info().project.name}-${Date.now()}`;
  const email = `aunt-${stamp}@example.com`;
  const postId = `post-${stamp}`;
  const reply = `So jealous! ${stamp}`;
  // A display name is unique on a trip (pending invitations count) and both projects run at once: each adds its own relative.
  const rosa = test.info().project.name === "mobile" ? "Rosa" : "Rosita";

  // Blair adds Aunt Rosa, Casey approves her; Blair posts for family.
  const added = await page.request.post(`${baseURL}/api/family`, { ...as(BLAIR), data: { email, name: rosa } });
  expect(added.status()).toBeLessThan(300);
  const member = await added.json();
  try {
    expect(member.status === "active" ? 200 : (await page.request.post(`${baseURL}/api/family/${member.id}/approve`, as(CASEY))).status()).toBe(200);
    expect((await page.request.post(`${baseURL}/api/journal`, { ...as(BLAIR), data: { id: postId, trip_date: "2027-02-11", body: `Dumplings again ${stamp}`, travelers_only: false } })).status()).toBeLessThan(300);

    // Approved, Rosa is invited by email: she signs in with the emailed code and accepts, as in family.spec.ts.
    await joinByInvitation(page, baseURL!, email);
    await page.goto("/journal");
    const post = page.getByRole("article").filter({ hasText: `Dumplings again ${stamp}` });
    // The first page after a real sign-in, on a dev server that may not have compiled it yet: the wait family.spec.ts gives the same step.
    await expect(post).toBeVisible({ timeout: 20_000 });
    // No money anywhere on the journal, and nothing to compose: family read and respond.
    await expect(page.getByRole("button", { name: "New journal post" })).toHaveCount(0);

    const love = post.getByRole("group", { name: "Reactions" }).getByRole("button", { name: /^Love/ });
    await love.click();
    await expect(love).toHaveAttribute("aria-pressed", "true");
    // The reply box opens from Reply, so a post isn't a form until someone wants to answer.
    await expect(post.getByRole("textbox", { name: "Write a reply" })).toHaveCount(0);
    await post.getByRole("button", { name: /^Reply to / }).click();
    await post.getByRole("textbox", { name: "Write a reply" }).fill(reply);
    await post.getByRole("button", { name: "Send" }).click();
    await expect(post.getByRole("list", { name: "Replies" })).toContainText(reply);
    // The reply shows at once; the box closes only once the server has it.
    await expect(post.getByRole("textbox", { name: "Write a reply" })).toHaveCount(0);

    // The travelers see them.
    type Seen = { id: string; reactions: { key: string; by: string[] }[]; replies: { author: string; body: string }[] };
    const forBlair = (await (await page.request.get(`${baseURL}/api/journal`, as(BLAIR))).json()) as { posts: Seen[] };
    const seen = forBlair.posts.find((e) => e.id === postId)!;
    expect(seen.reactions).toContainEqual(expect.objectContaining({ key: "heart", by: [rosa] }));
    expect(seen.replies).toContainEqual(expect.objectContaining({ author: rosa, body: reply }));

    // Still nothing else: no costs, no reactions to options, no proposals.
    await expect(page.locator("main")).not.toContainText(/NZ\$|A\$|US\$/);
    for (const path of ["/budget", "/approvals", "/backlog"]) {
      await page.goto(path);
      await expect(page.getByText("Just for the travelers")).toBeVisible();
    }
    for (const path of ["/api/state", "/api/plan/private"]) expect((await page.request.get(`${baseURL}${path}`)).status(), path).toBe(403);
    expect((await page.request.put(`${baseURL}/api/votes/lx-casa-rio`, { data: { value: 1 } })).status()).toBe(403);
  } finally {
    await page.request.delete(`${baseURL}/api/journal/${postId}`, as(BLAIR));
    await page.request.delete(`${baseURL}/api/family/${member.id}`, as(BLAIR));
  }
});

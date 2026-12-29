import { expect, test } from "@playwright/test";

/**
 * People → Followers: every row keeps its controls inside the card, at the right edge, under a readable block of text. An owner sees the
 * role picker and three buttons on each row: share, edit and remove on a follower they added; share, rename and remove on one somebody
 * else added (an owner renames anyone since 2026-12: MemberList.tsx `canRename`). It began as the Family page's "icons line up" check.
 */
const at = "2027-01-24T19:00:00.000Z";
const member = (id: string, name: string, email: string, added_by: string) => ({ id, name, email, status: "active", added_by, approved_by: added_by === "Alex" ? "Blair" : "Alex", approved_at: at, created_at: at, updated_at: at });

test("follower rows line up the same way, whoever added the follower", { tag: "@layout" }, async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
  await page.route("**/api/family", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({
      json: {
        members: [member("m1", "Grandmother Guadalupe", "guadalupe.long.address@example.com", "Alex"), member("m2", "Tía Carmen", "carmen@example.com", "Blair")],
        events: [],
        cap: 12,
        access: { connected: true },
      },
    });
  });
  await page.route("**/api/trip/members", async (route) => {
    const mk = (name: string, role: string, email: string, added_by: string | null) => ({ user_id: `u-${name}`, name, role, added_by, email });
    await route.fulfill({
      json: { members: [mk("Alex", "owner", "alex@example.com", null), mk("Grandmother Guadalupe", "follower", "guadalupe.long.address@example.com", "Alex"), mk("Tía Carmen", "follower", "carmen@example.com", "Blair")] },
    });
  });
  await page.goto("/people");
  const rows = page.getByRole("region", { name: "Followers" }).getByRole("listitem");
  await expect(rows).toHaveCount(2);
  const counts: number[] = [];
  for (const row of await rows.all()) {
    const buttons = row.getByRole("button");
    counts.push(await buttons.count());
    const text = (await row.locator("> span").first().boundingBox())!;
    const card = (await row.boundingBox())!;
    await expect(buttons.first()).toBeVisible();
    for (const b of await buttons.all()) {
      const box = (await b.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
    }
    const last = (await buttons.last().boundingBox())!;
    expect(card.x + card.width - (last.x + last.width)).toBeLessThan(24);
    // The text keeps a readable width: the address wraps as words, not one letter per line.
    expect(text.width).toBeGreaterThan(200);
  }
  expect(counts).toEqual([3, 3]);
  await expect(rows.nth(0).getByRole("button", { name: /^Edit / })).toBeVisible();
  await expect(rows.nth(1).getByRole("button", { name: /^Change the name of / })).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/people-${test.info().project.name}.png`, fullPage: true });
});

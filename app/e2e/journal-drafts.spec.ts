import { expect, type Page, test } from "@playwright/test";

/** A real one-pixel-ish PNG: the phone shrinks photos through the browser, so it has to decode. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGNgYGD4z8DAwMAAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
const image = { name: "duck.png", mimeType: "image/png", buffer: PNG };

/** What's saved of the composition right now: its first photo's caption, "" with none, or null when there's no draft. */
const savedDraft = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string | null>((resolve, reject) => {
        const open = indexedDB.open("fx27-journal");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction("compositions").objectStore("compositions").getAll();
          all.onsuccess = () => {
            open.result.close();
            resolve(all.result.length ? (all.result[0].photos[0]?.caption ?? "") : null);
          };
        };
      }),
  );

/** The journeys here run on the phone only: a post starts from the Add button's Photo. The laptop's own way in is the last test. */
const openEntry = async (page: Page) => {
  await page.getByRole("button", { name: "Add to the trip" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Photo/ }).click();
};

test.describe("journal composer", () => {
  test("an unfinished post comes back after a reload, and Discard really clears it", async ({ page }) => {
    const body = `Half a thought ${Date.now()}`;
    await page.goto("/journal");
    await openEntry(page);
    await page.getByLabel("What happened?").fill(body);
    await page.getByLabel("Add photos").setInputFiles(image);
    await expect(page.getByLabel("Describe duck.png (optional)")).toBeVisible();
    expect(await page.getByLabel("Describe duck.png (optional)").evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    await page.getByLabel("Describe duck.png (optional)").fill("A very good duck");
    await expect.poll(() => savedDraft(page)).toBe("A very good duck");

    await page.reload();
    await page.getByRole("button", { name: "Continue your post" }).click();
    await expect(page.getByLabel("What happened?")).toHaveValue(body);
    await expect(page.getByText("Picked up where you left off.")).toBeVisible();
    await expect(page.getByLabel("Describe duck.png (optional)")).toHaveValue("A very good duck");

    await page.getByRole("button", { name: "Discard draft" }).click();
    await page.getByRole("button", { name: "Discard draft" }).click();
    await expect(page.getByLabel("What happened?")).toHaveValue("");
    await expect(page.getByLabel("What happened?")).toBeFocused();
    await expect.poll(() => savedDraft(page)).toBeNull();
    await page.reload();
    await expect(page.getByRole("button", { name: "Continue your post" })).toHaveCount(0);
    await openEntry(page);
    await expect(page.getByLabel("What happened?")).toHaveValue("");
    await expect(page.getByText("Picked up where you left off.")).toHaveCount(0);
  });

  test("a posted photo opens full size with its description, and focus comes back", async ({ page }) => {
    const body = `Photo post ${Date.now()}`;
    await page.goto("/journal");
    await openEntry(page);
    await page.getByLabel("What happened?").fill(body);
    await page.getByLabel("Add photos").setInputFiles(image);
    await page.getByLabel("Describe duck.png (optional)").fill("Duck on a plate");
    await page.getByRole("button", { name: "Post", exact: true }).click();

    const post = page.locator("article").filter({ hasText: body });
    await expect(post).toBeVisible();
    const open = post.getByRole("button", { name: /View full size: Duck on a plate/ });
    await expect(open).toBeVisible();
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Photo 1 of 1" });
    await expect(dialog.getByRole("img", { name: "Duck on a plate" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();

    // The draft went with the post.
    await page.reload();
    await expect(page.getByRole("button", { name: "Continue your post" })).toHaveCount(0);
    const again = page.locator("article").filter({ hasText: body });
    await again.getByRole("button", { name: "Delete post" }).click();
    await again.getByRole("button", { name: "Delete post" }).click();
    await expect(again).toHaveCount(0);
  });

  test("a post that fails while online says why and sends itself when the server is back", async ({ page }) => {
    const body = `Retry post ${Date.now()}`;
    let fail = true;
    await page.route("**/api/journal", (route) => (route.request().method() === "POST" && fail ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "down" }) }) : route.continue()));
    await page.goto("/journal");
    await openEntry(page);
    await page.getByLabel("What happened?").fill(body);
    await page.getByRole("button", { name: "Post", exact: true }).click();
    await expect(page.getByText("The server had a problem. Trying again soon.")).toBeVisible();
    await expect(page.locator("article").getByText(body)).toHaveCount(0);

    fail = false;
    await page.getByRole("button", { name: "Try now" }).click();
    const post = page.locator("article").filter({ hasText: body });
    await expect(post).toBeVisible();
    await expect(page.getByText("The server had a problem.")).toHaveCount(0);
    await post.getByRole("button", { name: "Delete post" }).click();
    await post.getByRole("button", { name: "Delete post" }).click();
  });

  test("a refused post explains itself and can go back into the composer", async ({ page }) => {
    const body = `Refused post ${Date.now()}`;
    await page.route("**/api/journal", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "bad" }) }) : route.continue()));
    await page.goto("/journal");
    await openEntry(page);
    await page.getByLabel("What happened?").fill(body);
    await page.getByRole("button", { name: "Post", exact: true }).click();
    await expect(page.getByText("This post couldn't be sent")).toBeVisible();
    await expect(page.getByText("Something in this post wasn't accepted.")).toBeVisible();
    await page.getByRole("button", { name: "Edit" }).click();
    await expect(page.getByLabel("What happened?")).toHaveValue(body);
    await expect(page.getByText("This post couldn't be sent")).toHaveCount(0);
    await page.getByRole("button", { name: "Discard draft" }).click();
    await page.getByRole("button", { name: "Discard draft" }).click();
  });

  test("a new post from someone else appears without navigating", async ({ page, browser, baseURL }) => {
    const body = `Other traveler ${Date.now()}`;
    await page.goto("/journal");
    await expect(page.getByRole("heading", { name: "Journal", level: 1 })).toBeVisible();
    await expect(page.locator("article").getByText(body)).toHaveCount(0);

    const other = await (await browser.newContext({ baseURL })).newPage();
    await other.goto("/journal");
    await openEntry(other);
    await other.getByLabel("What happened?").fill(body);
    await other.getByRole("button", { name: "Post", exact: true }).click();
    await expect(other.locator("article").getByText(body)).toBeVisible();
    await other.close();

    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const post = page.locator("article").filter({ hasText: body });
    await expect(post).toBeVisible();
    await post.getByRole("button", { name: "Delete post" }).click();
    await post.getByRole("button", { name: "Delete post" }).click();
  });
});

/**
 * What only a laptop has (no floating Add button there): the page's own "+ Post", which is "Write the first post" until there is a post
 * (roadmap D.12), and Escape to leave a full-size photo with focus back on the photo.
 */
test("on a laptop, the page's own button starts a post, and Escape leaves a full-size photo with focus back on it", { tag: "@laptop" }, async ({ page }) => {
  const body = `Laptop post ${Date.now()}`;
  await page.goto("/journal");
  await page.getByRole("button", { name: /^(New journal post|Write the first post)$/ }).click();
  const sheet = page.getByRole("dialog", { name: "New journal post" });
  await sheet.getByLabel("What happened?").fill(body);
  await sheet.getByLabel("Add photos").setInputFiles(image);
  await sheet.getByLabel("Describe duck.png (optional)").fill("Duck on a plate");
  await sheet.getByRole("button", { name: "Post", exact: true }).click();
  const post = page.locator("article").filter({ hasText: body });
  try {
    const open = post.getByRole("button", { name: /View full size: Duck on a plate/ });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Photo 1 of 1" });
    await expect(dialog.getByRole("img", { name: "Duck on a plate" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
  } finally {
    await post.getByRole("button", { name: "Delete post" }).click();
    await post.getByRole("button", { name: "Delete post" }).click();
    await expect(post).toHaveCount(0);
  }
});

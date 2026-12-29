import { expect, test, type Page } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";

/** The item detail sheet: cards open it (no inline expansion), the #hash tracks it, Back closes it. */

const sheet = (page: Page) => page.locator("dialog[open]");

/** A real pointer click on the card's centre (a scripted .click() can hide dialog races). */
async function tapCard(page: Page, id: string) {
  const card = page.locator(`article[id="${id}"] button`).first();
  // Centred in the viewport, as a person scrolls to it: at the bottom edge the floating Add button sits over it.
  await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = await card.boundingBox();
  if (!box) throw new Error(`no card ${id}`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test("tapping a card opens its sheet; Back closes it", { tag: "@core" }, async ({ page }) => {
  await page.goto("/food");
  const first = page.locator("main article").first();
  await expect(first).toBeVisible();
  const id = await first.getAttribute("id");
  const name = (await first.locator("h3 button > span > span").first().locator("span").first().textContent())?.trim();
  const before = (await first.boundingBox())!.height;
  await tapCard(page, id!);
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page).getByRole("heading", { level: 2 })).toHaveText(name!);
  await expect(page).toHaveURL(new RegExp(`#${id}$`));
  // The card itself didn't grow: nothing expands inline any more.
  expect((await first.boundingBox())!.height).toBeCloseTo(before, 0);

  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/#/);
});

test("next / previous step through the visible list", async ({ page }) => {
  await page.goto("/experiences");
  const first = page.locator("main article").first();
  await expect(first).toBeVisible();
  const id = (await first.getAttribute("id"))!;
  await tapCard(page, id);
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page).getByRole("button", { name: "Previous" })).toBeDisabled();
  await sheet(page).getByRole("button", { name: "Next", exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp(`#${id}$`));
  await expect(page).toHaveURL(/#.+$/);
  await sheet(page).getByRole("button", { name: "Previous" }).click();
  await expect(page).toHaveURL(new RegExp(`#${id}$`));
  // Stepping replaces the entry, so one Back still closes the sheet.
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
});

test("a deep link opens the sheet, and opens Other options around its card", async ({ page }) => {
  // An option in a city where something is chosen sits under "Other options"; an old link's ?lane= is dropped.
  await page.goto("/food?lane=chosen#si-village-bakery");
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page).getByRole("heading", { level: 2 })).toContainText(/Padaria da Vila/i);
  await expect(page).not.toHaveURL(/lane=/);
  await expect(page).toHaveURL(/#si-village-bakery$/);
  // "Opens Other options around its card" is what a person sees: the disclosure is open and the card is on screen, not merely in the DOM.
  const card = page.locator('article[id="si-village-bakery"]');
  const other = page.locator("main details").filter({ has: card });
  await expect(other).toHaveJSProperty("open", true);
  await expect(other.locator("> summary")).toContainText("Other options");
  await expect(card).toBeVisible();
  await expect(card).toBeInViewport(); // it is scrolled to once the list has rendered, so this waits for that

  // Esc closes it and drops the hash.
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/#/);
});

test("a hotel deep link opens its sheet", async ({ page }) => {
  await page.goto("/hotels#lx-casa-rio");
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page).getByRole("heading", { level: 2 })).toContainText(/Casa Rio Alfama/);
  // Places named in a local script show that name in the sheet, never on the card faces.
  if (readTripSettings().localScript) {
    await expect(sheet(page).getByRole("region", { name: /^Show in / })).toBeVisible();
    const faces = await page.locator("main article h3").allTextContents();
    expect(faces.join(" ")).not.toMatch(/[\u3400-\u9fff]/);
  } else {
    // No local script: the box shows the English name and the address, each to copy, and opens full screen.
    const box = sheet(page).getByRole("region", { name: "Name and address" });
    await expect(box.getByRole("button", { name: /^Copy name Casa Rio Alfama/ })).toBeVisible();
    await expect(box.getByRole("button", { name: /^Copy address Rua dos Remédios/ })).toBeVisible();
    await expect(box.locator("[lang]")).toHaveCount(0);
    await box.getByRole("button", { name: "Full screen" }).click();
    const card = page.getByRole("dialog", { name: /Casa Rio Alfama/ }).last();
    await expect(card.getByText("Rua dos Remédios, Alfama, Lisboa")).toBeVisible();
    await card.getByRole("button", { name: "Close" }).click();
    await expect(sheet(page).getByRole("region", { name: "Name and address" })).toBeVisible();
  }
});

test("the sheet shows where an idea came from, and links to the idea, without opening More", async ({ page }) => {
  await page.goto("/experiences#lx-tile-museum");
  await expect(sheet(page)).toBeVisible();
  const source = sheet(page).getByTestId("source-line");
  await expect(source).toContainText("Blair");
  await expect(source.getByRole("link", { name: "See in Ideas" })).toBeVisible();
});

test("Send feedback opens from an item sheet with that sheet's page and item filled in, and shows what will be sent (roadmap U.7)", { tag: "@core" }, async ({ page }) => {
  await page.goto("/hotels#lx-casa-rio");
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press("Alt+Shift+F");
  const form = page.getByRole("dialog", { name: "Report a problem or suggest an improvement" });
  await expect(form).toBeVisible();
  const sent = form.getByTestId("feedback-sent");
  await expect(sent).toContainText("/hotels");
  await expect(sent).toContainText("Hotels");
  await expect(sent).toContainText("lx-casa-rio");
  await expect(sent).toContainText("A trip");
  expect(await sent.innerText()).not.toMatch(/@/);
  // The words are asked for first; the error sits by the field.
  await form.getByRole("button", { name: "Send", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("Write a few words");
  await form.getByLabel("What happened?").fill("The sheet covers the map");
  const evidence = process.env.EVIDENCE_DIR;
  await sent.scrollIntoViewIfNeeded(); // the list of what will be sent is the part to show
  if (evidence) await form.screenshot({ path: `${evidence}/feedback-form.png` });
  await form.getByRole("button", { name: "Send", exact: true }).click();
  const thanks = page.getByRole("dialog", { name: "Thank you" }); // the form's title changes once it is sent
  await expect(thanks).toContainText("We got it");
  await thanks.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(thanks).toBeHidden();
  await expect(sheet(page).first()).toBeVisible(); // the sheet underneath is as it was
});

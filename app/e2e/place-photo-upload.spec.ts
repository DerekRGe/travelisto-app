import sharp from "sharp";
import { expect, test } from "@playwright/test";

/**
 * A traveler adds a photo they took of a place from its sheet (roadmap O.9): the phone makes the sizes (a real canvas, which only a
 * browser has), sends them, and the sheet shows it at once, credited to them. Who may and what is stored are Worker and unit tests
 * (worker/place-photos.test.ts, src/components/PlacePhoto.test.tsx).
 */
const ITEM = "si-village-bakery"; // a place with no photo in the browser tests' plan (e2e/prepare.ts)

test("a traveler adds their own photo of a place from its sheet, and sees it there at once", async ({ page }) => {
  const picture = await sharp({ create: { width: 240, height: 160, channels: 3, background: { r: 200, g: 120, b: 40 } } }).png().toBuffer();
  try {
    await page.goto(`/food#${ITEM}`);
    const sheet = page.locator("dialog[open]");
    await expect(sheet.getByRole("heading", { level: 2 })).toContainText(/Padaria da Vila/i);
    await sheet.getByRole("button", { name: "Request a photo" }).click();
    const dialog = page.getByRole("dialog", { name: "Request a photo" });
    await dialog.getByLabel("Add your own photo").setInputFiles({ name: "bakery.png", mimeType: "image/png", buffer: picture });
    await expect(page.getByText("Photo added")).toBeVisible();
    await expect(dialog).toBeHidden();
    // The sheet now shows the photo, from the trip's own storage, credited to the person who added it.
    const photo = sheet.getByRole("button", { name: /^Photo of .*: credit and options$/ });
    await expect(photo).toBeVisible();
    await expect(photo.locator("img")).toHaveAttribute("src", /^\/api\/img\/[0-9a-f]{12}-[mf]\.webp$/);
    await expect(sheet.getByText(/^Photo: \S/)).toBeVisible();
  } finally {
    // The draft goes back to how the run found it: this place had no photo.
    await page.request.delete(`/api/plan/images/${ITEM}`);
  }
});

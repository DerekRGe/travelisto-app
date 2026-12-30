import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { test, expect } from "@playwright/test";
import { cutOffByLeaving } from "./cut-off";

test("an owner uploads artwork, saves reusable looks and uses new fonts", async ({ page }, info) => {
  test.setTimeout(90_000);
  const artwork = process.env.LOOK_ARTWORK_DIR;
  const fallback = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
  const mask = (name: string) => artwork ? readFileSync(join(artwork, name)) : fallback;
  const before = await page.request.get("/api/trip/theme");
  const original = (await before.json()).theme;
  const errors: string[] = [];
  // A request cut off by this journey's own leaving is not a fault of the page (e2e/cut-off.ts). A fault this journey is here for (a
  // blocked style or image) is a policy violation, which is counted separately below.
  page.on("pageerror", (e) => {
    if (!cutOffByLeaving(e.message)) errors.push(e.message);
  });
  await page.addInitScript(() => {
    (window as unknown as { violations: string[] }).violations = [];
    document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { violations: string[] }).violations.push(`${e.violatedDirective}: ${e.blockedURI}`));
  });
  await page.route(/.*/, async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    return route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": "style-src-attr 'none'; script-src-attr 'none'; img-src 'self' data: blob:" } });
  });
  try {
    await page.goto("/look");
    await page.getByRole("button", { name: "Change colours and fonts" }).click();
    await page.getByLabel(/^Headings/).selectOption("bricolage");
    await page.getByLabel(/^Body text/).selectOption("hanken");
    for (const [label, filename] of [["Upload a backdrop", "backdrop.png"], ["Upload a drawing", "drawing.png"]]) {
      const response = page.waitForResponse((r) => r.url().endsWith("/api/portal/look-images") && r.request().method() === "POST");
      await page.getByLabel(label, { exact: true }).setInputFiles({ name: filename, mimeType: "image/png", buffer: mask(filename) });
      expect((await response).status()).toBe(201);
      await expect(page.getByText("Uploading artwork…")).toHaveCount(0);
    }
    const preview = page.getByTestId("look-preview");
    await expect(preview.locator(".font-display").first()).toHaveCSS("font-family", /Bricolage Grotesque Variable/);
    await expect(preview).toHaveCSS("font-family", /Hanken Grotesk Variable/);
    await expect(preview.locator("mask image")).toHaveAttribute("href", /\/api\/portal\/look-images\/[a-f0-9]{64}\.png$/);
    // A raster is an alpha mask: it inherits the current theme colour, including a colour changed in the picker.
    await page.locator('input[type="color"][data-role="ink"]').fill("#202040");
    const drawing = preview.locator('svg[viewBox="0 0 160 72"]');
    await expect(drawing.locator("rect")).toHaveCSS("fill", "rgb(32, 32, 64)");
    // This project is a phone: the preview folds its drawing away below laptop width so it stays short above the editor's controls
    // (LookPreview's `fold`, `max-lg:hidden`; roadmap D.13, DESIGN.md "Long forms"). It is in the page and takes no room, so it has no box.
    await expect(drawing).toBeHidden();
    expect(await drawing.boundingBox()).toBeNull();
    if (artwork) {
      const backdrop = await sharp(mask("backdrop.png")).metadata();
      const drawing = await sharp(mask("drawing.png")).metadata();
      const density = await page.evaluate(() => devicePixelRatio);
      expect(backdrop.width!).toBeGreaterThanOrEqual(320 * density);
      expect(drawing.width!).toBeGreaterThanOrEqual(320 * density);
    }
    const name = `Woodland ${info.project.name} ${Date.now().toString(36)}`;
    await page.getByLabel(/^Name for the look/).fill(name);
    const galleryResponse = page.waitForResponse((r) => r.url().endsWith("/api/portal/themes") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Save to the gallery", exact: true }).click();
    const saved = await galleryResponse;
    expect(saved.status()).toBe(201);
    const look = (await saved.json()).theme;
    expect(look.art.backdrop.image).toMatch(/^[a-f0-9]{64}$/);
    expect(look.art.hero.image).toMatch(/^[a-f0-9]{64}$/);
    await page.getByRole("button", { name: "Save the look", exact: true }).click();
    await expect(page.getByTestId("look-save-bar").getByText("Look saved. Everyone sees it the next time they open the trip.")).toBeVisible();
    await page.reload();
    await expect(page.locator("body")).toHaveCSS("font-family", /Hanken Grotesk Variable/);
    const persisted = (await (await page.request.get("/api/trip/theme")).json()).theme;
    expect(persisted.art).toEqual(look.art);
    // Home shows the drawing on a trip day only, small, beside the heading of its route strip (roadmap R.10).
    await page.clock.setFixedTime(new Date("2027-02-11T22:00:00Z"));
    await page.goto("/");
    const homeArt = page.getByRole("region", { name: "The route" }).locator('svg[viewBox="0 0 160 72"]');
    await expect(homeArt).toBeVisible();
    const homeBox = (await homeArt.boundingBox())!;
    expect(homeBox.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(homeBox.width / homeBox.height).toBeCloseTo(160 / 72, 1);
    const artColour = await homeArt.evaluate((el) => getComputedStyle(el).color);
    await expect(homeArt.locator("rect")).toHaveCSS("fill", artColour);
    if (process.env.EVIDENCE_DIR) {
      mkdirSync(process.env.EVIDENCE_DIR, { recursive: true });
      await page.screenshot({ path: join(process.env.EVIDENCE_DIR, `look-images-${info.project.name}-home.png`), fullPage: true });
    }
    await page.goto("/look");
    await page.getByRole("button", { name: "Change colours and fonts" }).click();
    for (const mode of ["Light", "Dark"]) {
      await page.getByRole("group", { name: "Show in" }).getByRole("button", { name: mode, exact: true }).click();
      if (process.env.EVIDENCE_DIR) {
        mkdirSync(process.env.EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: join(process.env.EVIDENCE_DIR, `look-images-${info.project.name}-${mode.toLowerCase()}.png`), fullPage: true });
      }
    }
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual([]);
  } finally {
    expect((await page.request.put("/api/trip/theme", { data: { theme: original } })).ok()).toBe(true);
  }
});

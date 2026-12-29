import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { cutOffByLeaving } from "./cut-off";
import { themeVars } from "../src/shared/theme";
import { editColour, setFont } from "../src/shared/theme-edit";
import { GALLERY } from "../src/shared/theme-presets";

/**
 * The theme picker's journey (roadmap 4.2, done-when): in the new-trip form a person picks a gallery look, changes the accent colour and
 * a font and sees the preview change (the preview's own computed styles), tries a colour that is too hard to read and is stopped, saves
 * the look to the gallery, creates the trip, and the trip's real Home is in the chosen accent. Then, as the trip's owner, they change the
 * look inside the trip app and see it after a reload.
 *
 * "Under the real security header": the page's policy forbids `style="..."` markup (`style-src-attr 'none'`); React and this picker set
 * styles through the CSSOM. The dev server sends no page policy, so each page here is given that directive, and the test fails on any
 * `securitypolicyviolation` the browser reports (the nonce'd block and the rest of the header are proved in worker/theme-picker.test.ts
 * and the built-app smoke suite). With EVIDENCE_DIR set, the editor (light and dark) and the gallery cards are screenshotted
 * (docs/evidence/4.2/).
 */
const PORTAL = "portal.localhost";
/** A step of the form by its name, whatever its number ("Step 8 of 10: Look"). */
const step = (name: string) => new RegExp(`^Step \\d+ of \\d+: ${name}$`);
/** The steps between Currencies and Look, which keep their defaults here: the trip's profile (roadmap 5.5) and its links and files (5.6). */
const PROFILE_STEPS = ["Area and budget", "Interests", "Style", "Limits and must-dos", "Links and files"];
const slow = expect.configure({ timeout: 20_000 });

/** `#rrggbb` as the browser prints a computed colour. */
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

/** Give every page the directive that forbids style attributes, and count what the browser refuses. */
async function underTheHeader(page: Page) {
  await page.route(/.*/, async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    // Node fetches the page, and Linux does not answer for a made-up `*.localhost` name as macOS does (the nightly run is on Linux):
    // ask this machine by number and say which host is meant. The cookies go by hand, since they belong to the name. A redirect goes
    // back to the browser, which asks again through here.
    const url = new URL(route.request().url());
    const headers = { ...(await route.request().allHeaders()), host: url.host };
    if (url.hostname.endsWith(".localhost")) url.hostname = "127.0.0.1";
    const res = await route.fetch({ url: url.href, headers, maxRedirects: 0 });
    await route.fulfill({ response: res, headers: { ...res.headers(), "content-security-policy": "style-src-attr 'none'; script-src-attr 'none'" } });
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __violations: string[] };
    w.__violations = [];
    document.addEventListener("securitypolicyviolation", (e) => w.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
}
const violations = (page: Page) => page.evaluate(() => (window as unknown as { __violations?: string[] }).__violations ?? []);

test("a person picks a look, adjusts it with a live preview, and the trip is made in it", { tag: "@core" }, async ({ page, baseURL }, info) => {
  test.setTimeout(240_000);
  const port = new URL(baseURL!).port;
  const portal = `http://${PORTAL}:${port}`;
  const stamp = Date.now().toString(36).slice(-6);
  const proj = info.project.name;
  const name = `Dusk Walk ${proj} ${stamp}`;
  const label = `dusk-walk-${proj}-${stamp}`;
  const tripUrl = `http://${label}.localhost:${port}/`;
  const lookName = `Plum dusk ${proj} ${stamp}`;
  const shots = process.env.EVIDENCE_DIR;
  if (shots) mkdirSync(shots, { recursive: true });
  const shot = async (n: string) => {
    if (shots) await page.screenshot({ path: join(shots, `${proj}-${n}.png`), fullPage: true });
  };
  const errors: string[] = [];
  // This journey leaves pages that may still be loading (the trip Home, the look page, a reload): a request cut off by that is not a
  // fault of the page (e2e/cut-off.ts).
  page.on("pageerror", (e) => {
    if (!cutOffByLeaving(e.message)) errors.push(e.message);
  });
  await underTheHeader(page);

  // The form: the first four steps, with only what they need.
  await page.goto(portal);
  await page.getByRole("link", { name: "New trip" }).click();
  const next = page.getByRole("button", { name: "Next", exact: true });
  await slow(page.getByText(step("The trip"))).toBeVisible();
  await page.getByLabel("Trip name").fill(name);
  await page.getByLabel("Where is it? Country or region").fill("Portugal");
  await next.click();
  await page.getByLabel("First day").fill("2027-05-01");
  await page.getByLabel("Last day").fill("2027-05-10");
  await next.click();
  await next.click(); // nobody to invite yet
  // The address, the last answer the form needs; every step after it starts answered (roadmap D.13).
  await expect(page.getByText(step("Address"))).toBeVisible();
  await page.getByLabel("Address", { exact: true }).fill(label);
  await slow(page.getByText(`Free. The trip will be at ${label}.localhost`)).toBeVisible();
  await next.click();
  // From the currencies, as proposed (roadmap D.3), straight to the review; the profile's steps keep their defaults (roadmap 5.5).
  await expect(page.getByText(step("Currencies"))).toBeVisible();
  await page.getByRole("button", { name: "Skip to the review" }).click();
  await expect(page.getByText(step("Review"))).toBeVisible();
  // Back to the look from the review.
  await page.getByRole("button", { name: "Change: Look" }).click();
  await expect(page.getByText(step("Look"))).toBeVisible();

  // The look: the gallery's cards, each drawn as the real thing in miniature; the editor opens on request.
  const teal = GALLERY[0].theme;
  await page.locator("label", { has: page.getByRole("radio", { name: /Teal and contour lines/ }) }).click(); // the card, as a person taps it (the input is visually hidden, and the step bar may sit over it)
  await expect(page.locator('input[type="color"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Change colours and fonts" }).click();
  const preview = page.getByTestId("look-preview");
  await expect(preview).toBeVisible();
  // The plain default and each gallery look, plus any look an earlier run of this journey saved to the shared gallery (the phone run saves one before the desktop run).
  await expect.poll(() => page.getByTestId("look-card-preview").count()).toBeGreaterThanOrEqual(GALLERY.length + 1);
  const tealVars = themeVars(teal, "light", true);
  await expect(preview.locator(".btn-primary")).toHaveCSS("background-color", rgb(tealVars["accent-fill"]));
  await expect(preview.locator(".font-display").first()).toHaveCSS("font-family", /Fraunces Variable/);
  await shot("1-gallery-light");

  // Change the accent colour: the preview follows, and it is the colour the Worker would send (the same function makes both).
  const mine = editColour(teal, "accent", "#a02060");
  await page.locator('input[type="color"][data-role="accent"]').fill("#a02060");
  const mineVars = themeVars(mine, "light", true);
  await expect(preview.locator(".btn-primary")).toHaveCSS("background-color", rgb(mineVars["accent-fill"]));
  expect(await preview.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--accent"))).toBe("#a02060");
  await expect(page.getByTestId("contrast-ok")).toBeVisible();

  // A font from the allowed list: the headings in the preview change face.
  await page.getByLabel(/^Headings/).selectOption("lora");
  await expect(preview.locator(".font-display").first()).toHaveCSS("font-family", /Lora Variable/);
  await page.getByLabel(/Seal letters/).fill("dw1");
  await expect(page.getByLabel(/Seal letters/)).toHaveValue("DW");
  await expect(preview.locator("svg text").first()).toHaveText("DW");

  // Dark: the same look, as it will be in the dark theme.
  await page.getByRole("group", { name: "Show in" }).getByRole("button", { name: "Dark" }).click();
  await expect(preview).toHaveAttribute("data-theme", "dark");
  await expect(preview).toHaveCSS("background-color", rgb(themeVars(setFont(mine, "headingFont", "lora"), "dark", true).paper));
  await shot("2-editor-dark");
  await page.getByRole("group", { name: "Show in" }).getByRole("button", { name: "Light" }).click();
  await shot("3-editor-light");

  // A colour that is too hard to read is named, in words, and stops the form; the right colour lets it go on.
  await page.locator('input[type="color"][data-role="ink"]').fill("#d0d4d8");
  const failing = page.getByTestId("contrast-failures");
  await expect(failing).toBeVisible();
  await expect(failing).toContainText("Text on the page");
  await shot("4-too-hard-to-read");
  await next.click();
  await expect(page.getByText("Some colours are too hard to read together. Change them before you go on.")).toBeVisible();
  await expect(page.getByText(step("Look"))).toBeVisible();
  await page.locator('input[type="color"][data-role="ink"]').fill(teal.light.ink);
  await expect(page.getByTestId("contrast-ok")).toBeVisible();

  // Save the look to the gallery under a plain name; a markup name is refused first.
  await page.getByLabel(/^Name for the look/).fill("<b>x</b>");
  await page.getByRole("button", { name: "Save to the gallery" }).click();
  await expect(page.getByText("Use letters, numbers and plain punctuation only.")).toBeVisible();
  await page.getByLabel(/^Name for the look/).fill(lookName);
  await page.getByRole("button", { name: "Save to the gallery" }).click();
  await slow(page.getByText(`Saved to the gallery as ${lookName}.`)).toBeVisible();
  await expect(page.getByRole("radio", { name: new RegExp(lookName) })).toBeChecked();
  await shot("5-saved-to-gallery");
  await next.click();

  // The review, and the trip.
  await expect(page.getByText(step("Review"))).toBeVisible();
  await expect(page.getByRole("main")).toContainText(lookName);
  await page.getByRole("button", { name: "Create trip" }).click();
  await slow(page.getByRole("heading", { name: `${name} is ready`, level: 1 })).toBeVisible();

  // The trip's real Home is in the chosen look: its accent and its heading font, from the Worker, under the same header.
  await page.getByRole("link", { name: "Open the trip" }).click();
  await page.waitForURL(tripUrl);
  await slow(page.getByRole("heading", { name: "Portugal", level: 1 })).toBeVisible();
  await page.emulateMedia({ colorScheme: "light" });
  const root = () => page.evaluate(() => ({ accent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim().toLowerCase(), heading: getComputedStyle(document.documentElement).getPropertyValue("--font-heading") }));
  expect((await root()).accent).toBe("#a02060");
  expect((await root()).heading).toContain("Lora Variable");
  await shot("6-home");

  // As the owner, change the look inside the trip app: pick another accent and the Newsreader face, save, reload.
  await page.goto(`${tripUrl}look`);
  await slow(page.getByRole("heading", { name: "Trip look", level: 1 })).toBeVisible();
  await expect(page.getByRole("radio", { name: /This trip's look/ })).toBeChecked();
  await page.getByRole("button", { name: "Change colours and fonts" }).click();
  await page.locator('input[type="color"][data-role="accent"]').fill("#1f6f3f");
  await page.getByLabel(/^Headings/).selectOption("newsreader");
  await expect(page.getByTestId("look-preview").locator(".btn-primary")).toHaveCSS("background-color", rgb(themeVars(editColour(mine, "accent", "#1f6f3f"), "light", true)["accent-fill"]));
  await shot("7-trip-look-page");
  await page.getByRole("button", { name: "Save the look" }).click();
  await slow(page.getByText("Look saved. Everyone sees it the next time they open the trip.").first()).toBeVisible();
  await page.reload();
  await slow(page.getByRole("heading", { name: "Trip look", level: 1 })).toBeVisible();
  expect((await root()).accent).toBe("#1f6f3f");
  expect((await root()).heading).toContain("Newsreader Variable");

  expect(await violations(page)).toEqual([]);
  expect(errors).toEqual([]);

  // The portal's New trip form had no violation either, and shows the saved look to the next person who makes a trip.
  await page.goto(portal);
  await page.getByRole("link", { name: "New trip" }).click();
  for (const [i, name] of ["The trip", "When", "Who", "Address", "Currencies", ...PROFILE_STEPS].entries()) {
    await slow(page.getByText(step(name))).toBeVisible();
    if (i === 0) {
      await page.getByLabel("Trip name").fill(`Gallery check ${proj} ${stamp}`);
      await page.getByLabel("Where is it? Country or region").fill("Portugal");
    }
    if (i === 1) {
      await page.getByLabel("First day").fill("2027-05-01");
      await page.getByLabel("Last day").fill("2027-05-10");
    }
    if (name === "Address") await slow(page.getByText(/^Free\. The trip will be at/)).toBeVisible();
    await next.click();
  }
  await expect(page.getByText(step("Look"))).toBeVisible();
  await expect(page.getByRole("radio", { name: new RegExp(lookName) })).toBeVisible();
  await shot("8-gallery-with-saved");
  expect(await violations(page)).toEqual([]);
});

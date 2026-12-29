import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { waitForMail } from "./sign-in";
import { cutOffByLeaving } from "./cut-off";

/**
 * The phase 4 journey (roadmap 4.1, done-when): a platform admin who holds trips.create opens the portal, fills the setup form, creates a
 * trip, and lands on its own address (a `*.localhost` name here, which answers on this machine), where Home is empty and shows the look
 * chosen; the portal lists it under My trips, and the person invited gets the email. Every screen of the trip app opens on the empty plan.
 *
 * The owner is the seeded Alex, the default local account (worker/dev.ts), at the portal host `portal.localhost`. Each project makes a
 * trip of its own (the address carries the project's name and the time), so the two never meet.
 * With EVIDENCE_DIR set, the form's steps, the review and the new trip are screenshotted there (docs/evidence/4.1/).
 */
const PORTAL = "portal.localhost";
/** A step of the form by its name, whatever its number ("Step 3 of 10: Who"). */
const step = (name: string) => new RegExp(`^Step \\d+ of \\d+: ${name}$`);
const slow = expect.configure({ timeout: 20_000 });
const SCREENS = ["/", "/itinerary", "/itinerary/2027-05-01", "/trip", "/explore", "/prepare", "/budget", "/history", "/people", "/map", "/destinations", "/hotels", "/food", "/experiences", "/shopping", "/transport", "/bookings", "/spend", "/decisions", "/backlog", "/journal", "/prepare/tasks", "/prepare/tips", "/more", "/share", "/wrap-up", "/approvals"];

test("an admin makes a trip from the portal and lands on its themed, empty address", { tag: "@core" }, async ({ page, request, baseURL }, info) => {
  test.setTimeout(240_000); // a cold dev server, a form of seven steps and some thirty first page loads
  const port = new URL(baseURL!).port;
  const portal = `http://${PORTAL}:${port}`;
  const stamp = Date.now().toString(36).slice(-6);
  const proj = info.project.name;
  const name = `Ridge Walk ${proj} ${stamp}`;
  const label = `ridge-walk-${proj}-${stamp}`;
  const tripUrl = `http://${label}.localhost:${port}/`;
  const dana = `dana-${proj}-${stamp}@example.com`;
  const shots = process.env.EVIDENCE_DIR;
  if (shots) mkdirSync(shots, { recursive: true });
  const shot = async (n: string) => {
    if (shots) await page.screenshot({ path: join(shots, `${proj}-${n}.png`), fullPage: true });
  };
  const errors: string[] = [];
  // The walk through every screen below leaves each page while it may still be loading: a request cut off by that is not a fault
  // of the page (e2e/cut-off.ts; seen on /api/family, 2026-12-05).
  page.on("pageerror", (e) => {
    if (!cutOffByLeaving(e.message)) errors.push(e.message);
  });

  // The portal: My trips holds the trip there already, and New trip is offered (Alex holds trips.create).
  await page.goto(portal);
  await slow(page.getByRole("heading", { name: "Your trips", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "New trip" }).click();
  await slow(page.getByText(step("The trip"))).toBeVisible();
  const next = page.getByRole("button", { name: "Next", exact: true });

  // 1. The trip. An empty step says what is missing beside the fields, in words.
  await next.click();
  await expect(page.getByText("Fill this in.")).toHaveCount(2);
  await expect(page.getByLabel("Trip name")).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("Trip name").fill(name);
  await page.getByLabel("Where is it? Country or region").fill("Portugal");
  // Enter adds a place (roadmap 5.6a: on a phone too) and does not move the form on; the Add buttons are used further down.
  await page.getByLabel(/^First destinations/).fill("Lisbon");
  await page.getByLabel(/^First destinations/).press("Enter");
  await expect(page.getByRole("button", { name: "Remove Lisbon" })).toBeVisible();
  await expect(page.getByText(step("The trip"))).toBeVisible();
  await shot("1-trip");
  await next.click();

  // 2. When: a end before the start is refused beside its field.
  await expect(page.getByText(step("When"))).toBeVisible();
  await page.getByLabel("First day").fill("2027-05-10");
  await page.getByLabel("Last day").fill("2027-05-01");
  await next.click();
  await expect(page.getByText("The end can't be before the start.")).toBeVisible();
  await page.getByLabel("Last day").fill("2027-05-10");
  await page.getByLabel("First day").fill("2027-05-01");
  await page.getByLabel("Time zone of the trip").selectOption("Europe/Lisbon");
  await shot("2-when");
  await next.click();

  // 3. Who: one person to invite, and the passports' nationalities (entry rules; never a passport number).
  await expect(page.getByText(step("Who"))).toBeVisible();
  await page.getByLabel(/^Your passport/).selectOption("PT");
  await page.getByRole("button", { name: "Add a person" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Dana");
  await page.getByLabel("Email they'll sign in with").fill(dana);
  await shot("3-who");
  await next.click();

  // The address, the last answer the form needs (roadmap D.13): it follows the name, and says whether it is free. A taken one is
  // refused (the fixture trip's own). Next waits in the footer, where it is on every step, until the check has answered.
  await expect(page.getByText(step("Address"))).toBeVisible();
  await expect(page.getByLabel("Address", { exact: true })).toHaveValue(label.replace(/^ridge-walk-/, "ridge-walk-"));
  await page.getByLabel("Address", { exact: true }).fill("www");
  await slow(page.getByText("That address is kept for the service.").first()).toBeVisible();
  await expect(next).toBeDisabled();
  await page.getByLabel("Address", { exact: true }).fill("a--b");
  await expect(page.getByText("Don't put two hyphens together.")).toBeVisible();
  await page.getByLabel("Address", { exact: true }).fill(label);
  await slow(page.getByText(`Free. The trip will be at ${label}.localhost`)).toBeVisible();
  await shot("6-address");
  await next.click();

  // Currencies (roadmap D.3): the trip's own, and the list proposed from the passports; another one can be added.
  await expect(page.getByText(step("Currencies"))).toBeVisible();
  await page.getByLabel("Currency for prices").selectOption("EUR");
  await expect(page.getByRole("checkbox", { name: /^EUR/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /^EUR/ })).toBeDisabled();
  await page.getByLabel(/^Another currency/).selectOption("GBP");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /^GBP/ })).toBeChecked();
  await shot("3b-currencies");
  await next.click();

  // 4 to 7. The trip's profile, the old kickoff interview's four rounds (roadmap 5.5): essentials, interests, style, constraints.
  await expect(page.getByText(step("Area and budget"))).toBeVisible();
  await page.getByLabel(/^Budget/).selectOption("comfortable");
  await page.getByLabel(/^Where people leave from/).fill("Lisbon");
  await page.getByRole("button", { name: "Add: Where people leave from" }).click();
  await shot("4-essentials");
  await next.click();
  await expect(page.getByText(step("Interests"))).toBeVisible();
  for (const i of ["Food and drink", "Hiking", "Museums"]) await page.getByRole("checkbox", { name: i }).check();
  await expect(page.getByRole("checkbox", { name: "Wildlife" })).toBeDisabled(); // three at most
  await expect(page.getByTestId("interests-order")).toContainText("In order: Food and drink, Hiking, Museums."); // the order is shown (P-F14)
  await shot("5-interests");
  await next.click();
  await expect(page.getByText(step("Style"))).toBeVisible();
  await page.getByLabel(/^Pace/).selectOption("relaxed");
  await page.getByLabel(/^Rooms/).selectOption("per_couple");
  // Questions that depend on earlier answers (roadmap 5.11): who drives is asked only when getting around uses a car, and an answer
  // given and then hidden is not kept (the review below does not show it).
  await expect(page.getByLabel(/^Who drives/)).toHaveCount(0);
  await page.getByLabel(/^Getting around/).selectOption("drive");
  await page.getByLabel(/^Who drives/).selectOption("shared");
  await page.getByLabel(/^Getting around/).selectOption("tours");
  await expect(page.getByLabel(/^Who drives/)).toHaveCount(0);
  await next.click();
  await expect(page.getByText(step("Limits and must-dos"))).toBeVisible();
  // Enter adds the answer on a phone too (roadmap 5.6a), and does not move the form on.
  await page.getByLabel(/^Hard no's/).fill("Night buses");
  await page.getByLabel(/^Hard no's/).press("Enter");
  await expect(page.getByRole("button", { name: "Remove Night buses" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: /^Hard no.s/ })).toHaveValue("");
  await expect(page.getByText(step("Limits and must-dos"))).toBeVisible();
  await page.getByLabel(/^Anything else we should know/).fill("Quiet mornings.");
  await shot("7-constraints");
  await next.click();

  // Links and files (roadmap 5.6): a link that is not http or https is refused beside its field; a good one is listed.
  await expect(page.getByText(step("Links and files"))).toBeVisible();
  await page.getByLabel(/^Link/).fill("javascript:alert(1)");
  await page.getByRole("button", { name: "Add the link" }).click();
  await expect(page.getByText("Enter an address starting with http:// or https://.")).toBeVisible();
  await page.getByLabel(/^Link/).fill("https://video.example.test/playlist?list=abc");
  await page.getByLabel(/^What it is/).fill("Two playlists");
  await page.getByRole("button", { name: "Add the link" }).click();
  await expect(page.getByRole("list", { name: "Links" })).toContainText("https://video.example.test/playlist?list=abc");
  await page.getByLabel("Add files").setInputFiles({ name: "budget.csv", mimeType: "text/csv", buffer: Buffer.from("item,amount\nhotel,100\n") });
  await expect(page.getByRole("list", { name: "Files" })).toContainText("budget.csv");
  await shot("7b-resources");
  await next.click();

  // The look: a gallery card.
  await expect(page.getByText(step("Look"))).toBeVisible();
  await expect(page.locator("legend", { hasText: /^Look$/ })).toHaveClass(/sr-only/); // the step heading says "Look" once on screen (roadmap 4.5); the picker's legend is for screen readers
  await page.locator("label", { has: page.getByRole("radio", { name: /Teal and contour lines/ }) }).click(); // the picker draws each radio as a card, tapped as a card: the input itself is visually hidden
  await shot("5-look");
  await next.click();

  // Review, each answer named (P-F19), then create.
  await expect(page.getByText(step("Review"))).toBeVisible();
  const review = page.getByRole("main");
  await expect(review).toContainText(name);
  await expect(review).toContainText("Teal and contour lines");
  await expect(review).toContainText(`${label}.localhost`);
  await expect(review).toContainText("Dana · Traveler");
  await expect(review).toContainText("Prices kept in: EUR");
  await expect(review).toContainText("Also offered: GBP");
  await expect(review).toContainText("Budget: Comfortable");
  await expect(review).toContainText("In order: Food and drink, Hiking, Museums");
  await expect(review).toContainText("Hard no's: Night buses");
  await expect(review).toContainText("Getting around: Tours");
  await expect(review).not.toContainText("Several of us take turns");
  await expect(review).toContainText("Links: https://video.example.test/playlist?list=abc");
  await expect(review).toContainText("Files: budget.csv");
  await shot("7-review");
  await page.getByRole("button", { name: "Create trip" }).click();

  // The page after: the trip's address, who was invited, what happens next.
  await slow(page.getByRole("heading", { name: `${name} is ready`, level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: tripUrl, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Invited" })).toBeVisible();
  await expect(page.getByText("Dana, Traveler")).toBeVisible();
  await expect(page.getByRole("heading", { name: "What happens next" })).toBeVisible();
  await expect(page.getByText(/Files not added/)).toHaveCount(0); // the file went up once the trip existed
  await shot("8-created");
  const mail = await waitForMail(request, portal, dana, /\/invite\/[\w-]+/);
  expect(mail.text).toContain(`http://${label}.localhost:${port}/invite/`);

  // The new address: its owner is Alex, the plan is empty, and the look is the one chosen (the gallery entry's accent).
  await page.getByRole("link", { name: "Open the trip" }).click();
  await page.waitForURL(tripUrl);
  await slow(page.getByRole("heading", { name: "Portugal", level: 1 })).toBeVisible(); // Home: the country, the dates, and no plan yet
  await expect(page.getByRole("main").getByText("1–10 May 2027")).toBeVisible();
  await expect(page.getByText("The route shows here once cities are chosen.")).toBeVisible();
  await expect(page).toHaveTitle(/^Ridge Walk/); // the short name, made from the name
  await page.emulateMedia({ colorScheme: "light" });
  const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim().toLowerCase());
  expect(accent).toBe("#0b6a78");
  await shot("9-home");

  // Every screen opens on the empty plan: none ends on the error page or throws.
  const broken: string[] = [];
  for (const path of SCREENS) {
    await page.goto(`${tripUrl}${path.slice(1)}`);
    const shown = await page
      .locator("main")
      .waitFor({ timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {}); // the page's own data has arrived, or failed, before it is judged
    if (!shown || (await page.getByText("Something went wrong").count()) > 0) broken.push(path);
    else if (/\b(undefined|NaN|null)\b|\[object/.test(await page.locator("main").innerText())) broken.push(`${path} (shows a raw value)`);
    if (shots && ["/itinerary", "/budget", "/people"].includes(path)) await shot(`10-empty${path.replaceAll("/", "-")}`);
  }
  expect(broken, "screens that did not open on the empty plan").toEqual([]);
  expect(errors).toEqual([]);

  // The portal lists it, as a link to its address: under My trips, or first as the next trip when it starts soonest.
  await page.goto(portal);
  const mine = page.getByRole("main");
  await slow(mine.locator(`a[href="${tripUrl}"]`)).toBeVisible();
  await expect(mine.locator(`a[href="${tripUrl}"]`)).toContainText(name);

  // The same form again with the same address does not make a second trip: the first is the one answered (the Worker tests prove the rest).
  const again = await page.request.post(`${portal}/api/portal/trips`, {
    data: {
      name,
      address: label,
      where: { country: "Portugal", places: [] },
      when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" },
      timeZone: "Europe/Lisbon",
      currency: "EUR",
      languages: ["en"],
      pace: "balanced",
      budget: "comfortable",
    },
  });
  expect(again.status()).toBe(200);
  expect((await again.json()).existing).toBe(true);
});

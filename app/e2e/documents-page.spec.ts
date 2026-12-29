import { expect, test, type Page } from "@playwright/test";
import { readTripSettings } from "../scripts/content-root";
import { wideElements } from "./overflow";

/**
 * The Documents page and its form in the real app (roadmap F.4): nothing pushed sideways on a phone or a laptop, in the list, the
 * order step and the form. The list is made up here (route interception of `GET /api/trip/documents`) from the fixture trip's people,
 * so the page does not depend on stored files.
 */
const LANGS = readTripSettings().languages;
const NOW = new Date("2027-01-29T10:00:00Z");
const MB = 1024 * 1024;

type L = "en" | "es-MX";
const f = (size: number, version: number, at: string) => ({ contentType: "application/pdf", size, version, updatedAt: at, url: "/x" });
const lang = (l: L, title: string, file: ReturnType<typeof f> | null) => ({ lang: l, title, file });
const doc = (id: string, position: number, languages: ReturnType<typeof lang>[], extra: Record<string, unknown> = {}) => ({
  id,
  position,
  languages: languages.filter((x) => LANGS.includes(x.lang)),
  audience: { kind: "travelers" },
  topic: null,
  addedBy: "seed-alex",
  createdAt: "2027-01-21T10:00:00.000Z",
  updatedAt: "2027-01-21T10:00:00.000Z",
  ...extra,
});
const DOCS = [
  doc("doc-packing", 0, [lang("en", "Packing list for the coast", f(2.4 * MB, 2, "2027-01-27T10:00:00.000Z")), lang("es-MX", "Lista de equipaje para la costa", f(2.4 * MB, 1, "2027-01-21T10:00:00.000Z"))], {
    createdAt: "2027-01-13T10:00:00.000Z",
  }),
  doc("doc-airport", 1, [lang("en", "Getting through Testport airport", null), lang("es-MX", "Cómo pasar por el aeropuerto de Testport", f(1.1 * MB, 1, "2027-01-27T09:00:00.000Z"))], {
    createdAt: "2027-01-27T09:00:00.000Z",
    addedBy: "seed-blair",
  }),
  doc("doc-trail", 2, [lang("en", "Sintra trail map", f(2.1 * MB, 1, "2027-01-21T10:00:00.000Z"))]),
  doc("doc-car", 3, [lang("en", "Car hire: what to bring", f(380 * 1024, 1, "2027-01-21T10:00:00.000Z")), lang("es-MX", "Renta de auto: qué llevar", f(380 * 1024, 1, "2027-01-21T10:00:00.000Z"))], {
    audience: { kind: "named", ids: ["seed-blair", "seed-casey"] },
  }),
];

type Seen = { visit: string | null; opened: Record<string, Record<string, string>> };
async function openPage(page: Page, opts: { seen?: Seen } = {}) {
  await page.clock.setFixedTime(NOW);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.route(
    (url) => url.pathname === "/api/trip/documents",
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      return route.fulfill({ json: { documents: DOCS, ...(opts.seen ? { seen: opts.seen } : {}) } });
    },
  );
  await page.goto("/documents");
  await expect(page.locator("main h1")).toBeVisible();
  await expect(page.getByRole("list", { name: "Documents" }).getByRole("listitem")).toHaveCount(DOCS.length);
}

async function noWide(page: Page, where: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), where).toBeLessThanOrEqual(1);
  expect(await wideElements(page), `${where}: something is wider than the page`).toEqual([]);
}

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user", value: "alex@example.com", url: baseURL! }]);
});

test("the Documents page and its form fit the screen, list, order and form alike", { tag: "@layout" }, async ({ page }) => {
  await openPage(page);
  const rows = page.getByRole("list", { name: "Documents" }).getByRole("listitem");
  await expect(rows.first().getByRole("link", { name: /Packing list for the coast/ })).toHaveAttribute("href", "/documents/doc-packing");
  await noWide(page, "the list");
  await page.getByRole("button", { name: "Change order" }).click();
  await expect(page.getByRole("button", { name: "Save order" })).toBeVisible();
  await noWide(page, "Change order");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Add a document" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a document" });
  await expect(sheet).toBeVisible();
  await noWide(page, "the form");
  await sheet.getByRole("button", { name: "Add document" }).click();
  await expect(sheet.getByRole("group", { name: /^Fix these/ })).toBeVisible();
  await noWide(page, "the form's refusals");
});

test("a replaced file this person opened before, and a new document, are marked on their rows and still fit (issue 85)", { tag: "@layout" }, async ({ page }) => {
  // The person's marks come with the list, as from another device: the last visit was a week ago and the packing list's English file
  // was opened then, before it was replaced. Nothing about it is on this device yet.
  await openPage(page, { seen: { visit: "2027-01-23T00:00:00.000Z", opened: { "doc-packing": { en: "2027-01-21T10:00:00.000Z" } } } });
  const rows = page.getByRole("list", { name: "Documents" }).getByRole("listitem");
  await expect(rows.nth(0).getByText("New version", { exact: true })).toBeVisible();
  await expect(rows.nth(1).getByText("New", { exact: true })).toBeVisible();
  await noWide(page, "the list with its marks");
  // Passing the list does not use the mark up: it is there on the next visit, until the new version is opened.
  await page.reload();
  await expect(rows.nth(0).getByText("New version", { exact: true })).toBeVisible();
  await expect(rows.nth(1).getByText("New", { exact: true })).toHaveCount(0);
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

/**
 * The document reader (roadmap F.5, F.6; docs/evidence/F.2/reader.md), online and with the network off. The fixture trip's made-up PDFs (fixtures/documents, made by
 * scripts/fixture-documents.ts) are added through the documents routes as Alex, an owner, the way the app and `npm run plan --
 * documents` add them: a trip's documents live in its own database, which only the Worker opens. Each run adds its own and removes
 * them afterwards.
 *
 * The guide: a contents page whose lines jump to the sections, in English and Spanish. The long one: 50 pages, English only, opened on
 * every profile the journeys use (the phone's is the slowest): its first page shows at once and the rest are drawn as they are scrolled to.
 */
const FIXTURES = resolve(import.meta.dirname, "..", "..", "fixtures", "documents");
const ALEX = { "x-dev-user": "alex@example.com" };
const pdf = (name: string) => readFileSync(resolve(FIXTURES, name));
let writes = 0;
const write = (base: string) => ({ ...ALEX, origin: new URL(base).origin, "x-idempotency-key": `w-e2e-documents-${Date.now().toString(36)}-${writes++}` });

interface Doc {
  id: string;
}
const added: string[] = [];

async function addDocument(request: APIRequestContext, base: string, lang: string, titles: Record<string, string>, file: string): Promise<Doc> {
  const q = new URLSearchParams({ lang });
  for (const [l, title] of Object.entries(titles)) q.append(`title.${l}`, title);
  const r = await request.post(`${base}/api/trip/documents?${q}`, { headers: { ...write(base), "content-type": "application/pdf" }, data: pdf(file) });
  expect(r.status(), await r.text()).toBe(201);
  const doc = (await r.json()) as Doc;
  added.push(doc.id);
  return doc;
}

async function addFile(request: APIRequestContext, base: string, id: string, lang: string, file: string) {
  const r = await request.put(`${base}/api/trip/documents/${id}/files/${lang}`, { headers: { ...write(base), "content-type": "application/pdf" }, data: pdf(file) });
  expect(r.status(), await r.text()).toBe(200);
}

let guide: Doc;
let long: Doc;
test.beforeAll(async ({ request }, info) => {
  const base = info.project.use.baseURL!;
  guide = await addDocument(request, base, "en", { en: "Sample guide", "es-MX": "Guía de ejemplo" }, "sample-guide.en.pdf");
  await addFile(request, base, guide.id, "es-MX", "sample-guide.es-MX.pdf");
  long = await addDocument(request, base, "en", { en: "Long sample document", "es-MX": "Documento largo de ejemplo" }, "long-sample.en.pdf");
});
test.afterAll(async ({ request }, info) => {
  const base = info.project.use.baseURL!;
  for (const id of added.splice(0)) await request.delete(`${base}/api/trip/documents/${id}`, { headers: write(base) });
});

const drawn = (page: Page, n: number) => page.locator(`section[data-page="${n}"][data-drawn]`);
/** "Page 3 of 12", as a screen reader hears it once scrolling settles. */
const position = (page: Page) => page.locator('[aria-live="polite"]', { hasText: /^Page \d+ of \d+$/ });

/** Open a document from the Documents page: its row when the list has one, else its address (a direct visit, as from a notification). */
async function open(page: Page, doc: Doc, title: string) {
  await page.goto("/documents");
  const row = page.getByRole("link", { name: title });
  if (await row.count()) await row.first().click();
  else await page.goto(`/documents/${doc.id}`);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
}

test("a document opens in the reader, follows a contents link, switches language and goes back", { tag: "@documents" }, async ({ page }) => {
  await open(page, guide, "Sample guide");
  await expect(drawn(page, 1)).toBeVisible({ timeout: 20_000 });
  await expect(position(page)).toHaveText("Page 1 of 5");

  // A line of the contents page jumps to its section.
  await drawn(page, 1).getByRole("button", { name: "Page 3" }).click();
  await expect(position(page)).toHaveText("Page 3 of 5");
  await expect(drawn(page, 3)).toBeVisible();

  // The other language's file, at the same page; the title in that language.
  await page.getByRole("radiogroup", { name: "Language of the document" }).getByRole("radio", { name: "Español" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Guía de ejemplo" })).toBeVisible();
  await expect(drawn(page, 3)).toBeVisible({ timeout: 20_000 });
  await expect(position(page)).toHaveText("Page 3 of 5");

  // Back to where it came from: the Documents page.
  await page.getByRole("link", { name: "Documents" }).first().click();
  await expect(page).toHaveURL(/\/documents$/);

  // With the network off, the document reads from the copy kept on this device when it was opened (F.6), and says so.
  await page.context().setOffline(true);
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Sample guide" })).toBeVisible();
  await expect(page.getByText(/^Offline: this is the copy saved on this device/)).toBeVisible();
  await expect(drawn(page, 1)).toBeVisible({ timeout: 20_000 });
  await expect(position(page)).toHaveText("Page 1 of 5");
  await page.context().setOffline(false);
});

test("a 50-page document shows its first page at once and draws the rest as they are scrolled to", { tag: "@documents" }, async ({ page }) => {
  const started = Date.now();
  await page.goto(`/documents/${long.id}`);
  await expect(drawn(page, 1)).toBeVisible({ timeout: 20_000 });
  const firstPage = Date.now() - started;
  // Only the pages near the screen are drawn, not fifty.
  expect(await page.locator("section[data-drawn]").count()).toBeLessThan(8);
  // The page answers while it reads: a frame comes round promptly.
  const frame = await page.evaluate(() => new Promise<number>((done) => { const at = performance.now(); requestAnimationFrame(() => done(performance.now() - at)); }));
  expect(frame).toBeLessThan(500);
  await expect(page.getByText("This document is only in English.")).toHaveCount(0);

  await page.getByRole("region", { name: "Long sample document" }).evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect(drawn(page, 50)).toBeVisible({ timeout: 20_000 });
  await expect(position(page)).toHaveText("Page 50 of 50");
  await expect(drawn(page, 1)).toHaveCount(0);
  test.info().annotations.push({ type: "first page", description: `${firstPage} ms on ${test.info().project.name}` });
});

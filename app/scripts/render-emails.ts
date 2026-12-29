/**
 * Writes every email the engine sends to HTML and text files, so they can be opened in a browser, and (with --shots) takes
 * Playwright screenshots of the sign-in code email at desktop and phone width, light and dark.
 *
 *   npx tsx scripts/render-emails.ts <out-dir> [--shots]
 *
 * Values are made-up (no real trip, person or address). Nothing is sent.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { codeEmail, inviteEmail, notifyEmail, type RenderedEmail } from "../worker/email-layout";

const out = resolve(process.argv[2] ?? "email-out");
mkdirSync(out, { recursive: true });

const emails: Record<string, RenderedEmail> = {};
for (const lang of ["en", "es-MX"] as const) {
  emails[`sign-in-code.${lang}`] = codeEmail(lang, "482913");
  emails[`invitation.${lang}`] = inviteEmail(lang, { by: "Sam Rivera", trip: "Mountain weekend", role: lang === "en" ? "Traveler" : "Viajero", link: "https://trips.example.test/invite/abc123", expiresAt: "2026-12-05T09:30:00.000Z" });
  emails[`notification.${lang}`] = notifyEmail(lang, { title: lang === "en" ? "A proposal needs your answer" : "Una propuesta necesita tu respuesta", body: lang === "en" ? "\"Swap the two hotel nights\": open Approvals to answer." : "\"Cambiar las dos noches de hotel\": abre Aprobaciones para responder.", url: "https://trips.example.test/approvals" });
}
for (const [name, e] of Object.entries(emails)) {
  writeFileSync(join(out, `${name}.html`), e.html);
  writeFileSync(join(out, `${name}.txt`), `Subject: ${e.subject}\n\n${e.text}`);
}

if (process.argv.includes("--shots")) {
  const browser = await chromium.launch();
  const sizes = { desktop: { width: 900, height: 640 }, phone: { width: 390, height: 780 } } as const;
  for (const [sizeName, viewport] of Object.entries(sizes)) {
    for (const scheme of ["light", "dark"] as const) {
      const page = await browser.newPage({ viewport, colorScheme: scheme, deviceScaleFactor: 2 });
      await page.goto(`file://${join(out, "sign-in-code.en.html")}`);
      await page.screenshot({ path: join(out, `sign-in-code-${sizeName}-${scheme}.png`), fullPage: true });
      await page.close();
    }
  }
  await browser.close();
}

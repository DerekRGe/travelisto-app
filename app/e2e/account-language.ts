/**
 * The account's language, saved the way the Settings page saves it (`PUT /api/me/prefs`) and read back from `/api/me`, so a journey in Spanish
 * tests the server's answer and not a rewritten reply. The language belongs to the signed-in person on this server, and the specs of one
 * worker run one at a time against it: each journey puts back what it found (`restore`, in `afterEach` or `finally`), so a later spec of the
 * same account reads its own language.
 *
 * That holds only while no other worker uses the same server (and so the same account): a Spanish journey would flip the language under a
 * concurrent English one, and two restores that overlap could leave Spanish saved. A run has a server per worker when E2E_WORKERS sets the
 * count (the nightly run does, .github/workflows/browser-tests.yml; e2e/servers.ts). Where workers share servers the helper refuses to start.
 */
import { expect, test, type Page } from "@playwright/test";
import { serverCount } from "./servers";

/** Throws when more workers than servers could be running journeys on this account at once. */
export function assertOwnServer(workers: number, servers: number): void {
  if (workers > servers) {
    throw new Error(
      `A journey that changes the account's language needs a server of its own, and this run has ${workers} workers on ${servers} server${servers === 1 ? "" : "s"}, ` +
        "so a Spanish journey could flip the language under an English one. Set E2E_WORKERS to the worker count (one server per worker, e2e/servers.ts) or run with one worker (--workers=1).",
    );
  }
}

/** Saves `lang` for the account this page is signed in as, checks `/api/me` gives it back, and returns the call that puts the old language back. */
export async function setAccountLanguage(page: Page, lang: "en" | "es-MX"): Promise<() => Promise<void>> {
  assertOwnServer(test.info().config.workers, serverCount());
  const api = page.context().request;
  const before = ((await (await api.get("/api/me")).json()) as { lang: string | null }).lang;
  // A person with no saved language reads the browser's: English here, the same as saving "en".
  const restore = async () => {
    const back = await api.put("/api/me/prefs", { data: { lang: before === "es-MX" ? "es-MX" : "en" } });
    expect(back.status(), "putting the account's language back").toBe(200);
  };
  try {
    const saved = await api.put("/api/me/prefs", { data: { lang } });
    expect(saved.status(), await saved.text()).toBe(200);
    expect(((await (await api.get("/api/me")).json()) as { lang: string | null }).lang).toBe(lang);
  } catch (e) {
    // The write may have gone through before the read-back failed: put the old language back before the failure ends the journey.
    await restore().catch(() => undefined);
    throw e;
  }
  return restore;
}

/**
 * Where the person was when they opened the Settings area: the page, its filters and #hash. Leaving Settings goes back
 * there, at the place they were reading (components/Back.tsx; the shell's scroll restoration keeps the position), so
 * changing the language from a day returns to that day.
 *
 * Kept in memory for this visit only: a reload on /settings, or a link straight to it, has no origin and Back goes Home.
 * Only the router's own locations are ever recorded, and `safeOrigin` (app/nav.ts) refuses anything that is not an address
 * inside the app and outside Settings, so Back can neither leave the app nor loop.
 */
import { inSettingsArea, safeOrigin } from "@/app/nav";

let origin: string | null = null;

/** Called by the shell on every navigation: remembers the last page outside the Settings area. */
export function noteLocation(l: { pathname: string; search: string; hash: string }) {
  if (inSettingsArea(l.pathname)) return;
  origin = safeOrigin(l.pathname + l.search + l.hash) ?? null;
}

export const settingsOrigin = (): string | null => origin;

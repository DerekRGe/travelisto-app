/**
 * The page's theme, for the few things CSS cannot do: which drawing to draw and which letters the logo shows.
 *
 * Colours and fonts never come through here; the Worker wrote them into the page as CSS (worker/theme-delivery.ts).
 * It also put what the app needs of the theme in the page (the drawing, the seal letters, the browser-bar colours), as a JSON data block (`<script type="application/json" id="trip-theme">`;
 * a data block is not executed, so the page's CSP has nothing to say about it). It is part of the page, so a copy of
 * the page kept for offline starts carries the theme it was served with. A page with no block (Vite dev, the file
 * as built) shows the neutral theme.
 */
import { pageTheme, PageThemeSchema, type PageTheme } from "@/shared/theme";
import { NEUTRAL_THEME } from "@/shared/theme-presets";

export const THEME_BLOCK_ID = "trip-theme";

const NEUTRAL_PAGE = pageTheme(NEUTRAL_THEME);
let current: PageTheme = NEUTRAL_PAGE;

/** The theme of this page. A function, not a constant: read it when you draw, never at module scope. */
export const currentTheme = (): PageTheme => current;

/** Read the theme block from a document and make it current. Anything unreadable leaves the neutral theme. */
export function installPageTheme(doc: Pick<Document, "getElementById"> = document): PageTheme {
  try {
    const raw = doc.getElementById(THEME_BLOCK_ID)?.textContent;
    current = raw ? PageThemeSchema.parse(JSON.parse(raw)) : NEUTRAL_PAGE;
  } catch {
    current = NEUTRAL_PAGE;
  }
  return current;
}

const iconSubs = new Set<() => void>();
/** For a part that draws the trip's icon (the logo): told when the owner changes it on this page. */
export const subscribePageIcon = (fn: () => void) => {
  iconSubs.add(fn);
  return () => void iconSubs.delete(fn);
};
/** The `?v=` of the trip's own icon, or undefined when its icon is the seal drawn from the look. */
export const pageIcon = (): string | undefined => current.icon;
/**
 * The owner just set or removed the trip's icon (Trip look, or a suggested icon approved): the logo on this page follows at once, as the
 * next page load would show it. `version` only has to be new for a new picture (the icon's id is; the Worker serves the trip's current
 * icon whatever the `?v=`); null: back to the seal.
 */
export function setPageIcon(version: string | null): void {
  current = { ...current, icon: version ?? undefined };
  iconSubs.forEach((fn) => fn());
}

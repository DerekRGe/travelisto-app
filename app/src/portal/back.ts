/**
 * What each portal page's parent is (roadmap U.3): the one answer for the portal, read by the Back link the layout puts above
 * every page below the trips page. Admin's own pages go back to Admin, a trip's admin page to Trips; Admin and New trip go back to
 * the trips page. src/app/routes-parent.test.tsx walks the portal's route table and fails on a route that is neither a top page nor
 * listed here.
 */
import { adminText, text } from "./text";

/** The portal's top page: the trips page (an unknown address shows it too). */
export const PORTAL_TOP_PAGES: readonly string[] = ["/"];

/** Each page below the top, and its parent. */
export const PORTAL_PARENT: Readonly<Record<string, string>> = {
  "/admin": "/",
  "/admin/trips": "/admin",
  "/admin/people": "/admin",
  "/admin/looks": "/admin",
  "/admin/catalogue": "/admin",
  "/new": "/",
  "/help": "/",
};

/** Pages with a part that changes (a trip's id): their pattern and their parent. */
const PORTAL_PARENT_PATTERNS: readonly (readonly [RegExp, string])[] = [[/^\/admin\/trips\/[^/]+$/, "/admin/trips"]];

/** A page's name as its Back link says it, in the page's language. */
function labelOf(to: string): string {
  if (to === "/admin") return text().admin.title;
  if (to === "/admin/trips") return adminText().nav.trips;
  return text().portal.heading;
}

/** Where Back goes from a portal address, or null on a top page (and on an address the portal does not have). */
export function portalBackFor(pathname: string): { to: string; label: string } | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (PORTAL_TOP_PAGES.includes(path)) return null;
  const to = PORTAL_PARENT[path] ?? PORTAL_PARENT_PATTERNS.find(([re]) => re.test(path))?.[1];
  return to ? { to, label: labelOf(to) } : null;
}

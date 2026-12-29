/**
 * What the feedback form knows about where the person is (roadmap U.7): the page, the device, the app's version. Plain facts read from
 * the browser at the moment the form opens, in the shape src/shared/feedback.ts checks. Nothing the person typed, nothing on the page,
 * no address or name: the browser is a name and a major version, the page is a route PATTERN (`/destinations/:city`, never the address).
 * Used by the portal and by a trip, so it imports neither's text or settings.
 */
import type { FeedbackArea, FeedbackContext } from "@/shared/feedback";

declare const __APP_VERSION__: string | undefined;
/** The commit this build is from (vite.config.ts), or "dev". */
const APP_VERSION = typeof __APP_VERSION__ === "string" && /^[0-9a-z][0-9a-z.-]{0,15}$/.test(__APP_VERSION__) ? __APP_VERSION__ : "dev";

/** "Chrome 131": the browser's name and its major version, from the user agent; "Browser" when it is none we know. */
export function browserOf(ua: string): string {
  const pick = (re: RegExp, name: string) => {
    const m = re.exec(ua);
    return m ? `${name} ${m[1]}` : null;
  };
  return (
    pick(/\bEdg(?:e|A|iOS)?\/(\d+)/, "Edge") ??
    pick(/\bOPR\/(\d+)/, "Opera") ??
    pick(/\bSamsungBrowser\/(\d+)/, "Samsung Internet") ??
    pick(/\b(?:Firefox|FxiOS)\/(\d+)/, "Firefox") ??
    pick(/\b(?:Chrome|CriOS)\/(\d+)/, "Chrome") ??
    pick(/\bVersion\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari\//, "Safari") ??
    "Browser"
  );
}

/** Phone, tablet or computer, from the window's width and whether the main pointer is a finger. */
export function deviceOf(width: number, touch: boolean): "phone" | "tablet" | "computer" {
  if (width < 640) return "phone";
  return touch && width < 1100 ? "tablet" : "computer";
}

/**
 * The route pattern of the page: the address with each route parameter's value put back as its name (`/destinations/paris` is
 * `/destinations/:city`, `/plan/edit/x/y` is `/plan/edit/*`). Never the address with its values in it.
 */
export function routePattern(pathname: string, params: Readonly<Record<string, string | undefined>>): string {
  let out = pathname.replace(/\/+$/, "") || "/";
  for (const [key, value] of Object.entries(params)) {
    if (!value) continue;
    if (key === "*") out = out.endsWith(value) ? `${out.slice(0, out.length - value.length)}*` : out;
    else out = out.split("/").map((seg) => (seg === value || seg === encodeURIComponent(value) ? `:${key}` : seg)).join("/");
  }
  return /^\/[A-Za-z0-9/:_*.-]*$/.test(out) && out.length <= 120 ? out : "/*";
}

/** Where the person is, as the host of the form knows it (a trip or the portal). `page` and `item` are left out for the general option. */
export interface Where {
  area: FeedbackArea;
  route?: string;
  page?: string;
  item?: string;
  role: FeedbackContext["role"];
  lang: FeedbackContext["lang"];
}

/** The whole context for a report: `where`, plus what the browser says now. */
export function gatherContext(where: Where, now = new Date()): FeedbackContext {
  const width = Math.max(0, Math.min(10_000, Math.round(window.innerWidth)));
  const touch = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const { page, item, route, ...rest } = where;
  return {
    ...rest,
    ...(route ? { route } : {}),
    ...(page ? { page: page.slice(0, 60) } : {}),
    ...(item ? { item } : {}),
    version: APP_VERSION,
    device: deviceOf(width, touch),
    browser: browserOf(navigator.userAgent),
    width,
    online: navigator.onLine,
    at: now.toISOString(),
  };
}

/** A new report's id: made once, with the form, so a retry after a lost answer is the same report. */
export const newReportId = (): string => `fb-${crypto.randomUUID()}`;

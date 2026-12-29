/**
 * The day the app thinks it is, for the local preview only (roadmap O.2, worker/dev.ts is the one gate).
 *
 * One value, read by both sides: the Worker takes it from the `dev_today` cookie on a request `devAllowed` lets through, and the page
 * learns it from `GET /api/dev/state`, which the Worker answers only there. Anywhere else nothing sets it, so `tripToday()` is the real day.
 * It is a trip-calendar date ("2027-02-03"); the time of day stays the real one, so a page that shows a clock still ticks.
 */
export const DEV_TODAY_COOKIE = "dev_today";

let override: string | null = null;
const listeners = new Set<() => void>();

/** A real calendar date, YYYY-MM-DD. */
export const isCalendarDate = (s: unknown): s is string => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  // "2027-13-01" has the shape but no timestamp (and toISOString would throw on it); "2027-02-30" has one, but a different day.
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
};

let scoped: (() => string | null | undefined) | null = null;

/**
 * The Worker serves many requests at once, so there the chosen day is the current request's own, not this module's value: worker/trip-context.ts
 * registers a reader of the request's scope. It answers undefined outside any scope (a test, the page), where the module's value applies.
 */
export const setScopedDevToday = (reader: () => string | null | undefined): void => {
  scoped = reader;
};

/** The chosen day, or null for the real one. In the Worker: this request's. */
export const devToday = (): string | null => {
  const s = scoped?.();
  return s !== undefined ? s : override;
};

/** Sets (or, with null or anything that is not a date, clears) the chosen day, and tells whoever shows a date. */
export function setDevToday(date: string | null | undefined): void {
  const next = isCalendarDate(date) ? date : null;
  if (next === override) return;
  override = next;
  for (const f of [...listeners]) f();
}

/** Runs `f` when the chosen day changes. Returns the cleanup. */
export function onDevTodayChange(f: () => void): () => void {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

/** The chosen day from a request's `Cookie` header, or null. */
export function devTodayFromCookie(header: string | null | undefined): string | null {
  const v = header?.match(new RegExp(`(?:^|;\\s*)${DEV_TODAY_COOKIE}=([^;]+)`))?.[1];
  return isCalendarDate(v) ? v : null;
}

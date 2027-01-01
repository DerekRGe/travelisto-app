/**
 * The word in the trip's local script beside a page's title ("ホテル Hotels"). The words are the trip's own data
 * (`localScript.pageWords` in its settings, src/shared/trip-settings.ts): the engine holds only the names of the pages that can have one.
 */
import { z } from "zod";

// As in trip-settings.ts: the page's CSP forbids the eval zod would otherwise use.
z.config({ jitless: true });

/** `home` is Home while the trip is planned (its last week opens on the countdown instead), `home-after` Home once it is over; `trip` and `explore` are the hubs; the rest are a page's nav key (app/nav.ts). */
export const PAGE_WORD_KEYS = [
  "home", "home-after", "trip", "explore",
  "itinerary", "bookings", "documents", "budget", "spend", "journal", "keepsake", "decisions",
  "map", "destinations", "hotels", "food", "experiences", "shopping", "transport", "culture", "sources",
  "prepare", "backlog", "approvals", "people",
] as const;
export type PageWordKey = (typeof PAGE_WORD_KEYS)[number];

export const isPageWordKey = (key: string): key is PageWordKey => (PAGE_WORD_KEYS as readonly string[]).includes(key);

/** A word is decoration beside a title, so it is short. A page left out shows its title alone. */
export const PageWordsSchema = z.partialRecord(z.enum(PAGE_WORD_KEYS), z.string().trim().min(1).max(12));

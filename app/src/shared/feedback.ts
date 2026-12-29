/**
 * Feedback about the app (roadmap U.7): what the form sends and the Worker checks. One schema for both, so what the person is shown
 * before sending is exactly what the Worker accepts and nothing else.
 *
 * The context is what the app knows about WHERE the person is, as a short list of facts: never an email address, a display name, a
 * booking reference or anything on the page. Every field is a closed value or a short pattern, so a field cannot carry typed text.
 * What a person types is only `text` and `expected`.
 */
import { z } from "zod";

/** A problem, or an idea for the app. (A trip's Ideas are another thing: they are about the trip.) */
export const FEEDBACK_KINDS = ["problem", "idea"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
/** Where the person was: the portal, its admin pages, or inside a trip. */
export const FEEDBACK_AREAS = ["portal", "admin", "trip"] as const;
export type FeedbackArea = (typeof FEEDBACK_AREAS)[number];
export const FEEDBACK_DEVICES = ["phone", "tablet", "computer"] as const;
/** The person's role where they are: on a trip, or "none" in the portal. */
export const FEEDBACK_ROLES = ["owner", "traveler", "follower", "none"] as const;

/** The longest a person's words may be. */
export const FEEDBACK_TEXT_MAX = 4000;
export const FEEDBACK_EXPECTED_MAX = 2000;
/** Reports one person may send in a day (24 hours). */
export const FEEDBACK_PER_DAY = 10;

/** A route pattern, never an address: `/destinations/:id`, `/`, `/admin/catalogue`. No query, no hash, no ids. */
const route = z.string().max(120).regex(/^\/[A-Za-z0-9/:_*.-]*$/, "a route pattern");
/** A page's name: the app's own label for it, in the person's language. */
const pageName = z.string().trim().max(60).regex(/^[^<>\n\r|`@]*$/, "a page name");
const item = z.string().max(80).regex(/^[A-Za-z0-9_.:-]+$/, "an item id");

export const FeedbackContextSchema = z
  .object({
    area: z.enum(FEEDBACK_AREAS),
    /** Absent when the person chose to send no page with the report (the general option). */
    route: route.optional(),
    page: pageName.optional(),
    /** The open item's id, when a sheet is open. */
    item: item.optional(),
    version: z.string().regex(/^[0-9a-z][0-9a-z.-]{0,15}$/, "a version"),
    lang: z.enum(["en", "es-MX"]),
    role: z.enum(FEEDBACK_ROLES),
    device: z.enum(FEEDBACK_DEVICES),
    /** "Chrome 131": a name and a major version, nothing else from the user agent. */
    browser: z.string().max(40).regex(/^[A-Za-z][A-Za-z ]*( \d{1,4})?$/, "a browser"),
    width: z.number().int().min(0).max(10_000),
    online: z.boolean(),
    /** When the form was opened. */
    at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/, "a UTC time"),
  })
  .strict();
export type FeedbackContext = z.infer<typeof FeedbackContextSchema>;

export const FeedbackBodySchema = z
  .object({
    /** Made on the phone with the form, so a retry after a lost answer is the same report (the Worker keeps the first). */
    id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "an id"),
    kind: z.enum(FEEDBACK_KINDS),
    text: z.string().trim().min(1).max(FEEDBACK_TEXT_MAX),
    /** For a problem: what the person expected. */
    expected: z.string().trim().max(FEEDBACK_EXPECTED_MAX).optional(),
    context: FeedbackContextSchema,
  })
  .strict();
export type FeedbackBody = z.infer<typeof FeedbackBodySchema>;

/** The answers the form reads: stored (and perhaps already an issue), or one of the two refusals it explains. */
export type FeedbackAnswer = { received: true };

/**
 * What `GET /api/triage/pending` returns, by key (worker/triage.ts builds exactly these). One list, so that a new kind of
 * waiting work cannot be added to the Worker without the triage skill saying what a run does with it: the Worker's answer
 * is typed against it, and scripts/trip-skill-rules.test.ts fails until `.claude/skills/trip-triage/SKILL.md` names the key.
 */

/** Work a run must deal with: each is named in the skill's SKILL.md, which says what to do or which reference file to read. */
export const PENDING_WORK = ["backlog", "questions", "needs_owner", "local_videos", "bookings", "cancelled_bookings", "emails", "new_comments", "stop_orders", "stop_edits", "stop_reviews", "stop_places", "photo_requests"] as const;

/** What comes with the work, to read while doing it: nothing to route. */
export const PENDING_CONTEXT = ["approvals", "comments", "booking_parties"] as const;

export type PendingKey = (typeof PENDING_WORK)[number] | (typeof PENDING_CONTEXT)[number];

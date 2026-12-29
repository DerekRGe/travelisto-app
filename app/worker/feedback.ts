/**
 * Feedback about the app (roadmap U.7): `POST /api/feedback`, on the portal's address and on every trip's, for anyone signed in
 * (a follower too: it is about the app, not a change to a trip).
 *
 * The report is stored FIRST in the shared database (`feedback`), then made into a GitHub issue (its shape: worker/feedback-issue.ts;
 * its delivery, retry and one-issue guarantee: worker/github-issues.ts, shared with the routine's reports). With no token, or when GitHub
 * fails or is slow, the report stays and the 5-minute tick tries again: nothing is lost, and the person is told it was received either
 * way. A retry of the same report (the form's own id) changes nothing.
 *
 * One person may send FEEDBACK_PER_DAY reports in 24 hours, counted from the table. The log line (`feedback.sent`) carries the kind and
 * the area only: never the text, never a person.
 */
import { FeedbackBodySchema, FEEDBACK_PER_DAY, type FeedbackAnswer, type FeedbackContext } from "../src/shared/feedback";
import { membershipsOf } from "./accounts";
import { identityOf } from "./auth";
import type { App } from "./env";
import { deliverIssue } from "./github-issues";
import { err, parse } from "./http";
import { log } from "./log";
import { currentTripId } from "./trip-context";

const DAY_MS = 86_400_000;

export function registerFeedbackRoutes(app: App) {
  app.post("/feedback", async (c) => {
    const id = await identityOf(c.env, c.req.raw);
    if (!id) {
      log.reject("no_identity");
      return c.json({ error: "Unauthorized" }, 401, { "cache-control": "no-store" });
    }
    const [body, bad] = await parse(c, FeedbackBodySchema);
    if (bad) return bad;
    // On a trip's address the person must be on that trip; the role is the trip's record of them, not the page's word.
    const tripId = currentTripId() ?? null;
    let context: FeedbackContext = body.context;
    if (tripId) {
      const role = (await membershipsOf(c.env, id.user.id)).find((m) => m.trip_id === tripId)?.role;
      if (!role) {
        log.reject("not_on_trip");
        return err(c, 403, "Forbidden");
      }
      context = { ...context, area: "trip", role };
    } else if (context.area === "trip") {
      return err(c, 400, "area: a trip's feedback is sent from the trip");
    } else {
      context = { ...context, role: "none" };
    }
    const now = Date.now();
    const created = new Date(now).toISOString();
    // One statement: stored unless this person has sent their day's share. A report with this id already there is the same report again.
    const r = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO feedback (id, account_id, trip_id, kind, text, expected, context, created_at)
       SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE (SELECT COUNT(*) FROM feedback WHERE account_id=?2 AND created_at>?9) < ?10`,
    )
      .bind(body.id, id.user.id, tripId, body.kind, body.text, body.kind === "problem" ? (body.expected?.trim() || null) : null, JSON.stringify(context), created, new Date(now - DAY_MS).toISOString(), FEEDBACK_PER_DAY)
      .run();
    if (!r.meta.changes) {
      const same = await c.env.DB.prepare("SELECT 1 AS x FROM feedback WHERE id=? AND account_id=?").bind(body.id, id.user.id).first();
      if (same) return c.json({ received: true } satisfies FeedbackAnswer, 200, { "cache-control": "no-store" });
      log.reject("rate_limited");
      // 403, not 429: a trip's write queue tries a 429 again later, and the day's limit is not going to change in minutes.
      return c.json({ error: "Too many reports today", code: "daily_limit" }, 403, { "cache-control": "no-store" });
    }
    log.info("feedback.sent", { kind: body.kind, area: context.area });
    await deliverIssue(c.env, "feedback", body.id, now).catch(() => null);
    return c.json({ received: true } satisfies FeedbackAnswer, 200, { "cache-control": "no-store" });
  });
}

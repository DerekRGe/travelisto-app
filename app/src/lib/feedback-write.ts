/**
 * Feedback from inside a trip (roadmap U.7), as a queued write: sent from the phone while offline, it waits with the person's other writes
 * and goes when the connection is back (lib/write-queue.ts). It changes nothing in the trip, so there is nothing to show at once or to undo.
 * The kind is stored with each waiting write: never rename it. A person who may not write (a follower) sends it directly (components/FeedbackHost.tsx).
 */
import type { FeedbackAnswer, FeedbackBody } from "@/shared/feedback";
import { api } from "./people-api";
import { defineWrite } from "./write-queue";

export const feedbackWrite = defineWrite<{ body: FeedbackBody }, FeedbackAnswer>("feedback.send", {
  apply: (st) => st,
  // No idempotency key: the report carries its own id, and the Worker keeps the first one with that id (worker/feedback.ts).
  // The key is for writes with a receipt in the trip's database; this one is stored in the shared database.
  send: (a) => api<FeedbackAnswer>("POST", "/api/feedback", a.body),
  usageNames: ["feedback.send"],
  usage: () => ({ name: "feedback.send" }),
});

/** The direct send, for a person the write queue is not for. */
export const sendFeedbackDirect = (body: FeedbackBody) => api<FeedbackAnswer>("POST", "/api/feedback", body);

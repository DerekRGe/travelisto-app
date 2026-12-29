/**
 * Changing the status of a plan row (roadmap 3.3). A row with a status is never deleted: a decided-against option becomes
 * `rejected`, with a reason and the day it was decided (CLAUDE.md). The three things a person does are Choose, Shortlist and Reject
 * (and Restore, for a Prepare task or tip that was retired).
 */
import type { Row } from "@/shared/plan/source";

export type StatusAction = "choose" | "shortlist" | "reject" | "restore";

/** Statuses a person does not set by hand: a booking in the app moves a row there. */
const BOOKED = new Set(["booked", "confirmed"]);

/** The buttons a row offers: never the state it is already in, and a booked row is not moved back to "chosen". */
export function actionsFor(status: string, options: readonly string[]): StatusAction[] {
  const items = options.includes("chosen");
  if (!items) return status === "rejected" ? ["restore"] : ["reject"];
  const out: StatusAction[] = [];
  if (status !== "chosen" && !BOOKED.has(status)) out.push("choose");
  if (status !== "shortlisted" && !BOOKED.has(status)) out.push("shortlist");
  if (status !== "rejected") out.push("reject");
  else out.push("restore");
  return out;
}

export type StatusChange = { ok: true; row: Row } | { ok: false; problem: "reason" };

/**
 * The row after the action. Reject needs a reason, and sets `decided_on` to `today` (the trip's own day: lib/dates `tripToday`).
 * Choose also records the day. The reason stays when a rejected row is brought back: it is the history of why it was once not going.
 */
export function changeStatus(row: Row, action: StatusAction, today: string, reason = "", options: readonly string[] = []): StatusChange {
  switch (action) {
    case "reject": {
      const why = reason.trim();
      if (!why) return { ok: false, problem: "reason" };
      return { ok: true, row: { ...row, status: "rejected", reason: why, decided_on: today } };
    }
    case "choose":
      return { ok: true, row: { ...row, status: "chosen", decided_on: today } };
    case "shortlist":
      return { ok: true, row: { ...row, status: "shortlisted" } };
    case "restore":
      // A prepare task or tip goes back to active; an item that was rejected goes back to an idea.
      return { ok: true, row: { ...row, status: options.includes("active") ? "active" : "suggested" } };
  }
}

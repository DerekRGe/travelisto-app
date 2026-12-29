/**
 * What `GET /api/plan/draft` answers (roadmap 3.2, with the stamps of 3.3): the draft as a `PlanSource`, where it stands against
 * the published plan, and the time each row was last written. Shared by the Worker that sends it and the edit screens that read it.
 */
import type { PlanSource } from "./source";

/** The parts of the plan whose rows keep a stamp: the names the write routes use. */
export type StampedPart = "items" | "prep-tasks" | "prep-tips" | "images" | "days" | "changesets" | "pages" | "notes" | "budget";

export interface PlanStamps {
  /** `updated_at` of each row, by part and the row's key: what a write sends as `base`. */
  stamps: Record<StampedPart, Record<string, string>>;
  /**
   * `revision` of each row, by part and key (roadmap H.8): what a write sends as `base_revision`, beside or instead of `base`. It only goes
   * up, and two writes never share one (two writes in one millisecond can share a stamp). Optional only for an answer from a Worker before H.8.
   */
  revisions?: Record<StampedPart, Record<string, number>>;
  /** The counters of the budget rows, in the order the draft lists them (a budget row has no key in its record). */
  budgetIds: number[];
}

export interface DraftAnswer extends PlanStamps {
  source: PlanSource;
  /** The newest published version, or null. */
  version: number | null;
  /** Changes since it. */
  unpublished: number;
  /** The draft's generation (roadmap H.8): sent back with a reset, a roll back or a whole-draft PUT, which are refused (409 `draft_changed`) once the draft moved on. */
  generation?: string;
}

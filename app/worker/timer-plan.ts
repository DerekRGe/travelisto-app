/**
 * What the timer's plan jobs share (worker/timer-bookings.ts, worker/timer-stops.ts): a way to change the plan that is the routine's own.
 *
 * A job works out its changes as `PlanEdit`s, tries them on a copy of the draft and keeps only what leaves the draft passing every check
 * (`passes`: the publish's own check), so a job never makes the draft unpublishable. What it keeps it writes with `changeStatements`, the
 * statements of the plan's own write path (the same schema, the same change log, the same fence on the row's revision), as the assistant
 * (`triage`) under the timer's run id, and publishes with the same guarded publish the routine's `plan publish --triage-since` uses:
 * refused, and left in the draft for review, when anyone else has unpublished work in it.
 */
import { photoRuleOf } from "../src/shared/photo-rule";
import { ITEM_COLLECTIONS, type PlanSource, type Row } from "../src/shared/plan/source";
import { rosterNow } from "./accounts";
import { now } from "./db";
import type { Env } from "./env";
import { hasFiles } from "./files";
import { days, items } from "./plan/collections";
import { checkDraft, publishPlan, readDraft, readTriageDraftStatus } from "./plan/publish";
import { TRIAGE } from "./plan/store";
import { changeStatements, readRow } from "./plan/write";
import { tripData } from "./trip-context";

/** One change to the plan, made to a row as it is when it is written. */
export type PlanEdit =
  | { type: "item"; id: string; set: Row }
  | { type: "day"; date: string; set?: Record<string, unknown>; stops?: { from: string; to: unknown[] } };

/** The draft as a job read it, and where it stood (the generation a guarded publish measures from). */
export interface OpenDraft {
  source: PlanSource;
  generation: string;
}

/** Why the plan jobs were left for later (the `timer.skipped` reasons that belong to the draft). */
export type DraftRefusal = "draft_unpublished" | "no_storage";

/** The item's row and the table it is in, or null. */
export function findItem(source: PlanSource, id: string): { coll: (typeof ITEM_COLLECTIONS)[number]; row: Row } | null {
  for (const coll of ITEM_COLLECTIONS) {
    const row = source.items[coll].rows.find((r) => r.id === id);
    if (row) return { coll, row };
  }
  return null;
}

/** A day's front matter, or undefined when the plan has no file for it. */
export const dayData = (source: PlanSource, date: string): Record<string, unknown> | undefined => source.days.find((d) => d.name === `${date}.md`)?.data;

/** `source` with the edits made (a copy), or null when an edit names a row the plan does not have. */
export function withEdits(source: PlanSource, edits: readonly PlanEdit[]): PlanSource | null {
  const next = structuredClone(source);
  for (const e of edits) {
    if (e.type === "item") {
      const found = findItem(next, e.id);
      if (!found) return null;
      Object.assign(found.row, e.set);
    } else {
      const doc = next.days.find((d) => d.name === `${e.date}.md`);
      if (!doc) return null;
      if (e.stops) doc.data.stops = structuredClone(e.stops.to);
      Object.assign(doc.data, e.set);
    }
  }
  return next;
}

/**
 * The draft, when a job may work in it: files can be stored and nobody else's work is unpublished in it. (It need not pass every check as it
 * is: a booking can be the very thing a draft fails on, a night with no hotel. A job keeps a change only when the draft with it passes.)
 */
export async function openDraft(env: Env): Promise<OpenDraft | DraftRefusal> {
  if (!hasFiles(env)) return "no_storage";
  const db = tripData();
  const status = await readTriageDraftStatus(db);
  if (status.otherUnpublished > 0) return "draft_unpublished";
  const draft = await readDraft(db);
  if (draft.generation !== status.generation) return "draft_unpublished"; // it moved between the two reads: try again next tick
  return { source: draft.source, generation: draft.generation };
}

/** Whether the plan passes every check the publish makes. */
export async function passes(env: Env, source: PlanSource): Promise<boolean> {
  return (await checkDraft(env, source, now())).ok;
}

const isMember = () => {
  const people = rosterNow().people;
  return (id: string) => people.has(id);
};

/**
 * The statements that write `edits` through the plan's own checks, as the assistant under the timer's run: one change per row, the edits
 * of a row made in order. `rows`: how many rows they change. Null when a row is gone, a day's stops no longer are what the job folded, or
 * a row's check refuses it. The caller runs them in ONE batch fenced on the draft's generation the job read (`commitPlanJobs`, worker/timer.ts),
 * so they are stored all together, with what the job marks done, or not at all.
 */
export async function editStatements(env: Env, edits: readonly PlanEdit[], run: string, at: string): Promise<{ statements: D1PreparedStatement[]; rows: number } | null> {
  const db = tripData();
  const opts = { run, photoRule: photoRuleOf(env.PHOTO_RULE) };
  const member = isMember();
  // Each row once, its edits in order: two writes of one row in one batch would leave the second fenced out by the first's revision.
  const byRow = new Map<string, PlanEdit[]>();
  for (const e of edits) {
    const key = e.type === "item" ? `item:${e.id}` : `day:${e.date}`;
    byRow.set(key, [...(byRow.get(key) ?? []), e]);
  }
  const statements: D1PreparedStatement[] = [];
  let rows = 0;
  for (const list of byRow.values()) {
    const first = list[0];
    const coll = first.type === "item" ? items : days;
    const keys = [first.type === "item" ? first.id : first.date];
    const stored = await readRow(db, coll, keys);
    if (!stored?.view.data) return null;
    const data: Record<string, unknown> = { ...stored.view.data };
    for (const e of list) {
      if (e.type === "item") Object.assign(data, e.set);
      else {
        if (e.stops) {
          if (JSON.stringify(data.stops ?? []) !== e.stops.from) return null;
          data.stops = e.stops.to;
        }
        Object.assign(data, e.set);
      }
    }
    const input = first.type === "item" ? { kind: stored.view.kind, data } : { data, body: stored.view.body };
    const r = changeStatements(db, coll, keys, stored, input, TRIAGE, at, member, opts);
    if (!r.ok) return null;
    if (r.statements.length) rows++;
    statements.push(...r.statements);
  }
  return { statements, rows };
}

/** Publishes what the timer wrote, guarded as the routine's own publish is: only if the draft holds nothing but this run's work. */
export async function publishRun(env: Env, open: OpenDraft, run: string, summary: string): Promise<boolean> {
  const r = await publishPlan(env, tripData(), TRIAGE, summary, now(), undefined, { generation: open.generation, run });
  return r.status === 200;
}

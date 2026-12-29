/**
 * The plan's history from the Worker (worker/plan/history.ts): versions, the change log, roll back and discard. Reads are plain calls;
 * the two writes need a connection (a roll back queued offline would be a promise nobody keeps), so they are never queued.
 *
 *   const { versions } = await fetchVersions();
 *   const { changes, next, total } = await fetchChanges({ version: 2 });
 *   describeChange(change)   // { headline, details } in the current language, values from the data
 */
import { t } from "@/i18n";
import { tripSettings } from "@/shared/trip-settings";
import type { ChangeDiff, FieldDiff, StopDiff } from "@/shared/plan/diff";
import { fmtDate } from "./dates";
import { clockTime24 } from "./time-format";
import { assistantAuthor } from "./assistant";
import { api } from "./people-api";
import { fieldLabel } from "./plan-field-label";

export interface PlanVersion {
  version: number;
  published_at: string;
  by: string;
  by_id: string;
  summary: string | null;
  counts: { days?: number; pages?: number } | null;
  restored_from: number | null;
  restorable: boolean;
}

export interface PlanChange {
  id: number;
  at: string;
  by: string;
  by_id: string;
  tbl: string;
  row: string;
  action: "add" | "change" | "remove";
  /** null: not published yet. 0: discarded. */
  version: number | null;
  discarded: boolean;
  event?: "replace" | "reset" | "restore";
  of?: number;
  diff: ChangeDiff | null;
}

export interface ChangePage {
  changes: PlanChange[];
  /** All the lines matching, not only this page. */
  total: number;
  /** Pass as `before` to get the next, older page; null at the end. */
  next: number | null;
}

/** The last publish that did not go through (worker/plan/publish-state.ts): refused by the checks, or failed half-way. Null once a publish has gone through. */
export type PublishFailure = { at: string; by: string; by_id: string } & ({ kind: "errors"; count: number; messages: string[] } | { kind: "failed"; step: "build" | "files" | "record" });

export const fetchVersions = () => api<{ versions: PlanVersion[]; last_publish_failure: PublishFailure | null }>("GET", "/api/plan/versions");
export function fetchChanges(opts: { version?: number | "draft"; before?: number | null; limit?: number }): Promise<ChangePage> {
  const q = new URLSearchParams();
  if (opts.version !== undefined) q.set("version", String(opts.version));
  if (opts.before) q.set("before", String(opts.before));
  if (opts.limit) q.set("limit", String(opts.limit));
  return api<ChangePage>("GET", `/api/plan/changes?${q}`);
}
export const restoreVersion = (n: number, discard: boolean) => api<{ version: number; restored_from: number; discarded: number }>("POST", `/api/plan/versions/${n}/restore`, discard ? { discard: true } : {});
export const resetDraft = () => api<{ reset: boolean; version: number; discarded: number; unpublished: number }>("POST", "/api/plan/draft/reset", {});

/** Who published or changed it, as shown: a person by the name the Worker gave, the assistant (`triage`) as Robotita (src/lib/assistant.ts). */
export const author = (x: { by: string; by_id: string }): string => assistantAuthor(x.by_id, x.by);

/** A moment as the trip keeps time: the date and the 24-hour clock in the trip's own zone. */
export function inTripTime(iso: string): { date: string; time: string } {
  const at = Date.parse(iso);
  const zone = tripSettings().timeZone;
  // en-CA writes a date as 2027-02-10, which is the ISO form the date helpers take.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  return { date: fmtDate(day, true), time: clockTime24(at, zone) };
}

const fieldName = fieldLabel;

function fieldLine(f: FieldDiff): string {
  const name = fieldName(f.field);
  const l = t.history.line;
  if (f.long) return l.fieldLong(name, f.long.from, f.long.to);
  if (f.op === "added") return l.fieldAdded(name, f.to ?? "");
  if (f.op === "removed") return l.fieldRemoved(name, f.from ?? "");
  return l.fieldChanged(name, f.from ?? "", f.to ?? "");
}

function stopLines(s: StopDiff): string[] {
  const l = t.history.line;
  const head = s.op === "added" ? l.stopAdded(s.title, s.to ?? 0) : s.op === "removed" ? l.stopRemoved(s.title) : s.op === "moved" ? l.stopMoved(s.title, s.from ?? 0, s.to ?? 0) : l.stopChanged(s.title);
  return [head, ...(s.fields ?? []).map((f) => `${s.title}: ${fieldLine(f)}`)];
}

/** What the thing is called: "Restaurant \"Fish Shack\"", "Day 10 Feb". */
function subject(c: PlanChange): string {
  const d = c.diff && c.diff.kind === "row" ? c.diff : null;
  const kind = c.tbl === "plan_items" && d?.itemKind ? (t.history.kinds[d.itemKind] ?? d.itemKind) : (t.history.tables[c.tbl] ?? c.tbl);
  const name = c.tbl === "plan_days" ? fmtDate(c.row, true) : d?.label;
  return name ? `${kind} "${name}"` : kind;
}

/** One line of the log as words: a headline, and the details under it (a field per line). */
export function describeChange(c: PlanChange): { headline: string; details: string[] } {
  const l = t.history.line;
  if (c.event === "reset") return { headline: l.reset, details: [] };
  if (c.event === "restore") return { headline: l.restore(c.of ?? 0), details: [] };
  const diff = c.diff;
  if (!diff) return { headline: subject(c), details: [l.noDetail] };
  if (diff.kind === "counts") {
    const changed = diff.parts.filter((p) => p.from !== p.to).map((p) => l.partCount(t.history.parts[p.part] ?? p.part, p.from, p.to));
    return { headline: l.replace, details: changed };
  }
  if (diff.kind === "order") return { headline: l.order(diff.collection ? (t.history.kinds[diff.collection] ?? diff.collection) : "", diff.moved), details: [] };
  const what = subject(c);
  if (c.action === "add") return { headline: l.added(what), details: [] };
  if (c.action === "remove") return { headline: l.removed(what), details: [] };
  return { headline: l.changed(what), details: [...diff.fields.map(fieldLine), ...(diff.stops ?? []).flatMap(stopLines)] };
}

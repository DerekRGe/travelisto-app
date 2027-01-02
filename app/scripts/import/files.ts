/**
 * Step 5 of the importer: the old bucket's objects. Three kinds, three ways in:
 *
 *   plan photos     `img/<12 hex>-<t|m|f>.webp`, named by the plan's images table. Uploaded through `PUT /api/triage/images/<name>`
 *                   (the route `scripts/images.ts push` uses), then listed back.
 *   tickets, forwarded-email files   `attachments.r2_key` of the converted database (`emails/...`, `uploads/...`). The database rows
 *                   keep their old keys, so each object must land under exactly that key.
 *   journal photos  `journal_photos.r2_key` (`journal/<post>/<photo>`), same rule.
 *
 * The last two go in through the operator route `PUT /api/admin/trips/:id/files/<key>` (roadmap 3.12), which stores the body under that
 * exact key in the trip's own files. The importer runs no bucket command and writes no script (the old `r2-put.sh` fallback is gone:
 * a second way to reach the bucket is a second thing to get wrong, and the route needs only the token the database import has).
 * Whether every key the rows name is in the directory is checked here, before anything is uploaded.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlanSource } from "../../src/shared/plan/source";
import { ruleForKey } from "../../src/shared/file-keys";
import { type ApiConfig, attachmentOpens, fileList, filePut, imageNames, imagePut } from "./api";

/** The photo objects the plan's images table names. */
export function imageObjects(source: PlanSource): string[] {
  const names = new Set<string>();
  for (const r of source.images.rows) {
    const file = (r.file ?? "").trim();
    if (!file) continue;
    for (const size of ["t", "m", "f"]) names.add(`img/${file}-${size}.webp`);
  }
  return [...names].sort();
}

/** The file for a key, if it is inside `dir` (a key from a database never reaches outside the folder). */
export function localFile(dir: string, key: string): string | null {
  const root = path.resolve(dir);
  const abs = path.resolve(root, key);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  return abs;
}

export interface FileCheck {
  /** Keys that were looked for, by group. */
  wanted: Record<string, number>;
  present: Record<string, number>;
  /** Keys that are not in the directory, `group: key`. Keys are storage paths, not personal data. */
  missing: string[];
}

export function checkFiles(dir: string, groups: Record<string, string[]>): FileCheck {
  const out: FileCheck = { wanted: {}, present: {}, missing: [] };
  for (const [group, keys] of Object.entries(groups)) {
    out.wanted[group] = keys.length;
    out.present[group] = 0;
    for (const key of keys) {
      const f = localFile(dir, key);
      if (f && existsSync(f) && statSync(f).isFile()) out.present[group]++;
      else out.missing.push(`${group}: ${key}`);
    }
  }
  return out;
}

/** A file the rows name: its key, and the type the row recorded for it. */
export interface StoredFile {
  key: string;
  contentType: string;
}

/** Keys (and types) the engine's file route would refuse, from the same rules (src/shared/file-keys.ts): found on this machine, before anything is sent. */
export function refusedByEngine(files: readonly StoredFile[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    const r = ruleForKey(f.key);
    if (!r.ok) out.push(`${f.key}: ${r.reason}`);
    else if (!r.rule.types.includes(f.contentType)) out.push(`${f.key}: type ${f.contentType || "(none)"} is not one of ${r.rule.types.join(", ")}`);
  }
  return out;
}

const CONCURRENCY = 4;

export interface StoredReport {
  uploaded: number;
  /** Already on the trip with the same size: left alone, which is what makes a second run finish a first. */
  skipped: number;
  /** `key: why`, for a key that could not be put, is on the trip at another size, or is not there afterwards. */
  problems: string[];
}

const listTops = async (cfg: ApiConfig, tripId: string, tops: string[]) => {
  const have = new Map<string, number>();
  for (const top of tops) for (const [k, n] of await fileList(cfg, tripId, top)) have.set(k, n);
  return have;
};

/**
 * Put tickets and journal photos under the keys the rows name, through `PUT /api/admin/trips/:id/files/<key>` (create-only: a key
 * that is already on the trip is never overwritten), a few at a time. A key present with the file's own size is skipped, so a run
 * that stopped halfway is finished by running it again. Then every key is listed back from the engine and must be there at the
 * file's size: the check the old `r2-put.sh` could not make.
 */
export async function uploadStored(cfg: ApiConfig, tripId: string, dir: string, files: readonly StoredFile[]): Promise<StoredReport> {
  const report: StoredReport = { uploaded: 0, skipped: 0, problems: [] };
  const tops = [...new Set(files.map((f) => `${f.key.split("/")[0]}/`))];
  const have = await listTops(cfg, tripId, tops);
  const queue: { f: StoredFile; abs: string }[] = [];
  for (const f of files) {
    const abs = localFile(dir, f.key);
    if (!abs || !existsSync(abs)) {
      report.problems.push(`${f.key}: not in ${dir}`);
      continue;
    }
    const size = statSync(abs).size;
    if (!have.has(f.key)) queue.push({ f, abs });
    else if (have.get(f.key) === size) report.skipped++;
    else report.problems.push(`${f.key}: the trip already holds it at ${have.get(f.key)} bytes, the file is ${size}`);
  }
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const { f, abs } = queue[next++];
      try {
        await filePut(cfg, tripId, f.key, readFileSync(abs), f.contentType);
        report.uploaded++;
      } catch (e) {
        report.problems.push(`${f.key}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  // Verify through the route, not from the record of what was sent.
  const after = await listTops(cfg, tripId, tops);
  for (const f of files) {
    const abs = localFile(dir, f.key);
    if (!abs || !existsSync(abs) || report.problems.some((p) => p.startsWith(`${f.key}:`))) continue;
    const size = statSync(abs).size;
    if (!after.has(f.key)) report.problems.push(`${f.key}: not on the trip after the upload`);
    else if (after.get(f.key) !== size) report.problems.push(`${f.key}: on the trip at ${after.get(f.key)} bytes, the file is ${size}`);
  }
  return report;
}

/** Upload the plan's photos that the trip does not have yet. Returns what was uploaded and what the trip lacks afterwards. */
export async function uploadImages(cfg: ApiConfig, dir: string, keys: string[]): Promise<{ uploaded: number; stillMissing: string[] }> {
  const have = new Set(await imageNames(cfg));
  let uploaded = 0;
  for (const key of keys) {
    const name = key.slice("img/".length);
    if (have.has(name)) continue;
    const f = localFile(dir, key);
    if (!f || !existsSync(f)) continue;
    await imagePut(cfg, name, readFileSync(f));
    uploaded++;
  }
  const after = new Set(await imageNames(cfg));
  return { uploaded, stillMissing: keys.filter((k) => !after.has(k.slice("img/".length))) };
}

/** Which of the imported ticket rows open through the engine. Stops at the first one the request limit keeps refusing: the rest are `unchecked`. */
export async function attachmentsOpen(cfg: ApiConfig, ids: string[]): Promise<{ opens: number; failed: string[]; unchecked: number }> {
  let opens = 0;
  const failed: string[] = [];
  for (const [i, id] of ids.entries()) {
    const answer = await attachmentOpens(cfg, id);
    if (answer === "not checked") return { opens, failed, unchecked: ids.length - i };
    if (answer === "opens") opens++;
    else failed.push(id);
  }
  return { opens, failed, unchecked: 0 };
}

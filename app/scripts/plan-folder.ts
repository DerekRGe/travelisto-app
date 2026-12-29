/**
 * Reads a plan folder (markdown + CSV; fixtures/trips/lisbon-porto, or TRIP_CONTENT_ROOT) into a `PlanSource`
 * (src/shared/plan/source.ts): plain data, before any validation. Node only. The checks and the four content files are
 * `buildPlan` (src/shared/plan/build.ts), which does not know folders exist.
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import matter from "gray-matter";
import Papa from "papaparse";
import { byText, CSV_FILES, emptyTable, ITEM_COLLECTIONS, jsonSafe, type CsvTable, type DocFile, type ItemCollection, type NoteFile, type PageFile, type PlanSource, type Row } from "../src/shared/plan/source";
import { PUBLISHED_DIRS } from "../src/shared/plan/date-checks";

/** Folders under the plan root whose text files are notes (not pages) that tools read. Dot files in them are caches, not the plan. */
const NOTE_DIRS = ["i18n"];
const NOTE_EXTENSIONS = /\.(md|json|txt)$/;

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === "days" ? [] : walk(p);
    return d.name.endsWith(".md") ? [p] : [];
  });
}

// git dates: --relative, because the plan may be a folder inside a bigger repo (like fixtures/trips/lisbon-porto), and only that folder counts.
// --no-renames: to call a moved file a rename git compares old contents with new, and a pipeline checkout holds no old contents
// and cannot fetch them (roadmap T.18); the log would fail and every page would lose its date.
export function gitDates(root: string): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const log = execSync("git log --relative --no-renames --format=%x00%cs --name-only", { cwd: root, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] });
    let date = "";
    for (const line of log.split("\n")) {
      if (line.startsWith("\0")) date = line.slice(1);
      else if (line && !map.has(line)) map.set(line, date);
    }
  } catch {
    /* no git here: dates are optional. A shallow clone just dates every file with the checked-out commit. */
  }
  return map;
}

/** The commit the plan folder is at, if it is in a git checkout. */
export function gitCommit(root: string): string | undefined {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

/** Which of the parser's complaints a table keeps: all of them (the item files, prep, photos), only a row with too many fields (retired facts), or none. */
type Errors = "all" | "too-many-fields" | "none";

/**
 * One CSV file as the source keeps it: every cell as written, history marks and spaces included (the date checks read the marks, src/shared/plan/date-checks.ts;
 * `buildPlan` strips and trims what it publishes, src/shared/plan/build.ts). Only the parser's own `__parsed_extra` is dropped: its error already says the row is too long.
 */
function readTable(root: string, file: string, errors: Errors): CsvTable {
  const abs = path.join(root, file);
  if (!fs.existsSync(abs)) return emptyTable(file);
  const parsed = Papa.parse<Row>(fs.readFileSync(abs, "utf8"), { header: true, skipEmptyLines: "greedy" });
  const rows = parsed.data.map((row) => {
    const { __parsed_extra: _extra, ...rest } = row as Row & { __parsed_extra?: unknown };
    return rest as Row;
  });
  const kept = errors === "all" ? parsed.errors : errors === "too-many-fields" ? parsed.errors.filter((e) => e.code === "TooManyFields") : [];
  return { file, present: true, columns: parsed.meta.fields ?? [], rows, parseErrors: kept.map((e) => ({ row: e.row ?? 0, message: e.message })) };
}

function readDocs(dir: string, accept: (name: string) => boolean): DocFile[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(accept)
    .sort(byText)
    .map((name) => {
      const { data, content } = matter(fs.readFileSync(path.join(dir, name), "utf8"));
      return { name, data: jsonSafe(data) as Record<string, unknown>, body: content };
    });
}

export function readPlanFolder(root: string): PlanSource {
  const dates = gitDates(root);
  const rel = (p: string) => path.relative(root, p).split(path.sep).join("/");

  const pages: PageFile[] = PUBLISHED_DIRS.flatMap((d) => walk(path.join(root, d)))
    .map(rel)
    .sort(byText)
    .map((p) => {
      const { data, content } = matter(fs.readFileSync(path.join(root, p), "utf8"));
      const page: PageFile = { path: p, data: jsonSafe(data) as Record<string, unknown>, body: content };
      const updated = dates.get(p);
      if (updated !== undefined) page.updated = updated;
      return page;
    });

  const notes: NoteFile[] = NOTE_DIRS.flatMap((d) => {
    const dir = path.join(root, d);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith(".") && NOTE_EXTENSIONS.test(e.name))
      .map((e) => ({ path: `${d}/${e.name}`, body: fs.readFileSync(path.join(dir, e.name), "utf8") }));
  }).sort((a, b) => byText(a.path, b.path));

  return {
    items: Object.fromEntries(ITEM_COLLECTIONS.map((c) => [c, readTable(root, CSV_FILES[c], "all")])) as Record<ItemCollection, CsvTable>,
    prepTasks: readTable(root, CSV_FILES.prepTasks, "all"),
    prepTips: readTable(root, CSV_FILES.prepTips, "all"),
    images: readTable(root, CSV_FILES.images, "all"),
    budget: readTable(root, CSV_FILES.budget, "none"),
    aliases: readTable(root, CSV_FILES.aliases, "none"),
    retiredFacts: readTable(root, CSV_FILES.retiredFacts, "too-many-fields"),
    days: readDocs(path.join(root, "itinerary", "days"), (n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)),
    changesets: readDocs(path.join(root, "data", "changesets"), (n) => n.endsWith(".md") && !n.startsWith("_")),
    pages,
    notes,
  };
}

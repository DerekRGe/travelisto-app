/**
 * Safe edits to the plan's CSV rows, so nobody (Claude included) hand-edits a 30-column line.
 *
 *   npx tsx scripts/data.ts find <text>                         ids whose name/id (or prep title/text) contains <text>
 *   npx tsx scripts/data.ts get <id>                            one row (non-empty fields)
 *   npx tsx scripts/data.ts set <id> field=value [field=value…] change fields (field= clears one)
 *   npx tsx scripts/data.ts set <id> f=v + <id2> f=v …          several rows of one file at once, validated together
 *                                                               (e.g. renumbering destinations' `order`)
 *   npx tsx scripts/data.ts add <file> field=value [field=value…] add a row (file: restaurants, hotels, …, budget)
 *                                                               where an idea came from (restaurants, shopping, experiences):
 *                                                               set <id> source_type=tiktok source_url=https://… added_on=2026-11-14
 *   npx tsx scripts/data.ts choose <id>                        status chosen + decided_on today
 *   npx tsx scripts/data.ts reject <id> --reason "<why>"        status rejected + reason + decided_on today
 *   npx tsx scripts/data.ts budget                              budget lines with their numbers
 *   npx tsx scripts/data.ts set budget:<line> field=value …     change a budget line (e.g. item_id=…)
 *
 * Every change is checked against the row's schema (src/shared/schema.ts) before anything is written,
 * then the whole plan is validated (build-content --check). If that fails, the file is put back
 * exactly as it was and the errors are printed, so the repo is never left invalid.
 */
import "./use-trip-settings"; // first: installs the plan folder's trip.json before the modules below are evaluated
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import type { z } from "zod";
import { BudgetRow, Destination, Experience, Hotel, Place, PrepTask, PrepTip, Restaurant, Shop, TransportLeg } from "../src/shared/schema";
import { buildContent, optionsFromProcess } from "./build-content";
import { APP_DIR, contentRoot } from "./content-root";
import { tripSettings } from "../src/shared/trip-settings";

/** The plan folder this run edits: TRIP_REPO, then TRIP_CONTENT_ROOT, then the fixture trip (scripts/content-root.ts). `runData` sets it for one call. */
let REPO = contentRoot();
/** Where this run's output goes: the console for the command, a list for a caller that runs it in its own process (scripts/data.test.ts). */
let say: (line: string) => void = (line) => console.log(line);

/** Short name → file and schema. Same files and schemas as build-content.ts. */
const FILES: Record<string, { file: string; schema: z.ZodType<unknown> }> = {
  destinations: { file: "data/destinations.csv", schema: Destination },
  hotels: { file: "research/hotels/options.csv", schema: Hotel },
  restaurants: { file: "data/restaurants.csv", schema: Restaurant },
  shopping: { file: "data/shopping.csv", schema: Shop },
  experiences: { file: "data/experiences.csv", schema: Experience },
  transport: { file: "data/transport.csv", schema: TransportLeg },
  places: { file: "data/places.csv", schema: Place },
  "prep-tasks": { file: "data/prep-tasks.csv", schema: PrepTask },
  "prep-tips": { file: "data/prep-tips.csv", schema: PrepTip },
};
const BUDGET = { file: "budget/budget.csv", schema: BudgetRow as z.ZodType<unknown> };

type Row = Record<string, string>;
interface Table {
  file: string;
  schema: z.ZodType<unknown>;
  fields: string[];
  rows: Row[];
  raw: string;
}

class UsageError extends Error {}

function load(t: { file: string; schema: z.ZodType<unknown> }): Table {
  const raw = fs.readFileSync(path.join(REPO, t.file), "utf8");
  const parsed = Papa.parse<Row>(raw, { header: true, skipEmptyLines: "greedy" });
  return { ...t, fields: parsed.meta.fields ?? [], rows: parsed.data, raw };
}

/** Minimal quoting and "\n", which reproduces the existing files byte for byte. */
function serialise(t: Table): string {
  return `${Papa.unparse({ fields: t.fields, data: t.rows.map((r) => t.fields.map((f) => r[f] ?? "")) }, { newline: "\n" })}\n`;
}

const tripToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: tripSettings().timeZone }).format(new Date());

/** The row's schema errors, if any, as "field: message". */
function schemaErrors(t: Table, row: Row): string[] {
  const r = t.schema.safeParse(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, (v ?? "").trim()])));
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".") || "row"}: ${i.message}`);
}

function findRow(id: string): { t: Table; i: number } {
  const budget = id.match(/^budget:(\d+)$/);
  if (budget) {
    const t = load(BUDGET);
    const i = Number(budget[1]) - 2; // CSV line number (line 1 is the header)
    if (i < 0 || i >= t.rows.length) throw new UsageError(`no budget line ${budget[1]} (run: data.ts budget)`);
    return { t, i };
  }
  for (const spec of Object.values(FILES)) {
    const t = load(spec);
    const i = t.rows.findIndex((r) => r.id === id);
    if (i >= 0) return { t, i };
  }
  throw new UsageError(`no row with id "${id}" (try: data.ts find <text>)`);
}

function parseAssignments(args: string[], fields: string[]): Row {
  const out: Row = {};
  for (const a of args) {
    const eq = a.indexOf("=");
    if (eq < 1) throw new UsageError(`expected field=value, got "${a}"`);
    const key = a.slice(0, eq);
    if (!fields.includes(key)) throw new UsageError(`unknown field "${key}". Fields: ${fields.join(", ")}`);
    out[key] = a.slice(eq + 1);
  }
  return out;
}

/** Write the table, validate the whole plan, and restore the original file if it doesn't pass. */
/**
 * What the check after a write looks at. It used to be `build-content.ts --check` started in `app/`, so a relative
 * CONTENT_OUT still means a folder under `app/`, wherever this command was started from.
 */
export function validationOptions(repo: string, env: NodeJS.ProcessEnv = process.env) {
  return { ...optionsFromProcess(env, ["--check"], APP_DIR), repo };
}

function commit(t: Table, summary: string) {
  const abs = path.join(REPO, t.file);
  fs.writeFileSync(abs, serialise(t));
  const messages: string[] = [];
  const keep = (line: string) => void messages.push(line);
  let valid = false;
  try {
    // The same check as `npm run validate`, in this process (it writes nothing).
    valid = buildContent(validationOptions(REPO), { log: () => {}, warn: keep, error: keep });
  } catch (e) {
    keep(e instanceof Error ? e.message : String(e));
  }
  if (!valid) {
    fs.writeFileSync(abs, t.raw);
    throw new UsageError(`not saved: the plan would no longer validate. ${t.file} is unchanged.\n${messages.join("\n").trim()}`);
  }
  say(`${summary}\n  (${t.file}; plan validates)`);
}

function change(id: string, updates: Row, label: string) {
  const { t, i } = findRow(id);
  const before = t.rows[i];
  for (const k of Object.keys(updates)) if (!t.fields.includes(k)) throw new UsageError(`unknown field "${k}" in ${t.file}`);
  if (updates.status === "booked" || updates.status === "confirmed")
    throw new UsageError("not saved: bookings live in the app. Record one with `npx tsx scripts/triage-client.ts book <file.json>` (/log-booking); the row stays chosen.");
  const after = { ...before, ...updates };
  const errs = schemaErrors(t, after);
  if (errs.length) throw new UsageError(`not saved: ${errs.join("; ")}`);
  const diffs = Object.keys(updates)
    .filter((k) => (before[k] ?? "") !== updates[k])
    .map((k) => `  ${k}: ${before[k] || "(empty)"} → ${updates[k] || "(empty)"}`);
  if (!diffs.length) return say(`${id}: nothing to change`);
  t.rows[i] = after;
  commit(t, `${label} ${id}\n${diffs.join("\n")}`);
}

/** Several rows of one file in one validated write. */
function changeMany(edits: { id: string; assignments: string[] }[]) {
  const { t } = findRow(edits[0].id);
  const lines: string[] = [];
  for (const e of edits) {
    const i = t.rows.findIndex((r) => r.id === e.id);
    if (i < 0) throw new UsageError(`"${e.id}" isn't in ${t.file}: rows changed together must be in one file`);
    const updates = parseAssignments(e.assignments, t.fields);
    if (updates.status === "booked" || updates.status === "confirmed") throw new UsageError("not saved: bookings live in the app (/log-booking); the row stays chosen.");
    const before = t.rows[i];
    const after = { ...before, ...updates };
    const errs = schemaErrors(t, after);
    if (errs.length) throw new UsageError(`not saved: ${e.id}: ${errs.join("; ")}`);
    const diffs = Object.keys(updates)
      .filter((k) => (before[k] ?? "") !== updates[k])
      .map((k) => `  ${k}: ${before[k] || "(empty)"} → ${updates[k] || "(empty)"}`);
    if (diffs.length) lines.push(`updated ${e.id}`, ...diffs);
    t.rows[i] = after;
  }
  if (!lines.length) return say("nothing to change");
  commit(t, lines.join("\n"));
}

const nameOf = (r: Row) => r.name_en || r.title || r.item || [r.from_city, r.to_city].filter(Boolean).join(" → ") || "";

function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "find": {
      const q = rest.join(" ").toLowerCase();
      if (!q) throw new UsageError("usage: data.ts find <text>");
      for (const [name, spec] of Object.entries(FILES)) {
        for (const r of load(spec).rows) {
          if ([r.id, r.name_en, r.name_local, r.city, r.title, r.body, r.why, r.steps].some((v) => v?.toLowerCase().includes(q))) say(`${r.id}\t${r.status || "-"}\t${name}\t${nameOf(r)}`);
        }
      }
      return;
    }
    case "get": {
      if (!rest[0]) throw new UsageError("usage: data.ts get <id>");
      const { t, i } = findRow(rest[0]);
      say(`# ${t.file}`);
      for (const f of t.fields) if (t.rows[i][f]) say(`${f}: ${t.rows[i][f]}`);
      return;
    }
    case "set": {
      // "set a x=1 + b x=2": rows of one file changed together, so a rule that spans rows (destinations' order) can pass.
      const groups: string[][] = [[]];
      for (const a of rest) a === "+" ? groups.push([]) : groups.at(-1)!.push(a);
      if (groups.some((g) => g.length < 2)) throw new UsageError("usage: data.ts set <id> field=value [field=value…] [+ <id> field=value…]");
      if (groups.length === 1) {
        const [id, ...assignments] = groups[0];
        const { t } = findRow(id);
        return change(id, parseAssignments(assignments, t.fields), "updated");
      }
      return changeMany(groups.map(([id, ...assignments]) => ({ id, assignments })));
    }
    case "choose": {
      if (!rest[0]) throw new UsageError("usage: data.ts choose <id>");
      const { t, i } = findRow(rest[0]);
      if (t.rows[i].status === "chosen") return say(`${rest[0]}: already chosen (${t.rows[i].decided_on || "no date"})`);
      return change(rest[0], { status: "chosen", decided_on: tripToday(), reason: "" }, "chose");
    }
    case "reject": {
      const id = rest[0];
      const r = rest.indexOf("--reason");
      const reason = r >= 0 ? rest[r + 1]?.trim() : "";
      if (!id || !reason) throw new UsageError('usage: data.ts reject <id> --reason "<why>"');
      return change(id, { status: "rejected", reason, decided_on: tripToday() }, "rejected");
    }
    case "add": {
      const [name, ...assignments] = rest;
      const spec = name === "budget" ? BUDGET : FILES[name];
      if (!spec) throw new UsageError(`usage: data.ts add <${[...Object.keys(FILES), "budget"].join("|")}> field=value …`);
      const t = load(spec);
      const row: Row = Object.fromEntries(t.fields.map((f) => [f, ""]));
      Object.assign(row, parseAssignments(assignments, t.fields));
      if (spec !== BUDGET) {
        if (!row.id) throw new UsageError("add needs id=<kebab-case id with a city prefix, e.g. bj-…>");
        for (const other of Object.values(FILES)) {
          if (load(other).rows.some((r) => r.id === row.id)) throw new UsageError(`id "${row.id}" is already used in ${other.file}`);
        }
      }
      const errs = schemaErrors(t, row);
      if (errs.length) throw new UsageError(`not saved: ${errs.join("; ")}`);
      t.rows.push(row);
      return commit(t, spec === BUDGET ? `added budget:${t.rows.length + 1} ${row.item}` : `added ${row.id} (${row.status}) ${nameOf(row)}`);
    }
    case "budget": {
      const t = load(BUDGET);
      t.rows.forEach((r, i) => say(`budget:${i + 2}\t${r.category}\t${r.est_local || "-"}\t${r.item_id || "-"}\t${r.item}`));
      return;
    }
    default:
      throw new UsageError(
        "usage: data.ts find <text> | get <id> | set <id> field=value … | add <file> field=value … | choose <id> | reject <id> --reason \"…\" | budget",
      );
  }
}

/**
 * The command, in this process: what the command line would print (stdout, then the error on stderr) and its exit code.
 * `repo` is the plan folder to edit (default: the one the environment names). The tests call it instead of starting the script.
 */
export function runData(argv: string[], repo: string = contentRoot()): { status: 0 | 1; stdout: string; stderr: string } {
  const lines: string[] = [];
  const before = { repo: REPO, say };
  REPO = repo;
  say = (line) => void lines.push(line);
  try {
    main(argv);
    return { status: 0, stdout: lines.map((l) => `${l}\n`).join(""), stderr: "" };
  } catch (e) {
    return { status: 1, stdout: lines.map((l) => `${l}\n`).join(""), stderr: `${e instanceof UsageError ? e.message : String(e)}\n` };
  } finally {
    REPO = before.repo;
    say = before.say;
  }
}

// Run as a command (`tsx scripts/data.ts …`), not when a test imports it.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof UsageError ? e.message : e);
    process.exit(1);
  }
}

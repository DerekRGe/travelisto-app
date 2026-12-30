/**
 * The plan command-line tool (roadmap 5.1): the commands of scripts/data.ts, over the Trip API instead of a plan folder. A person,
 * the app and Claude all write through the same routes and the same checks (worker/plan/routes.ts); nothing here validates on its own.
 *
 *   npm run plan -- find <text>                              ids whose id, name, city, title or text contains <text>
 *   npm run plan -- get <id>                                 one row (non-empty fields), and the revision it is at
 *   npm run plan -- set <id> field=value [field=value…]      change fields (field= clears one); prints the row's new revision
 *   npm run plan -- set <id> --revision <n> field=value …    the same, only if the row is still at the revision `get` printed: a row
 *                                                            someone changed while you worked is a conflict (read it again), never an overwrite
 *   npm run plan -- set <id> f=v + <id2> f=v …               several rows, then one check of the whole draft
 *   npm run plan -- set <prep task id> who=all|group|<account id>+<account id>
 *                                                            who a prep task is for: everyone (each their own), one of us for all, or
 *                                                            the travelers named by account id (the same field on `add prep-tasks`)
 *   npm run plan -- set budget:<n> field=value …             change budget line n (from `budget`)
 *   npm run plan -- add <collection> field=value …           add a row: destinations, hotels, restaurants, shopping, experiences,
 *                                                            transport, places, prep-tasks, prep-tips, budget
 *   npm run plan -- choose <id> [field=value…]               status chosen + decided_on today (the trip's own today), with any other
 *                                                            fields in the same write: a hotel is chosen with its stay
 *                                                            (choose <id> check_in=<date> check_out=<date>)
 *   npm run plan -- reject <id> --reason "<why>"             status rejected + reason + decided_on today
 *   npm run plan -- budget                                   budget lines with their numbers
 *   npm run plan -- propose <id> [--file <change-set.md>]    write a change set (front matter + body) for people to answer; no file prints it
 *   npm run plan -- status [--triage]                        draft status, or as JSON for the routine: its generation, `quickAdds` (hand-added
 *                                                            Explore options still to fill in), `quickAddChanges` (each one's change number),
 *                                                            `unpublishedQuickAdds`, `otherUnpublished` (changes not this run's, which
 *                                                            hold a triage publish; quick adds, map-search finds and photo uploads are not) and
 *                                                            `others` (the newest 20 of them: each one's row, and who made it, an account
 *                                                            id or `triage`, with its run)
 *   npm run plan -- filled <id>:<change>:<revision> […]      the routine has filled these hand-added options in (or noted on each row what it
 *                                                            could not find): their "details coming" mark clears in Explore. <change> is the
 *                                                            option's number in `quickAddChanges` as the run first read it, <revision> the
 *                                                            row's revision after the run's last write of it (`set` and `get` print it). A row
 *                                                            changed since, or an id that is another option now, is refused and stays marked
 *   npm run plan -- days                                     the draft's days: date, city, summary
 *   npm run plan -- day <date> [--file <day.md>]             print a day (front matter + markdown), or write it from a file
 *   npm run plan -- page <path> [--file <page.md>]           the same for a page (e.g. research/when-to-go.md); no path lists them
 *   npm run plan -- note <path> [--file <note>] [--remove]   a plan note in i18n/ (e.g. i18n/glossary.es-MX.md, the trip's own translation
 *                                                            terms): print it, write it from a file as it is (no front matter), or
 *                                                            remove it; no path lists them. The translator reads notes from the draft.
 *   npm run plan -- retired                                  the retired facts: old values a line may no longer say
 *   npm run plan -- retired <text|/regex/> --reason "<what is true now>" [--unless "/regex/"] [--since <date>] [--allow <file>]
 *                                                            retire an old value (since: the trip's today); `--remove` takes it back
 *   npm run plan -- alias [<id> <alias> [--remove]]          another name an item goes by (the date checks match it too); none lists them
 *   npm run plan -- documents <list|add|replace|remove|add-folder> …
 *                                                            the trip's documents (PDFs for the travelers); a member's session, not a token:
 *                                                            see scripts/plan-documents.ts. Nothing is uploaded without --yes.
 *   npm run plan -- check                                    every check on the draft, nothing saved
 *   npm run plan -- publish [--summary "<what changed>"]     check, then publish the draft as the next version
 *                    [--triage-since <generation>]          automatic publish, limited to Quick Add and the current triage run's changes
 *
 * Which trip: `TRIP_API_URL` (the trip's address, e.g. https://<trip host>). Who: `TRIP_RUN_TOKEN` (a run claimed with
 * `npm run agent -- claim <trip>`, good for that trip alone), else `TRIAGE_TOKEN`; the Access service token when Access sits in front.
 * Edits go to the draft: people see them once the draft is published. A write is refused with the server's reason, and a row
 * someone changed since this command read it is a conflict, never an overwrite. Exit code: 0 done, 1 refused, 2 usage.
 */
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";
import { ITEM_COLLECTIONS, ITEM_KIND, type ItemCollection, type PlanSource, type Row, jsonSafe } from "../src/shared/plan/source";
import { type ApiConfig, ApiError, headersFor } from "./import/api";
import { type Flags, unknownFlag, wantsHelp } from "./cli-flags";
import { documents } from "./plan-documents";
import { withClaim } from "./run-claim";
import { stopEditLines } from "./triage-view";
import type { StopEdit } from "../src/shared/stop-edits";

export class UsageError extends Error {}

/** What GET /api/triage/plan/draft answers (the parts this tool reads). */
interface Draft {
  source: PlanSource;
  stamps: Record<string, Record<string, string>>;
  budgetIds: number[];
  /** Each row's revision, by part and key (worker/plan/stamps.ts). */
  revisions?: Record<string, Record<string, number>>;
  version?: number | null;
  unpublished?: number;
  /** What people changed on the days themselves and is not in the plan yet. */
  day_edits?: StopEdit[];
  last_publish_failure?: unknown;
}

/** The collections `add` and `find` know, by the name in the command. */
const OTHER = { "prep-tasks": "prepTasks", "prep-tips": "prepTips" } as const;
type OtherName = keyof typeof OTHER;
const COLLECTIONS = [...ITEM_COLLECTIONS, ...(Object.keys(OTHER) as OtherName[])] as const;
type CollectionName = (typeof COLLECTIONS)[number];

const isItem = (c: string): c is ItemCollection => (ITEM_COLLECTIONS as readonly string[]).includes(c);

export interface Io {
  out: (line: string) => void;
  /** Something for the reader that is not part of the output (stderr). */
  note?: (line: string) => void;
  /** Ask a question at an interactive terminal (absent when there is none): `documents add-folder` asks for a missing title. */
  ask?: (question: string) => Promise<string>;
}

export function makeClient(cfg: ApiConfig) {
  async function call<T>(method: string, route: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { ...headersFor(cfg, "plan"), ...(body === undefined ? {} : { "content-type": "application/json" }) };
    if (cfg.env.TRIP_RUN_ID && !cfg.env.TRIP_RUN_TOKEN) headers["x-triage-run"] = cfg.env.TRIP_RUN_ID;
    const res = await cfg.fetch(`${cfg.base}/api/triage/plan${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const j = json as { error?: string; problems?: string[]; errors?: string[] } | undefined;
      const detail = j?.problems?.length ? j.problems.join("; ") : (j?.error ?? text.slice(0, 300));
      throw new ApiError(`not saved (HTTP ${res.status}): ${detail}`, res.status);
    }
    return json as T;
  }
  return { call };
}
type Client = ReturnType<typeof makeClient>;

/** Where a row lives in the draft: its collection, its row, the route that writes it and the stamp it was read at. */
interface Found {
  coll: CollectionName | "budget";
  row: Row;
  route: string;
  kind?: string;
  base?: string;
  /** The row's revision as the draft was read. */
  revision?: number;
}

function findRow(d: Draft, id: string): Found {
  const line = id.match(/^budget:(\d+)$/);
  if (line) {
    const n = Number(line[1]);
    const row = d.source.budget.rows[n - 1];
    const key = d.budgetIds[n - 1];
    if (!row || key === undefined) throw new UsageError(`no budget line ${n} (run: plan budget)`);
    return { coll: "budget", row, route: `/budget/${key}`, base: d.stamps.budget?.[String(key)], revision: d.revisions?.budget?.[String(key)] };
  }
  for (const c of ITEM_COLLECTIONS) {
    const t = d.source.items[c];
    const row = t.rows.find((r) => r.id === id);
    if (row) return { coll: c, row, route: `/items/${encodeURIComponent(id)}`, kind: ITEM_KIND[c], base: d.stamps.items?.[id], revision: d.revisions?.items?.[id] };
  }
  for (const [name, key] of Object.entries(OTHER) as [OtherName, (typeof OTHER)[OtherName]][]) {
    const t = d.source[key];
    const row = t.rows.find((r) => r.id === id);
    if (row) return { coll: name, row, route: `/${name}/${encodeURIComponent(id)}`, base: d.stamps[name]?.[id], revision: d.revisions?.[name]?.[id] };
  }
  throw new UsageError(`no row with id "${id}" (try: plan find <text>)`);
}

function assignments(args: string[]): Row {
  const out: Row = {};
  for (const a of args) {
    const eq = a.indexOf("=");
    if (eq < 1) throw new UsageError(`expected field=value, got "${a}"`);
    out[a.slice(0, eq)] = a.slice(eq + 1);
  }
  return out;
}

const nameOf = (r: Row) => r.name_en || r.title || r.item || [r.from_city, r.to_city].filter(Boolean).join(" → ") || "";
const refuseBooked = (u: Row) => {
  if (u.status === "booked" || u.status === "confirmed") throw new UsageError("not saved: bookings live in the app. Record one with the booking routes (/log-booking); the row stays chosen.");
};

/** `--revision <n>` taken out of a command's arguments: the revision the caller read the row at. */
function takeRevision(args: string[]): { rest: string[]; revision?: number } {
  const i = args.indexOf("--revision");
  if (i < 0) return { rest: args };
  if (!/^\d+$/.test(args[i + 1] ?? "")) throw new UsageError("--revision needs the number `plan get <id>` printed");
  return { rest: [...args.slice(0, i), ...args.slice(i + 2)], revision: Number(args[i + 1]) };
}

/**
 * One row changed: the whole row is written back with the stamp it was read at, so someone else's newer change is a conflict.
 * `expected`: the revision the caller read the row at, some time ago (`plan get`, then research). The row is refused unless it is still
 * there, here and again on the server (`base_revision`), so fields worked out from an older copy never cover what a person wrote since.
 */
async function change(api: Client, io: Io, d: Draft, id: string, updates: Row, label: string, expected?: number): Promise<boolean> {
  refuseBooked(updates);
  const f = findRow(d, id);
  if (expected !== undefined && f.revision !== expected)
    throw new ApiError(`not saved (HTTP 409): ${id} changed since you read it (revision ${f.revision ?? "unknown"}, you read ${expected}). Run plan get ${id} again and set only what is still empty`, 409);
  // Which fields a row may have is the server's schema (a field it does not know is refused with its name), not this tool's.
  const diffs = Object.keys(updates)
    .filter((k) => (f.row[k] ?? "") !== updates[k])
    .map((k) => `  ${k}: ${f.row[k] || "(empty)"} → ${updates[k] || "(empty)"}`);
  if (!diffs.length) {
    io.out(`${id}: nothing to change${f.revision === undefined ? "" : ` (revision ${f.revision})`}`);
    return false;
  }
  const data = { ...f.row, ...updates };
  const r = await api.call<{ revision?: number }>("PUT", f.route, { ...(f.kind ? { kind: f.kind } : {}), data, ...(f.base ? { base: f.base } : {}), ...(expected === undefined ? {} : { base_revision: expected }) });
  io.out(`${label} ${id}\n${diffs.join("\n")}${typeof r?.revision === "number" ? `\nrevision: ${r.revision}` : ""}`);
  return true;
}

/** The trip's own today (its time zone), from the triage context. */
async function tripToday(cfg: ApiConfig): Promise<string> {
  const res = await cfg.fetch(`${cfg.base}/api/triage/context`, { headers: headersFor(cfg, "plan") });
  if (!res.ok) throw new ApiError(`GET /api/triage/context -> ${res.status}`, res.status);
  return ((await res.json()) as { today: string }).today;
}

interface Check {
  ok: boolean;
  errors: string[];
  warnings: string[];
}
async function report(api: Client, io: Io): Promise<boolean> {
  const c = await api.call<Check>("POST", "/check");
  for (const w of c.warnings ?? []) io.out(`warning: ${w}`);
  if (c.ok) io.out("the draft passes every check");
  else for (const e of c.errors) io.out(`error: ${e}`);
  return c.ok;
}

const USAGE =
  'usage: plan find <text> | get <id> | set <id> [--revision <n>] field=value … [+ <id> field=value …] | add <collection> field=value … | choose <id> [field=value …] | reject <id> --reason "…" | budget | propose <id> [--file <change-set.md>] | status [--triage] | filled <id>:<change>:<revision> […] | days | day <date> [--file <day.md>] | page [<path>] [--file <page.md>] | note [<path>] [--file <note>] [--remove] | retired [<pattern> --reason "…" | <pattern> --remove] | alias [<id> <alias> [--remove]] | documents <list|add|replace|remove|add-folder> … | check | publish [--summary "…"] [--triage-since <generation>]';

/** The flags each command has. A command not listed takes any text (`find`), or checks its own (`documents`). */
const FLAGS: Record<string, Flags> = {
  get: {},
  set: { value: ["revision"] },
  choose: {},
  reject: { value: ["reason"] },
  add: {},
  budget: {},
  propose: { value: ["file"] },
  status: { bare: ["triage"] },
  filled: {},
  days: {},
  day: { value: ["file"] },
  page: { value: ["file"] },
  note: { value: ["file"], bare: ["remove"] },
  retired: { value: ["reason", "unless", "since", "allow"], bare: ["remove"] },
  alias: { bare: ["remove"] },
  check: {},
  publish: { value: ["summary", "triage-since"] },
};

/** The paths the notes route takes (worker/plan/collections.ts `notes`): checked here first, so a bad path is a usage error before any request. */
const NOTE_PATH = /^i18n\/[A-Za-z0-9._-]+\.(md|json|txt)$/;
const NOTE_USAGE = "usage: plan note [<i18n/name.md|.json|.txt>] [--file <note>] [--remove]";

const fileArg = (rest: string[]) => {
  const i = rest.indexOf("--file");
  return i >= 0 ? rest[i + 1] : undefined;
};

/** A markdown file with a front matter, read for a write: the front matter must be an object. */
function readDoc(file: string): { data: Record<string, unknown>; body: string } {
  const m = matter(fs.readFileSync(file, "utf8"));
  return { data: jsonSafe(m.data) as Record<string, unknown>, body: m.content.replace(/^\n+/, "") };
}

/** Run one command. Returns the exit code. */
export async function plan(argv: string[], cfg: ApiConfig, io: Io): Promise<number> {
  const api = makeClient(cfg);
  const draft = () => api.call<Draft>("GET", "/draft");
  const [cmd, ...rest] = argv;
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return 0;
  }
  const unknown = Object.hasOwn(FLAGS, cmd ?? "") ? unknownFlag(rest, FLAGS[cmd]) : undefined;
  if (unknown) throw new UsageError(`plan ${cmd} has no ${unknown}. Nothing was done.\n${USAGE}`);
  switch (cmd) {
    case "find": {
      const q = rest.join(" ").toLowerCase();
      if (!q) throw new UsageError("usage: plan find <text>");
      const d = await draft();
      const tables: [string, Row[]][] = [...ITEM_COLLECTIONS.map((c) => [c, d.source.items[c].rows] as [string, Row[]]), ["prep-tasks", d.source.prepTasks.rows], ["prep-tips", d.source.prepTips.rows]];
      for (const [name, rows] of tables)
        for (const r of rows) if ([r.id, r.name_en, r.name_local, r.city, r.title, r.body, r.why, r.steps].some((v) => v?.toLowerCase().includes(q))) io.out(`${r.id}\t${r.status || "-"}\t${name}\t${nameOf(r)}`);
      return 0;
    }
    case "get": {
      if (!rest[0]) throw new UsageError("usage: plan get <id>");
      const f = findRow(await draft(), rest[0]);
      io.out(`# ${f.coll}`);
      if (f.revision !== undefined) io.out(`# revision ${f.revision}`);
      for (const [k, v] of Object.entries(f.row)) if (v) io.out(`${k}: ${v}`);
      return 0;
    }
    case "set": {
      const groups: string[][] = [[]];
      for (const a of rest) a === "+" ? groups.push([]) : groups.at(-1)!.push(a);
      // Every group is well formed before anything is written.
      const sets = groups.map(([id, ...a]) => {
        const { rest: fields, revision } = takeRevision(a);
        if (!id || id.startsWith("--") || !fields.length) throw new UsageError("usage: plan set <id> [--revision <n>] field=value [field=value…] [+ <id> field=value…]");
        return { id, updates: assignments(fields), revision };
      });
      const d = await draft();
      let changed = false;
      for (const s of sets) changed = (await change(api, io, d, s.id, s.updates, "updated", s.revision)) || changed;
      // Rules that span rows (a destination's order) are checked on the whole draft.
      return changed && groups.length > 1 && !(await report(api, io)) ? 1 : 0;
    }
    case "choose": {
      if (!rest[0]) throw new UsageError("usage: plan choose <id> [field=value …]");
      const more = assignments(rest.slice(1));
      for (const own of ["status", "decided_on", "reason"])
        if (own in more) throw new UsageError(`plan choose sets ${own} itself; to change it use plan set ${rest[0]} ${own}=… (or plan reject for a decided-against option)`);
      const d = await draft();
      const f = findRow(d, rest[0]);
      if (f.row.status === "chosen" && !Object.keys(more).length) {
        io.out(`${rest[0]}: already chosen (${f.row.decided_on || "no date"})`);
        return 0;
      }
      // A chosen hotel needs its stay's dates (the server's schema): `choose <id> check_in=… check_out=…` sets them in the same write.
      const decided: Row = f.row.status === "chosen" ? {} : { status: "chosen", decided_on: await tripToday(cfg), reason: "" };
      await change(api, io, d, rest[0], { ...more, ...decided }, "chose");
      return 0;
    }
    case "reject": {
      const id = rest[0];
      const r = rest.indexOf("--reason");
      const reason = r >= 0 ? rest[r + 1]?.trim() : "";
      if (!id || !reason) throw new UsageError('usage: plan reject <id> --reason "<why>"');
      await change(api, io, await draft(), id, { status: "rejected", reason, decided_on: await tripToday(cfg) }, "rejected");
      return 0;
    }
    case "add": {
      const [name, ...a] = rest;
      if (!name || !(name === "budget" || (COLLECTIONS as readonly string[]).includes(name))) throw new UsageError(`usage: plan add <${[...COLLECTIONS, "budget"].join("|")}> field=value …`);
      const row = assignments(a);
      refuseBooked(row);
      if (name === "budget") {
        const r = await api.call<{ id: string }>("POST", "/budget", { data: row });
        io.out(`added a budget line (${row.item ?? ""}), key ${r.id}`);
        return 0;
      }
      if (!row.id) throw new UsageError("add needs id=<kebab-case id>");
      const d = await draft();
      try {
        findRow(d, row.id);
        throw new ApiError(`not saved: id "${row.id}" is already used`, 409);
      } catch (e) {
        if (!(e instanceof UsageError)) throw e;
      }
      const route = isItem(name) ? `/items/${encodeURIComponent(row.id)}` : `/${name}/${encodeURIComponent(row.id)}`;
      await api.call("PUT", route, { ...(isItem(name) ? { kind: ITEM_KIND[name] } : {}), data: row });
      io.out(`added ${row.id} (${row.status || "-"}) ${nameOf(row)}`);
      return 0;
    }
    case "budget": {
      const d = await draft();
      d.source.budget.rows.forEach((r, i) => io.out(`budget:${i + 1}\t${r.category}\t${r.est_local || "-"}\t${r.item_id || "-"}\t${r.item}`));
      return 0;
    }
    case "propose": {
      const id = rest[0];
      const fi = rest.indexOf("--file");
      const file = fi >= 0 ? rest[fi + 1] : undefined;
      if (!id || id.startsWith("--")) throw new UsageError("usage: plan propose <id> [--file <change-set.md>]");
      if (!file) {
        // No file: print the change set as it stands (to set accepted_on or chosen, edit the printout and write it back).
        const cs = (await draft()).source.changesets.find((c) => c.data.id === id || c.name === `${id}.md`);
        if (!cs) throw new UsageError(`no change set ${id} in the draft`);
        io.out(matter.stringify(cs.body, cs.data));
        return 0;
      }
      const m = matter(fs.readFileSync(file, "utf8"));
      await api.call("PUT", `/changesets/${encodeURIComponent(id)}`, { data: jsonSafe(m.data), body: m.content });
      io.out(`wrote change set ${id}: people answer it once the draft is published`);
      return 0;
    }
    case "status": {
      if (rest.includes("--triage")) {
        io.out(JSON.stringify(await api.call("GET", "/draft/triage-status")));
        return 0;
      }
      const d = await draft();
      io.out(`published version: ${d.version ?? "none"}`);
      io.out(`unpublished changes in the draft: ${d.unpublished ?? 0}`);
      if (d.last_publish_failure) io.out(`last publish failed: ${JSON.stringify(d.last_publish_failure)}`);
      return 0;
    }
    case "filled": {
      const usage = "usage: plan filled <id>:<change>:<revision> […]  (<change> from `plan status --triage`, quickAddChanges; <revision> as `plan set` or `plan get` printed it after your last write)";
      const items = rest.map((a) => {
        const m = a.match(/^([a-z0-9][a-z0-9-]*):(\d+):(\d+)$/);
        if (!m) throw new UsageError(usage);
        return { id: m[1], change: Number(m[2]), revision: Number(m[3]) };
      });
      if (!items.length) throw new UsageError(usage);
      const r = (await api.call("POST", "/quick-adds/filled", { items })) as { filled: string[] };
      io.out(`details marked as filled in: ${r.filled.join(", ")}. Each stays in Explore; publish when the draft allows it.`);
      return 0;
    }
    case "days": {
      for (const day of (await draft()).source.days) io.out(`${day.name.slice(0, 10)}\t${String(day.data.city ?? "-")}\t${String(day.data.summary ?? day.data.title ?? "")}`);
      return 0;
    }
    case "day": {
      const date = rest.find((a) => !a.startsWith("--") && a !== fileArg(rest));
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UsageError("usage: plan day <YYYY-MM-DD> [--file <day.md>]");
      const d = await draft();
      const file = fileArg(rest);
      const day = d.source.days.find((x) => x.name === `${date}.md`);
      if (!file) {
        if (!day) throw new UsageError(`no day ${date} in the draft (plan days lists them)`);
        io.out(matter.stringify(day.body, day.data));
        const live = (d.day_edits ?? []).filter((e) => [e.date, e.to_date, e.stop_key?.slice(0, 10)].includes(date));
        // Beside the file, not in it: what is printed above can be saved and sent back.
        if (live.length) (io.note ?? io.out)([`# ${live.length} live change(s) people made on this day, shown over the plan until the day is folded. Plan around them; do not write them in yourself:`, ...live.flatMap((e) => stopEditLines(e, { source: d.source, localCurrency: "" })).map((l) => `#${l}`)].join("\n"));
        return 0;
      }
      const doc = readDoc(file);
      const base = d.stamps.days?.[date];
      await api.call("PUT", `/days/${date}`, { ...doc, ...(base ? { base } : {}) });
      io.out(`${day ? "updated" : "added"} day ${date}`);
      return 0;
    }
    case "page": {
      const file = fileArg(rest);
      const p = rest.find((a) => !a.startsWith("--") && a !== file);
      const d = await draft();
      if (!p) {
        for (const pg of d.source.pages) io.out(`${pg.path}\t${pg.updated ?? "-"}\t${String(pg.data.title ?? "")}`);
        return 0;
      }
      if (!/^[\w./-]+\.md$/.test(p) || p.split("/").includes("..")) throw new UsageError("usage: plan page <folder/name.md> [--file <page.md>]");
      const page = d.source.pages.find((x) => x.path === p);
      if (!file) {
        if (!page) throw new UsageError(`no page ${p} in the draft (plan page lists them)`);
        io.out(matter.stringify(page.body, page.data));
        return 0;
      }
      const base = d.stamps.pages?.[p];
      await api.call("PUT", `/pages/${p}`, { ...readDoc(file), updated: await tripToday(cfg), ...(base ? { base } : {}) });
      io.out(`${page ? "updated" : "added"} page ${p}`);
      return 0;
    }
    case "note": {
      const file = fileArg(rest);
      const p = rest.find((a) => !a.startsWith("--") && a !== file);
      const d = await draft();
      if (!p) {
        for (const n of d.source.notes) io.out(`${n.path}\t${n.body.length} characters`);
        return 0;
      }
      if (!NOTE_PATH.test(p)) throw new UsageError(`not a note path: ${p}. A note is a .md, .json or .txt file in i18n/ (for example i18n/glossary.es-MX.md). ${NOTE_USAGE}`);
      const note = d.source.notes.find((x) => x.path === p);
      if (rest.includes("--remove")) {
        if (!note) throw new UsageError(`no note ${p} in the draft (plan note lists them)`);
        await api.call("DELETE", `/notes/${p}`);
        io.out(`removed note ${p}`);
        return 0;
      }
      if (!file) {
        if (!note) throw new UsageError(`no note ${p} in the draft (plan note lists them)`);
        io.out(note.body);
        return 0;
      }
      const body = fs.readFileSync(file, "utf8");
      if (p.endsWith(".json")) {
        try {
          JSON.parse(body);
        } catch {
          throw new UsageError(`${file} is not valid JSON, and the translator would ignore ${p}`);
        }
      }
      const base = d.stamps.notes?.[p];
      await api.call("PUT", `/notes/${p}`, { body, ...(base ? { base } : {}) });
      io.out(`${note ? "updated" : "added"} note ${p}`);
      return 0;
    }
    case "retired": {
      const flagOf = (name: string) => {
        const i = rest.indexOf(`--${name}`);
        return i >= 0 ? rest[i + 1] : undefined;
      };
      const values = new Set(["reason", "unless", "since", "allow"].map(flagOf).filter((v): v is string => v !== undefined));
      const pattern = rest.find((a) => !a.startsWith("--") && !values.has(a));
      if (!pattern) {
        for (const r of (await draft()).source.retiredFacts.rows) io.out(`${r.pattern}\t${r.unless || "-"}\t${r.since || "-"}\t${r.reason}`);
        return 0;
      }
      const route = `/retired-facts/${encodeURIComponent(pattern)}`;
      if (rest.includes("--remove")) {
        await api.call("DELETE", route);
        io.out(`removed retired fact ${pattern}`);
        return 0;
      }
      const reason = flagOf("reason")?.trim();
      if (!reason) throw new UsageError('usage: plan retired <pattern|/regex/> --reason "<what is true now>" [--unless "/regex/"] [--since <date>] [--allow <file>] | plan retired <pattern> --remove');
      const data: Row = { pattern, reason, since: flagOf("since") || (await tripToday(cfg)) };
      for (const f of ["unless", "allow"] as const) if (flagOf(f)) data[f] = flagOf(f)!;
      await api.call("PUT", route, { data });
      io.out(`retired ${pattern}: a line that still says it fails the check`);
      return 0;
    }
    case "alias": {
      const [id, alias] = rest.filter((a) => !a.startsWith("--"));
      if (!id) {
        for (const r of (await draft()).source.aliases.rows) io.out(`${r.id}\t${r.alias}`);
        return 0;
      }
      if (!alias) throw new UsageError('usage: plan alias <id> "<alias>" [--remove] | plan alias (lists them)');
      const route = `/aliases/${encodeURIComponent(id)}/${encodeURIComponent(alias)}`;
      if (rest.includes("--remove")) {
        await api.call("DELETE", route);
        io.out(`removed alias ${alias} of ${id}`);
        return 0;
      }
      await api.call("PUT", route, { data: { id, alias } });
      io.out(`added alias ${alias} for ${id}`);
      return 0;
    }
    case "documents":
      return documents(rest, cfg, { UsageError, out: io.out, ask: io.ask });
    case "check":
      return (await report(api, io)) ? 0 : 1;
    case "publish": {
      const si = rest.indexOf("--summary");
      const summary = si >= 0 ? rest[si + 1] : undefined;
      const gi = rest.indexOf("--triage-since");
      const triage_since = gi >= 0 ? rest[gi + 1] : undefined;
      if (gi >= 0 && !triage_since) throw new UsageError("--triage-since needs the generation from plan status --triage");
      const r = await api.call<{ version?: number }>("POST", "/publish", { summary, triage_since });
      io.out(`published version ${r.version ?? "?"}`);
      return 0;
    }
    default:
      throw new UsageError(USAGE);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = withClaim(process.env);
  const base = (env.TRIP_API_URL || "http://localhost:5173").replace(/\/+$/, "");
  const io: Io = {
    note: (line) => console.error(line),
    out: (line) => process.stdout.write(`${line}\n`),
    ...(process.stdin.isTTY && process.stdout.isTTY
      ? {
          ask: async (question: string) => {
            const rl = createInterface({ input: process.stdin, output: process.stdout });
            try {
              return await rl.question(question);
            } finally {
              rl.close();
            }
          },
        }
      : {}),
  };
  plan(process.argv.slice(2), { base, env, fetch }, io).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(e instanceof UsageError ? 2 : 1);
    },
  );
}

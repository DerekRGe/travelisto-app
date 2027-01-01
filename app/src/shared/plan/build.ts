/**
 * Turns a plan (`PlanSource`, src/shared/plan/source.ts) into the content files the app reads: validates it with the
 * schemas in src/shared/schema.ts, runs the cross-checks, renders the markdown, and splits it into the full, family and
 * travelers' files. Pure: no files, no environment, no printing, so it runs in the build script (scripts/build-content.ts,
 * which reads a plan folder) and in the Worker (which will read the trip's tables). Problems and advisories come back in
 * the result; the trip's settings are `tripSettings()` (installed by the caller, or the Worker's trip scope).
 *
 * Route = folder, page = file: every markdown file under the published folders becomes a page.
 */
import type { z } from "zod";
import {
  BudgetRow,
  ChangesetFrontMatter,
  DayFrontMatter,
  Destination,
  Experience,
  Hotel,
  Place,
  ImageRow,
  LINKED_SOURCE_TYPES,
  PrepTask,
  PrepTip,
  PrepTopic,
  Restaurant,
  Shop,
  TransportLeg,
  type ContentBundle,
  type Page,
  type PageMeta,
  type Section,
} from "../schema";
import { familyPlan, familyProblems } from "../family-plan";
import { isOptionalTitle, type RuleLeg, STOP_LEG_KINDS, travelStopProblems } from "../stops";
import { parseSegments } from "../segments";
import { STOP_EDIT_ID } from "../stop-edits";
import { stopTimeProblems } from "../blocks";
import { PRIVATE_FIELDS, splitPlan } from "../plan-split";
import { tripSettings } from "../trip-settings";
import { mapLabelWarnings, stopLabelSource } from "../map-label";
import { nightWarnings, tripNights } from "../nights";
import { HISTORY_MARK, runDateChecks, withDayStays } from "./date-checks";
import { byText, type CsvTable, type PlanSource } from "./source";
import { planPeopleProblems } from "./people-check";
import { basename, dirname, renderMarkdown, type State } from "./markdown";

/** What the caller knows and the plan does not. */
export interface BuildOptions {
  /** Written into the bundle (`new Date().toISOString()` for a build). */
  generatedAt: string;
  /** The commit the plan is at, if any. */
  commit?: string;
  /** The result of the cross-file date checks (./date-checks.ts), when the caller has them already (the build script passes the folder's, with file line numbers). Left out, `buildPlan` runs them on the source. */
  dateReport?: { errors: string[]; warnings: string[] };
  /** Advisory date warnings fail too. */
  strict?: boolean;
  /**
   * Every id the plan may name as a person: the trip's roster, members and people who left (roadmap 3.11). With it, each person field of the plan
   * (`suggested_by`, a leg's `travelers`, a prepare task's `who`, a tip's `added_by`, a stop's `group`) is checked against it, with the same sentence the write
   * routes use (src/shared/plan/people.ts). Left out, only the shape is checked: a plan folder is built with no database.
   */
  people?: ReadonlySet<string>;
}

export interface PlanCounts {
  pages: number;
  days: number;
  hotels: number;
  restaurants: number;
  experiences: number;
  transport: number;
  shopping: number;
  destinations: number;
  changesets: number;
}

/** The four files, as the text that is stored or served. */
export interface PlanFiles {
  content: string;
  pages: string;
  private: string;
  family: string;
}

export interface BuildResult {
  errors: string[];
  /** Advisories, each exactly as it is printed, in the order they came up. */
  warnings: string[];
  counts: PlanCounts;
  /** Only when there are no errors. */
  files?: PlanFiles;
}

export const formatCounts = (c: PlanCounts) =>
  `${c.pages} pages, ${c.days} days, ${c.hotels} hotels, ${c.restaurants} restaurants, ${c.experiences} experiences, ${c.transport} legs, ${c.shopping} shops, ${c.destinations} destinations, ${c.changesets} change sets`;


/** `date` plus `n` days, as an ISO date. */
const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * A chosen flight, train or ferry is a stop of its own, so it must be on every day it covers, from its `date` to the day it
 * arrives (the later of `arrive_date` and a +N written on a segment; never a day guessed from the clocks). Only days inside the trip's dates can have a file. One error
 * per row, naming all its missing dates. Skipped when the plan has no day files yet (not laid out). A day with a continuation
 * stop ("In flight", `ref` the journey) counts as covered.
 */
function journeyCoverageProblems(transport: z.infer<typeof TransportLeg>[], days: ContentBundle["days"], hasDayFiles: boolean, unreadDays: ReadonlySet<string>): string[] {
  if (!hasDayFiles) return [];
  const refsOn = new Map<string, Set<string>>();
  for (const d of days) {
    const set = new Set<string>();
    for (const s of d.stops) for (const id of [s.ref, s.travel_ref, ...(s.refs ?? [])]) if (id) set.add(id);
    refsOn.set(d.date, set);
  }
  const { start, end } = tripSettings().dates;
  const out: string[] = [];
  for (const l of transport) {
    if (l.status !== "chosen" || l.part_of || !STOP_LEG_KINDS.has(l.kind)) continue;
    // Only a day the booking writes counts (`+1` on a segment, `arrive_date`): a day guessed from the order of the clocks is
    // wrong across some time zones, and the zones that would settle it are not known here (shared/journey-times.ts).
    const written = Math.max(0, ...(parseSegments(l.segments) ?? []).flatMap((s) => [s.departExplicit ? s.departDays : 0, s.arriveExplicit ? s.arriveDays : 0]));
    const planned = plusDays(l.date, written);
    const arrives = l.arrive_date && l.arrive_date > planned ? l.arrive_date : planned;
    const missing: string[] = [];
    for (let d = l.date; d <= arrives; d = plusDays(d, 1))
      if (d >= start && d <= end && !unreadDays.has(d) && !refsOn.get(d)?.has(l.id)) missing.push(d);
    if (missing.length)
      out.push(
        `data/transport.csv (${l.id}): chosen ${l.kind} ${l.date} → ${arrives} is on no stop on ${missing.join(", ")}. Add a stop with ref "${l.id}" to each day (itinerary/days/<date>.md); on a date spent in the air with no landing, a continuation stop such as "In flight" linked to the journey. Or reject the row.`,
      );
  }
  return out;
}

// ---------------------------------------------------------------- routing
// Explicit mappings for files whose folder doesn't match their route.
const FILE_ROUTES: Record<string, { slug: string; group: string; title?: string; order?: number }> = {
  "trip/overview.md": { slug: "overview", group: "home", order: 0 },
  "trip/profile.md": { slug: "about-us", group: "about-us", title: "About us", order: 0 },
  "trip/decisions.md": { slug: "decisions/log", group: "decisions", title: "Decision log", order: 1 },
  "trip/open-questions.md": { slug: "decisions/open-questions", group: "decisions", title: "Open questions", order: 2 },
  "trip/roadmap.md": { slug: "decisions/roadmap", group: "decisions", title: "Planning roadmap", order: 3 },
  "itinerary/itinerary.md": { slug: "itinerary/overview", group: "itinerary", title: "Master itinerary", order: 0 },
  "bookings/bookings.md": { slug: "bookings/log", group: "bookings", title: "Bookings log", order: 0 },
  "budget/summary.md": { slug: "budget/summary", group: "budget", title: "Budget summary", order: 0 },
  "logistics/visa-entry.md": { slug: "prepare/entry", group: "prepare", title: "Entry & visa", order: 1 },
  "logistics/tools-and-apps.md": { slug: "prepare/apps", group: "prepare", title: "Apps & setup", order: 2 },
  "logistics/money-payments.md": { slug: "prepare/money", group: "prepare", title: "Money & payments", order: 3 },
  "logistics/connectivity.md": { slug: "prepare/connectivity", group: "prepare", title: "Phone & internet", order: 4 },
  "logistics/health-insurance.md": { slug: "prepare/health-insurance", group: "prepare", title: "Health & insurance", order: 5 },
  "packing/packing-list.md": { slug: "prepare/packing", group: "prepare", title: "Packing list", order: 6 },
  "logistics/local-transport.md": { slug: "prepare/local-transport", group: "prepare", title: "Getting around", order: 7 },
  "logistics/trains-domestic.md": { slug: "transport/trains", group: "transport", title: "Trains & domestic legs", order: 1 },
  "logistics/flights.md": { slug: "transport/flights", group: "transport", title: "Flights", order: 2 },
  "logistics/lodging.md": { slug: "hotels/lodging", group: "hotels", title: "Lodging notes", order: 9 },
  "research/destinations/_candidates.md": { slug: "destinations/candidates", group: "destinations", title: "Candidate cities", order: 99 },
};

const TRAVELERS_ONLY_LINE = /<!--\s*travelers-only\s*-->(\s*<!--[^>]*-->)*\s*$/m;

const SKIP = new Set(["research/README.md"]);

export const GROUP_SECTION: Record<string, Section> = {
  home: "trip",
  itinerary: "trip",
  bookings: "trip",
  budget: "trip",
  decisions: "trip",
  "about-us": "trip",
  destinations: "explore",
  hotels: "explore",
  food: "explore",
  experiences: "explore",
  shopping: "explore",
  transport: "explore",
  culture: "explore",
  sources: "explore",
  prepare: "prepare",
};

/** Where a published markdown file is served, or null when the builder has no route for it (the write routes refuse such a path). */
export function routeFor(file: string): { slug: string; group: string; title?: string; order?: number } | null {
  if (SKIP.has(file)) return null;
  if (FILE_ROUTES[file]) return FILE_ROUTES[file];
  const parts = file.replace(/\.md$/, "").split("/");
  const base = parts[parts.length - 1].replace(/^_/, "");
  if (parts[0] === "research" && parts.length >= 3) return { slug: `${parts[1]}/${base}`, group: parts[1] };
  if (parts[0] === "logistics" || parts[0] === "packing") return { slug: `prepare/${base}`, group: "prepare" };
  if (parts[0] === "trip") return { slug: `decisions/${base}`, group: "decisions" };
  if (parts[0] === "bookings") return { slug: `bookings/${base}`, group: "bookings" };
  if (parts[0] === "budget") return { slug: `budget/${base}`, group: "budget" };
  if (parts[0] === "itinerary" && parts.length === 2) return { slug: `itinerary/${base}`, group: "itinerary" };
  return null;
}


function splitTitle(md: string): { title?: string; body: string } {
  const m = md.match(/^\s*#\s+(.+)\n/);
  if (!m) return { body: md };
  return { title: m[1].trim(), body: md.slice(m[0].length) };
}
function firstParagraph(body: string): string | undefined {
  const p = body
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .find((b) => b && !/^[#|>\-*!<_]/.test(b));
  if (!p) return undefined;
  const plain = p.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "").replace(/\s+/g, " ");
  return plain.length > 220 ? plain.slice(0, 217) + "…" : plain;
}
// ---------------------------------------------------------------- CSV
/** Columns that moved to the app's database (docs/architecture-review.md, phase 1). */
const MOVED_TO_APP: Record<string, string> = {
  confirmation_ref: "bookings live in the app: record one with `npx tsx scripts/triage-client.ts book` (or Report booking in the app)",
  quoted_local: "price quotes live in the app (D1); the Budget page reads them directly",
  quoted_on: "price quotes live in the app (D1); the Budget page reads them directly",
};

/** Flag CSV columns the schema doesn't know (a typo, or a column that moved to the app). zod would drop them silently. */
export function checkColumns(errors: string[], file: string, fields: string[] | undefined, schema: z.ZodType<unknown>) {
  const shape = (schema as unknown as { shape?: Record<string, unknown> }).shape;
  if (!shape || !fields) return;
  for (const f of fields) {
    if (f in shape) continue;
    errors.push(`${file}: column "${f}" ${MOVED_TO_APP[f] ? `is gone: ${MOVED_TO_APP[f]}` : "isn't in the schema (src/shared/schema.ts)"}`);
  }
}

/** The rows of one CSV table that pass their schema (the others are reported). */
function readCsv<T>(errors: string[], table: CsvTable, schema: z.ZodType<T>, required = false): T[] {
  const file = table.file;
  if (!table.present) {
    if (required) errors.push(`${file}: missing`);
    return [];
  }
  for (const e of table.parseErrors) errors.push(`${file}:${e.row + 2}: CSV ${e.message}`);
  checkColumns(errors, file, table.columns, schema);
  const out: T[] = [];
  const ids = new Set<string>();
  table.rows.forEach((row, i) => {
    // Reported, but the row still counts (ids, refs), so one wrong status doesn't cascade into other errors.
    if (row.status === "booked" || row.status === "confirmed")
      errors.push(`${file}:${i + 2} (${row.id ?? "?"}): status "${row.status}": ${MOVED_TO_APP.confirmation_ref}. Keep the row at "chosen".`);
    const r = schema.safeParse(row);
    if (!r.success) {
      for (const issue of r.error.issues)
        errors.push(`${file}:${i + 2} (${row.id ?? "?"}): ${issue.path.join(".") || "row"}: ${issue.message}`);
      return;
    }
    const id = (r.data as { id?: string }).id;
    if (id) {
      if (ids.has(id)) errors.push(`${file}:${i + 2}: duplicate id ${id}`);
      ids.add(id);
    }
    out.push(r.data);
  });
  return out;
}

// ---------------------------------------------------------------- prepare
/** Most tips a topic shows before triage has to merge or retire some (keeps topic pages short). */
const MAX_TIPS_PER_TOPIC = 12;
const REPO_PATH = /[\w-]+\/[\w./-]*\.(md|csv)\b/;

/** A Prepare guide's front matter: `topic` and the 3-bullet `tldr`. Only the packing list keeps tick boxes. */
function prepMeta(errors: string[], file: string, fm: Record<string, unknown>, taskCount: number): { topic?: PrepTopic; tldr?: string[] } {
  if (taskCount > 0 && file !== "packing/packing-list.md")
    errors.push(`${file}: tick boxes in a Prepare guide; tasks go in data/prep-tasks.csv (turn these into plain bullets)`);
  const out: { topic?: PrepTopic; tldr?: string[] } = {};
  if (fm.topic !== undefined) {
    const t = PrepTopic.safeParse(fm.topic);
    if (t.success) out.topic = t.data;
    else errors.push(`${file}: front matter topic "${String(fm.topic)}" isn't one of ${PrepTopic.options.join(", ")}`);
  }
  if (fm.tldr !== undefined) {
    const list = Array.isArray(fm.tldr) ? fm.tldr.map(String) : [];
    if (list.length !== 3) errors.push(`${file}: tldr needs exactly 3 bullets`);
    for (const b of list) {
      if (b.length > 100) errors.push(`${file}: tldr bullet over 100 characters: "${b.slice(0, 40)}…"`);
      if (REPO_PATH.test(b)) errors.push(`${file}: tldr bullet has a repo path: "${b}"`);
    }
    out.tldr = list;
  }
  return out;
}

/** A row a prep task can book: its file, when it happens, and whether the plan says it must be booked. */
interface Bookable {
  file: string;
  status: string;
  date?: string;
  /** A drive in a hire car: the hire is the thing to book. */
  partOf?: string;
  /** Chosen and has to be booked, so some prep task must list it. */
  mustBook: boolean;
}

/**
 * Prep tasks follow the plan through `items` (data/README.md → Prepare): a task may only name rows that are
 * still in the plan, is due before they happen, and every chosen thing that has to be booked is on a task.
 * So dropping a hotel, moving a flight or choosing a new tour fails here until the task is brought in line.
 */
function checkPrepItems(errors: string[], tasks: PrepTask[], bookable: Map<string, Bookable>) {
  const where = (t: PrepTask) => `data/prep-tasks.csv (${t.id})`;
  const listed = new Map<string, string>();
  for (const t of tasks) {
    if (t.status !== "active") continue;
    for (const id of t.items) {
      const row = bookable.get(id);
      if (!row) {
        errors.push(`${where(t)}: items names "${id}", which isn't a flight, car hire, place to stay, dinner or activity in the plan`);
        continue;
      }
      if (row.status === "rejected") errors.push(`${where(t)}: books ${id}, which is no longer in the plan (rejected in ${row.file}). Point items at what replaced it, or retire the task with data.ts reject`);
      if (row.partOf) errors.push(`${where(t)}: ${id} is a drive in a hire car; list the hire (${row.partOf}) instead`);
      if (t.due && row.date && t.due > row.date) errors.push(`${where(t)}: due ${t.due} is after ${id} happens (${row.date}); the plan moved, so move the task's dates`);
      if (listed.has(id)) errors.push(`${where(t)}: ${id} is also on ${listed.get(id)}; one task per booking`);
      listed.set(id, t.id);
    }
  }
  for (const [id, row] of bookable)
    if (row.mustBook && !listed.has(id))
      errors.push(`${row.file} (${id}): chosen and needs booking, but no Prepare task lists it. Add it to a task's items in data/prep-tasks.csv (data.ts set <task> items="… ${id}") or add a task for it`);
}

/** Cross-row checks the per-row schemas can't do. */
function checkPrep(errors: string[], tasks: PrepTask[], tips: PrepTip[], pages: Page[]) {
  const titles = new Map<string, string>();
  const aliases = new Map<string, string>();
  for (const t of tasks) {
    if (t.status !== "active") continue;
    const key = t.title.toLowerCase();
    if (titles.has(key)) errors.push(`data/prep-tasks.csv: "${t.title}" is in ${titles.get(key)} and ${t.id}; merge them`);
    titles.set(key, t.id);
  }
  for (const t of tasks)
    for (const a of t.aliases) {
      if (aliases.has(a)) errors.push(`data/prep-tasks.csv: alias ${a} is on both ${aliases.get(a)} and ${t.id}`);
      aliases.set(a, t.id);
    }
  const perTopic = new Map<string, number>();
  for (const tip of tips) if (tip.status === "active") perTopic.set(tip.topic, (perTopic.get(tip.topic) ?? 0) + 1);
  for (const [topic, n] of perTopic)
    if (n > MAX_TIPS_PER_TOPIC) errors.push(`data/prep-tips.csv: ${n} active ${topic} tips (max ${MAX_TIPS_PER_TOPIC}); merge or retire some`);
  const guided = new Set(pages.map((p) => p.topic).filter(Boolean));
  for (const t of [...tasks, ...tips])
    if (t.status === "active" && t.topic !== "bookings" && !guided.has(t.topic))
      errors.push(`${"kind" in t ? "data/prep-tips.csv" : "data/prep-tasks.csv"} (${t.id}): no Prepare guide has topic "${t.topic}"`);
}
// ---------------------------------------------------------------- build
/**
 * What a table publishes: the history mark removed from every cell, and (but for the budget, whose rows are published as written) every
 * cell trimmed. The source keeps the cells as written, because the date checks read the marks.
 */
function published(source: PlanSource): PlanSource {
  const strip = (t: CsvTable, trim: boolean): CsvTable => ({
    ...t,
    rows: t.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v !== "string" ? v : trim ? v.replace(HISTORY_MARK, "").trim() : v.replace(HISTORY_MARK, "")]))),
  });
  return {
    ...source,
    items: Object.fromEntries(Object.entries(source.items).map(([c, t]) => [c, strip(t, true)])) as PlanSource["items"],
    prepTasks: strip(source.prepTasks, true),
    prepTips: strip(source.prepTips, true),
    images: strip(source.images, true),
    budget: strip(source.budget, false),
  };
}

export function buildPlan(written: PlanSource, opts: BuildOptions): BuildResult {
  // Where the group is when comes from the days, whatever the destination rows still say.
  const raw = withDayStays(written);
  const source = published(raw);
  const errors: string[] = [];
  const warnings: string[] = [];
  const st: State = { errors, pathToSlug: new Map() };
  const { pathToSlug } = st;

  const sourcePages = [...source.pages].sort((a, b) => byText(a.path, b.path));
  for (const p of sourcePages) {
    const r = routeFor(p.path);
    if (r) pathToSlug.set(p.path, r.slug);
  }
  // Folder links (e.g. `research/hotels/`) go to the group landing page.
  for (const [f, s] of [...pathToSlug]) {
    const dir = dirname(f);
    if (!pathToSlug.has(dir + "/README.md")) pathToSlug.set(dir + "/README.md", s.split("/")[0]);
  }
  // Data files link to their group page.
  pathToSlug.set("research/hotels/options.csv", "hotels");
  pathToSlug.set("budget/budget.csv", "budget");
  pathToSlug.set("data/transport.csv", "transport");
  pathToSlug.set("data/experiences.csv", "experiences");
  pathToSlug.set("data/restaurants.csv", "food");
  pathToSlug.set("data/shopping.csv", "shopping");
  pathToSlug.set("itinerary/days/", "itinerary");
  pathToSlug.set("data/prep-tasks.csv", "prepare/tasks");
  pathToSlug.set("data/prep-tips.csv", "prepare/tips");

  const pages: Page[] = [];
  const privateLines = new Map<string, Pick<Page, "html" | "headings" | "tasks">>();
  for (const src of sourcePages) {
    const f = src.path;
    const r = routeFor(f);
    if (!r) continue;
    const fm = src.data;
    const { title: h1, body: fullBody } = splitTitle(src.body);
    // Lines ending in <!-- travelers-only --> (group budget figures in prose) are left out of the
    // family's copy; the full page goes to travelers in private.json (src/shared/plan-split.ts).
    const hasPrivateLines = TRAVELERS_ONLY_LINE.test(fullBody);
    const body = hasPrivateLines ? fullBody.split("\n").filter((l) => !TRAVELERS_ONLY_LINE.test(l)).join("\n") : fullBody;
    const { html, headings, tasks } = renderMarkdown(body, { file: f, slug: r.slug }, st);
    const group = (fm.group as string) ?? r.group;
    const prep = group === "prepare" ? prepMeta(errors, f, fm, tasks.length) : {};
    if (hasPrivateLines) {
      const full = renderMarkdown(fullBody, { file: f, slug: r.slug }, st);
      privateLines.set(r.slug, full);
    }
    pages.push({
      slug: r.slug,
      title: (fm.title as string) ?? r.title ?? h1 ?? basename(f, ".md"),
      section: (fm.section as Section) ?? GROUP_SECTION[group] ?? "explore",
      group,
      path: f,
      updated: src.updated,
      order: (fm.order as number) ?? r.order ?? 50,
      icon: fm.icon as string | undefined,
      summary: (fm.summary as string) ?? firstParagraph(body),
      ...prep,
      html,
      headings,
      tasks,
    });
  }

  // Structured data
  const destinations = readCsv(errors, source.items.destinations, Destination);
  // The hotels file is required of a plan that has anything in it. A blank plan (a trip just made from the setup form, roadmap 4.1) has none of any file yet and is still a plan.
  const blank = source.pages.length === 0 && source.days.length === 0 && source.changesets.length === 0 && Object.values(source.items).every((t) => t.rows.length === 0);
  const hotels = readCsv(errors, source.items.hotels, Hotel, !blank);
  const restaurants = readCsv(errors, source.items.restaurants, Restaurant);
  const shopping = readCsv(errors, source.items.shopping, Shop);
  const experiences = readCsv(errors, source.items.experiences, Experience);
  const transport = readCsv(errors, source.items.transport, TransportLeg);
  const places = readCsv(errors, source.items.places, Place);
  const prepTasks = readCsv(errors, source.prepTasks, PrepTask);
  const prepTips = readCsv(errors, source.prepTips, PrepTip);
  checkPrep(errors, prepTasks, prepTips, pages);
  // Every person field names someone on the trip (roadmap 3.11): the shape is the schema's, who is on the trip is the roster's, so this runs only when the caller knows it.
  const roster = opts.people;
  if (roster) errors.push(...planPeopleProblems(source, (id) => roster.has(id), true));
  const bookable = new Map<string, Bookable>();
  for (const h of hotels) bookable.set(h.id, { file: "research/hotels/options.csv", status: h.status, date: h.check_in, mustBook: h.status === "chosen" });
  for (const r of restaurants) bookable.set(r.id, { file: "data/restaurants.csv", status: r.status, date: r.date, mustBook: r.status === "chosen" && r.needs_booking === "yes" });
  for (const e of experiences) bookable.set(e.id, { file: "data/experiences.csv", status: e.status, date: e.date, mustBook: e.status === "chosen" && e.needs_booking === "yes" });
  for (const l of transport) bookable.set(l.id, { file: "data/transport.csv", status: l.status, date: l.date, partOf: l.part_of, mustBook: l.status === "chosen" && !l.part_of });
  checkPrepItems(errors, prepTasks, bookable);
  // A post somebody sent (TikTok, Instagram, YouTube, a blog) should link the original: advisory, not blocking.
  const unlinked = [...restaurants, ...shopping, ...experiences].filter((r) => r.source_type && LINKED_SOURCE_TYPES.includes(r.source_type) && !r.source_url);
  if (unlinked.length) warnings.push(`\n⚠ ${unlinked.length} item row(s) name a ${LINKED_SOURCE_TYPES.join("/")} source but have no source_url (advisory): ${unlinked.map((r) => r.id).join(", ")}\n`);

  // Global id namespace: day stops may reference any of these.
  const allIds = new Map<string, string>();
  const register = (file: string, rows: { id: string }[]) =>
    rows.forEach((r) => {
      if (allIds.has(r.id)) errors.push(`${file}: id "${r.id}" also used in ${allIds.get(r.id)}`);
      else allIds.set(r.id, file);
    });
  register("destinations", destinations);
  register("hotels", hotels);
  register("restaurants", restaurants);
  register("shopping", shopping);
  register("experiences", experiences);
  register("transport", transport);
  register("places", places);
  const rowsById = new Map<string, { status?: string; lat?: number | null; lng?: number | null }>(
    [...destinations, ...hotels, ...restaurants, ...shopping, ...experiences, ...transport, ...places].map((x) => [x.id, x as { status?: string; lat?: number | null; lng?: number | null }]),
  );

  // A leg that rides on another booking (a drive in a hire car): `part_of` names a live leg that isn't itself a part.
  const legById = new Map(transport.map((l) => [l.id, l]));
  for (const l of transport) {
    if (!l.part_of || l.status === "rejected") continue;
    const parent = legById.get(l.part_of);
    if (!parent || parent.id === l.id) errors.push(`data/transport.csv: "${l.id}" part_of "${l.part_of}" is not another transport id`);
    else if (parent.status === "rejected") errors.push(`data/transport.csv: "${l.id}" is part_of "${parent.id}", which is rejected`);
    else if (parent.part_of) errors.push(`data/transport.csv: "${l.id}" is part_of "${parent.id}", which is itself part of "${parent.part_of}"`);
    else if (l.date < parent.date || l.date > (parent.arrive_date ?? parent.date)) errors.push(`data/transport.csv: "${l.id}" (${l.date}) is outside the dates of "${parent.id}" (${parent.date} to ${parent.arrive_date ?? parent.date})`);
  }
  // The legs as the stop rule needs them (src/shared/stops.ts travelStopProblems): a hire is a row other rows are part of.
  const hireIds = new Set(transport.flatMap((l) => (l.part_of && l.status !== "rejected" ? [l.part_of] : [])));
  const ruleLegs = new Map<string, RuleLeg>(transport.map((l) => [l.id, { ...l, hire: hireIds.has(l.id) }]));

  // Photos: one row per item id (several ids may share a file).
  const images: ContentBundle["images"] = {};
  for (const { id, creator: _creator, permission: _permission, evidence: _evidence, checked_on: _checked, ...info } of readCsv(errors, source.images, ImageRow)) {
    // A stop typed into a day has no row: its photo is under the stop's own id.
    if (!allIds.has(id) && !STOP_EDIT_ID.test(id)) errors.push(`data/images.csv: "${id}" is not an id in data/*.csv or research/hotels/options.csv`);
    else images[id] = info;
  }

  // Days
  const days: ContentBundle["days"] = [];
  const unreadDays = new Set<string>(); // days whose front matter failed: that error is theirs, so their date is not also "missing"
  for (const { name, data, body: content } of [...source.days].sort((a, b) => byText(a.name, b.name))) {
    const f = `itinerary/days/${name}`;
    const r = DayFrontMatter.safeParse(data);
    if (!r.success) {
      for (const i of r.error.issues) errors.push(`${f}: ${i.path.join(".")}: ${i.message}`);
      unreadDays.add(name.slice(0, 10));
      continue;
    }
    if (r.data.date !== name.slice(0, 10)) errors.push(`${f}: front-matter date ${r.data.date} ≠ file name`);
    if (r.data.date < tripSettings().dates.windowStart || r.data.date > tripSettings().dates.windowEnd)
      errors.push(`${f}: ${r.data.date} is outside the ${tripSettings().dates.windowStart} → ${tripSettings().dates.windowEnd} window`);
    for (const s of r.data.stops)
      if (s.ref && !allIds.has(s.ref)) errors.push(`${f}: stop "${s.title}" refs unknown id "${s.ref}"`);
    // A stop is a place; a drive, a ride or "fuel if needed" is the next stop's `travel` (src/shared/stops.ts).
    errors.push(...travelStopProblems(r.data.date, r.data.stops, (id) => ruleLegs.get(id)).map((m) => `${f}: ${m}`));
    // Ends and blocks (src/shared/blocks.ts): end after start, no overlap with the next stop, a block's places real and walkable.
    const times = stopTimeProblems(r.data.stops, (id) => rowsById.get(id));
    errors.push(...times.errors.map((m) => `${f}: ${m}`));
    if (times.warnings.length) warnings.push(times.warnings.map((m) => `⚠ ${f}: ${m} (advisory)`).join("\n"));
    // Map labels (src/shared/map-label.ts): a stop on the map whose label is still long after shortening. Advisory:
    // lead the title with the place, or give the stop a `label:`.
    const longLabels = mapLabelWarnings(r.data.stops, (id) => rowsById.get(id) as Parameters<typeof stopLabelSource>[1]);
    if (longLabels.length) warnings.push(longLabels.map((m) => `⚠ ${f}: ${m} (advisory)`).join("\n"));
    if (r.data.overnight && r.data.overnight !== "in-flight" && !hotels.some((h) => h.id === r.data.overnight))
      errors.push(`${f}: overnight "${r.data.overnight}" is not a hotel id in research/hotels/options.csv`);
    const { body } = splitTitle(content);
    // "(optional)" in the title marks a detour too; the flag outlives the title's translation.
    const stops = r.data.stops.map((s) => (s.optional || !isOptionalTitle(s.title) ? s : { ...s, optional: true }));
    days.push({ ...r.data, stops, html: renderMarkdown(body, { file: f, slug: `itinerary/${r.data.date}` }, st).html, path: f });
  }
  errors.push(...journeyCoverageProblems(transport, days, source.days.length > 0, unreadDays));
  // Where we sleep (src/shared/nights.ts): a night whose day and hotels disagree, so the owner sees it before travelers do.
  const nightNames = new Map(hotels.map((h) => [h.id, h.name_en]));
  for (const m of nightWarnings(tripNights(days, hotels), (id) => nightNames.get(id) ?? id)) warnings.push(`⚠ ${m} (advisory)`);

  // Change sets
  const changesets: ContentBundle["changesets"] = [];
  for (const { name, data, body: content } of [...source.changesets].sort((a, b) => byText(a.name, b.name))) {
    const f = `data/changesets/${name}`;
    const r = ChangesetFrontMatter.safeParse(data);
    if (!r.success) {
      for (const i of r.error.issues) errors.push(`${f}: ${i.path.join(".")}: ${i.message}`);
      continue;
    }
    changesets.push({ ...r.data, html: renderMarkdown(content, { file: f, slug: "approvals" }, st).html });
  }
  changesets.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

  // Budget: published as written (marks removed); each row is checked trimmed.
  const budgetRows = source.budget.rows;
  if (source.budget.present) checkColumns(errors, "budget/budget.csv", source.budget.columns, BudgetRow);
  budgetRows.forEach((row, i) => {
    const r = BudgetRow.safeParse(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, (v ?? "").trim()])));
    if (!r.success) {
      for (const issue of r.error.issues) errors.push(`budget/budget.csv:${i + 2}: ${issue.path.join(".") || "row"}: ${issue.message}`);
      return;
    }
    if (r.data.item_id && !allIds.has(r.data.item_id))
      errors.push(`budget/budget.csv:${i + 2}: item_id "${r.data.item_id}" is not an id in data/*.csv or research/hotels/options.csv`);
  });
  const summaryPage = pages.find((p) => p.slug === "budget/summary");

  const overview = pages.find((p) => p.slug === "overview");
  const dayDates = days.map((d) => d.date);

  const bundle: ContentBundle = {
    generatedAt: opts.generatedAt,
    commit: opts.commit,
    trip: {
      start: dayDates[0] ?? tripSettings().dates.start,
      end: dayDates[dayDates.length - 1] ?? tripSettings().dates.end,
      overviewHtml: overview?.html ?? "",
    },
    destinations,
    hotels,
    restaurants,
    shopping,
    experiences,
    transport,
    places,
    prepTasks,
    prepTips,
    images,
    days,
    changesets,
    budget: { rows: budgetRows, summaryHtml: summaryPage?.html ?? "" },
    pages: pages.map(({ html: _h, headings: _hd, tasks: _t, ...meta }) => meta as PageMeta),
  };

  // The same dates are written in many places; catch the copies that drift (./date-checks.ts), on the source as it was written (history marks in place).
  const dateReport = opts.dateReport ?? runDateChecks(raw);
  errors.push(...dateReport.errors);
  if (opts.strict) errors.push(...dateReport.warnings);
  else if (dateReport.warnings.length)
    warnings.push(
      `\n⚠ ${dateReport.warnings.length} advisory date warning(s) (not blocking). Check each one; fix it, or mark history with <!-- history --> (docs/date-consistency.md):\n  ` +
        dateReport.warnings.join("\n  ") +
        "\n",
    );

  // Family members get only the public part; private.json is served by the worker to travelers
  // (/api/plan/private) and never as a static file (worker/assets.ts assetGate).
  const split = splitPlan(
    bundle,
    pages,
    pages.flatMap((p) => (privateLines.has(p.slug) ? [{ ...p, ...privateLines.get(p.slug)! }] : [])),
  );
  const publicJson = JSON.stringify(split.bundle);
  const publicPagesJson = JSON.stringify(split.pages);
  for (const f of new Set(Object.values(PRIVATE_FIELDS).flat()))
    if (publicJson.includes(`"${f}":`) || publicPagesJson.includes(`"${f}":`)) errors.push(`private field "${f}" leaked into the public bundle`);
  // The family file is checked as it will be served, before anything is written.
  const familyText = JSON.stringify(familyPlan(split.bundle));
  errors.push(...familyProblems(JSON.parse(familyText)).map((p) => `family plan: ${p}`));

  const counts: PlanCounts = {
    pages: pages.length,
    days: days.length,
    hotels: hotels.length,
    restaurants: restaurants.length,
    experiences: experiences.length,
    transport: transport.length,
    shopping: shopping.length,
    destinations: destinations.length,
    changesets: changesets.length,
  };
  if (errors.length) return { errors, warnings, counts };
  return { errors, warnings, counts, files: { content: publicJson, pages: publicPagesJson, private: JSON.stringify(split.private), family: familyText } };
}

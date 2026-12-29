// CLI the trip skills use for the trip's people layer (.claude/skills/trip-triage, trip-log-booking): ideas, emails, bookings, stop edits,
// proposals, files. The plan itself is edited with scripts/plan.ts; this tool reads the draft plan through the same API (no plan folder).
// Which trip: TRIP_API_URL. Who: TRIP_RUN_TOKEN (a run claimed with `npm run agent -- claim <trip>`, good for that trip alone), else
// TRIAGE_TOKEN; the Access service token (CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET) when Access sits in front. From the environment,
// else app/.triage.env on a computer.
// Run: npx tsx scripts/triage-client.ts file <attachment id…> [--out <dir>] | proposals [--all] [--json] | proposals-ack <id…> | proposal-outcome <id> --clear|--set <outcome> | pending [--json] | votes [--stars] [--user <name>] [--city <city>] [--json] | bookings [--all] [--json] | expenses [--json] | add-expenses <file.json> | prep [--json] | stop-orders | apply-stop-order <date> | stop-edits [--json] | stop-reviews [--json] | stop-places [--json] | place-stop-edits <id>=<place id>… | review-stop-edits <id>[=<change set id>]… | ack-stop-edits <id>… [--renames <file.json>] | book <file.json> | cancel-booking <id> <user> <confirmation_ref|none> [note] | supersede-booking <id> <file.json> | usage [--from d] [--to d] [--json] | logs [--from d] [--to d] [--level l] [--service s] [--event e] [--ref id] [--trip id|--platform] [--json] | logs-rollup [--from d] [--to d] [--service s] [--event e] [--trip id|--platform] [--by-day] [--json] | retitle <bl-id> <type|-> <title> | ack <file.json> | discover [--json] | discover-check <candidates.json> | discover-done <report.json> | lock <run-id> | photo-requests [--json] | close-photo-request <id> replaced <file>|kept [note] | unlock <run-id> [--failed]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BookingReport, Expense, PrepCustom, PrepOverride, Vote } from "../src/shared/api";
import type { PlanSource } from "../src/shared/plan/source";
import type { ProposalRecord } from "../src/shared/proposals";
import { type AckResult, ackReport, sameDayToBook } from "./triage-ack";
import { reorderDayStops } from "./stop-order-file";
import { type UsageSummary, usageTable } from "./usage-table";
import { type LogLinesResult, type LogRollupResult, logLinesTable, logRollupTable } from "./logs-table";
import { scriptLog } from "./log";
import type { DiscoverBrief, DiscoverVerdict } from "../src/shared/discovery";
import { discoverSummary } from "./triage-view";
import { type Flags, unknownFlag, wantsHelp } from "./cli-flags";
import { withClaim } from "./run-claim";
import { type Pending, type PlanView, bookableRows, bookingLine, itemIndex, photoRequestLines, stopEditLines, stopOrderLines, stopPlaceLine, stopReviewLines, summary, triageToken, votesReport } from "./triage-view";

const here = dirname(fileURLToPath(import.meta.url));

function loadEnvFile(): Record<string, string> {
  const p = join(here, "..", ".triage.env");
  const out: Record<string, string> = {};
  if (!existsSync(p)) return out;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

const file = loadEnvFile();
// A run claimed in an earlier shell (scripts/run-claim.ts) fills in what the environment lacks.
const claimed = withClaim({ ...file, ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v)) });
const env = (k: string) => process.env[k] || file[k] || claimed[k] || "";
const base = (env("TRIP_API_URL") || "http://localhost:5173").replace(/\/+$/, "");
const token = triageToken(env);

function headers(): Record<string, string> {
  const h: Record<string, string> = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  if (env("CF_ACCESS_CLIENT_ID") && env("CF_ACCESS_CLIENT_SECRET")) {
    h["CF-Access-Client-Id"] = env("CF_ACCESS_CLIENT_ID");
    h["CF-Access-Client-Secret"] = env("CF_ACCESS_CLIENT_SECRET");
  }
  // A local session names the lock it holds, as scripts/plan.ts does: the rows a discover report adds are then logged as this run's work.
  if (env("TRIP_RUN_ID") && !env("TRIP_RUN_TOKEN")) h["x-triage-run"] = env("TRIP_RUN_ID");
  return h;
}

/** `/api/triage/bookings/bk-12/cancel?x=1` → `/api/triage/bookings/:id/cancel`: the log line's route pattern. */
/** The command being run, for its log lines. */
let command = "cli";
const NO_TOKEN = "Set TRIP_RUN_TOKEN (a run claimed with `npm run agent -- claim <trip>`) or TRIAGE_TOKEN, in the environment or app/.triage.env";
const routeOf = (path: string) => path.split("?")[0].replace(/\/(?=[^/]*\d)[^/]+/g, "/:id");

/** A stored file's bytes, with the name and type the app kept for it (GET only; the same sign-in as `call`). */
async function download(path: string): Promise<{ bytes: Buffer; name: string; type: string }> {
  if (!token) throw new Error(NO_TOKEN);
  const h = headers();
  delete h["Content-Type"];
  const res = await fetch(base + path, { headers: h });
  if (!res.ok) throw new Error(`${routeOf(path)}: HTTP ${res.status}`);
  const name = decodeURIComponent(res.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/)?.[1] ?? "file");
  return { bytes: Buffer.from(await res.arrayBuffer()), name, type: res.headers.get("content-type") ?? "unknown type" };
}

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  if (!token) throw new Error(NO_TOKEN);
  const t0 = Date.now();
  const fail = (status: number | undefined, e?: unknown) => scriptLog.warn("script.api_failed", { command: /^[a-z][a-z-]{0,30}$/.test(command) ? command : "cli" }, { status, method, route: routeOf(path), duration_ms: Date.now() - t0, err: e });
  let res: Response;
  try {
    res = await fetch(base + path, { method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    fail(undefined, e);
    throw e;
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    fail(res.status);
    throw new Error(`${method} ${path} -> ${res.status} (non-JSON response: ${text.slice(0, 200)})`);
  }
  if (!res.ok) {
    fail(res.status);
    const ref = res.headers.get("x-request-id");
    throw new Error(`${method} ${path} -> ${res.status}: ${(json as { error?: string }).error ?? text}${ref ? ` (ref ${ref.slice(0, 8)})` : ""}`);
  }
  return json;
}

/** The trip's draft plan and its currency, read once per command (GET /api/triage/plan/draft and /api/triage/context). */
let viewCache: Promise<PlanView & { stamps: Record<string, Record<string, string>> }> | undefined;
function planView() {
  viewCache ??= (async () => {
    const [draft, ctx] = await Promise.all([
      call("GET", "/api/triage/plan/draft") as Promise<{ source: PlanSource; stamps: Record<string, Record<string, string>> }>,
      call("GET", "/api/triage/context") as Promise<{ settings: { money: { localCurrency: string } } }>,
    ]);
    return { source: draft.source, stamps: draft.stamps, localCurrency: ctx.settings.money.localCurrency };
  })();
  return viewCache;
}

/** Print the same-day reminder. The booking is already saved, so a failure here only warns. */
async function remindSameDay(targets: string[]): Promise<void> {
  try {
    const { bookings } = (await call("GET", "/api/triage/bookings")) as { bookings: BookingReport[] };
    const text = sameDayToBook(targets, new Set(bookings.map((b) => b.target_id)), bookableRows((await planView()).source));
    if (text) console.log(text);
  } catch (e) {
    console.error(`Same-day to-book check skipped: ${(e as Error).message}`);
  }
}

type ProposalOut = ProposalRecord & { answers: { user: string; decision: string; choice?: string | null; note?: string | null }[] };
/** "2027-02-10-02  expired (closed 2027-02-11T16:00Z) · Alex approve, Casey changes: 'No'" */
function proposalLine(p: ProposalOut): string {
  const who = p.answers.map((a) => `${a.user} ${a.decision}${a.choice ? ` ${a.choice}` : ""}${a.note ? `: '${a.note}'` : ""}`).join(", ") || "no answers";
  const what = p.outcome ? `${p.outcome}${p.choice ? ` → ${p.choice}` : ""} (closed ${p.closed_at})` : "open";
  return `  ${p.changeset_id}  ${what}${p.applied_at ? ` · applied ${p.applied_at}` : ""} · ${who}`;
}

const USAGE =
  "usage: triage-client.ts proposals [--all] [--json] | proposals-ack <id…> | proposal-outcome <id> --clear|--set <outcome> | pending [--json] | votes [--stars] [--user <name>] [--city <city>] [--json] | bookings [--all] [--json] | expenses [--json] | add-expenses <file.json> | prep [--json] | stop-orders | apply-stop-order <date> | stop-edits [--json] | stop-reviews [--json] | stop-places [--json] | place-stop-edits <id>=<place id>… | review-stop-edits <id>[=<change set id>]… | ack-stop-edits <id>… [--renames <file.json>] | book <file.json> | cancel-booking <id> <user> <confirmation_ref|none> [note] | supersede-booking <id> <file.json> | usage [--from d] [--to d] [--json] | logs [--from d] [--to d] [--level l] [--service s] [--event e] [--ref id] [--trip id|--platform] [--json] | logs-rollup [--from d] [--to d] [--service s] [--event e] [--trip id|--platform] [--by-day] [--json] | retitle <bl-id> <type|-> <title> | ack <file.json> | discover [--json] | discover-check <candidates.json> | discover-done <report.json> | lock <run-id> | photo-requests [--json] | close-photo-request <id> replaced <file>|kept [note] | unlock <run-id> [--failed]";

/** The flags of the commands that change something and take no free text: any other is refused before a request is made. */
const WRITE_FLAGS: Record<string, Flags> = {
  "proposals-ack": {},
  "proposal-outcome": { value: ["set", "choice", "note"], bare: ["clear"] },
  "place-stop-edits": {},
  "review-stop-edits": {},
  "ack-stop-edits": { value: ["renames"] },
  "apply-stop-order": {},
  "add-expenses": {},
  book: {},
  "supersede-booking": {},
  ack: {},
  "discover-done": {},
  lock: {},
  unlock: { bare: ["failed"] },
};

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  command = cmd ?? "cli";
  if (wantsHelp([cmd ?? "", ...rest])) {
    console.log(USAGE);
    return;
  }
  const unknown = Object.hasOwn(WRITE_FLAGS, cmd ?? "") ? unknownFlag(rest, WRITE_FLAGS[cmd]) : undefined;
  if (unknown) {
    console.error(`${cmd} has no ${unknown}. Nothing was done.\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (cmd === "file") {
    // file <attachment id…> [--out <dir>]: save stored files (a forwarded email's PDF ticket, a booking's attachment)
    // where they can be read. Default folder: a new temporary folder (printed); delete it before the run ends, never commit the files.
    const outAt = rest.indexOf("--out");
    const dir = outAt >= 0 ? rest[outAt + 1] : mkdtempSync(join(tmpdir(), "trip-files-"));
    const ids = rest.filter((a, i) => !a.startsWith("--") && (outAt < 0 || i !== outAt + 1));
    if (!ids.length || !dir) throw new Error("usage: file <attachment id…> [--out <dir>]");
    mkdirSync(dir, { recursive: true });
    for (const id of ids) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error(`not an attachment id: ${id}`);
      const saved = await download(`/api/triage/files/${id}`);
      const path = join(dir, `${id}-${saved.name.replace(/[^\w.\- ()]+/g, "_").slice(-100)}`);
      writeFileSync(path, saved.bytes);
      console.log(`${path}  (${saved.type})`);
    }
  } else if (cmd === "pending") {
    const p = (await call("GET", "/api/triage/pending")) as Pending;
    console.log(rest.includes("--json") ? JSON.stringify(p, null, 2) : summary(p, await planView()));
  } else if (cmd === "votes") {
    // What people starred (★), liked or disliked in the app: Explore cards and option lists.
    const { votes } = (await call("GET", "/api/triage/votes")) as { votes: Vote[] };
    const flag = (k: string) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : undefined);
    if (rest.includes("--json")) console.log(JSON.stringify(votes, null, 2));
    else console.log(votesReport(votes, { stars: rest.includes("--stars"), user: flag("--user"), city: flag("--city") }, (await planView()).source));
  } else if (cmd === "bookings") {
    // Everything booked (active only; --all adds cancelled and replaced ones). D1 is the only record.
    const { bookings } = (await call("GET", `/api/triage/bookings${rest.includes("--all") ? "?all=1" : ""}`)) as { bookings: BookingReport[] };
    if (rest.includes("--json")) console.log(JSON.stringify(bookings, null, 2));
    else {
      const { localCurrency } = await planView();
      console.log([`Bookings: ${bookings.length}`, ...bookings.map((b) => bookingLine(b, localCurrency))].join("\n"));
    }
  } else if (cmd === "prep") {
    // Prep tasks added in the app (the group's) and every Not needed / No deadline override (data/README.md → Prepare).
    const p = (await call("GET", "/api/triage/prep")) as { custom: PrepCustom[]; overrides: PrepOverride[] };
    if (rest.includes("--json")) console.log(JSON.stringify(p, null, 2));
    else
      console.log(
        [
          `Added in the app: ${p.custom.length}`,
          ...p.custom.map((c) => `  ${c.id}  [${c.topic}] ${c.title}${c.due ? ` (due ${c.due})` : ""} · ${c.created_by} ${c.created_at.slice(0, 10)}`),
          `Overrides: ${p.overrides.length}`,
          ...p.overrides.map((o) => `  ${o.task_id}  ${o.state === "skip" ? "not needed" : "no deadline"} for ${o.scope === "group" ? "everyone" : o.user} · ${o.set_by} ${o.set_at.slice(0, 10)}`),
        ].join("\n"),
      );
  } else if (cmd === "stop-orders") {
    // Days the travelers dragged into a new order, next to the plan's order.
    const { stop_orders = [] } = (await call("GET", "/api/triage/pending")) as Pending;
    const view = await planView();
    console.log([`Days reordered in the app: ${stop_orders.length}`, ...stop_orders.flatMap((o) => stopOrderLines(o, view))].join("\n"));
  } else if (cmd === "apply-stop-order") {
    // Writes the saved order into the day in the draft plan (PUT /api/triage/plan/days/<date>) and lists the legs to research.
    const date = rest[0];
    if (!date) throw new Error("usage: triage-client.ts apply-stop-order <date>");
    const { stop_orders = [] } = (await call("GET", "/api/triage/pending")) as Pending;
    const o = stop_orders.find((x) => x.date === date);
    if (!o) throw new Error(`no saved order for ${date} waiting (see triage-client.ts stop-orders)`);
    const view = await planView();
    const day = view.source.days.find((d) => d.name === `${date}.md`);
    if (!day) throw new Error(`no day ${date} in the plan (npm run plan -- days)`);
    const r = reorderDayStops((day.data.stops ?? []) as { title: string }[], date, o.stop_keys);
    const ack = (renames: Record<string, string> = {}) => JSON.stringify({ date, set_at: o.set_at, ...(Object.keys(renames).length ? { renames } : {}) });
    if (!r) {
      console.log(`${date}: the saved order doesn't change the day (or no longer fits it). Nothing written.\nAck it in stop_orders_applied: ${ack()}`);
      return;
    }
    const stamp = view.stamps.days?.[date];
    await call("PUT", `/api/triage/plan/days/${date}`, { data: { ...day.data, stops: r.stops }, body: day.body, ...(stamp ? { base: stamp } : {}) });
    const L = [`Wrote ${date} in the draft in the order ${o.set_by} saved.`];
    if (r.times.length) L.push("Times re-dealt in the day's own sequence (check each is realistic, and fix it):", ...r.times.map((x) => `  ${x}`));
    L.push(`Directions taken out, to research and write back as \`travel\` (Google Maps: walking or driving time): ${r.legs.length}`);
    for (const l of r.legs) {
      L.push(`  ${l.i + 1}. ${l.title}`, `      from: ${l.after ?? "the hotel (first stop of the day)"}`);
      if (l.old) L.push(`      it had: ${l.old}`);
      if (l.oldRef) L.push(`      its drive: travel_ref ${l.oldRef} (taken out too: put it back on the stop that drive now leads to)`);
    }
    L.push("Then fix the day's text (npm run plan -- day <date>) where it still describes the old order.", `Ack it in stop_orders_applied: ${ack(r.renames)}`);
    console.log(L.join("\n"));
  } else if (cmd === "stop-edits") {
    // Stops the travelers changed whose day is over: fold each into its day in the plan.
    const { stop_edits = [] } = (await call("GET", "/api/triage/pending")) as Pending;
    if (rest.includes("--json")) console.log(JSON.stringify(stop_edits, null, 2));
    else {
      const view = await planView();
      console.log([`Stops changed in the app, day over: ${stop_edits.length}`, ...stop_edits.flatMap((e) => stopEditLines(e, view))].join("\n"));
    }
  } else if (cmd === "stop-reviews") {
    // Edits that put a stop on a day after tomorrow, not reviewed yet: judge each against its day, then review-stop-edits.
    const { stop_reviews = [] } = (await call("GET", "/api/triage/pending")) as Pending;
    if (rest.includes("--json")) console.log(JSON.stringify(stop_reviews, null, 2));
    else {
      const view = await planView();
      console.log([`Edits onto a day after tomorrow, to review once: ${stop_reviews.length}`, ...stop_reviews.flatMap((e) => stopReviewLines(e, view))].join("\n"));
    }
  } else if (cmd === "stop-places") {
    // Events added with a typed address and no place yet (references/days.md): make each a place, then place-stop-edits.
    const { stop_places = [] } = (await call("GET", "/api/triage/pending")) as Pending;
    if (rest.includes("--json")) console.log(JSON.stringify(stop_places, null, 2));
    else console.log([`Event addresses to put on the map: ${stop_places.length}`, ...stop_places.map(stopPlaceLine)].join("\n"));
  } else if (cmd === "place-stop-edits") {
    // <edit id>=<place id>…: each event refers to the place made for its address from now on.
    const placed = rest.filter((a) => !a.startsWith("--")).map((a) => {
      const [id, item_id] = a.split("=");
      return { id, item_id };
    });
    if (!placed.length || placed.some((p) => !p.id || !p.item_id)) throw new Error("usage: triage-client.ts place-stop-edits <edit id>=<place id>…");
    const r = (await call("POST", "/api/triage/stop-edits/placed", { placed })) as { placed: number; unmatched: string[] };
    console.log(`Placed ${r.placed}.${r.unmatched.length ? ` Not changed (reverted, written into a day, or placed already): ${r.unmatched.join(", ")}` : ""}`);
  } else if (cmd === "photo-requests") {
    // Photos a traveler asked to have replaced (or found): .claude/skills/trip-triage/references/photos.md.
    const { photo_requests = [] } = (await call("GET", "/api/triage/pending")) as Pending;
    if (rest.includes("--json")) console.log(JSON.stringify(photo_requests, null, 2));
    else {
      const names = itemIndex((await planView()).source);
      console.log([`Photos to replace or find: ${photo_requests.length}`, ...photo_requests.flatMap((r) => photoRequestLines(r, names.get(r.item_id)?.name))].join("\n"));
    }
  } else if (cmd === "close-photo-request") {
    // After the item's new photo was published (replaced <the new file>: the server checks the published plan shows it), or when no better one was found (kept "<one sentence>").
    const [id, outcome, ...words] = rest;
    const text = words.join(" ").trim();
    if (!id || (outcome !== "replaced" && outcome !== "kept") || (outcome === "replaced" && !/^[a-f0-9]{12}$/.test(text)))
      throw new Error('usage: triage-client.ts close-photo-request <id> replaced <new file, 12 hex> | close-photo-request <id> kept ["one sentence for the person who asked"]');
    const closed = outcome === "replaced" ? { id, outcome, file: text } : { id, outcome, ...(text ? { note: text } : {}) };
    const r = (await call("POST", "/api/triage/photo-requests/closed", { closed: [closed] })) as { closed: number; unmatched: string[]; refused: { id: string; why: string }[] };
    for (const x of r.refused) console.error(`Refused ${x.id}: ${x.why}`);
    if (r.unmatched.length) console.error(`Not matched (already closed, cancelled, or a wrong id): ${r.unmatched.join(", ")}`);
    console.log(`Closed ${r.closed} of 1.`);
    if (!r.closed) process.exitCode = 3;
  } else if (cmd === "review-stop-edits") {
    // After judging them (step 3h): <id> for "fine, leave it", <id>=<change set id> when a proposal was opened about it. Each is reviewed once.
    const reviewed = rest.map((a) => {
      const [id, changeset] = a.split("=");
      return { id, ...(changeset ? { changeset } : {}) };
    });
    if (!reviewed.length || reviewed.some((r) => !r.id)) throw new Error("usage: triage-client.ts review-stop-edits <id>[=<change set id>]…");
    const r = (await call("POST", "/api/triage/stop-edits/reviewed", { reviewed })) as { reviewed: number; unmatched: string[] };
    console.log(`Marked ${r.reviewed} of ${reviewed.length} as reviewed.${r.unmatched.length ? `\nNot matched (already reviewed, or a wrong id): ${r.unmatched.join(", ")}` : ""}`);
  } else if (cmd === "ack-stop-edits") {
    // After writing them into the day files (step 3g). --renames: { "old stop key": "new stop key" } for stops whose key moved.
    const at = rest.indexOf("--renames");
    const renames = at >= 0 ? (JSON.parse(readFileSync(rest[at + 1], "utf8")) as Record<string, string>) : undefined;
    const ids = rest.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
    if (!ids.length) throw new Error("usage: triage-client.ts ack-stop-edits <id>… [--renames <file.json>]");
    const r = (await call("POST", "/api/triage/stop-edits/applied", { applied: ids, ...(renames ? { renames } : {}) })) as { applied: number; unmatched: string[] };
    console.log(`Marked ${r.applied} of ${ids.length} as written into the plan.${r.unmatched.length ? `\nNot matched (already applied, undone since, or a wrong id): ${r.unmatched.join(", ")}` : ""}`);
  } else if (cmd === "expenses") {
    // Every spend on the Spend page (D1 is the only copy): check for duplicates before an import.
    const { expenses } = (await call("GET", "/api/triage/expenses")) as { expenses: Expense[] };
    if (rest.includes("--json")) console.log(JSON.stringify(expenses, null, 2));
    else console.log([`Spends: ${expenses.length}`, ...expenses.map((e) => `  [${e.id}] ${e.date} ${e.paid_by} ${e.amount} ${e.currency} ${e.category} "${e.description}" split ${e.shares ? Object.entries(e.shares).map(([n, v]) => `${n} ${v}`).join("/") : `${e.split.join("/")} evenly`}`)].join("\n"));
  } else if (cmd === "add-expenses") {
    // [{ "id": "ex-…", "created_by": "Alex", "expense": { kind, paid_by, amount, currency, description, category, date, split, shares?, city? } }, …]
    // `shares` (optional): {name: amount in the spend's currency} for an unequal split, adding up to `amount` and naming exactly `split`.
    // Insert-only and safe to re-run: ids already stored are left as they are.
    const f = rest[0];
    if (!f) throw new Error("usage: triage-client.ts add-expenses <file.json>");
    const items = JSON.parse(readFileSync(f, "utf8")) as { id: string; created_by: string; expense: unknown }[];
    let added = 0;
    for (const { id, ...input } of items) {
      const row = (await call("PUT", `/api/triage/expenses/${id}`, input)) as Expense;
      console.log(`  ${id} ${row.date} ${row.amount} ${row.currency} ${row.description}`);
      added++;
    }
    console.log(`Saved ${added} of ${items.length}`);
  } else if (cmd === "book") {
    // { "user": "Alex", "booking": { "target_id": "bj-peking-yard", "provider": "Trip.com", ... } }
    const f = rest[0];
    if (!f) throw new Error("usage: triage-client.ts book <file.json>");
    const input = JSON.parse(readFileSync(f, "utf8"));
    console.log(JSON.stringify(await call("POST", "/api/triage/bookings", input), null, 2));
    await remindSameDay([input.booking.target_id]);
  } else if (cmd === "cancel-booking") {
    // A booking fell through (e.g. a forwarded cancellation email): kept as history, no longer counted.
    // The confirmation number from the cancellation email must match the booking's (the worker checks).
    const [id, user, ref, ...note] = rest;
    if (!id || !user || !ref) throw new Error("usage: triage-client.ts cancel-booking <id> <user> <confirmation_ref|none> [note]");
    console.log(JSON.stringify(await call("POST", `/api/triage/bookings/${encodeURIComponent(id)}/cancel`, { user, confirmation_ref: ref, ...(note.length ? { note: note.join(" ") } : {}) }), null, 2));
  } else if (cmd === "supersede-booking") {
    // Rebooked: { "user": "Blair", "confirmation_ref": "<the old booking's ref, or none>", "booking": { ...the new booking }, "note": "Moved to the 09:00 train" }
    const [id, f] = rest;
    if (!id || !f) throw new Error("usage: triage-client.ts supersede-booking <id> <file.json>");
    console.log(JSON.stringify(await call("POST", `/api/triage/bookings/${encodeURIComponent(id)}/supersede`, JSON.parse(readFileSync(f, "utf8"))), null, 2));
  } else if (cmd === "retitle") {
    // Give a link idea a real name and kind: retitle <bl-id> <type|-> <title…>  (e.g. retitle bl-x1 restaurant "Siji Minfu roast duck")
    const [id, type, ...title] = rest;
    if (!id || !type || !title.length) throw new Error("usage: triage-client.ts retitle <bl-id> <type|-> <title>");
    const row = (await call("PATCH", `/api/triage/backlog/${encodeURIComponent(id)}`, { title: title.join(" "), ...(type === "-" ? {} : { type }) })) as { type: string; title: string };
    console.log(`  ${id} is now (${row.type}) ${row.title}`);
  } else if (cmd === "ack") {
    const f = rest[0];
    if (!f) throw new Error("usage: triage-client.ts ack <file.json>");
    const input = JSON.parse(readFileSync(f, "utf8"));
    const { text, unmatched } = ackReport((await call("POST", "/api/triage/ack", input)) as AckResult);
    // Acks that matched nothing (backlog ids or booking versions) go to stderr with exit code 3, so a script can't miss them.
    if (unmatched) {
      console.error(text);
      process.exitCode = 3;
    } else console.log(text);
    const emails = (input.emails_synced ?? []) as { booking?: unknown; target_id?: string; more_bookings?: { target_id: string }[] }[];
    await remindSameDay(emails.filter((e) => e.booking).flatMap((e) => [e.target_id ?? "", ...(e.more_bookings ?? []).map((m) => m.target_id)]));
  } else if (cmd === "proposals") {
    // Proposals the rules closed (src/shared/proposals.ts) that the repo doesn't reflect yet: apply a passed one
    // (set accepted_on / chosen), archive an expired one, then `proposals-ack <id…>`. --all: every record.
    const { proposals } = (await call("GET", `/api/triage/proposals${rest.includes("--all") ? "?all=1" : ""}`)) as { proposals: ProposalOut[] };
    if (rest.includes("--json")) console.log(JSON.stringify(proposals, null, 2));
    else console.log([`Closed proposals to apply or archive: ${proposals.length}`, ...proposals.map(proposalLine)].join("\n"));
  } else if (cmd === "proposals-ack") {
    const ids = rest.filter((a) => !a.startsWith("--"));
    if (!ids.length) throw new Error("usage: triage-client.ts proposals-ack <changeset-id> [more ids…]");
    const r = (await call("POST", "/api/triage/proposals/ack", { ids })) as { unmatched: string[]; ideas_still_open?: { id: string; changeset_id: string }[] };
    if (r.unmatched.length) {
      console.error(`No closed outcome for: ${r.unmatched.join(", ")}`);
      process.exitCode = 3;
    } else console.log(`Acked ${ids.length} proposal${ids.length === 1 ? "" : "s"}.`);
    // A closed proposal's ideas must be closed too, or they stay under "Waiting for answers" on the Ideas page.
    if (r.ideas_still_open?.length) {
      console.error(`Ideas still waiting on a closed proposal: ${r.ideas_still_open.map((i) => `${i.id} (${i.changeset_id})`).join(", ")}. Ack each one done or declined with a resolution_note (triage skill, step 2).`);
      process.exitCode = 3;
    }
  } else if (cmd === "proposal-outcome") {
    // Correct a wrongly recorded outcome (logged in change_events): `--clear` lets the next cron judge it again;
    // `--set expired|passed-by-all|passed-by-time [--choice <option>]` records one. `--note "why"` is kept with it.
    const id = rest.find((a) => !a.startsWith("--"));
    const flag = (k: string) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : undefined);
    const set = flag("--set");
    if (!id || (!rest.includes("--clear") && !set)) throw new Error("usage: triage-client.ts proposal-outcome <changeset-id> --clear | --set <expired|passed-by-all|passed-by-time> [--choice <option>] [--note <why>]");
    const r = (await call("POST", `/api/triage/proposals/${encodeURIComponent(id)}/outcome`, { outcome: set ?? null, ...(flag("--choice") ? { choice: flag("--choice") } : {}), ...(flag("--note") ? { note: flag("--note") } : {}) })) as { before: { outcome: string | null }; after: { outcome: string | null } };
    console.log(`${id}: ${r.before.outcome ?? "open"} → ${r.after.outcome ?? "open (the next cron judges it again)"}`);
  } else if (cmd === "usage") {
    // Usage events (worker/events.ts): who used which screens and actions. `usage [--from d] [--to d] [--json]`
    const opt = (f: string) => (rest.includes(f) ? rest[rest.indexOf(f) + 1] : undefined);
    const q = new URLSearchParams(Object.entries({ from: opt("--from"), to: opt("--to") }).filter(([, v]) => v) as [string, string][]).toString();
    const u = (await call("GET", `/api/triage/events/summary${q ? `?${q}` : ""}`)) as UsageSummary;
    if (rest.includes("--json")) console.log(JSON.stringify(u, null, 2));
    else console.log(usageTable(u));
  } else if (cmd === "logs" || cmd === "logs-rollup") {
    // Operational logs (docs/logging.md): durable warn/error lines, or the daily roll-up.
    // `logs [--from d] [--to d] [--level warn|error] [--service s] [--event e] [--outcome o] [--ref id] [--limit n] [--json]`
    // `logs-rollup [--from d] [--to d] [--service s] [--event e] [--by-day] [--json]`
    const opt = (f: string) => (rest.includes(f) ? rest[rest.indexOf(f) + 1] : undefined);
    // --trip <id>: one trip's lines; --platform: the lines no trip owns (portal host, the tick's own steps); neither: all.
    const tripParams = { trip: opt("--trip"), platform: rest.includes("--platform") ? "1" : undefined };
    const params: Record<string, string | undefined> =
      cmd === "logs"
        ? { from: opt("--from"), to: opt("--to"), level: opt("--level"), service: opt("--service"), event: opt("--event"), outcome: opt("--outcome"), request_id: opt("--ref"), limit: opt("--limit"), ...tripParams }
        : { from: opt("--from"), to: opt("--to"), service: opt("--service"), event: opt("--event"), ...tripParams, sum: rest.includes("--by-day") ? undefined : "1" };
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]).toString();
    const r = await call("GET", `/api/triage/${cmd === "logs" ? "logs" : "logs/rollup"}${q ? `?${q}` : ""}`);
    if (rest.includes("--json")) console.log(JSON.stringify(r, null, 2));
    else console.log(cmd === "logs" ? logLinesTable(r as LogLinesResult) : logRollupTable(r as LogRollupResult));
  } else if (cmd === "discover") {
    // The trip's sites to search (worker/discovery.ts): is a look due, the sites, the trip's days, the limits, and the pages already read.
    const d = (await call("GET", "/api/triage/discover")) as DiscoverBrief;
    if (rest.includes("--json")) console.log(JSON.stringify(d, null, 2));
    else console.log(discoverSummary(d));
  } else if (cmd === "discover-check") {
    // Before writing a row: would each candidate be accepted? File: { "candidates": [ { kind, name, city, date?, page, source } ] }
    const f = rest[0];
    if (!f) throw new Error("usage: triage-client.ts discover-check <candidates.json>");
    const { verdicts } = (await call("POST", "/api/triage/discover/check", JSON.parse(readFileSync(f, "utf8")))) as { verdicts: ({ name: string } & DiscoverVerdict)[] };
    console.log(verdicts.map((v) => (v.ok ? `  add   ${v.name}` : `  skip  ${v.name}: ${v.detail}`)).join("\n"));
  } else if (cmd === "discover-done") {
    // The pages read and the options found on them. File: { "revision": "<from discover --json>", "looked": [ { url, source } ],
    // "added": [ { kind, page, data: { id, name_en, city, … } } ] }. The report is what adds the options to the draft: all of them with the
    // look, or (refused) none. Send it even when nothing was added: the pages read are the memory, and the report says the look was done.
    const f = rest[0];
    if (!f) throw new Error("usage: triage-client.ts discover-done <report.json>");
    const r = (await call("POST", "/api/triage/discover", JSON.parse(readFileSync(f, "utf8")))) as { looked: number; added: number; ids: string[] };
    console.log(`Recorded: ${r.looked} page${r.looked === 1 ? "" : "s"} read, ${r.added} option${r.added === 1 ? "" : "s"} added to the draft${r.ids?.length ? ` (${r.ids.join(", ")})` : ""}. The next look is due in a day, or when an owner changes the sites.`);
  } else if (cmd === "lock" || cmd === "unlock") {
    const run = rest.find((a) => !a.startsWith("--"));
    if (!run) throw new Error(`usage: triage-client.ts ${cmd} <run-id>${cmd === "unlock" ? " [--failed]" : ""}`);
    // unlock --failed: the run didn't finish, so the items waiting for it stay waiting and the cron retries.
    const failed = cmd === "unlock" && rest.includes("--failed");
    console.log(JSON.stringify(await call("POST", `/api/triage/${cmd}`, failed ? { run, failed: true } : { run })));
  } else {
    console.error(USAGE);
    process.exit(2);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});

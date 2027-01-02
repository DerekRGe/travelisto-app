/**
 * Bring an older trip into the engine: its plan folder, its database dump and its files (roadmap 3.6).
 *
 * What you export from the old app first (your step, run in the old app's own repository; it only reads, and this tool never
 * runs wrangler). Keep every exported file OUTSIDE every repository: it holds names, addresses and money.
 *   1. The plan: nothing to export; it is the old repository's folder as it is on disk.
 *   2. The database: `npx wrangler d1 export <old database name> --remote --output <dir>/old-trip.sql`, schema and data both
 *      (never --no-schema or --no-data), and unedited.
 *   3. The bucket: the old bucket's objects saved to a folder with each key as its path (img/..., attachments/..., journal/...),
 *      e.g. `npx wrangler r2 object get <bucket>/<key> --file <dir>/<key> --remote` per object.
 *   4. Who is who: make the people's accounts first (invite them the usual way; `npm run accounts -- list` shows the ids),
 *      then a roster file [{ "id": "<account id>", "name": "<name the old data used>", "email"?: "<address it used>" }].
 *   5. The trip's settings, as a trip.json (shape: fixtures/trips/lisbon-porto/trip.json, with its money.currencies), added to the engine with
 *      `npm run trips -- upsert <hostname> <trip.json>`; pass the same file with --settings for a dry run.
 * Rehearse with --dry-run first. Tokens come from the environment, never an argument: TRIP_ADMIN_TOKEN for the database, the
 * settings and the ticket and journal files; TRIAGE_TOKEN (or TRIP_RUN_TOKEN) for the plan and the plan photos.
 *
 *   npm run import-trip -- <path to the trip repo> --trip <trip id or address> [options]
 *
 *   --trip <id|address>   the target trip: its id, or its address (https://...), which is looked up in the index
 *   --url <address>       where the engine answers when --trip is an id (default TRIP_API_URL, else http://localhost:5173)
 *   --settings <file>     the trip's settings (trip.json shape). Required with --dry-run: a plan repo carries none.
 *                         Without it, a real import reads them from the target trip's record (GET /api/admin/trips/:id/settings, the admin token)
 *   --database <file>     the old app's database as `wrangler d1 export` wrote it (.sql). Loaded into an EMPTY trip database
 *   --roster <file>       JSON [{ "id", "name", "email"? }]: the accounts that exist for the trip's people, so a name in the data (the database and the plan's person fields)
 *                         becomes that account's id. A name with no match becomes a placeholder an owner assigns later
 *   --files <dir>         the old bucket's objects, saved with their keys as paths (img/..., attachments/..., journal/...)
 *   --only <a,b>          run only these parts of what was given: plan, database, files, catalogue
 *   --no-catalogue        leave the shared catalogue alone. Without it, a full run (and `--only catalogue`) puts the plan's places in the
 *                         shared catalogue (places already there are matched, not repeated) and links the plan's rows to them
 *   --dry-run             read, map and check everything on this machine; write nothing anywhere; exit 0 only without errors
 *   --publish             publish the plan after the engine's own check passes
 *   --replace             replace a plan that is already in the trip's draft (otherwise a non-empty draft stops the import)
 *   --out <dir>           where the converted database file goes (default: a new folder in the system's
 *                         temporary folder; never inside a git repository: the file holds personal data)
 *   --as <email>          local development only (a http://localhost address): sign in as this address
 *
 * Nobody is notified because of an import: notification choices, devices and waiting messages are left behind (scripts/import/database.ts
 * LEFT_BEHIND), and people turn notifications on again. The engine takes 120 changes a minute, so a trip with hundreds of photos waits
 * for it now and then.
 *
 * Order of a real import: database first (it needs a trip database that has never held data, and the plan's own tables count as
 * data), then the plan, then the files. Exit code: 0 all checks passed; 1 something did not check out (the summary says what);
 * 2 usage or a request that failed.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatCounts, type PlanCounts } from "../src/shared/plan/build";
import { seedCatalogueFromSource } from "../src/shared/plan/catalogue";
import { photoRuleOf } from "../src/shared/photo-rule";
import { installTripSettings, parseTripSettings } from "../src/shared/trip-settings";
import { type ApiConfig, ApiError, draftGeneration, draftIsEmpty, getSettings, listTrips, planCheck, planPublish, planPut, tripStats } from "./import/api";
import { type DatabaseConversion, convertDump, rowCountTable } from "./import/database";
import { describeSeed, linkDraft, linkSource, seedCatalogue, summarise } from "./import/catalogue";
import { peopleSummary } from "./import/people";
import { attachmentsOpen, checkFiles, imageObjects, refusedByEngine, uploadImages, uploadStored } from "./import/files";
import { TICK_TABLES } from "../worker/trip-db/admin-ops";
import { insideGitRepo, run as tripDb, stamp } from "./trip-db";

const PARTS = ["plan", "database", "files", "catalogue"] as const;
type Part = (typeof PARTS)[number];

export interface Args {
  repo: string;
  trip: string;
  url?: string;
  settings?: string;
  database?: string;
  roster?: string;
  files?: string;
  only: Part[];
  dryRun: boolean;
  publish: boolean;
  replace: boolean;
  noCatalogue: boolean;
  out?: string;
  as?: string;
}

const VALUE_FLAGS = new Set(["trip", "url", "settings", "database", "roster", "files", "only", "out", "as"]);
const BOOL_FLAGS = new Set(["dry-run", "publish", "replace", "no-catalogue"]);

export function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const name = a.slice(2);
    if (BOOL_FLAGS.has(name)) flags.set(name, true);
    else if (VALUE_FLAGS.has(name)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`--${name} needs a value`);
      flags.set(name, v);
    } else if (name === "token" || name === "password") throw new Error("Tokens are read from the environment (TRIP_ADMIN_TOKEN, TRIAGE_TOKEN), never from an argument.");
    else throw new Error(`Unknown option ${a}`);
  }
  if (positional.length !== 1) throw new Error("usage: import-trip <path to the trip repo> --trip <id or address> [--settings f] [--database f] [--roster f] [--files dir] [--only plan,database,files,catalogue] [--no-catalogue] [--dry-run] [--publish] [--replace] (see the top of scripts/import-trip.ts)");
  const s = (k: string) => (typeof flags.get(k) === "string" ? (flags.get(k) as string) : undefined);
  const only = (s("only")?.split(",").map((x) => x.trim()).filter(Boolean) ?? []) as Part[];
  for (const o of only) if (!(PARTS as readonly string[]).includes(o)) throw new Error(`--only takes ${PARTS.join(", ")} (got ${o})`);
  const dryRun = flags.get("dry-run") === true;
  const trip = s("trip");
  if (!trip && !dryRun) throw new Error("--trip <trip id or address> is required (the trip to import into)");
  if (dryRun && !s("settings")) throw new Error("--dry-run needs --settings <trip.json>: a plan folder carries no settings, and the checks run under them");
  const args: Args = {
    repo: positional[0],
    trip: trip ?? "",
    url: s("url"),
    settings: s("settings"),
    database: s("database"),
    roster: s("roster"),
    files: s("files"),
    only,
    dryRun,
    publish: flags.get("publish") === true,
    replace: flags.get("replace") === true,
    noCatalogue: flags.get("no-catalogue") === true,
    out: s("out"),
    as: s("as"),
  };
  if (args.as && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(args.url ?? args.trip)) throw new Error("--as is for local development only (a http://localhost address)");
  if (args.publish && args.dryRun) throw new Error("--publish cannot go with --dry-run");
  return args;
}

export interface Deps {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  out: (line: string) => void;
  now: () => Date;
  /** How a wait for the engine's change limit is made (a test passes its own). */
  sleep?: (ms: number) => Promise<void>;
}

const show = (deps: Deps, title: string, items: readonly string[], max = 40) => {
  if (!items.length) return;
  deps.out(`${title} (${items.length}):`);
  for (const i of items.slice(0, max)) deps.out(`  ${i}`);
  if (items.length > max) deps.out(`  ... and ${items.length - max} more`);
};

const countsEqual = (a: PlanCounts, b: PlanCounts) => (Object.keys(a) as (keyof PlanCounts)[]).every((k) => a[k] === b[k]);

export async function run(argv: string[], deps: Deps): Promise<number> {
  const args = parseArgs(argv);
  const repo = path.resolve(args.repo);
  if (!existsSync(repo) || !statSync(repo).isDirectory()) throw new Error(`${repo} is not a folder`);
  const want = (p: Part) => args.only.length === 0 || args.only.includes(p);
  const failures: string[] = [];

  // ---- where the engine is, and which trip ----
  const address = (/^https?:\/\//.test(args.trip) ? args.trip : (args.url ?? deps.env.TRIP_API_URL ?? "http://localhost:5173")).replace(/\/+$/, "");
  const api: ApiConfig = { base: address, env: deps.env, fetch: deps.fetch, as: args.as, sleep: deps.sleep, say: deps.out };
  let tripId = /^https?:\/\//.test(args.trip) ? "" : args.trip;
  const needsEngine = !args.dryRun;
  if (needsEngine && !tripId) {
    const host = new URL(address).hostname;
    tripId = (await listTrips(api)).find((t) => t.hostname === host)?.id ?? "";
    if (!tripId) throw new Error(`no trip in the index answers at ${host} (npm run trip-db -- trips lists them)`);
  }

  // ---- settings: the checks run under the trip's own ----
  const settingsRaw = args.settings ? JSON.parse(readFileSync(path.resolve(args.settings), "utf8")) : await getSettings(api, tripId).catch((e) => {
    throw new Error(`could not read the trip's settings from the engine (${e instanceof Error ? e.message : String(e)}). Pass --settings <trip.json>.`);
  });
  installTripSettings(parseTripSettings(settingsRaw));

  // ---- 1 + 2: read, map, check ----
  const { importPlanFolder } = await import("./import/plan");
  // The roster file: the accounts of the trip's people. A name in the plan or the database becomes the matching account's id (scripts/import/people.ts, worker/trip-db/people.ts).
  const rosterRows = args.roster ? (JSON.parse(readFileSync(path.resolve(args.roster), "utf8")) as { id: string; name: string; email?: string }[]) : [];
  const plan = importPlanFolder(repo, rosterRows);
  deps.out(`Plan: ${repo}`);
  deps.out(`  column set: ${plan.columnSet}${plan.map.renamed.length ? ` (${plan.map.renamed.length} column(s) renamed to the engine's names)` : ""}`);
  deps.out(`  ${formatCounts(plan.counts)}`);
  deps.out(`  read: ${Object.entries(plan.rows).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  deps.out(`  people: ${peopleSummary(plan.people)}`);
  show(deps, "Unmapped columns", plan.map.unknown);
  show(deps, "Errors", plan.errors);
  show(deps, "Warnings", plan.warnings, 10);
  const planOk = plan.errors.length === 0;
  if (want("plan") && !planOk) failures.push(`the plan has ${plan.errors.length} error(s)`);

  // ---- 4: the database, converted on this machine ----
  let catalogue: Awaited<ReturnType<typeof seedCatalogue>> | undefined;
  let linkedDraft: Awaited<ReturnType<typeof linkDraft>> | undefined;
  let db: DatabaseConversion | undefined;
  let dbFile: string | undefined;
  const outDir = path.resolve(args.out ?? path.join(tmpdir(), `import-trip-${stamp(deps.now())}`));
  if (args.database && (want("database") || want("files"))) {
    if (insideGitRepo(outDir)) throw new Error(`${outDir} is inside a git repository. The converted database holds personal data: pick a folder outside it (--out).`);
    const roster = rosterRows.map((r) => ({ id: r.id, name: r.name, email: r.email ?? "" }));
    db = convertDump({ dump: readFileSync(path.resolve(args.database), "utf8"), tripId: tripId || "trip", roster, now: deps.now() });
    deps.out(`Database: dump at ${db.level}, ${db.replayed} later migration(s) replayed, column set ${db.columnSet}${db.renamed.length ? ` (${db.renamed.length} column(s) renamed)` : ""}`);
    for (const l of rowCountTable(db.rows)) deps.out(`  ${l}`);
    deps.out(`  people: ${db.people.placeholders.length} placeholder(s) in the converted data (people no account matches); ${Object.values(db.people.changed).reduce((a, b) => a + b, 0)} value(s) converted`);
    show(deps, "Database problems", db.problems);
    if (want("database") && db.problems.length) failures.push(`the database has ${db.problems.length} problem(s)`);
  }

  // ---- 5: the files, looked for on this machine ----
  const imageKeys = imageObjects(plan.source);
  const ticketFiles = db?.fileKeys.filter((k) => k.table === "attachments").map((k) => ({ key: k.key, contentType: k.contentType })) ?? [];
  const journalFiles = db?.fileKeys.filter((k) => k.table === "journal_photos").map((k) => ({ key: k.key, contentType: k.contentType })) ?? [];
  const ticketKeys = ticketFiles.map((f) => f.key);
  const journalKeys = journalFiles.map((f) => f.key);
  if (want("files")) {
    const refused = refusedByEngine([...ticketFiles, ...journalFiles]);
    show(deps, "Files the engine would refuse", refused);
    if (refused.length) failures.push(`${refused.length} file key(s) or type(s) the engine would refuse`);
  }
  if (args.files && want("files")) {
    const found = checkFiles(args.files, { "plan photos": imageKeys, tickets: ticketKeys, "journal photos": journalKeys });
    deps.out("Files:");
    for (const g of Object.keys(found.wanted)) deps.out(`  ${g}: ${found.present[g]} of ${found.wanted[g]} present in ${args.files}`);
    show(deps, "Missing files", found.missing);
    if (found.missing.length) failures.push(`${found.missing.length} file(s) the plan or the database names are not in ${args.files}`);
  }

  // ---- 5b: the shared catalogue: what the plan's places would contribute ----
  const wantCatalogue = want("catalogue") && !args.noCatalogue;
  // The photos it offers follow the target deployment's photo rule, which the operator names as PHOTO_RULE (the Worker checks again).
  const seed = wantCatalogue ? seedCatalogueFromSource(plan.source, plan.source.images.rows, photoRuleOf(deps.env.PHOTO_RULE)) : undefined;
  if (seed) {
    for (const l of describeSeed(summarise(plan.source, seed.entries, seed.skipped))) deps.out(l);
    if (args.only.includes("catalogue") && !planOk) failures.push("the plan has errors, so its places are not sent to the catalogue");
  }

  if (args.dryRun) {
    deps.out(failures.length ? `Dry run: not ready. ${failures.join("; ")}.` : "Dry run: everything checks out. Nothing was written.");
    return failures.length ? 1 : 0;
  }
  if (failures.length) {
    deps.out(`Stopped before writing anything: ${failures.join("; ")}.`);
    return 1;
  }

  // ---- real import ----
  // The plan and the files take another token than the database: asked first, so a missing or wrong one stops the run with nothing written.
  if (want("plan") || want("files") || wantCatalogue) await draftGeneration(api);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const tripDbDeps = { env: deps.env, fetch: deps.fetch, out: (l: string) => deps.out(`  ${l}`), now: deps.now };
  const dbArgs = ["--url", address, ...(args.as ? ["--as", args.as] : [])];

  if (db && args.database && want("database")) {
    dbFile = path.join(outDir, "database.sql");
    writeFileSync(dbFile, db.file, { mode: 0o600 });
    deps.out(`Importing the database into ${tripId} (file ${dbFile}) ...`);
    const code = await tripDb(["import", tripId, "--file", dbFile, ...dbArgs], tripDbDeps);
    if (code !== 0) throw new Error("the database import failed");
    // The Worker counted every table before it kept the import. This second look comes later, so the timer may have added a rate or a forecast of its own by now.
    const stats = await tripStats(api, tripId);
    const bad = Object.entries(db.written).filter(([t, n]) => (TICK_TABLES.includes(t) ? (stats.tables[t] ?? 0) < n : (stats.tables[t] ?? 0) !== n)).map(([t, n]) => `${t}: ${n} written, ${stats.tables[t] ?? 0} in the trip's database`);
    deps.out(`  row counts in the trip's database: ${bad.length ? "DIFFER" : "match the file"} (${Object.values(db.written).reduce((a, b) => a + b, 0)} rows)`);
    show(deps, "Row-count differences after import", bad);
    if (bad.length) failures.push(`${bad.length} table(s) differ after the import`);
  }

  if (want("plan")) {
    // Read before the check: an edit made from here on (the catalogue's photos take minutes) refuses the upload instead of being replaced by it.
    const generation = await draftGeneration(api);
    const before = await planCheck(api);
    if (!draftIsEmpty(before) && !args.replace) {
      deps.out("The trip's draft plan is not empty. Nothing was uploaded. Re-run with --replace to replace it.");
      return 1;
    }
    // The shared catalogue first: its places are created or matched, and the plan goes up ONCE with its links in it, so the draft is
    // replaced in one step and a run that stops halfway leaves no row half linked (a place already seeded is matched on the next run).
    let toUpload = plan.source;
    if (seed?.entries.length) {
      catalogue = await seedCatalogue(api, seed.entries, args.files);
      toUpload = linkSource(plan.source, catalogue.ids).source;
    }
    deps.out("Uploading the plan ...");
    await planPut(api, toUpload, generation);
    const after = await planCheck(api);
    deps.out(`  the engine's check: ${after.ok ? "ok" : "NOT ok"}; ${formatCounts(after.counts)}`);
    show(deps, "Engine errors", after.errors);
    show(deps, "Engine warnings", after.warnings, 10);
    if (!countsEqual(after.counts, plan.counts)) failures.push("the engine counts the uploaded plan differently from this check");
    if (!after.ok) failures.push("the engine's own check of the uploaded plan failed");
    else if (args.publish) {
      const p = await planPublish(api);
      deps.out(`  published${p.version ? ` as version ${p.version}` : ""}`);
    } else deps.out("  not published (add --publish, or publish from the app)");
  }

  if (seed?.entries.length && !want("plan")) {
    catalogue = await seedCatalogue(api, seed.entries, args.files);
    linkedDraft = await linkDraft(api, catalogue.ids);
    if (linkedDraft.problems.length) failures.push(`${linkedDraft.problems.length} row(s) could not be linked to the catalogue`);
    else if (args.publish) {
      const p = await planPublish(api);
      deps.out(`  published${p.version ? ` as version ${p.version}` : ""}`);
    }
  }

  if (args.files && want("files")) {
    deps.out("Uploading files ...");
    const up = await uploadImages(api, args.files, imageKeys);
    deps.out(`  plan photos: ${up.uploaded} uploaded, ${up.stillMissing.length} the trip still lacks`);
    if (up.stillMissing.length) failures.push(`${up.stillMissing.length} plan photo(s) are not on the trip`);
    const stored = [...ticketFiles, ...journalFiles];
    if (stored.length) {
      const put = await uploadStored(api, tripId, args.files, stored);
      deps.out(`  tickets and journal photos (${stored.length}): ${put.uploaded} uploaded, ${put.skipped} already on the trip, ${put.problems.length} problem(s); every key listed back from the engine`);
      show(deps, "File problems", put.problems);
      if (put.problems.length) failures.push(`${put.problems.length} ticket or journal photo(s) are not on the trip as they should be`);
      const ids = db?.fileKeys.filter((k) => k.table === "attachments").map((k) => k.id) ?? [];
      const open = await attachmentsOpen(api, ids);
      deps.out(`  tickets that open through the engine: ${open.opens} of ${ids.length}`);
      if (open.failed.length) failures.push(`${open.failed.length} ticket(s) do not open`);
      if (open.unchecked) failures.push(`${open.unchecked} ticket(s) not checked: too many requests. They are uploaded; run again with --only files to check them`);
    }
  }

  // ---- 6: the summary ----
  deps.out("Summary:");
  deps.out(`  plan: ${formatCounts(plan.counts)}; check ${planOk ? "passed" : "FAILED"}`);
  if (catalogue && seed) {
    deps.out(`  catalogue: ${catalogue.created} place(s) created, ${catalogue.matched} matched with places already there, ${seed.skipped.length} row(s) left out${seed.skipped.length ? ` (${[...new Set(seed.skipped.map((x) => x.why))].join("; ")})` : ""}`);
    deps.out(`    photos: ${catalogue.photosUploaded} uploaded to the shared store, ${catalogue.photosSkipped.length} left out`);
    show(deps, "Photos left out of the catalogue", catalogue.photosSkipped);
    show(deps, "Rows whose matched place says something different (the catalogue's version will be shown)", catalogue.differs);
    if (linkedDraft) {
      deps.out(`    links on the draft: ${linkedDraft.linked} set, ${linkedDraft.alreadyLinked} already linked`);
      show(deps, "Links not set", linkedDraft.problems);
    }
  }
  if (db) deps.out(`  database: ${db.rows.filter((r) => r.imported !== null).reduce((a, r) => a + (r.imported ?? 0), 0)} rows in ${db.rows.filter((r) => r.imported !== null).length} tables; people placeholders to assign: ${db.people.placeholders.length}`);
  deps.out(failures.length ? `  NOT DONE: ${failures.join("; ")}` : "  all checks passed");
  return failures.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2), { env: process.env, fetch, out: (l) => console.log(l), now: () => new Date() }).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof ApiError || e instanceof Error ? e.message : String(e));
      process.exit(2);
    },
  );
}

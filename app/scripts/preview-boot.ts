/**
 * Starting the local preview, as a function (roadmap O.1, and O.5 for `npm run guide`): the steps `npm run preview:local` runs, with the folders
 * they use chosen by the caller. The command wraps it with signal handling and prints; the guide wraps it with a browser. Local only: it never
 * reads an account's credentials and never reaches a deployed resource.
 *
 *   1. writes `.dev.vars` from `.dev.vars.example` when it is missing (never over an existing one)
 *   2. builds the fixture trip's plan with a photo credit added, puts the sample photo in the local R2
 *   3. migrates and seeds the local database
 *   4. starts the dev server, adds the sample idea, booking, journal post and document through the Trip API
 *   5. puts every other fixture trip's plan (fixtures/trips/index.json) into its own trip at `<name>.localhost`, publishes it and adds its samples. A trip that already has
 *      a plan keeps it (and the draft edits in it) unless `reset` is set
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import sharp from "sharp";
import { SEED_PEOPLE } from "../src/test/seed-people";
import { APP_DIR, FIXTURE_ROOT, readTripSettings } from "./content-root";
import { FIXTURE_TRIPS, PRIMARY_FIXTURE, previewHostname } from "./fixture-trips";
import { readPlanFolder } from "./plan-folder";
import { PreviewStopped, superviseChild } from "./preview-child";
import { loopbackFetch, previewSteps, publishPlan, readPreviewSamples, runSteps, samplePdf } from "./preview-content";
import { DEFAULT_WHERE, ensureDevVars, makePreviewPlan, makePreviewPublic, migrateArgs, PREVIEW_PHOTO, type PreviewWhere, previewEnv, r2PutArgs } from "./preview-setup";

const bin = (name: string) => path.join(APP_DIR, "node_modules", ".bin", name);

export { PreviewStopped };

function step(log: (s: string) => void, what: string, cmd: string, args: string[], env: NodeJS.ProcessEnv): void {
  log(`  ${what}`);
  const r = spawnSync(cmd, args, { cwd: APP_DIR, env, stdio: ["ignore", "ignore", "inherit"] });
  if (r.status !== 0) throw new PreviewStopped(`The preview stopped: "${what}" failed (exit ${r.status ?? "none"}). Its error is above.`);
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

async function waitFor(url: string, signal?: AbortSignal, tries = 120): Promise<boolean> {
  for (let i = 0; i < tries && !signal?.aborted; i++) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** The sample photo, flat colour, in the three sizes the app asks for, put in the local R2 where the shared catalogue's photos live. */
async function putSamplePhoto(log: (s: string) => void, env: NodeJS.ProcessEnv, where: PreviewWhere): Promise<void> {
  const bucket = /"bucket_name":\s*"([^"]+)"/.exec(readFileSync(path.join(APP_DIR, "wrangler.jsonc"), "utf8"))?.[1];
  if (!bucket) throw new Error("wrangler.jsonc names no R2 bucket");
  const dir = path.join(APP_DIR, where.work, "img");
  mkdirSync(dir, { recursive: true });
  const sizes = { t: [32, 32], m: [64, 48], f: [128, 96] } as const;
  for (const [size, [width, height]] of Object.entries(sizes)) {
    const name = `${PREVIEW_PHOTO.file}-${size}.webp`;
    const file = path.join(dir, name);
    writeFileSync(file, await sharp({ create: { width, height, channels: 3, background: { r: 96, g: 138, b: 160 } } }).webp({ quality: 60 }).toBuffer());
    step(log, `photo ${name}`, bin("wrangler"), r2PutArgs(APP_DIR, bucket, name, file, where.state), env);
  }
}

/** One fixture trip as the preview serves it. */
export interface PreviewTrip {
  name: string;
  /** The trip's own name, from its settings. */
  title: string;
  url: string;
  seeded: { label: string; status: number }[];
}

export interface Preview {
  base: string;
  port: number;
  plan: string;
  env: NodeJS.ProcessEnv;
  /** The dev server this call started (the only process it ever signals). */
  server: ChildProcess;
  /** What the sample content steps answered (the primary trip's). */
  seeded: { label: string; status: number }[];
  /** Every fixture trip the preview serves, the primary first, with its address and what its steps answered. */
  trips: PreviewTrip[];
  /** The first day of the trip, from its settings. */
  tripStart: string;
}

/** Throws `PreviewStopped` (and stops the server it started) when a step fails. `onExit` is called when the server ends by itself. */
export async function bootPreview(opts: {
  where?: PreviewWhere;
  log: (s: string) => void;
  onExit?: (code: number | null) => void;
  /** Aborting stops the dev server from the moment it is spawned and rejects with `PreviewStopped` once it has exited. */
  signal?: AbortSignal;
  /** Extra variables for the dev server only (the guide sets DEV_NO_OUTBOUND, see `guideServerEnv` in scripts/guide/server-env.ts). */
  serverEnv?: Record<string, string>;
  /** Puts every other fixture trip's plan back to the fixture's, discarding the draft edits made in the preview (`npm run preview:local -- --reset`). Left out, a restart keeps them. */
  reset?: boolean;
}): Promise<Preview> {
  const { log, signal } = opts;
  const where = opts.where ?? DEFAULT_WHERE;
  const stopped = () => {
    if (signal?.aborted) throw new PreviewStopped("The preview was stopped before it finished starting.");
  };
  const made = ensureDevVars(APP_DIR);
  log(made === "created" ? "  wrote .dev.vars from .dev.vars.example" : "  kept the .dev.vars already here");
  const plan = makePreviewPlan(FIXTURE_ROOT, path.join(APP_DIR, where.work, "trip"));
  makePreviewPublic(APP_DIR, where.work);
  const env = previewEnv(process.env, APP_DIR, plan, where);
  await putSamplePhoto(log, env, where);
  stopped();
  step(log, "database: migrations", bin("wrangler"), migrateArgs(APP_DIR, where.state), env);
  step(log, "database: sample accounts and trip", bin("tsx"), ["scripts/trip-seed.ts"], env);
  step(log, "building the plan", bin("tsx"), ["scripts/build-content.ts"], env);
  stopped();

  const port = await freePort();
  stopped();
  // DEV_PANEL=1 turns on the developer panel (a chosen day and account; vite.config.ts hands it to the Worker, worker/dev.ts devPanelAllowed).
  const server = spawn(bin("vite"), ["--port", String(port), "--strictPort", "--host", "127.0.0.1"], { cwd: APP_DIR, env: { ...env, DEV_PANEL: "1", ...opts.serverEnv }, stdio: ["ignore", "ignore", "inherit"] });
  const base = `http://localhost:${port}/`;
  // The child is owned from here: a signal or a failure from now on stops it and waits for it (scripts/preview-child.ts).
  const settings = await superviseChild(server, signal, async () => {
    if (!(await waitFor(new URL("/api/health", base).href, signal))) {
      stopped();
      throw new PreviewStopped("The dev server did not answer in a minute. Its error is above.");
    }
    const found = readTripSettings(plan);
    const pdf = samplePdf(path.resolve(APP_DIR, ".."));
    try {
      const seeded = await runSteps(base, previewSteps({ day: found.dates.start, languages: found.languages, pdf, samples: readPreviewSamples(PRIMARY_FIXTURE.root) }));
      // Every other fixture trip (roadmap O.16f): its plan through the Trip API, published, then its own samples, each at its own address.
      const trips: PreviewTrip[] = [{ name: PRIMARY_FIXTURE.name, title: found.name, url: base, seeded }];
      const reach = loopbackFetch(port);
      for (const t of FIXTURE_TRIPS.filter((x) => !x.primary)) {
        const own = readTripSettings(t.root);
        const url = `http://${previewHostname(t)}:${port}/`;
        const done = await publishPlan(url, PREVIEW_OWNER, readPlanFolder(t.root), reach, { reset: opts.reset });
        done.push(...(await runSteps(url, previewSteps({ day: own.dates.start, languages: own.languages, pdf, samples: readPreviewSamples(t.root) }), reach)));
        trips.push({ name: t.name, title: own.name, url, seeded: done });
      }
      return { found, trips };
    } catch (e) {
      throw new PreviewStopped(e instanceof Error ? e.message : "The sample content could not be added.");
    }
  });
  // Watching for an exit starts only now, so a failed start is the thrown error, not an exit code.
  if (opts.onExit) server.on("exit", opts.onExit);
  return { base, port, plan, env, server, seeded: settings.trips[0].seeded, trips: settings.trips, tripStart: settings.found.dates.start };
}

/** The sample account the other fixture trips' plans are written as: the seeded owner (src/test/seed-people.ts). */
const PREVIEW_OWNER = SEED_PEOPLE.find((p) => p.role === "owner")?.email ?? "alex@example.com";

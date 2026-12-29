/**
 * `npm run guide` (from `app/`): builds the field guide (roadmap O.5) into `app/.guide/`, a static site, git-ignored.
 *
 *   1. starts the local preview the way `npm run preview:local` does (scripts/preview-boot.ts) on a state folder of its own, wiped first, so every
 *      build starts from the same trip; it signals only the dev server it started
 *   2. drives each flow (scripts/guide/flows/) with Playwright, switching the day and the account through the preview's own routes
 *   3. writes an index and one page per flow, with the swimlane diagram and the phone and laptop pictures
 *
 * Local only: it never reaches a deployed app, never calls an outside service and uses only the local `TRIAGE_TOKEN` from `.dev.vars`.
 * Options: `--only <flow id>` builds one flow; `--strict` exits 1 when a step could not be driven; `--base <address>` drives a server already
 * running (one this command's own folders started, for writing a flow: nothing is reset).
 */
import { type ChildProcess, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { APP_DIR } from "../content-root";
import { chromium } from "@playwright/test";
import { takeLane } from "../heavy-lane";
import { bootPreview, PreviewStopped } from "../preview-boot";
import { stopChild } from "../preview-child";
import { devVar } from "../preview-setup";
import { flowProblems } from "./flow";
import { FLOWS } from "./flows";
import { checkBase, GuideRefused, guideServerEnv, missingBrowser } from "./safety";
import { driveAll, type FlowResult } from "./runtime";
import { CSS, flowPage, indexPage } from "./site";

const out = (s: string) => process.stdout.write(`${s}\n`);
export const GUIDE_DIR = path.join(APP_DIR, ".guide");
/** The guide's own preview folders (under `.wrangler/`, git-ignored): never the ones `preview:local` or the browser suite use. */
const WHERE = { state: ".wrangler/guide", work: ".wrangler/guide-work" } as const;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : (process.argv[i + 1] ?? "");
}

function write(results: FlowResult[]): void {
  writeFileSync(path.join(GUIDE_DIR, "guide.css"), CSS);
  for (const r of results) writeFileSync(path.join(GUIDE_DIR, r.flow.id, "index.html"), flowPage(r));
  writeFileSync(path.join(GUIDE_DIR, "index.html"), indexPage(results, new Date().toISOString().slice(0, 10)));
}

async function main(): Promise<number> {
  const problems = FLOWS.flatMap(flowProblems);
  if (problems.length) {
    for (const p of problems) out(p);
    return 1;
  }
  const only = arg("only");
  const flows = only ? FLOWS.filter((f) => f.id === only) : FLOWS;
  if (flows.length === 0) {
    out(`No flow is called "${only}". The flows: ${FLOWS.map((f) => f.id).join(", ")}.`);
    return 2;
  }
  const strict = process.argv.includes("--strict");

  // Before anything is prepared or touched: the browser is there, and a `--base` is a preview on this machine (the token is not read until then).
  const noBrowser = missingBrowser(chromium.executablePath());
  if (noBrowser) {
    out(noBrowser);
    return 1;
  }
  let base: string | undefined;
  try {
    const external = arg("base");
    base = external === undefined ? undefined : await checkBase(external);
  } catch (e) {
    if (e instanceof GuideRefused) {
      out(e.message);
      return 2;
    }
    throw e;
  }

  // One heavy run at a time on this machine (scripts/heavy-lane.ts): two guide runs would share .wrangler/guide, .wrangler/guide-work and .guide.
  takeLane(process.env, "the guide");

  out("Building the field guide (nothing here touches a deployed app).");
  let server: ChildProcess | undefined;
  let unexpected = false;
  let booting: ReturnType<typeof bootPreview> | undefined;
  const cancel = new AbortController();
  // A signal stops the dev server whenever it was spawned: the abort reaches it while it is still starting (scripts/preview-child.ts), and a
  // finished start is stopped here. The command exits only after the server has.
  const quit = async (code: number) => {
    cancel.abort();
    await booting?.catch(() => undefined);
    if (server) await stopChild(server);
    process.exit(code);
  };
  process.on("SIGINT", () => void quit(130));
  process.on("SIGTERM", () => void quit(143));
  try {
    if (!base) {
      rmSync(path.join(APP_DIR, WHERE.state), { recursive: true, force: true });
      booting = bootPreview({ where: WHERE, log: out, signal: cancel.signal, serverEnv: guideServerEnv(), onExit: () => (unexpected = true) });
      const preview = await booting;
      server = preview.server;
      base = preview.base;
      for (const r of preview.seeded) if (r.status >= 300) out(`  sample content not added (${r.status}): ${r.label}`);
      // The preview serves the plan folder it built, but its draft (what the routine edits and publishes) starts empty: publishing an edit to
      // an empty draft would replace the whole plan. Load the folder into the draft and publish it, as a trip made from a plan folder has it.
      out("  loading the plan into the draft");
      const load = spawnSync(path.join(APP_DIR, "node_modules", ".bin", "tsx"), ["scripts/import-trip.ts", preview.plan, "--trip", "local-1", "--url", base, "--as", "alex@example.com", "--only", "plan", "--publish", "--no-catalogue"], { cwd: APP_DIR, env: preview.env, encoding: "utf8" });
      if (load.status !== 0) {
        out(`The plan could not be loaded into the draft (exit ${load.status}):\n${(load.stdout + load.stderr).split("\n").slice(-12).join("\n")}`);
        return 1;
      }
    }
    if (!base) throw new Error("The guide has no preview address.");
    const token = devVar(readFileSync(path.join(APP_DIR, ".dev.vars"), "utf8"), "TRIAGE_TOKEN") ?? "";
    if (!token) {
      out("The preview's .dev.vars has no TRIAGE_TOKEN, so the routine's steps cannot be shown. Add the line from .dev.vars.example.");
      return 1;
    }
    // A full build starts empty; `--only` replaces that flow's folder and leaves the others (the index then lists only the flows built in this run).
    for (const f of flows.length === FLOWS.length ? [{ id: "" }] : flows) rmSync(path.join(GUIDE_DIR, f.id), { recursive: true, force: true });
    mkdirSync(GUIDE_DIR, { recursive: true });
    const results = await driveAll(base, token, flows, GUIDE_DIR, out);
    if (unexpected) {
      out("The preview's server stopped on its own while the guide was being built.");
      return 1;
    }
    write(results);
    const missing = results.flatMap((r) => r.steps.filter((s) => s.status === "not-driven").map((s) => `${r.flow.id}/${s.id}`));
    out("");
    out(`Wrote ${path.relative(path.resolve(APP_DIR, ".."), GUIDE_DIR)}/index.html: ${results.length} flows, ${results.reduce((n, r) => n + r.steps.length, 0)} steps.`);
    if (missing.length) {
      out(`${missing.length} step${missing.length === 1 ? "" : "s"} could not be driven (the page says so, with no picture): ${missing.join(", ")}`);
      if (strict) return 1;
    } else out("Every step was driven.");
    return 0;
  } catch (e) {
    out(e instanceof Error ? e.message : "The guide could not be built.");
    return e instanceof PreviewStopped ? 1 : 2;
  } finally {
    if (server) await stopChild(server);
  }
}

process.exit(await main());

/**
 * `npm run preview:local` (from `app/`): one command for a working local app (roadmap O.1, decided 2026-12-15 in place of a staging site).
 *
 *   1. writes `.dev.vars` from `.dev.vars.example` when it is missing (never over an existing one)
 *   2. copies the fixture trip's plan (.preview/trip, git-ignored), puts the fixture trips' photos (fixtures/photos/) in the local R2
 *   3. migrates and seeds the local database (the sample accounts and the trip at localhost)
 *   4. starts the dev server, adds the sample idea, booking, journal post and document through the Trip API (scripts/preview-content.ts)
 *   5. puts every other fixture trip (fixtures/trips/) into its own trip at `<name>.localhost`
 *   6. prints the address of each view
 *
 * The steps themselves are scripts/preview-boot.ts (shared with `npm run guide`). Local only: it never reads an account's credentials and never
 * reaches a deployed resource. Stop it with Ctrl+C. A restart keeps what was edited in the other fixture trips; `npm run preview:local -- --reset`
 * puts their plans back to the fixtures'. `-- --no-assistant` shows the app as a host that runs no assistant has it (`ASSISTANT=none`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { APP_DIR } from "./content-root";
import { bootPreview, PreviewStopped } from "./preview-boot";
import { devVar, previewAddresses } from "./preview-setup";

const out = (s: string) => process.stdout.write(`${s}\n`);

async function main(): Promise<void> {
  out("Starting the local preview (nothing here touches a deployed app).");
  // Zero only when someone stopped it (Ctrl+C or a signal); a server that never came up, or died on its own, is a failure.
  // The abort stops the dev server from the moment it is spawned, even while the command is still waiting for it (scripts/preview-child.ts).
  let intentional = false;
  const cancel = new AbortController();
  const stopOnPurpose = () => {
    intentional = true;
    cancel.abort();
  };
  process.on("SIGINT", stopOnPurpose);
  process.on("SIGTERM", stopOnPurpose);
  let preview: Awaited<ReturnType<typeof bootPreview>>;
  try {
    preview = await bootPreview({ log: out, signal: cancel.signal, reset: process.argv.includes("--reset"), serverEnv: process.argv.includes("--no-assistant") ? { DEV_NO_ASSISTANT: "1" } : undefined, onExit: (code) => process.exit(intentional ? 0 : code || 1) });
  } catch (e) {
    if (intentional) process.exit(0);
    out(e instanceof Error ? e.message : "The preview could not start.");
    process.exit(e instanceof PreviewStopped ? 1 : 2);
  }
  for (const t of preview.trips) for (const r of t.seeded) out(`  ${t.name}: ${r.status < 300 ? "added" : `not added (${r.status})`}: ${r.label}`);

  const vars = readFileSync(path.join(APP_DIR, ".dev.vars"), "utf8");
  const where = previewAddresses(preview.port, devVar(vars, "PORTAL_HOST"));
  out("");
  out(`The trip:    ${where.trip}   (signed in as ${devVar(vars, "DEV_USER_EMAIL") ?? "the dev account"})`);
  // The other fixture trips (fixtures/trips/index.json), each its own trip; Preview tools switches between them.
  for (const t of preview.trips.slice(1)) out(`             ${t.url}   (${t.title})`);
  if (where.portal) out(`The portal:  ${where.portal}   (sign-in, My trips)`);
  out("Press Ctrl+C to stop.");
}

await main();

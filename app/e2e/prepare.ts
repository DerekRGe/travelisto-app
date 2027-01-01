/**
 * Builds the browser suite's own sandbox in app/.e2e/ (git-ignored) before its server starts, so the suite
 * never reads app/.dev.vars or app/.wrangler/state. Run by playwright.config.ts's webServer command; see the note there.
 * The server is a build of the app (e2e/serve-built.ts), which opens this sandbox.
 *   .e2e/wrangler.json  wrangler.jsonc with comments stripped and paths made absolute (same bindings and names)
 *   .e2e/.dev.vars      a copy of .dev.vars.example (the sample travelers the specs sign in as)
 *   .e2e/state/         a fresh local D1/R2 state with every migration applied (same one-file step as scripts/smoke/serve.ts);
 *                       copied to state-1, state-2, ... when the run has more than one worker (e2e/servers.ts)
 *   .e2e/trip/          a copy of the plan folder the run reads (fixtures/trips/lisbon-porto by default) with the test photos' rows and one
 *                       idea's source added (below); playwright.config.ts points the server's content build at it
 *                       (TRIP_CONTENT_ROOT), so fixtures/ stays as the unit tests expect it. e2e/sandbox-plan.ts adds a city slept in twice,
 *                       Spanish and an open ballot to that copy.
 * Starts from an empty .e2e/ each time, which is what `npm run test:e2e:fresh` means now. Nothing outside .e2e/ is written.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { contentRoot, FIXTURE_ROOT } from "../scripts/content-root";
import { SANDBOX_MARKER } from "./sandbox-guarantee";
import { serverCount } from "./servers";
import { E2E_LANGUAGES, overlaySandboxPlan } from "./sandbox-plan";
import { seedTestTripsSql } from "../scripts/trip-seed";
import { SEED_PEOPLE, seedMembershipStatements, seedPeopleSql, seedPeopleStatements, type SeedPerson } from "../src/test/seed-people";

/**
 * The browser journeys set their clocks as UTC instants written for a trip at UTC+13 all year (no daylight saving), so
 * the trips they open are seeded in that zone: a journey about clock maths in the trip's own zone needs a fixed offset.
 */
const E2E_TRIP = { timeZone: "Pacific/Apia", languages: [...E2E_LANGUAGES] };

/**
 * The test photos: flat-colour WebP files made here in code, so every run has the same bytes and the photo-credit journeys run in
 * a clean checkout instead of skipping for want of a photo. They go to the shared catalogue's place in the local R2 (`shared/img/`,
 * which every trip falls back to; worker/attachments.ts), in the three sizes the app asks for. Not photographs: the permission
 * record below says so. `file` is 12 hex characters (src/shared/schema.ts IMAGE_FILE).
 *   TEST_PHOTO     is put in R2: the Lisbon walk's plate and its credit load it
 *   MISSING_PHOTO  is named in the plan and never put in R2: its photo cannot load, which the "photos fold away" journeys need
 */
const TEST_PHOTO = { file: "4db92b8684d7", sizes: { t: [32, 32], m: [64, 48], f: [128, 96] } } as const;
const MISSING_PHOTO = { file: "8f3a2c6d9e10" } as const;
const PHOTO_ROWS: [item: string, file: string][] = [
  ["lx-belem-walk", TEST_PHOTO.file],
  ["si-pena-trail", MISSING_PHOTO.file],
  // The first Lisbon night's chapter on the family scroll (one chapter per hotel, so the route's second stay in the city is another one) has its own photo.
  ["lx-fish-grill", TEST_PHOTO.file],
  // The stop that is on now in the on-trip Home journey: its card is at its tallest with the photo loaded (home-phases.spec.ts).
  ["si-coast-tour", TEST_PHOTO.file],
];
const IMAGE_COLUMNS = ["id", "file", "kind", "credit", "license", "source_url", "title", "creator", "license_url", "modifications", "permission", "evidence", "checked_on"];
const imageRow = (id: string, file: string) =>
  [id, file, "", "Photo: generated test image", "Public domain (generated)", "https://example.test/generated-test-image", "A plain test picture", "", "", "none: made by app/e2e/prepare.ts", "public-domain", "Not a photograph: a flat colour image generated in code for the browser tests; no one owns it", "2026-11-27"].join(",");

const appDir = resolve(import.meta.dirname, "..");
const dir = join(appDir, ".e2e");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

// The plan this run reads: the content root's folder, copied, plus what only the browser journeys need and the unit tests'
// fixture must not have (they count photos and read who suggested what). Added only where the plan lacks it.
const planDir = join(dir, "trip");
// playwright.config.ts points TRIP_CONTENT_ROOT at the sandbox copy (so the specs read it too) and keeps the plan to copy in E2E_SOURCE_ROOT.
cpSync(process.env.E2E_SOURCE_ROOT ?? contentRoot(), planDir, { recursive: true });
const imagesCsv = join(planDir, "data", "images.csv");
const experiencesCsv = join(planDir, "data", "experiences.csv");
const experiences = readFileSync(experiencesCsv, "utf8");
// The fixture's real photos stay out: the journeys need one that loads, one that never does, and places with none, at the same places every run.
if (!existsSync(imagesCsv) || resolve(process.env.E2E_SOURCE_ROOT ?? contentRoot()) === FIXTURE_ROOT) {
  const rows = PHOTO_ROWS.filter(([item]) => `${experiences}${readFileSync(join(planDir, "data", "restaurants.csv"), "utf8")}`.includes(`\n${item},`)).map(([item, file]) => imageRow(item, file));
  writeFileSync(imagesCsv, [IMAGE_COLUMNS.join(","), ...rows, ""].join("\n"));
}
// One idea with a person and a backlog id, for the sheet's "where it came from" line (item-sheet.spec.ts): Blair is a sample account.
writeFileSync(experiencesCsv, experiences.replace("\nlx-tile-museum,shortlisted,,,research/destinations/lisbon.md,triage,", "\nlx-tile-museum,shortlisted,,,bl-test-museum,seed-blair,"));

// The overlay is made for the fixture trip (it throws when its text is not there). With another plan the copy is left as it is, and
// the journeys that the overlay guarantees (e2e/sandbox-guarantee.ts) may skip again.
if (resolve(process.env.E2E_SOURCE_ROOT ?? contentRoot()) === FIXTURE_ROOT) {
  overlaySandboxPlan(planDir);
  writeFileSync(SANDBOX_MARKER, "");
} else {
  console.log("e2e/prepare.ts: the plan is not fixtures/trips/lisbon-porto, so the sandbox overlay is not applied and the journeys it guarantees may skip.");
}

// wrangler.jsonc has comments and trailing commas; strings (URLs contain //) are kept as they are.
const json = readFileSync(join(appDir, "wrangler.jsonc"), "utf8")
  .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str) => str ?? "")
  .replace(/,(\s*[}\]])/g, "$1");
const config = JSON.parse(json);
config.main = resolve(appDir, config.main);
if (config.assets?.directory) config.assets.directory = resolve(appDir, config.assets.directory);
for (const d of config.d1_databases ?? []) d.migrations_dir = resolve(appDir, d.migrations_dir ?? "migrations");
const configPath = join(dir, "wrangler.json");
writeFileSync(configPath, JSON.stringify(config));
// The sample accounts' sign-in (DEV_USER_EMAIL) and the portal hostname (PORTAL_HOST=portal.localhost), both in the example: *.localhost resolves to this machine and
// is a local name for worker/dev.ts. No COOKIE_DOMAIN: cookies are host-only here (the dev shortcuts are closed whenever one is set).
copyFileSync(join(appDir, ".dev.vars.example"), join(dir, ".dev.vars"));

/**
 * Two travelers of one trip who read as one display name (roadmap 3.16): "Sam" and "Sam ". A trip's database refuses two members with exactly one display
 * name (UNIQUE (trip_id, display_name)), but a trailing space passes it and shows the same on every screen, and the server's own rule (worker/expenses.ts,
 * H.10) treats case and spacing as no difference. Only the `names-test` trip has them (scripts/trip-seed.ts); Alex is its owner.
 */
const TWIN_PEOPLE: readonly SeedPerson[] = [
  { id: "seed-sam-one", email: "sam.one@example.com", name: "Sam", role: "traveler", grants: [] },
  { id: "seed-sam-two", email: "sam.two@example.com", name: "Sam ", role: "traveler", grants: [] },
];
// The same-name journey's trip (e2e/same-name.spec.ts): its owner is an account the other trips already made, and its two travelers share one display name.
const twinTripSql = `${[...seedMembershipStatements(["names-test"], SEED_PEOPLE.slice(0, 1)), ...seedPeopleStatements(["names-test"], TWIN_PEOPLE)].join(";\n")};\n`;

const migrationsDir: string = config.d1_databases[0].migrations_dir;
const schema = join(dir, "schema.sql");
writeFileSync(
  schema,
  readdirSync(migrationsDir)
    .filter((n) => n.endsWith(".sql"))
    .sort()
    .map((n) => `-- ${n}\n${readFileSync(join(migrationsDir, n), "utf8")}`)
    .join("\n") + `\n-- the fixture trip at 127.0.0.1, and a second trip at localhost, and the sample accounts on each\n${seedTestTripsSql(undefined, E2E_TRIP)}${seedPeopleSql(["local-1", "second-test", "history-test"])}${twinTripSql}`,
);

// Never reach an account from here, whatever the caller's shell has set.
const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
for (const key of Object.keys(env)) if (key.startsWith("CLOUDFLARE_") || key.startsWith("CF_")) delete env[key];
const r = spawnSync(
  join(appDir, "node_modules", ".bin", "wrangler"),
  ["d1", "execute", config.d1_databases[0].database_name, "--local", "--persist-to", join(dir, "state"), "--config", configPath, "--file", schema, "--yes"],
  { cwd: dir, env, stdio: ["ignore", "inherit", "inherit"] },
);
if (r.status !== 0) {
  console.error("Applying the browser suite's local migrations failed.");
  process.exit(r.status ?? 1);
}

// The test photos, into the local R2 the run's server will read (the same state folder as the database).
const bucket: string = config.r2_buckets[0].bucket_name;
const imgDir = join(dir, "img");
mkdirSync(imgDir, { recursive: true });
for (const [size, [width, height]] of Object.entries(TEST_PHOTO.sizes)) {
  const name = `${TEST_PHOTO.file}-${size}.webp`;
  const file = join(imgDir, name);
  writeFileSync(file, await sharp({ create: { width, height, channels: 3, background: { r: 96, g: 138, b: 160 } } }).webp({ quality: 60 }).toBuffer());
  const put = spawnSync(
    join(appDir, "node_modules", ".bin", "wrangler"),
    ["r2", "object", "put", `${bucket}/shared/img/${name}`, "--file", file, "--content-type", "image/webp", "--local", "--persist-to", join(dir, "state"), "--config", configPath],
    { cwd: dir, env, stdio: ["ignore", "inherit", "inherit"] },
  );
  if (put.status !== 0) {
    console.error(`Putting the test photo ${name} into the browser suite's local R2 failed.`);
    process.exit(put.status ?? 1);
  }
}

// One database per browser worker (e2e/servers.ts): each other server gets its own copy of the seeded state, made before any server starts.
for (let i = 1; i < serverCount(); i++) cpSync(join(dir, "state"), join(dir, `state-${i}`), { recursive: true });

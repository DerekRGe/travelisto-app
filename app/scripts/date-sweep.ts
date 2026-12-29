/**
 * The sweep to run whenever the schedule changes (docs/date-consistency.md → "2. The sweep").
 *
 *   npm run dates                          every date check, warnings included (exit 1 if anything is found)
 *   npm run dates -- 11-26 TT999 "spare day"
 *                                          also list every line that still mentions the OLD values: a date
 *                                          (any form: 11-26, 2026-11-19, Nov 19, 19 Nov), a word, or a /regex/
 *
 * Which plan (roadmap 5.2b): with `TRIP_API_URL` set, the trip's draft over the Trip API (GET /api/triage/plan/draft, and the
 * trip's dates from GET /api/triage/context), signed in as `npm run plan` is (`TRIP_RUN_TOKEN` first). Without it, the plan
 * folder at the content root (scripts/content-root.ts).
 *
 * Lines that are history on purpose (trip/decisions.md, rejected rows, `<!-- history -->`) are left out,
 * so what's listed is what to fix or mark. Then retire the old value: `npm run plan -- retired <pattern> --reason "…"`
 * (in a plan folder: data/retired-facts.csv).
 */
import "./use-trip-settings"; // first: installs the plan folder's trip.json before the modules below are evaluated
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectLines as collectSourceLines, type DateReport, type Line, runDateChecks as runSourceChecks } from "../src/shared/plan/date-checks";
import type { PlanSource } from "../src/shared/plan/source";
import { installTripSettings, parseTripSettings, tripSettings } from "../src/shared/trip-settings";
import { contentRoot } from "./content-root";
import { collectLines, findDates, runDateChecks } from "./date-checks";
import { type ApiConfig, ApiError, headersFor } from "./import/api";
import type { Io } from "./plan";
import { withClaim } from "./run-claim";

/** The draft and the trip's settings, over the Trip API. The settings are installed: the date checks read the trip's dates. */
async function fromApi(cfg: ApiConfig): Promise<{ report: DateReport; lines: Line[] }> {
  const get = async <T>(route: string): Promise<T> => {
    const res = await cfg.fetch(`${cfg.base}${route}`, { headers: headersFor(cfg, "plan") });
    if (!res.ok) throw new ApiError(`GET ${route} -> ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status);
    return (await res.json()) as T;
  };
  const context = await get<{ settings: unknown }>("/api/triage/context");
  installTripSettings(parseTripSettings(context.settings));
  const { source } = await get<{ source: PlanSource }>("/api/triage/plan/draft");
  return { report: runSourceChecks(source), lines: collectSourceLines(source) };
}

function fromFolder(): { report: DateReport; lines: Line[] } {
  const root = contentRoot();
  return { report: runDateChecks(root), lines: collectLines(root) };
}

const isDate = (t: string) => /^(?:\d{4}-)?\d{2}-\d{2}$/.test(t);
const matcher = (t: string): ((text: string) => boolean) => {
  if (isDate(t)) {
    const iso = t.length === 5 ? `${tripSettings().dates.start.slice(0, 4)}-${t}` : t;
    return (text) => findDates(text).some((d) => d.iso === iso);
  }
  const re = t.match(/^\/(.*)\/([a-z]*)$/);
  const pattern = re ? new RegExp(re[1], re[2].includes("i") ? re[2] : `${re[2]}i`) : new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  return (text) => pattern.test(text);
};

/** The sweep: over the Trip API when `cfg` is given, else on the plan folder. Returns the exit code (1 when anything is found). */
export async function dateSweep(argv: string[], cfg: ApiConfig | null, io: Io): Promise<number> {
  const terms = argv.filter((a) => !a.startsWith("--"));
  const { report, lines } = cfg ? await fromApi(cfg) : fromFolder();
  let problems = report.errors.length + report.warnings.length;
  for (const e of report.errors) io.out(`✗ ${e}`);
  for (const w of report.warnings) io.out(`⚠ ${w}`);

  for (const t of terms) {
    const test = matcher(t);
    const hits = lines.filter((l) => !l.history && test(l.text));
    const skipped = lines.filter((l) => l.history && test(l.text)).length;
    io.out(`\n${hits.length ? "→" : "✓"} "${t}": ${hits.length} line(s) still mention it${skipped ? ` (${skipped} history line(s) skipped)` : ""}`);
    for (const l of hits) io.out(`  ${l.where}: ${l.text.trim().slice(0, 160)}`);
    problems += hits.length;
  }

  if (!problems) io.out("✓ Dates are consistent");
  else io.out(`\n${problems} to fix: update each line to the current plan, or end it with <!-- history --> if it's a record on purpose. Then rerun.`);
  return problems ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = withClaim(process.env);
  const cfg = env.TRIP_API_URL ? { base: env.TRIP_API_URL.replace(/\/+$/, ""), env, fetch } : null;
  const io: Io = { out: (line) => process.stdout.write(`${line}\n`) };
  dateSweep(process.argv.slice(2), cfg, io).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(2);
    },
  );
}

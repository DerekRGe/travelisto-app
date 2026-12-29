/**
 * Makes e2e/related-map.json: which routes each spec opened (roadmap T.10). Not part of a normal run: `npm run e2e:map` adds it
 * with `--trace on`, because the reporter reads the pages a test was on out of the test's own trace (every action's snapshot
 * carries its frame's address), so no spec and no fixture changes, and a normal run records nothing and is no slower.
 *
 * An address becomes the route pattern that drew it (`/itinerary/2027-02-10` → `trip:/itinerary/:date`), so no id or date is
 * in the map. Specs that this run did not run keep their entry; a spec file that is gone loses it. A failing spec is recorded
 * with the pages it did open. Read scripts/related-select.ts for how the map is used.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { readApps, readSpecs } from "../scripts/related-graph";
import { type RelatedMap, routeKeyOf } from "../scripts/related-select";

const MAP = "e2e/related-map.json";

/** Every address a trace's frames were at: the `frameUrl` of each snapshot, and the address of each `goto`. */
export function addressesInTrace(text: string): string[] {
  const out = new Set<string>();
  for (const line of text.split("\n")) {
    if (line.includes('"type":"frame-snapshot"')) {
      const m = /"frameUrl":"([^"]*)"/.exec(line);
      if (m) out.add(m[1]);
    } else if (line.includes('"method":"goto"')) {
      const m = /"method":"goto","params":\{"url":"([^"]*)"/.exec(line);
      if (m) out.add(m[1]);
    }
  }
  return [...out];
}

export default class MapReporter implements Reporter {
  private root = process.cwd();
  private traces = new Map<string, string[]>();
  private core = new Map<string, Set<string>>();
  private ran = new Set<string>();
  private bad: string[] = [];
  private failed: string[] = [];
  private missing: string[] = [];

  onTestEnd(test: TestCase, result: TestResult): void {
    const spec = path.relative(this.root, test.location.file).split(path.sep).join("/");
    this.ran.add(spec);
    if (test.tags.includes("@core") || /@core/.test(test.title)) this.core.set(spec, (this.core.get(spec) ?? new Set()).add(`${test.location.line}:${test.title}`));
    if (result.status === "failed" || result.status === "timedOut") this.failed.push(`${spec}:${test.location.line} ${test.title}`);
    const trace = result.attachments.find((a) => a.name === "trace")?.path;
    if (trace) this.traces.set(spec, [...(this.traces.get(spec) ?? []), trace]);
    else if (result.status !== "skipped") this.missing.push(`${spec}:${test.location.line}`);
  }

  onEnd(result: FullResult): void {
    const apps = readApps(this.root);
    const trip = apps.trip.routes.map((r) => r.pattern);
    const portal = apps.portal.routes.map((r) => r.pattern);
    const hashes = readSpecs(this.root);
    const previous: RelatedMap | undefined = existsSync(path.join(this.root, MAP)) ? JSON.parse(readFileSync(path.join(this.root, MAP), "utf8")) : undefined;
    const specs: RelatedMap["specs"] = {};
    for (const [f, hash] of Object.entries(hashes)) {
      if (!this.ran.has(f)) {
        if (previous?.specs[f]) specs[f] = previous.specs[f];
        continue;
      }
      const routes = new Set<string>();
      for (const zip of this.traces.get(f) ?? []) {
        let text = "";
        try {
          text = execFileSync("unzip", ["-p", zip, "*-trace.trace"], { encoding: "utf8", maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "ignore"] });
        } catch {
          this.bad.push(zip);
        }
        for (const url of addressesInTrace(text)) {
          const key = routeKeyOf(url, trip, portal);
          if (key) routes.add(key);
        }
      }
      specs[f] = { hash, routes: [...routes].sort(), core: this.core.get(f)?.size ?? 0 };
    }
    let commit = "unknown";
    try {
      commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    } catch {
      /* not a checkout */
    }
    const full = this.ran.size === Object.keys(hashes).length;
    // Only a whole, passing run may replace the map: a spec's entry is the pages ALL its tests open, and a run of some tests, or
    // one that failed part-way, would write a shorter list under the spec's present hash, which the selector would trust.
    // A test with no trace at all opened no page (it used no browser), which is a fact about it, not a gap; a trace that is there and
    // cannot be read is a gap.
    if (!full || result.status !== "passed" || this.bad.length) {
      const why = !full ? `only ${this.ran.size} of ${Object.keys(hashes).length} specs ran` : result.status !== "passed" ? `the run ${result.status}` : "a trace could not be read";
      process.stdout.write(`\n${MAP} was NOT rewritten: ${why}. The map is made from a whole run in which every test passes: npm run e2e:map (no file or --grep).\n`);
      return;
    }
    const note = [
      `${full ? "Full" : "Partial"} run of ${this.ran.size} specs, status ${result.status}.`,
      this.failed.length ? `Failed (their pages are recorded as far as they got): ${this.failed.join("; ")}.` : "No test failed.",
      this.missing.length ? `No trace, so no page, for ${this.missing.join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const map: RelatedMap = {
      generated: { command: "npm run e2e:map (from app/)", at: new Date().toISOString().slice(0, 10), commit, note },
      specs,
    };
    writeFileSync(path.join(this.root, MAP), `${JSON.stringify(map, null, 2)}\n`);
    process.stdout.write(`\nWrote ${MAP}: ${Object.keys(specs).length} specs. ${note}\n`);
  }
}

/**
 * The plan folder as data (roadmap 3.1): reading it gives a JSON-safe `PlanSource`, and `buildPlan` on that source writes the
 * very files the build script writes. The pure builder is src/shared/plan/build.ts, the reader scripts/plan-folder.ts.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildPlan } from "../src/shared/plan/build";
import { jsonSafe } from "../src/shared/plan/source";
import { FIXTURE_ROOT } from "./content-root";
import { gitDates, readPlanFolder } from "./plan-folder";

const GENERATED_AT = "2026-11-27T00:00:00.000Z";
const APP = path.resolve(import.meta.dirname, "..");

describe("readPlanFolder", () => {
  const source = readPlanFolder(FIXTURE_ROOT);

  it("is JSON-safe: it survives a round trip through JSON unchanged", () => {
    expect(JSON.parse(JSON.stringify(source))).toEqual(source);
  });

  it("holds what the folder holds", () => {
    expect(source.items.hotels.file).toBe("research/hotels/options.csv");
    expect(source.items.hotels.columns).toContain("check_in");
    expect(source.items.hotels.rows.length).toBeGreaterThan(0);
    expect(source.days.map((d) => d.name)).toEqual([...source.days.map((d) => d.name)].sort());
    expect(source.days[0].data.date).toBe(source.days[0].name.slice(0, 10)); // an unquoted date is text, not a Date
    expect(source.changesets.length).toBeGreaterThan(0);
    expect(source.pages.some((p) => p.path === "trip/overview.md")).toBe(true);
    expect(source.notes.map((n) => n.path)).toEqual(["i18n/glossary.es-MX.md", "i18n/overrides.es-MX.json"]);
    expect(source.retiredFacts.rows.length).toBeGreaterThan(0);
  });

  it("builds with no errors", () => {
    const r = buildPlan(source, { generatedAt: GENERATED_AT });
    expect(r.errors).toEqual([]);
    expect(r.files).toBeDefined();
    expect(r.counts.days).toBe(source.days.length);
  });

  it("warns the owner about a night whose day and hotels disagree (src/shared/nights.ts), and only then", () => {
    const night = (r: ReturnType<typeof buildPlan>) => r.warnings.filter((w) => w.includes("the night is at"));
    expect(night(buildPlan(source, { generatedAt: GENERATED_AT }))).toEqual([]);
    // One day names another city's hotel for its night: its own stop checks in elsewhere, and the hotel is booked for other dates.
    const moved = structuredClone(source);
    const day = moved.days.find((d) => Array.isArray(d.data.stops) && (d.data.stops as { ref?: string }[]).some((s) => s.ref === d.data.overnight))!;
    const other = moved.items.hotels.rows.find((h) => h.status === "chosen" && h.id !== day.data.overnight && h.check_in && h.check_in > String(day.data.date))!;
    day.data.overnight = other.id;
    const r = buildPlan(moved, { generatedAt: GENERATED_AT });
    const lines = night(r);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((l) => l.startsWith(`⚠ itinerary/days/${day.name}: `) && l.endsWith("(advisory)"))).toBe(true);
    expect(lines.some((l) => l.includes(`the night is at ${other.name_en} (${other.id}), but its check_in and check_out do not include`))).toBe(true);
    expect(lines.some((l) => l.includes("a stop checks in at"))).toBe(true);
  });

  it("a night moved to the next place moves both places' published dates and nights", () => {
    const dates = (s: typeof source) => Object.fromEntries((JSON.parse(buildPlan(s, { generatedAt: GENERATED_AT }).files!.content) as { destinations: { id: string; status: string; order?: number; arrive?: string; depart?: string; nights?: number }[] }).destinations.filter((d) => d.status === "chosen").map((d) => [d.id, d]));
    const was = dates(source);
    const [a, b] = Object.values(was).sort((x, y) => x.order! - y.order!);
    const moved = structuredClone(source);
    const eve = new Date(Date.parse(`${b.arrive}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const day = (d: string) => moved.days.find((x) => x.name === `${d}.md`)!.data;
    // The night before is spent in the next place already: that day ends there, at that place's hotel.
    Object.assign(day(eve), { city: day(b.arrive!).city, overnight: day(b.arrive!).overnight, stops: [] });
    // A page that counts the nights in words is a claim of its own, and is checked: it follows by hand.
    for (const p of moved.pages) p.body = p.body.replace("Two nights in Lisbon, then Sintra (2 nights)", "Lisbon, then Sintra");
    expect(buildPlan(moved, { generatedAt: GENERATED_AT }).errors).toEqual([]);
    const now = dates(moved);
    expect([now[b.id].arrive, now[b.id].nights]).toEqual([eve, b.nights! + 1]);
    expect(now[a.id].nights).toBe(a.nights! - 1);
  });

  it("what a destination's row still says of its order, dates and nights is not read", () => {
    const moved = structuredClone(source);
    for (const r of moved.items.destinations.rows) if (r.status === "chosen") Object.assign(r, { order: "9", arrive: "2020-01-01", depart: "2020-01-02", nights: "7" });
    const kept = buildPlan(source, { generatedAt: GENERATED_AT });
    expect(buildPlan(moved, { generatedAt: GENERATED_AT }).errors).toEqual([]);
    expect(buildPlan(moved, { generatedAt: GENERATED_AT }).files).toEqual(kept.files);
  });

  it("builds the files the build script writes (only generatedAt and commit differ)", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "plan-build-"));
    try {
      const run = spawnSync("npx", ["tsx", "scripts/build-content.ts"], { cwd: APP, env: { ...process.env, CONTENT_OUT: out, TRIP_REPO: "", TRIP_CONTENT_ROOT: "" }, encoding: "utf8" });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      const built = buildPlan(source, { generatedAt: GENERATED_AT }).files!;
      const plain = (text: string) => text.replace(/"generatedAt":"[^"]*"/, '"generatedAt":"-"').replace(/,"commit":"[^"]*"/, "");
      for (const [name, text] of [["content", built.content], ["pages", built.pages], ["private", built.private], ["family", built.family]] as const)
        expect(plain(text), name).toBe(plain(fs.readFileSync(path.join(out, `${name}.json`), "utf8")));
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);

  it("reports a typo'd column (the unknown-column check works on the source)", () => {
    const broken = structuredClone(source);
    broken.items.hotels.rows[0] = { ...broken.items.hotels.rows[0], nmae: "typo" };
    broken.items.hotels.columns.push("nmae");
    const r = buildPlan(broken, { generatedAt: GENERATED_AT });
    expect(r.errors.join("\n")).toContain('column "nmae" isn\'t in the schema');
    expect(r.files).toBeUndefined();
  });

  it("keeps the problems of one build out of the next (no state between calls)", () => {
    const broken = structuredClone(source);
    broken.items.hotels = { ...broken.items.hotels, present: false, rows: [] };
    expect(buildPlan(broken, { generatedAt: GENERATED_AT }).errors.join("\n")).toContain("research/hotels/options.csv: missing");
    expect(buildPlan(source, { generatedAt: GENERATED_AT }).errors).toEqual([]);
  });
});

describe("a chosen journey is on every day it covers (build.ts journeyCoverageProblems)", () => {
  const source = readPlanFolder(FIXTURE_ROOT);
  const template = source.items.transport.rows.find((r) => r.id === "tr-flight-out")!;
  type Day = { date: string; stops?: unknown[] };
  const stopOf = (title: string) => ({ title, kind: "transport", ref: "tr-x" });
  /** The fixture plan plus one made-up chosen flight, with the day files changed by `edit`. */
  const build = (row: Record<string, string>, edit: (days: Day[]) => void = () => {}, drop: string[] = [], everything = false) => {
    const plan = structuredClone(source);
    plan.items.transport.rows.push({ ...template, id: "tr-x", number: "", depart_time: "", arrive_time: "", arrive_date: "", segments: "", ...row });
    // A chosen booking is listed on a Prepare task (an unrelated rule).
    if ((row.status ?? "chosen") === "chosen") plan.prepTasks.rows.find((t) => t.id === "book-flights")!.items += " tr-x";
    plan.days = plan.days.filter((d) => !drop.includes(d.name.slice(0, 10)));
    const byDate = plan.days.map((d) => d.data as unknown as Day);
    for (const d of byDate) d.stops ??= [];
    edit(byDate);
    return buildPlan(plan, { generatedAt: GENERATED_AT }).errors.filter((e) => everything || e.includes("tr-x"));
  };
  const on = (days: Day[], date: string, title: string) => days.find((d) => d.date === date)!.stops!.push(stopOf(title));
  // Departs the 17th, in the air all of the 18th, lands the 19th.
  const threeDays = { date: "2027-02-10", segments: "ZZ1 FAR 20:00 → TST 12:00+2" };

  it("names the row and every missing date, once: a day with no stop, an empty day, a day with no file", () => {
    const errors = build(threeDays, (days) => {
      days.find((d) => d.date === "2027-02-12")!.stops = [];
    }, ["2027-02-11"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("data/transport.csv (tr-x): chosen flight 2027-02-10 → 2027-02-12 is on no stop on 2027-02-10, 2027-02-11, 2027-02-12.");
    expect(errors[0]).toContain('Add a stop with ref "tr-x"');
  });

  it("builds with no errors once each day has its stop, an in-flight day with a continuation stop", () => {
    const errors = build(threeDays, (days) => {
      on(days, "2027-02-10", "Depart Faraway");
      on(days, "2027-02-11", "In flight");
      on(days, "2027-02-12", "Land at Test Airport");
    }, [], true);
    expect(errors).toEqual([]);
  });

  it("does not ask for a day that is only a guess from the clocks: across zones a landing with an earlier clock can be the same day", () => {
    // No "+1" written and no arrive_date: the builder has no zones to tell, so only the day it leaves is required.
    const row = { date: "2027-02-13", segments: "ZZ8 FAR 17:00 → TST 10:00" };
    expect(build(row, (days) => on(days, "2027-02-13", "Depart Faraway"))).toEqual([]);
  });

  it("covers a connection: the last segment says it lands the next day", () => {
    const row = { date: "2027-02-13", segments: "ZZ2 FAR 22:00 → TST 23:30; ZZ3 TST 02:00+1 → TST 04:00 +1" };
    expect(build(row, (days) => on(days, "2027-02-13", "Depart Faraway"))[0]).toContain("is on no stop on 2027-02-14.");
    expect(build(row, (days) => { on(days, "2027-02-13", "Depart Faraway"); on(days, "2027-02-14", "Land"); })).toEqual([]);
  });

  it("takes the arrival day from arrive_date when it is later than the segments say (a date-line crossing)", () => {
    const row = { date: "2027-02-09", arrive_date: "2027-02-11", segments: "ZZ4 FAR 22:00 → TST 05:00+1" };
    const errors = build(row, (days) => on(days, "2027-02-09", "Depart Faraway"));
    expect(errors[0]).toContain("chosen flight 2027-02-09 → 2027-02-11 is on no stop on 2027-02-10, 2027-02-11.");
  });

  it("asks only for days inside the trip, and not for a rejected row or a drive", () => {
    expect(build({ date: "2027-02-14", arrive_date: "2027-02-16" }, (days) => on(days, "2027-02-14", "Depart"))).toEqual([]);
    expect(build({ ...threeDays, status: "rejected", reason: "No" })).toEqual([]);
    expect(build({ ...threeDays, kind: "car" })).toEqual([]);
  });
});

describe("jsonSafe", () => {
  it("turns a midnight date into YYYY-MM-DD and any other instant into its ISO string, at any depth", () => {
    const v = { a: new Date("2027-02-09T00:00:00.000Z"), b: [new Date("2027-02-09T08:30:00.000Z")], c: { d: "x", e: 3, f: null } };
    expect(jsonSafe(v)).toEqual({ a: "2027-02-09", b: ["2027-02-09T08:30:00.000Z"], c: { d: "x", e: 3, f: null } });
  });
});

describe("page dates in a checkout without old file contents (roadmap T.18)", () => {
  it("a page that was moved and edited is still dated, with nothing to fetch", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-dates-"));
    try {
      const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test", GIT_COMMITTER_DATE: "2026-03-04T12:00:00Z" };
      const sh = (cmd: string, cwd: string) => {
        const r = spawnSync("bash", ["-eo", "pipefail", "-c", cmd], { cwd, encoding: "utf8", env });
        if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
      };
      const origin = path.join(dir, "origin");
      fs.mkdirSync(origin);
      const body = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
      fs.writeFileSync(path.join(origin, "old.md"), `${body}\n`);
      fs.writeFileSync(path.join(origin, "other.md"), "other\n");
      sh("git init -q -b main && git config uploadpack.allowFilter true && git add -A && git commit -qm one", origin);
      // Moved and edited in one commit: to call it a rename, git would compare the old contents with the new.
      fs.renameSync(path.join(origin, "old.md"), path.join(origin, "new.md"));
      fs.appendFileSync(path.join(origin, "new.md"), "one more line\n");
      sh("git add -A && git commit -qm two", origin);
      sh(`git clone -q --filter=blob:none "file://${origin}" clone && git -C clone remote set-url origin "file://${path.join(dir, "gone")}"`, dir);
      const dates = gitDates(path.join(dir, "clone"));
      expect(dates.get("new.md")).toBe("2026-03-04");
      expect(dates.get("other.md")).toBe("2026-03-04");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

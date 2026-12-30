/**
 * The documented commands on a temporary copy of the plan: `npm run validate` and the content build
 * must refuse a family leak or a broken mandatory date check, and write nothing when they do.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { tripSettings } from "../src/shared/trip-settings";
import { buildContent } from "./build-content";
import { contentRoot } from "./content-root";
import { runData } from "./data";

const APP = path.resolve(import.meta.dirname, "..");
const REPO = contentRoot();
const PLAN_DIRS = ["data", "trip", "itinerary", "research", "logistics", "packing", "budget", "bookings"];
const DAY = "itinerary/days/2027-02-10.md";
// Not logistics/flights.md: the retired flight is allowed to appear there.
const NOTE_FILE = "logistics/entry.md";
const PLAN_FILE = "itinerary/itinerary.md";

let tmp: string;
let out: string;
const originals = new Map<string, string>();

const edit = (file: string, change: (s: string) => string) => {
  const p = path.join(tmp, file);
  const was = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  if (!originals.has(file)) originals.set(file, was);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, change(was));
};
/**
 * `npm run validate` and `npm run content` in this test process: the same function the script's command line calls
 * (`buildContent`, scripts/build-content.ts), on the temporary plan. Only the first case below and the translation step
 * start the real command.
 */
const npm = (script: "validate" | "content", ...args: string[]) => {
  const lines: string[] = [];
  const keep = (line: string) => void lines.push(line);
  const ok = buildContent({ repo: tmp, out, checkOnly: script === "validate", strict: args.includes("--strict") }, { log: keep, warn: keep, error: keep });
  return { ok, text: lines.join("\n") };
};
/** The documented command, started for real: npm, tsx, the script's own arguments and exit code. */
const realNpm = (script: string, ...args: string[]) => {
  const r = spawnSync("npm", ["run", "--silent", script, ...(args.length ? ["--", ...args] : [])], {
    cwd: APP,
    // TRANSLATE_ALWAYS: this trip's LANGUAGES is English only, and the translation step otherwise exits at once.
    // ASSISTANT: one that cannot translate, so the step with nothing to send is seen not to need it.
    env: { ...process.env, TRIP_REPO: tmp, CONTENT_OUT: out, TRANSLATE_ALWAYS: "1", ASSISTANT: "gemini" },
    encoding: "utf8",
  });
  return { ok: r.status === 0, text: `${r.stdout}${r.stderr}` };
};
const leakTitle = () => edit(DAY, (s) => s.replace(/^title: .*$/m, `title: "Lunch ${tripSettings().money.localSymbol}99"`));
/** Every plan-file line that says Sintra has 2 nights now says 3 (what a real schedule change does by hand first). */
const fixNightsProse = () => {
  const plan = ["trip", "itinerary", "research/destinations"].flatMap((d) => (fs.readdirSync(path.join(tmp, d), { recursive: true }) as string[]).map((f) => `${d}/${f}`)).filter((f) => f.endsWith(".md"));
  const stay = /(Sintra[^\d\n]{0,6})2( ?n(?:ights?)?\b)/g;
  for (const f of plan) if (stay.test(fs.readFileSync(path.join(tmp, f), "utf8"))) edit(f, (s) => s.replace(stay, "$13$2"));
  return plan.length;
};
const addLine = (line: string) => edit(NOTE_FILE, (s) => `${s}\n${line}\n`);

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trip-gates-"));
  for (const d of PLAN_DIRS) fs.cpSync(path.join(REPO, d), path.join(tmp, d), { recursive: true });
  fs.copyFileSync(path.join(REPO, "trip.json"), path.join(tmp, "trip.json")); // the plan folder's settings travel with it
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), "trip-gates-out-"));
});
afterEach(() => {
  for (const [file, was] of originals) fs.writeFileSync(path.join(tmp, file), was);
  fs.rmSync(path.join(tmp, "research/sources/a-video.md"), { force: true });
  // The CSVs the CLI edits (data.ts writes them itself).
  for (const f of ["data/destinations.csv", "budget/budget.csv"]) fs.copyFileSync(path.join(REPO, f), path.join(tmp, f));
  originals.clear();
  fs.rmSync(out, { recursive: true, force: true });
});

describe("family privacy gate", { timeout: 60_000 }, () => {
  it("passes and builds the real plan, with only decided cities", () => {
    expect(realNpm("validate").ok).toBe(true);
    const built = realNpm("content");
    expect(built.text).toContain("Content built");
    const family = JSON.parse(fs.readFileSync(path.join(out, "family.json"), "utf8"));
    expect(family.destinations.length).toBeGreaterThan(0);
    for (const d of family.destinations) expect(d.status).toBe("chosen");
    expect(JSON.stringify(family.destinations)).not.toMatch(/"(reason|source|suggested_by)":/);
    expect(family.days.length).toBeGreaterThan(0);
    expect(Array.isArray(family.hotels)).toBe(true);
  });

  it("npm run validate rejects a leak in the family file", () => {
    leakTitle();
    const r = npm("validate");
    expect(r.ok).toBe(false);
    expect(r.text).toContain("family plan: looks like a price");
  });

  it("the build rejects a leak and writes nothing", () => {
    leakTitle();
    expect(npm("content").ok).toBe(false);
    expect(fs.readdirSync(out)).toEqual([]);
  });

  it("rejects a leaking Spanish family file that's already there", () => {
    fs.mkdirSync(path.join(out, "es-MX"));
    fs.writeFileSync(path.join(out, "es-MX", "family.json"), JSON.stringify({ days: [{ title: "Mesa reservada" }] }));
    const r = npm("validate");
    expect(r.ok).toBe(false);
    expect(r.text).toContain("es-MX family plan");
  });

  it("names the file when a travelers-only line in front matter would reach family", () => {
    edit(DAY, (s) => s.replace(/^summary: .*$/m, 'summary: "We split the dinner three ways <!-- travelers-only -->"'));
    const r = npm("validate");
    expect(r.ok).toBe(false);
    expect(r.text).toContain(DAY);
    expect(r.text).toContain("would reach family");
  });

  it("the translation step won't write a family file that fails the contract, and removes a stale one", () => {
    expect(npm("content").ok).toBe(true);
    fs.mkdirSync(path.join(out, "es-MX"));
    fs.writeFileSync(path.join(out, "es-MX", "family.json"), '{"stale":true}');
    const content = JSON.parse(fs.readFileSync(path.join(out, "content.json"), "utf8"));
    content.days[0].title = `Lunch ${tripSettings().money.localSymbol}99`;
    fs.writeFileSync(path.join(out, "content.json"), JSON.stringify(content));
    // --limit 0 sends nothing to the model; the plan stays English and still goes through the gate.
    const r = realNpm("translate", "--dir", out, "--cache", "none", "--limit", "0", "--minutes", "0");
    expect(r.ok).toBe(true);
    expect(r.text).toContain("family plan rejected");
    expect(fs.existsSync(path.join(out, "es-MX", "content.json"))).toBe(true);
    expect(fs.existsSync(path.join(out, "es-MX", "family.json"))).toBe(false);
  });
});

describe("date checks on the documented commands", { timeout: 60_000 }, () => {
  it("a retired fact fails npm run validate and the build", () => {
    addLine("We fly home on TT999.");
    const r = npm("validate");
    expect(r.ok).toBe(false);
    expect(r.text).toContain("retired: TT999");
    expect(npm("content").ok).toBe(false);
    expect(fs.readdirSync(out)).toEqual([]);
  });

  it("Prepare tasks are checked too: a retired flight in a step, and a task that still books a rejected place", () => {
    edit("data/prep-tasks.csv", (s) => s.replace("lx-casa-rio si-quinta-cottage", "lx-casa-rio si-palace-view-hotel").replace("Use the names on the passports", "Use the names on the passports, for TT999"));
    const r = npm("validate");
    expect(r.ok).toBe(false);
    expect(r.text).toContain("(book-flights).steps: retired: TT999");
    expect(r.text).toContain("(book-stays): books si-palace-view-hotel, which is no longer in the plan");
    expect(r.text).toContain("(si-quinta-cottage): chosen and needs booking, but no Prepare task lists it");
  });

  it("a retired fact in a day file fails too", () => {
    edit(DAY, (s) => `${s}\nWe fly home on TT999.\n`);
    expect(npm("validate").ok).toBe(false);
  });

  it("a city's wrong stay range or nights fails npm run validate in a plan file", () => {
    edit(PLAN_FILE, (s) => `${s}\n## Sintra (02-12 → 02-14)\n`);
    const r = npm("validate");
    expect(r.ok).toBe(false);
    expect(r.text).toContain("the plan is 02-11 → 02-13");
    edit(PLAN_FILE, () => `${originals.get(PLAN_FILE)}\nSintra 5 nights\n`);
    const nights = npm("validate");
    expect(nights.ok).toBe(false);
    expect(nights.text).toContain("5 nights: the plan is 2");
  });

  it("a drive or a fuel stop put back as a stop fails npm run validate, saying to move it into travel", () => {
    edit(DAY, (s) =>
      s.replace(
        /^stops:\n/m,
        'stops:\n  - time: "09:00"\n    title: "Drive Lisbon → Sintra"\n    kind: "transport"\n    ref: "tr-lx-si"\n  - time: "13:15"\n    title: "Lisbon: fuel and a stretch"\n    kind: "transport"\n',
      ),
    );
    const r = npm("validate");
    expect(r.ok).toBe(false);
    expect(r.text).toContain(`${DAY}: stop "Drive Lisbon → Sintra" is a drive (tr-lx-si, kind car), not a place. Move it into the \`travel\` of the stop it leads to`);
    expect(r.text).toContain('stop "Lisbon: fuel and a stretch" only says how to get somewhere');
  });

  it("a city page's wrong Dates row fails npm run validate", () => {
    edit("research/destinations/sintra.md", (s) => `${s}\n- **Dates:** Fri 2027-02-12 to Sat 2027-02-13\n`);
    const r = npm("validate");
    expect(r.ok).toBe(false);
    expect(r.text).toContain("dest-sintra");
  });

  it("nights and ranges only warn in research notes and budget lines", () => {
    edit("research/sources/a-video.md", () => "Sintra 3 nights, then Porto 5 nights\n");
    edit("budget/summary.md", (s) => `${s}\nSintra 3n\n`);
    const r = npm("validate");
    expect(r.ok).toBe(true);
    expect(r.text).toContain("research/sources/a-video.md");
    expect(npm("validate", "--strict").ok).toBe(false);
    // And the command passes --strict on: started for real, the same plan fails with it.
    expect(realNpm("validate", "--strict").ok).toBe(false);
  });

  it("refuses a plan whose settings are not the ones this process was started with", () => {
    edit("trip.json", (s) => JSON.stringify({ ...JSON.parse(s), timeZone: JSON.parse(s).timeZone === "Europe/London" ? "Africa/Nairobi" : "Europe/London" }));
    expect(() => npm("validate")).toThrow(/other trip settings/);
  });

  it("a history mark in a CSV cell is honoured, and doesn't reach the bundle", () => {
    edit("budget/budget.csv", (s) => s.replace(/^(hotels,Lisbon 2 nights[^\n]*?),Made-up estimate\./m, "$1,We fly home on TT999. <!-- history --> Made-up estimate."));
    expect(npm("validate").ok).toBe(true);
    const built = npm("content");
    expect(built.ok).toBe(true);
    expect(fs.readFileSync(path.join(out, "private.json"), "utf8")).not.toContain("<!-- history");
  });

  // The itinerary prose is a plan file and moves first, by hand. Only data rows and budget lines can lag.
  const cli = (...args: string[]) => {
    const r = runData(args, tmp); // scripts/data.ts's own function: its command line is started for real in scripts/data.test.ts
    expect(r.status, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
    return r.stdout;
  };
  const budgetEdit = () => {
    const line = /^budget:(\d+)\t.*Sintra 2 nights/m.exec(cli("budget"))?.[1];
    expect(line).toBeTruthy();
    cli("set", `budget:${line}`, "item=Sintra 3 nights: Quinta da Serra Cottage");
  };

  // Nights come from the day files (src/shared/stays.ts): a third night in Sintra moves Wednesday's hotel there, then
  // the rows follow in one CLI write (Sintra 3 nights from the 17th, Lisbon down to 1).
  const thirdNightInSintra = () => {
    edit("itinerary/days/2027-02-10.md", (s) => s.replace(/^overnight: "lx-casa-rio"$/m, 'overnight: "si-quinta-cottage"'));
    cli("set", "dest-sintra", "nights=3", "arrive=2027-02-10", "+", "dest-lisbon", "nights=1", "depart=2027-02-10");
  };

  it("the data CLI can change nights first, then the budget line", () => {
    fixNightsProse();
    thirdNightInSintra();
    budgetEdit();
  });

  it("the data CLI can change the budget line first, then nights", () => {
    budgetEdit();
    fixNightsProse();
    thirdNightInSintra();
  });

  it("the data CLI refuses nights the day files don't sleep", () => {
    const r = runData(["set", "dest-sintra", "nights=3"], tmp);
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain("(dest-sintra): nights is 3, the day files sleep there 2 nights");
  });

  it("the same lines pass when marked as history", () => {
    addLine("We fly home on TT999. <!-- history -->");
    addLine("## Sintra (02-12 → 02-14) <!-- history -->");
    expect(npm("validate").ok).toBe(true);
  });

  it("an item next to the wrong date warns, and fails only with --strict", () => {
    addLine("Sintra coast tour (Feb 11)");
    const r = npm("validate");
    expect(r.ok).toBe(true);
    expect(r.text).toContain("advisory date warning");
    expect(npm("validate", "--strict").ok).toBe(false);
  });
});

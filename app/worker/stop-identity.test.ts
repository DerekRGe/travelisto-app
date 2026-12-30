/**
 * A stop keeps its identity (roadmap E.3): a change or a Went mark made on a stop with no place of its own stays with that stop when its
 * day is written again in another order, by a person's form, the assistant's `plan day` or the timer, and published.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import type { Day } from "../src/shared/schema";
import { planDay, type StopEdit } from "../src/shared/stop-edits";
import type { StopOutcomeState } from "../src/shared/stops";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" };
const DAY = "2027-02-10";
type Stop = Day["stops"][number];

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  const plan = readPlanFolder(FIXTURE_ROOT);
  plan.days.find((d) => d.name === `${DAY}.md`)!.data.stops = [{ time: "09:00", title: "Coffee" }, { time: "11:00", title: "Harbour" }, { time: "13:00", title: "Picnic" }];
  expect((await h.call("PUT", "/api/plan/source", plan, ALEX)).status).toBe(200);
  await publish();
});

const publish = async () => {
  const r = await h.call("POST", "/api/plan/publish", { summary: "v" }, ALEX);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
};
/** The day as a traveler's phone shows it: title, note, Went or Skip. */
const shown = async () => {
  const content = (await h.call("GET", "/content/content.json", undefined, ALEX)).json as { days: Day[]; generatedAt: string };
  const state = (await h.call("GET", "/api/state", undefined, ALEX)).json as { stop_edits: StopEdit[]; stop_outcomes: { stop_key: string; outcome: StopOutcomeState }[] };
  const byDate = new Map(content.days.map((d) => [d.date, d.stops]));
  return planDay<Stop>(DAY, (d) => byDate.get(d), { edits: state.stop_edits, outcomes: new Map(state.stop_outcomes.map((o) => [o.stop_key, o.outcome])), generatedAt: content.generatedAt }).stops.map((p) => [p.stop.title, p.noted?.note ?? "", p.outcome ?? ""].join("|"));
};
const day = async () => ((await h.call("GET", "/api/plan/draft", undefined, ALEX)).json as { source: { days: { name: string; data: { stops: Stop[] }; body: string }[] } }).source.days.find((d) => d.name === `${DAY}.md`)!;
const mark = async () => {
  const at = new Date().toISOString();
  await h.tripDb.prepare("INSERT INTO stop_outcomes (stop_key,outcome,set_by_id,set_at) VALUES (?,?,?,?)").bind(`${DAY}~n0`, "done", h.id("Alex"), at).run();
  await h.tripDb.prepare("INSERT INTO stop_edits (id,date,action,stop_key,note,set_by_id,set_at) VALUES ('se-note000001',?,'note',?,'Bring a rug',?,?)").bind(DAY, `${DAY}~n2`, h.id("Alex"), at).run();
};
const write = async (stops: Partial<Stop>[]) => {
  const d = await day();
  const r = await h.call("PUT", `/api/plan/days/${DAY}`, { data: { ...d.data, stops }, body: d.body }, ALEX);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
};

it("a note and a Went mark stay with their stops through a reorder, a new stop, a rename and two publishes", async () => {
  await mark();
  expect(await shown()).toEqual(["Coffee||done", "Harbour||", "Picnic|Bring a rug|"]);
  const [coffee, harbour, picnic] = (await day()).data.stops;
  await write([{ time: "08:00", title: "Swim" }, { ...harbour, time: "09:00" }, { ...picnic, time: "10:00" }, { ...coffee, time: "15:00" }]);
  await publish();
  expect(await shown()).toEqual(["Swim||", "Harbour||", "Picnic|Bring a rug|", "Coffee||done"]);
  // Written again by someone who knows nothing of ids, with one stop renamed and one gone.
  await write([{ time: "10:00", title: "Lunch on the grass" }, { time: "15:00", title: "Coffee" }]);
  await publish();
  expect(await shown()).toEqual(["Lunch on the grass|Bring a rug|", "Coffee||done"]);
});

it("a stop that takes the place of one taken out takes none of its marks", async () => {
  await mark();
  const [, harbour, picnic] = (await day()).data.stops;
  await write([harbour, picnic]);
  await write([{ time: "08:00", title: "Swim" }, harbour, picnic]);
  await publish();
  expect(await shown()).toEqual(["Swim||", "Harbour||", "Picnic|Bring a rug|"]);
});

it("a whole plan written over the draft in another order keeps each mark with its stop, and so does restoring an older version", async () => {
  await mark();
  const plan = readPlanFolder(FIXTURE_ROOT);
  plan.days.find((d) => d.name === `${DAY}.md`)!.data.stops = [{ time: "09:00", title: "Picnic" }, { time: "11:00", title: "Coffee" }, { time: "13:00", title: "Harbour" }];
  expect((await h.call("PUT", "/api/plan/source", plan, ALEX)).status).toBe(200);
  await publish();
  expect(await shown()).toEqual(["Picnic|Bring a rug|", "Coffee||done", "Harbour||"]);
  const versions = (await h.call("GET", "/api/plan/versions", undefined, ALEX)).json.versions as { version: number }[];
  const older = Math.max(...versions.map((v) => v.version)) - 1;
  const restored = await h.call("POST", `/api/plan/versions/${older}/restore`, {}, ALEX);
  expect(restored.status, JSON.stringify(restored.json)).toBe(200);
  expect((await shown()).sort()).toEqual(["Coffee||done", "Harbour||", "Picnic|Bring a rug|"]);
});

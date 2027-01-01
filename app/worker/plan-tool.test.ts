/**
 * Roadmap 5.1: the plan command-line tool (scripts/plan.ts) and the agent's (scripts/agent.ts), against the real Worker. A run is
 * claimed for one trip, and every command of today's data.ts works through that run's token: find, get, set, add, choose, reject,
 * budget, propose, check, publish. Its writes land in its own trip, carry its run id, and pass the server's checks.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT, readTripSettings } from "../scripts/content-root";
import { dateSweep } from "../scripts/date-sweep";
import { images } from "../scripts/images";
import { installTripSettings } from "../src/shared/trip-settings";
import { readPlanFolder } from "../scripts/plan-folder";
import { agent } from "../scripts/agent";
import { plan, UsageError } from "../scripts/plan";
import { reportCredits } from "../scripts/transcript";
import worker from "./index";
import { createHarness, type Harness } from "./test-harness";

const A = "trip-a.example.test";
const B = "trip-b.example.test";
const PORTAL = "travelisto.example.test";
let h: Harness;
const scratch = mkdtempSync(join(tmpdir(), "plan-tool-"));
let claims = 0;

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("trip-a", A, { ...readTripSettings(), name: "Alpha Trip" });
  await h.addTrip("trip-b", B, { ...readTripSettings(), name: "Beta Trip" });
}, 60_000);
afterAll(async () => {
  await h.dispose();
  rmSync(scratch, { recursive: true, force: true });
});
beforeEach(async () => {
  await h.reset();
  Object.assign(h.env, { AGENT_TOKEN: "test-agent-token", PORTAL_HOST: PORTAL, PHOTO_RULE: undefined });
});

/** The engine as the tools see it: any https address, answered by the Worker under test. */
const world = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const req = new Request(`http://${url.host}${url.pathname}${url.search}`, { ...(init as RequestInit), headers: { "cf-connecting-ip": "203.0.113.7", ...((init?.headers as Record<string, string>) ?? {}) } });
  return worker.fetch(req, h.env, { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext);
}) as typeof fetch;

async function run(tool: typeof plan, argv: string[], env: Record<string, string>, base = `https://${A}`) {
  const lines: string[] = [];
  const code = await tool(argv, { base, env, fetch: world }, { out: (l) => lines.push(l) });
  return { code, text: lines.join("\n") };
}

/** Claim trip A through the agent tool: the run's environment, as the routine would `eval` it. */
async function claimA(): Promise<Record<string, string>> {
  // Its own claim file each time: the default is the real ~/.trip-engine one, and a second claim is refused while one is saved.
  // It stays in the run's environment, so a release never reads (or clears) the real one.
  const file = join(scratch, `claim-${claims++}.json`);
  const r = await run(agent, ["claim", "trip-a", "--json"], { AGENT_TOKEN: "test-agent-token", PORTAL_URL: `https://${PORTAL}`, TRIP_CLAIM_FILE: file });
  expect(r.code).toBe(0);
  const j = JSON.parse(r.text) as { run: string; token: string };
  return { TRIP_RUN_TOKEN: j.token, TRIP_RUN_ID: j.run, TRIP_CLAIM_FILE: file };
}

/** The fixture plan before anyone gave its places a photo: what the photo tool starts from. */
function withoutPhotos() {
  const source = readPlanFolder(FIXTURE_ROOT);
  return { ...source, images: { ...source.images, rows: [] } };
}

describe("the plan tool over the Trip API", () => {
  it("guards routine publication with the starting generation and the authenticated run's writes", async () => {
    const env = await claimA();
    const p = (...argv: string[]) => run(plan, argv, env);
    const status = async () => JSON.parse((await p("status", "--triage")).text);
    const initial = await status();
    const source = readPlanFolder(FIXTURE_ROOT);
    expect((await h.call("PUT", "/api/triage/plan/source", source, { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } })).status).toBe(200);
    await expect(p("publish", "--triage-since", (await status()).generation)).rejects.toThrow(/work outside this triage run/);
    expect((await p("publish", "--triage-since", initial.generation)).text).toBe("published version 1");

    const clean = await status();
    const restaurant = source.items.restaurants.rows[0];
    expect((await h.call("PUT", `/api/triage/plan/items/${restaurant.id}`, { kind: "restaurant", data: { ...restaurant, name_en: "Operator Edit" } }, { host: A, triage: true })).status).toBe(200);
    await expect(p("publish", "--triage-since", clean.generation)).rejects.toThrow(/work outside this triage run/);
    // The run's own work is not "other" work, and what is gets named, in the status and in the refusal.
    await p("set", source.items.restaurants.rows[1].id, "notes=Checked by the run");
    const mixed = await status();
    expect(mixed).toMatchObject({ otherUnpublished: 1, others: [{ row: `items/${restaurant.id}`, by: "triage", run: null }] });
    await expect(p("publish", "--triage-since", clean.generation)).rejects.toThrow(new RegExp(`Not this run's \\(${env.TRIP_RUN_ID}\\) since ${clean.generation}: change \\d+ to items/${restaurant.id} by triage$`));
    expect((await p("publish")).text).toBe("published version 2");
    await p("set", source.items.restaurants.rows[1].id, "notes=Checked again");
    await expect(p("publish", "--triage-since", clean.generation)).rejects.toThrow(/Version 2 was published after this run started/);
  });

  it("publishes a run's own writes on a person's unpublished quick add; a person's edit or an earlier run's still holds, and is named", async () => {
    const source = readPlanFolder(FIXTURE_ROOT);
    const as = (who: string) => ({ host: A, as: `${who}@example.com` });
    expect((await h.call("PUT", "/api/plan/source", source, as("alex"))).status).toBe(200);
    expect((await h.call("POST", "/api/plan/publish", {}, as("alex"))).status).toBe(200);
    const added = { id: "rs-corner", name_en: "Corner Noodles", city: "lisbon", status: "suggested", lat: "38.6", lng: "-8.3", tier: "local" };
    expect((await h.call("PUT", "/api/plan/items/rs-corner", { kind: "restaurant", quick_add: true, data: added }, { ...as("blair"), headers: { "x-idempotency-key": "quick-add-corner" } })).status).toBe(201);

    const env = await claimA();
    const p = (...argv: string[]) => run(plan, argv, env);
    const status = async (tool = p) => JSON.parse((await tool("status", "--triage")).text);
    const revision = async () => (await p("get", "rs-corner")).text.match(/^# revision (\d+)$/m)![1];
    const start = await status();
    expect(start).toMatchObject({ otherUnpublished: 0, others: [], unpublishedQuickAdds: 1 });
    await p("set", "rs-corner", "--revision", await revision(), "cuisine=Noodles");
    await p("choose", "rs-corner");
    await p("add", "prep-tasks", "id=prep-permit", "topic=entry", "title=Apply for the entry permit", "who=all", "minutes=10", "why=One passport needs it.", "steps=Open the official site | Apply", "status=active");
    await p("filled", `rs-corner:${start.quickAddChanges["rs-corner"]}:${await revision()}`);
    expect((await p("check")).code).toBe(0);
    expect(await status()).toMatchObject({ otherUnpublished: 0, others: [] });
    expect((await p("publish", "--triage-since", start.generation)).text).toBe("published version 2");

    // A person's edit after the run read its starting generation: held, and named by account id.
    const clean = await status();
    const [first, second] = source.items.restaurants.rows;
    expect((await h.call("PUT", `/api/plan/items/${first.id}`, { kind: "restaurant", data: { ...first, name_en: "Edited By Hand" } }, as("blair"))).status).toBe(200);
    const held = await p("status", "--triage");
    expect(JSON.parse(held.text)).toMatchObject({ otherUnpublished: 1, others: [{ row: `items/${first.id}`, by: h.id("Blair"), run: null }] });
    expect(held.text).not.toContain("@");
    await expect(p("publish", "--triage-since", clean.generation)).rejects.toThrow(/work outside this triage run/);
    expect((await h.call("POST", "/api/plan/publish", {}, as("alex"))).status).toBe(200);

    // Another run's unpublished write holds the next run's publish, though both are triage.
    await p("set", second.id, "notes=Left unpublished");
    await run(agent, ["release"], { ...env, AGENT_TOKEN: "test-agent-token", PORTAL_URL: `https://${PORTAL}` });
    const next = await claimA();
    const q = (...argv: string[]) => run(plan, argv, next);
    const found = await status(q);
    expect(found).toMatchObject({ otherUnpublished: 1, others: [{ row: `items/${second.id}`, by: "triage", run: env.TRIP_RUN_ID }] });
    await expect(q("publish", "--triage-since", found.generation)).rejects.toThrow(/work outside this triage run/);
  });

  it("asking a tool for help, or a flag it does not have, never does the work", async () => {
    const env = await claimA();
    const portalEnv = { ...env, AGENT_TOKEN: "test-agent-token", PORTAL_URL: `https://${PORTAL}` };
    await h.call("PUT", "/api/triage/plan/source", readPlanFolder(FIXTURE_ROOT), { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } });
    for (const [tool, argv] of [[plan, ["publish", "--help"]], [plan, ["publish", "-h"]], [images, ["auto", "--help"]], [images, ["auto", "--all", "--help"]], [agent, ["release", "--help"]]] as const) {
      const r = await run(tool as typeof plan, [...argv], portalEnv);
      expect(r.code).toBe(0);
      expect(r.text).toMatch(/^usage: /);
    }
    for (const [tool, argv] of [[plan, ["publish", "--dry-run"]], [images, ["auto", "--all", "--dryrun"]], [agent, ["release", "--fail"]]] as const)
      await expect(run(tool as typeof plan, [...argv], portalEnv)).rejects.toThrow(/has no --\S+ Nothing was done/);
    // Nothing published, no photo written, and the run still holds the trip.
    const db = h.tripDbFor("trip-a");
    expect((await db.prepare("SELECT COUNT(*) AS n FROM plan_versions").first<{ n: number }>())?.n).toBe(0);
    expect((await run(plan, ["status"], env)).code).toBe(0);
  });

  it("adds, finds, gets, sets, chooses, rejects and publishes through a run token, in its own trip only", async () => {
    const env = await claimA();
    const p = (...argv: string[]) => run(plan, argv, env);
    // A new trip's draft with a place and no hotels yet is a plan with an empty hotels table, not one missing its file (roadmap 5.7a).
    await p("add", "places", "id=pl-early", "name_en=Early", "kind=sight", "lat=38.6", "lng=-8.3", "city=lisbon");
    const early = await p("check");
    expect(early.text).not.toContain("missing");
    expect(early.code).toBe(0);
    expect(early.text).toContain("the draft passes every check");
    // From here on, trip A has the fixture plan to edit.
    expect((await h.call("PUT", "/api/triage/plan/source", readPlanFolder(FIXTURE_ROOT), { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } })).status).toBe(200);

    expect((await p("add", "places", "id=pl-lookout", "name_en=Harbour Lookout", "kind=sight", "lat=38.6", "lng=-8.3", "city=lisbon")).code).toBe(0);
    expect((await p("add", "restaurants", "id=rs-noodles", "name_en=Noodle Bar", "city=lisbon", "status=suggested", "lat=38.6", "lng=-8.3", "tier=street-food", "meal=dinner", "needs_booking=no")).code).toBe(0);
    expect((await p("find", "noodle")).text).toMatch(/^rs-noodles\tsuggested\trestaurants\tNoodle Bar$/m);
    expect((await p("get", "pl-lookout")).text).toContain("name_en: Harbour Lookout");

    const set = await p("set", "pl-lookout", "name_en=Harbour Lookout Point");
    expect(set.text).toContain("name_en: Harbour Lookout → Harbour Lookout Point");
    expect((await p("set", "pl-lookout", "name_en=Harbour Lookout Point")).text).toContain("nothing to change");

    const chose = await p("choose", "rs-noodles");
    expect(chose.text).toMatch(/status: suggested → chosen/);
    expect(chose.text).toMatch(/decided_on: \(empty\) → \d{4}-\d{2}-\d{2}/);
    expect((await p("choose", "rs-noodles")).text).toContain("already chosen");
    // A hotel is chosen with its stay, in one write: without dates it would be decided with no night to sleep in.
    expect((await p("add", "hotels", "id=ht-quay-rooms", "name_en=Quay Rooms", "city=Lisbon", "status=suggested")).code).toBe(0);
    await expect(p("choose", "ht-quay-rooms")).rejects.toThrow(/check_in and check_out/);
    const stay = await p("choose", "ht-quay-rooms", "check_in=2027-02-09", "check_out=2027-02-11");
    expect(stay.text).toMatch(/status: suggested → chosen/);
    expect(stay.text).toContain("check_in: (empty) → 2027-02-09");
    // Choose is not a back door to the decision's own fields: it would report success while moving the row back.
    for (const f of ["status=suggested", "decided_on=2020-01-01", "reason=x"]) await expect(p("choose", "ht-quay-rooms", f)).rejects.toThrow(UsageError);
    await expect(p("choose", "ht-quay-rooms", "status=suggested")).rejects.toThrow(/sets status itself.*plan set/);
    // On a row that is already chosen, dates are updated and decided_on is kept.
    const decidedOn = stay.text.match(/decided_on: \(empty\) → (\S+)/)![1];
    const moved = await p("choose", "ht-quay-rooms", "check_out=2027-02-12");
    expect(moved.text).toContain("check_out: 2027-02-11 → 2027-02-12");
    expect(moved.text).not.toContain("decided_on");
    expect(moved.text).not.toContain("status:");
    expect((await p("get", "ht-quay-rooms")).text).toContain(`decided_on: ${decidedOn}`);
    await p("reject", "ht-quay-rooms", "--reason", "Only a test of choosing with dates");
    const rej = await p("reject", "rs-noodles", "--reason", "Closed on our dates");
    expect(rej.text).toContain("reason: (empty) → Closed on our dates");
    // A place is retired the same way (#131): it has a status now (a place with none counts as chosen), and the row stays.
    const retired = await p("reject", "pl-lookout", "--reason", "The event was dropped");
    expect(retired.text).toMatch(/status: (\(empty\)|chosen) → rejected/);
    expect(retired.text).toContain("reason: (empty) → The event was dropped");
    expect((await p("get", "pl-lookout")).text).toMatch(/status: rejected/);

    // Bookings live in the app, never in a plan row.
    await expect(p("set", "rs-noodles", "status=booked")).rejects.toThrow(UsageError);
    // A field the schema does not know is refused by the server's check, not written.
    await expect(p("set", "pl-lookout", "no_such_field=x")).rejects.toThrow(/not saved|unknown field/);
    await expect(p("get", "no-such-row")).rejects.toThrow(UsageError);

    const checked = await p("check");
    expect(checked.text).toContain("the draft passes every check");
    expect(checked.code).toBe(0);
    const pub = await p("publish", "--summary", "First places");
    expect(pub.text).toMatch(/published version \d+/);

    // Written to trip A, with the run's id; trip B has none of it.
    const a = await h.tripDbFor("trip-a").prepare("SELECT COUNT(*) AS n FROM run_writes WHERE run_id=?").bind(env.TRIP_RUN_ID).first<{ n: number }>();
    expect(a?.n).toBeGreaterThanOrEqual(6);
    expect((await h.tripDbFor("trip-b").prepare("SELECT COUNT(*) AS n FROM plan_items").first<{ n: number }>())?.n).toBe(0);
    // The same token pointed at trip B is refused.
    await expect(run(plan, ["find", "x"], env, `https://${B}`)).rejects.toThrow(/HTTP 403/);
  });

  it("fills in a hand-added option by the revision it read: a person's edit meanwhile is a conflict, and `filled` names the line and the revision", async () => {
    const env = await claimA();
    const p = (...argv: string[]) => run(plan, argv, env);
    expect((await h.call("PUT", "/api/triage/plan/source", readPlanFolder(FIXTURE_ROOT), { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } })).status).toBe(200);
    const row = { id: "rs-corner", name_en: "Corner Noodles", city: "lisbon", status: "suggested", lat: "38.6", lng: "-8.3", tier: "local" };
    expect((await p("add", "restaurants", ...Object.entries(row).map(([k, v]) => `${k}=${v}`))).code).toBe(0);
    // As the app's quick add logs it (worker/plan/write.ts): a person's token is not at hand here, the line is the same.
    await h.tripDbFor("trip-a").prepare("UPDATE plan_changes SET quick_add = 1 WHERE tbl = 'plan_items' AND row_id = 'rs-corner'").run();
    const status = JSON.parse((await p("status", "--triage")).text) as { quickAdds: string[]; quickAddChanges: Record<string, number> };
    expect(status.quickAdds).toEqual(["rs-corner"]);
    const change = status.quickAddChanges["rs-corner"];
    const revisionIn = (text: string) => text.match(/^(?:# revision |revision: )(\d+)$/m)?.[1] ?? "";
    const read = revisionIn((await p("get", "rs-corner")).text);
    expect(read).toMatch(/^\d+$/);

    // While the routine researches, a person writes on the row.
    expect((await h.call("PUT", "/api/triage/plan/items/rs-corner", { kind: "restaurant", data: { ...row, cuisine: "Hand-pulled noodles" } }, { host: A, triage: true })).status).toBe(200);
    await expect(p("set", "rs-corner", "--revision", read, "cuisine=Noodles")).rejects.toThrow(/changed since you read it/);
    const again = await p("get", "rs-corner");
    expect(again.text).toContain("cuisine: Hand-pulled noodles");
    const set = await p("set", "rs-corner", "--revision", revisionIn(again.text), "notes=Not found yet: price.");
    const written = revisionIn(set.text);
    expect(Number(written)).toBeGreaterThan(Number(revisionIn(again.text)));
    expect((await p("get", "rs-corner")).text).toContain("cuisine: Hand-pulled noodles");

    // The routine's word names the Quick Add line and the revision it left the row at; anything else is refused and the option stays listed.
    await expect(p("filled", "rs-corner")).rejects.toThrow(UsageError);
    await expect(p("filled", `rs-corner:${change}:${read}`)).rejects.toThrow(/HTTP 409/);
    await expect(p("filled", `rs-corner:${change + 1000}:${written}`)).rejects.toThrow(/HTTP 404/);
    expect(JSON.parse((await p("status", "--triage")).text).quickAdds).toEqual(["rs-corner"]);
    expect((await p("filled", `rs-corner:${change}:${written}`)).text).toContain("rs-corner");
    expect(JSON.parse((await p("status", "--triage")).text).quickAdds).toEqual([]);
    await expect(p("set", "rs-corner", "--revision", "x", "notes=y")).rejects.toThrow(UsageError);
  });

  it("sets who a prep task is for: everyone, or travelers by account id (what the trip skills do when a task is plainly some people's)", async () => {
    const env = await claimA();
    const p = (...argv: string[]) => run(plan, argv, env);
    expect((await h.call("PUT", "/api/triage/plan/source", readPlanFolder(FIXTURE_ROOT), { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } })).status).toBe(200);
    const some = `${h.id("Blair")}+${h.id("Casey")}`;
    // An existing task, corrected.
    expect((await p("set", "prep-passport", `who=${some}`)).text).toContain(`who: all → ${some}`);
    expect((await p("get", "prep-passport")).text).toContain(some);
    // A new one, for one traveler from the start.
    const added = await p("add", "prep-tasks", "id=prep-permit", "topic=entry", "title=Apply for the entry permit", `who=${h.id("Casey")}`, "minutes=10", "why=One passport needs it.", "steps=Open the official site | Apply", "status=active");
    expect(added.code).toBe(0);
    expect((await p("get", "prep-permit")).text).toContain(h.id("Casey"));
    // A name is not a person, and neither is someone who is not on this trip: refused by the server's check, nothing written.
    await expect(p("set", "prep-passport", "who=Casey")).rejects.toThrow(/not on this trip/);
    await expect(p("set", "prep-passport", "who=seed-stranger")).rejects.toThrow(/not on this trip/);
    await expect(p("set", "prep-passport", `who=all+${h.id("Casey")}`)).rejects.toThrow(/stands alone/);
    expect((await p("get", "prep-passport")).text).toContain(some);
    // Back to everyone.
    expect((await p("set", "prep-passport", "who=all")).text).toContain(`who: ${some} → all`);
    expect((await p("check")).code).toBe(0);
  });

  it("budget lines, several rows at once, and a change set", async () => {
    const env = await claimA();
    const p = (...argv: string[]) => run(plan, argv, env);
    expect((await p("add", "budget", "category=food", "item=Street food", "city=Lisbon", "est_local=300", "status=planned")).code).toBe(0);
    expect((await p("budget")).text).toMatch(/^budget:1\tfood\t300\t-\tStreet food$/m);
    expect((await p("set", "budget:1", "est_local=350")).text).toContain("est_local: 300 → 350");

    await p("add", "places", "id=pl-a", "name_en=Place A", "kind=sight", "lat=38.6", "lng=-8.3", "city=lisbon");
    await p("add", "places", "id=pl-b", "name_en=Place B", "kind=sight", "lat=38.6", "lng=-8.3", "city=lisbon");
    const many = await p("set", "pl-a", "name_en=Place A2", "+", "pl-b", "name_en=Place B2");
    expect(many.text).toContain("updated pl-a");
    expect(many.text).toContain("updated pl-b");

    const file = join(scratch, "cs.md");
    writeFileSync(file, "---\nid: 2026-12-29-01\ndate: 2026-12-29\ntitle: Swap the lookout for the beach\nbacklog_ids: []\naffects: [pl-a]\n---\nWhy: the beach is closer.\n");
    const prop = await p("propose", "2026-12-29-01", "--file", file);
    expect(prop.code).toBe(0);
    const draft = await h.call("GET", "/api/triage/plan/draft", undefined, { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } });
    expect(draft.json.source.changesets.map((c: { name: string }) => c.name).join(" ")).toContain("2026-12-29-01");
    // With no file, the change set is printed as it stands, ready to edit (accepted_on, chosen) and write back.
    const shown = await p("propose", "2026-12-29-01");
    expect(shown.text).toContain("title: Swap the lookout for the beach");
    expect(shown.text).toContain("Why: the beach is closer.");
  });

  it("days and pages (roadmap 5.2: what the itinerary and research skills edit), and the draft's status", async () => {
    const env = await claimA();
    const p = (...argv: string[]) => run(plan, argv, env);
    expect((await h.call("PUT", "/api/triage/plan/source", readPlanFolder(FIXTURE_ROOT), { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } })).status).toBe(200);
    expect((await p("status")).text).toMatch(/published version: none\nunpublished changes in the draft: \d+/);
    expect((await p("days")).text).toMatch(/^2027-02-10\tlisbon\tA flat riverside walk in Belém and lunch with a view\.$/m);

    const day = await p("day", "2027-02-10");
    expect(day.text).toContain("title: Belém riverside walk");
    const dayFile = join(scratch, "day.md");
    writeFileSync(dayFile, day.text.replace("A slow day with nothing to book.", "A slow day; bring a hat."));
    expect((await p("day", "2027-02-10", "--file", dayFile)).text).toBe("updated day 2027-02-10");
    expect((await p("day", "2027-02-10")).text).toContain("bring a hat");
    // What someone changed on the day itself is said beside the day, not in it (roadmap E.7).
    const drop = await h.call("POST", "/api/stops/edits", { id: "se-plantool01", date: "2027-02-10", action: "drop", stop_key: "2027-02-10~n0" }, { host: A, as: "alex@example.com" });
    expect(drop.status, JSON.stringify(drop.json)).toBe(201);
    expect((await p("day", "2027-02-10")).text).toMatch(/# 1 live change\(s\)[\s\S]*\[se-plantool01\].*DROP/);
    // The server's checks still apply: a stop field it does not know is refused.
    writeFileSync(dayFile, day.text.replace("kind: activity", "kind: activity\n    no_such_field: x"));
    await expect(p("day", "2027-02-10", "--file", dayFile)).rejects.toThrow(/not saved/);

    expect((await p("page")).text).toMatch(/^logistics\/entry\.md\t/m);
    const pageFile = join(scratch, "page.md");
    writeFileSync(pageFile, "---\ntitle: When to go\n---\n# When to go\n\nShoulder season is quieter.\n");
    expect((await p("page", "research/planning/when-to-go.md", "--file", pageFile)).text).toBe("added page research/planning/when-to-go.md");
    expect((await p("page", "research/planning/when-to-go.md")).text).toContain("Shoulder season is quieter.");
    await expect(p("page", "../escape.md")).rejects.toThrow(UsageError);
    expect((await p("check")).code).toBe(0);
  });

  it("the photo tool writes the draft's photo rows and uploads their files through a run token (roadmap 5.2a)", async () => {
    const env = await claimA();
    expect((await h.call("PUT", "/api/triage/plan/source", withoutPhotos(), { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } })).status).toBe(200);
    const cache = join(scratch, "images");
    const img = (...argv: string[]) => run((a, cfg, io) => images(a, cfg, io, cache), argv, env);
    expect((await img("missing")).text).toMatch(/^ {2}lx-belem-walk +2027-02-10/m);

    const photo = join(scratch, "walk.png");
    writeFileSync(photo, await sharp({ create: { width: 900, height: 600, channels: 3, background: "#3a7a9a" } }).png().toBuffer());
    // A photo found online is shown on its credit and source (decided 2026-12-10): without either, nothing is written.
    await expect(img("add", "lx-belem-walk", photo)).rejects.toThrow(/page it came from/);
    await expect(img("add", "lx-belem-walk", photo, "--source", "https://guide.example.test/walk")).rejects.toThrow(/needs its credit/);
    await expect(img("add", "lx-belem-walk", photo, "--credit", "Photo: Example Guide")).rejects.toThrow(/page it came from/);
    // An image's own address is never its source page (it may carry signed query data): refused before anything is downloaded.
    await expect(img("add", "lx-belem-walk", "https://cdn.example.test/walk.jpg?sig=secret", "--credit", "Photo: Example Guide")).rejects.toThrow(/not its source page/);
    await expect(img("add", "lx-belem-walk", photo, "--permission", "free-for-all", "--evidence", "x")).rejects.toThrow(/--permission is/);
    await expect(img("add", "no-such-item", photo, "--permission", "permission-granted", "--evidence", "x")).rejects.toThrow(UsageError);
    expect((await h.tripDbFor("trip-a").prepare("SELECT COUNT(*) AS n FROM plan_images").first<{ n: number }>())?.n).toBe(0);
    // Under the default photo rule (roadmap O.9) a credited photo is refused before anything is uploaded, and the routine is sent to an
    // openly licensed one; nothing is written.
    await expect(img("add", "lx-belem-walk", photo, "--credit", "Photo: Example Guide", "--source", "https://guide.example.test/walk", "--no-upload")).rejects.toThrow(/PHOTO_RULE=credited[\s\S]*images -- find lx-belem-walk/);
    expect((await h.tripDbFor("trip-a").prepare("SELECT COUNT(*) AS n FROM plan_images").first<{ n: number }>())?.n).toBe(0);
    h.env.PHOTO_RULE = "credited";
    // With both, and no permission claimed: a `credited` row, dated today, which the server takes.
    expect((await img("add", "lx-belem-walk", photo, "--credit", "Photo: Example Guide", "--source", "https://guide.example.test/walk")).text).toMatch(/^lx-belem-walk -> [0-9a-f]{12} /);
    const credited = (await h.call("GET", "/api/triage/plan/draft", undefined, { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } })).json.source.images.rows as Record<string, string>[];
    expect(credited).toHaveLength(1);
    expect(credited[0]).toMatchObject({ id: "lx-belem-walk", permission: "credited", credit: "Photo: Example Guide", source_url: "https://guide.example.test/walk" });
    expect(credited[0].checked_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(credited[0].evidence).toBeUndefined();
    expect((await img("provenance")).text).toContain("1 photos, 1 shown on their credit and source, 0 unresolved");
    // The same photo with a permission that WAS checked replaces that record.
    const added = await img("add", "lx-belem-walk", photo, "--permission", "permission-granted", "--evidence", "The owner's own photo, 2026-11-27", "--credit", "Photo: the owner", "--source", "https://photos.example.test/walk");
    expect(added.text).toMatch(/^lx-belem-walk -> [0-9a-f]{12} /);
    const file = added.text.match(/-> ([0-9a-f]{12})/)![1];
    expect((await img("missing")).text).not.toContain("lx-belem-walk");
    expect((await img("share", "si-pena-trail", "lx-belem-walk")).text).toBe(`si-pena-trail -> ${file} (same as lx-belem-walk)`);

    // The rows are the draft's, with their permission record; the three sizes are in the trip's storage.
    const draft = await h.call("GET", "/api/triage/plan/draft", undefined, { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } });
    const rows = draft.json.source.images.rows as Record<string, string>[];
    expect(rows.map((r) => r.id).sort()).toEqual(["lx-belem-walk", "si-pena-trail"]);
    expect(rows[0]).toMatchObject({ file, permission: "permission-granted", evidence: "The owner's own photo, 2026-11-27", credit: "Photo: the owner" });
    expect((await img("push")).text).toMatch(/^0 uploaded, 3 already there/);
    expect((await img("provenance")).text).toContain("2 photos, 0 shown on their credit and source, 0 unresolved");
    expect((await run(plan, ["check"], env)).code).toBe(0);

    expect((await img("remove", "si-pena-trail")).text).toContain("removed 1 row(s)");
    await expect(img("remove", "si-pena-trail")).rejects.toThrow(UsageError);
    // Written by this run, in trip A only.
    expect((await h.tripDbFor("trip-a").prepare("SELECT COUNT(*) AS n FROM plan_images").first<{ n: number }>())?.n).toBe(1);
    expect((await h.tripDbFor("trip-b").prepare("SELECT COUNT(*) AS n FROM plan_images").first<{ n: number }>())?.n).toBe(0);
  });

  it("images auto stores an openly licensed Commons photo for a place with none, with its licence, and never a non-free one (roadmap O.9)", async () => {
    const env = await claimA();
    expect((await h.call("PUT", "/api/triage/plan/source", withoutPhotos(), { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } })).status).toBe(200);
    const png = await sharp({ create: { width: 1000, height: 700, channels: 3, background: "#5a8a3a" } }).png().toBuffer();
    const info = (title: string, licence: string) => ({
      title,
      imageinfo: [{ thumburl: `https://upload.example.test/${encodeURIComponent(title)}`, descriptionurl: `https://commons.wikimedia.org/wiki/${title.replace(/ /g, "_")}`, width: 3000, extmetadata: { LicenseShortName: { value: licence }, LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0" }, Artist: { value: "A. Person" } } }],
    });
    const { id, name_en } = readPlanFolder(FIXTURE_ROOT).items.restaurants.rows.find((r) => r.status !== "rejected")!;
    const place = name_en.replace(/\s*\([^)]*\)/g, "");
    let onSearch: (() => Promise<void>) | undefined;
    // Commons as a stub: every place's search finds a non-free file first and a CC BY one after it.
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const u = new URL(input instanceof Request ? input.url : String(input));
      if (u.hostname === "en.wikipedia.org") {
        await onSearch?.();
        return Response.json({ query: { pages: [] } });
      }
      if (u.searchParams.get("list") === "search") return Response.json({ query: { search: [{ title: `File:${place} not free.jpg` }, { title: `File:${place} free.jpg` }] } });
      if (u.searchParams.get("prop") === "imageinfo") return Response.json({ query: { pages: [info(`File:${place} not free.jpg`, "CC BY-NC 2.0"), info(`File:${place} free.jpg`, "CC BY 4.0")] } });
      if (u.hostname === "upload.example.test") return new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } });
      return new Response("not here", { status: 404 });
    }) as typeof fetch;
    try {
      const img = (...argv: string[]) => run((a, cfg, io) => images(a, cfg, io, join(scratch, "auto")), argv, env);
      // Only the places named: never every place without a photo by default, which are not the run's rows.
      await expect(img("auto")).rejects.toThrow(/usage: images auto <id>/);
      await expect(img("auto", "--limit", "1")).rejects.toThrow(/usage: images auto <id>/);
      await expect(img("auto", "no-such-row")).rejects.toThrow(/no item with id no-such-row/);
      // A traveler's photo that lands while the lookup runs is kept.
      onSearch = async () => {
        onSearch = undefined;
        const own = { id, file: "abcdefabcdef", credit: "Alex", permission: "uploaded", uploaded_by: h.id("Alex"), checked_on: "2026-12-05" };
        expect((await h.call("PUT", `/api/plan/images/${id}`, { data: own }, { host: A, as: "alex@example.com" })).status).toBeLessThan(300);
      };
      expect((await img("auto", id)).text).toContain(`${id}: skipped (someone gave it a photo meanwhile)`);
      expect((await run(plan, ["check"], env)).code).toBe(0);
      expect((await img("remove", id)).code).toBe(0);
      // A Worker that does not know `absent` yet still takes the photo.
      const older = (async (input: RequestInfo | URL, init?: RequestInit) =>
        typeof init?.body === "string" && init.body.includes('"absent"') ? Response.json({ error: 'Unrecognized key: "absent"' }, { status: 400 }) : world(input, init)) as typeof fetch;
      expect(await images(["auto", id], { base: `https://${A}`, env, fetch: older }, { out: () => {} }, join(scratch, "auto"))).toBe(0);
      expect((await img("remove", id)).code).toBe(0);
      expect((await img("auto", "--dry-run", id)).text).toMatch(/would add .*\n.*0 added of 1 looked up/);
      const out = await img("auto", id);
      expect(out.text).toMatch(/1 added of 1 looked up/);
      expect((await img("auto", id)).text).toContain(`${id}: skipped`);
      const rows = (await h.call("GET", "/api/triage/plan/draft", undefined, { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } })).json.source.images.rows as Record<string, string>[];
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ permission: "open-license", license: "CC BY 4.0", license_url: "https://creativecommons.org/licenses/by/4.0", creator: "A. Person", credit: "Photo: A. Person / Wikimedia Commons", source_url: `https://commons.wikimedia.org/wiki/File:${place.replace(/ /g, "_")}_free.jpg`, id });
      expect((await img("push")).text).toMatch(/^0 uploaded, 3 already there/);
    } finally {
      globalThis.fetch = real;
    }
  });

  it("retired facts, aliases and the date sweep over the Trip API (roadmap 5.2b)", async () => {
    const env = await claimA();
    const p = (...argv: string[]) => run(plan, argv, env);
    expect((await h.call("PUT", "/api/triage/plan/source", readPlanFolder(FIXTURE_ROOT), { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } })).status).toBe(200);
    const sweep = (...argv: string[]) => run((a, cfg, io) => dateSweep(a, cfg, io), argv, env);
    try {
      const clean = await sweep();
      expect(clean.text).toContain("✓ Dates are consistent");
      expect(clean.code).toBe(0);
      const old = await sweep("whole way");
      expect(old.text).toMatch(/→ "whole way": 1 line\(s\) still mention it\n {2}itinerary\/days\/2027-02-10\.md/);
      expect(old.code).toBe(1);

      // A retired value: every line that still says it fails the checks, here and in `plan check`.
      expect((await p("retired")).text).toMatch(/^TT999\t/m);
      await expect(p("retired", "whole way")).rejects.toThrow(UsageError);
      expect((await p("retired", "whole way", "--reason", "The walk is now partly on the beach")).code).toBe(0);
      expect((await p("retired")).text).toMatch(/^whole way\t-\t\d{4}-\d{2}-\d{2}\tThe walk is now partly on the beach$/m);
      const failing = await sweep();
      expect(failing.text).toMatch(/✗ itinerary\/days\/2027-02-10\.md.*whole way/);
      expect(failing.code).toBe(1);
      expect((await p("check")).code).toBe(1);
      // A /regex/ with a slash-separated address part, and the removal of both.
      expect((await p("retired", "/old pier/", "--reason", "The pier closed", "--unless", "/closed/")).code).toBe(0);
      expect((await p("retired")).text).toMatch(/^\/old pier\/\t\/closed\/\t/m);
      expect((await p("retired", "/old pier/", "--remove")).text).toBe("removed retired fact /old pier/");
      expect((await p("retired", "whole way", "--remove")).code).toBe(0);
      expect((await sweep()).code).toBe(0);

      expect((await p("alias", "lx-belem-walk", "Quay stroll")).text).toBe("added alias Quay stroll for lx-belem-walk");
      expect((await p("alias")).text).toMatch(/^lx-belem-walk\tQuay stroll$/m);
      expect((await p("alias", "lx-belem-walk", "Quay stroll", "--remove")).code).toBe(0);
      expect((await p("alias")).text).not.toContain("Quay stroll");
      await expect(p("alias", "lx-belem-walk")).rejects.toThrow(UsageError);
    } finally {
      installTripSettings(readTripSettings());
    }
  });

  it("the transcript tool reports its video credits to the claimed trip, and a failed report never throws (roadmap 5.10)", async () => {
    const env = await claimA();
    const e = (vars: Record<string, string>) => (k: string) => vars[k] ?? "";
    const runEnv = e({ ...env, TRIP_API_URL: `https://${A}` });
    expect(await reportCredits({ scrapecreators: 2, supadata: 4 }, runEnv, "bl-video", world)).toBe(2);
    const totals = await h.call("GET", "/api/triage/video-credits", undefined, { host: A, headers: { authorization: `Bearer ${env.TRIP_RUN_TOKEN}` } });
    expect(totals.json.totals).toEqual([
      { service: "scrapecreators", credits: 2, spends: 1 },
      { service: "supadata", credits: 4, spends: 1 },
    ]);
    // No run claimed: nothing to report to. A refused or failing call: a line on stderr, never an error.
    expect(await reportCredits({ scrapecreators: 1 }, e({ TRIP_API_URL: `https://${A}` }), undefined, world)).toBe(0);
    expect(await reportCredits({ scrapecreators: 1 }, e({ TRIP_API_URL: `https://${A}`, TRIP_RUN_TOKEN: "wrong" }), undefined, world)).toBe(0);
    const broken = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    expect(await reportCredits({ supadata: 2 }, runEnv, undefined, broken)).toBe(0);
  });

  it("the agent tool lists the queue and releases its run", async () => {
    const env = await claimA();
    const portal = { AGENT_TOKEN: "test-agent-token", PORTAL_URL: `https://${PORTAL}`, TRIP_CLAIM_FILE: env.TRIP_CLAIM_FILE };
    const q = await run(agent, ["queue", "--json"], portal);
    expect(q.code).toBe(0);
    const ctx = await run(agent, ["context"], env);
    expect(JSON.parse(ctx.text).trip.id).toBe("trip-a");
    expect((await run(agent, ["kickoff", "research"], env)).code).toBe(0);
    expect((await run(agent, ["release", env.TRIP_RUN_ID], portal)).text).toContain("released");
    await expect(run(plan, ["find", "x"], env)).rejects.toThrow(/HTTP 401/);
  });
});
